"""
SightPay Flask Application Factory & Entrypoint

Serves the REST API endpoints and static accessible frontend from a single origin
so secure HttpOnly session cookies work cleanly in local development.
"""

import os
from pathlib import Path
from flask import Flask, jsonify, send_from_directory
from mysql.connector import Error as MySQLError
from werkzeug.middleware.proxy_fix import ProxyFix

from backend.config import Config
from backend.db import DatabaseManager, SQLiteDatabaseManager
from backend.models.repositories import BankingRepository
from backend.services.auth_service import AuthService
from backend.services.intent_service import IntentParser
from backend.services.transfer_service import TransferService
from backend.services.bill_service import BillService
from backend.services.alert_service import AlertService
from backend.services.biometric_service import BiometricService
from backend.routes.auth_routes import auth_bp
from backend.routes.account_routes import account_bp
from backend.routes.intent_routes import intent_bp
from backend.routes.transfer_routes import transfer_bp
from backend.routes.bill_routes import bill_bp
from backend.routes.alert_routes import alert_bp
from backend.routes.biometric_routes import biometric_bp

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"


def create_app(test_config: dict | None = None, db_manager=None) -> Flask:
    app = Flask(__name__, static_folder=None)
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)
    app.config.from_object(Config)
    app.config["BASE_DIR"] = str(BASE_DIR)

    if test_config:
        app.config.update(test_config)

    # Wire database (MySQL by default; SQLite when DB_BACKEND=sqlite for 1-click cloud deploy)
    if db_manager is not None:
        db = db_manager
    elif app.config.get("DB_BACKEND") == "sqlite":
        db = SQLiteDatabaseManager(app.config["SQLITE_PATH"])
    else:
        db = DatabaseManager(app.config)
    repo = BankingRepository(db)
    intent_parser = IntentParser()
    auth_service = AuthService(
        repo=repo,
        max_attempts=app.config["MAX_PIN_ATTEMPTS"],
        lockout_minutes=app.config["LOCKOUT_MINUTES"],
    )
    transfer_service = TransferService(
        db_manager=db,
        repo=repo,
        daily_limit=app.config["DAILY_SPENDING_LIMIT"],
        high_value_threshold=app.config["HIGH_VALUE_ALERT_THRESHOLD"],
        new_contact_large_threshold=app.config["NEW_CONTACT_LARGE_THRESHOLD"],
        confirmation_timeout_seconds=app.config["CONFIRMATION_TIMEOUT_SECONDS"],
    )
    bill_service = BillService(
        db_manager=db,
        repo=repo,
        daily_limit=app.config["DAILY_SPENDING_LIMIT"],
        high_value_threshold=app.config["HIGH_VALUE_ALERT_THRESHOLD"],
        confirmation_timeout_seconds=app.config["CONFIRMATION_TIMEOUT_SECONDS"],
    )
    alert_service = AlertService(repo=repo)
    biometric_service = BiometricService(repo=repo)

    app.extensions["db"] = db
    app.extensions["repo"] = repo
    app.extensions["intent_parser"] = intent_parser
    app.extensions["auth_service"] = auth_service
    app.extensions["transfer_service"] = transfer_service
    app.extensions["bill_service"] = bill_service
    app.extensions["alert_service"] = alert_service
    app.extensions["biometric_service"] = biometric_service

    # Register API blueprints
    app.register_blueprint(auth_bp)
    app.register_blueprint(account_bp)
    app.register_blueprint(intent_bp)
    app.register_blueprint(transfer_bp)
    app.register_blueprint(bill_bp)
    app.register_blueprint(alert_bp)
    app.register_blueprint(biometric_bp)

    @app.after_request
    def apply_security_headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        if response.mimetype == "application/json":
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.route("/health", methods=["GET"])
    def health():
        ok, message = db.health_check()
        return jsonify({"ok": ok, "database": message}), (200 if ok else 503)

    # Serve accessible vanilla HTML/CSS/JS frontend
    @app.route("/", methods=["GET"])
    def serve_index():
        return send_from_directory(FRONTEND_DIR, "index.html")

    @app.route("/css/<path:filename>", methods=["GET"])
    def serve_css(filename):
        return send_from_directory(FRONTEND_DIR / "css", filename)

    @app.route("/js/<path:filename>", methods=["GET"])
    def serve_js(filename):
        return send_from_directory(FRONTEND_DIR / "js", filename)

    @app.route("/icons/<path:filename>", methods=["GET"])
    def serve_icons(filename):
        return send_from_directory(FRONTEND_DIR / "icons", filename)

    @app.route("/manifest.json", methods=["GET"])
    def serve_manifest():
        resp = send_from_directory(FRONTEND_DIR, "manifest.json", mimetype="application/manifest+json")
        return resp

    @app.route("/sw.js", methods=["GET"])
    def serve_sw():
        resp = send_from_directory(FRONTEND_DIR, "sw.js", mimetype="application/javascript")
        resp.headers["Service-Worker-Allowed"] = "/"
        resp.headers["Cache-Control"] = "no-cache"
        return resp

    @app.route("/favicon.ico", methods=["GET"])
    def serve_favicon():
        return send_from_directory(FRONTEND_DIR / "icons", "icon-192.png", mimetype="image/png")

    @app.errorhandler(MySQLError)
    def handle_mysql_error(_err):
        return (
            jsonify(
                {
                    "error": (
                        "Database service is unavailable. Please verify MySQL is running "
                        "and your .env settings are configured."
                    ),
                    "code": "database_unavailable",
                }
            ),
            503,
        )

    @app.errorhandler(404)
    def handle_not_found(_err):
        return jsonify({"error": "Requested resource was not found."}), 404

    @app.errorhandler(500)
    def handle_server_error(_err):
        return jsonify({"error": "An unexpected internal error occurred."}), 500

    return app


if __name__ == "__main__":
    application = create_app()
    host = os.getenv("FLASK_HOST", "127.0.0.1")
    port = int(os.getenv("FLASK_PORT", "5000"))
    debug = os.getenv("FLASK_ENV", "development") == "development"
    application.run(host=host, port=port, debug=debug)
