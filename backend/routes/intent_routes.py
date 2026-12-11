"""
Intent parsing and language configuration routes.

Endpoints:
- POST /parse-intent
- GET  /config/languages
"""

from flask import Blueprint, current_app, jsonify, request, session

intent_bp = Blueprint("intent", __name__)


@intent_bp.route("/config/languages", methods=["GET"])
def get_language_config():
    """Serve the shared English/Hindi/Kannada command & number-word config to the frontend."""
    parser = current_app.extensions["intent_parser"]
    return jsonify(parser.config)


@intent_bp.route("/parse-intent", methods=["POST"])
def parse_intent():
    """
    Parse natural spoken/typed phrase into structured intent, amount, and contact.
    Matches against the logged-in user's contacts when authenticated.
    """
    payload = request.get_json(silent=True) or {}
    text = payload.get("text", "")
    if not isinstance(text, str):
        return jsonify({"error": "The 'text' field must be a string."}), 400

    contacts = None
    if session.get("user_id"):
        repo = current_app.extensions["repo"]
        contacts = repo.get_contacts_by_user(session["user_id"])

    parser = current_app.extensions["intent_parser"]
    parsed = parser.parse(text, contacts=contacts)
    return jsonify(parsed)
