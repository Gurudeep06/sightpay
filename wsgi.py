"""
SightPay Production WSGI Entrypoint (for Gunicorn on Render, Railway, PythonAnywhere, etc.)
"""

from backend.app import create_app

app = create_app()
