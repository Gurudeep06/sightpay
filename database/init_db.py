"""
SightPay Database Initialization & Reset Helper

Applies database/schema.sql and database/seed.sql to the configured local MySQL server.
Reads connection credentials from .env (never hardcoded).
"""

import os
from pathlib import Path
import mysql.connector
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def _split_sql_statements(sql_text: str) -> list[str]:
    """Split a SQL script into executable statements, skipping comments and blanks."""
    lines = []
    for line in sql_text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("--"):
            continue
        lines.append(line)
    cleaned = "\n".join(lines)
    return [stmt.strip() for stmt in cleaned.split(";") if stmt.strip()]


def init_database(seed_only: bool = False) -> None:
    """Create schema (unless seed_only=True) and load fictional demo seed data."""
    host = os.getenv("MYSQL_HOST", "127.0.0.1")
    port = int(os.getenv("MYSQL_PORT", "3306"))
    user = os.getenv("MYSQL_USER", "root")
    password = os.getenv("MYSQL_PASSWORD", "")
    database = os.getenv("MYSQL_DATABASE", "sightpay_demo")

    conn = mysql.connector.connect(
        host=host,
        port=port,
        user=user,
        password=password,
    )
    cursor = conn.cursor()
    try:
        db_dir = BASE_DIR / "database"
        files = ["seed.sql"] if seed_only else ["schema.sql", "seed.sql"]

        for filename in files:
            sql_path = db_dir / filename
            sql_text = sql_path.read_text(encoding="utf-8")
            # Allow custom database name from .env
            sql_text = sql_text.replace("sightpay_demo", database)
            for statement in _split_sql_statements(sql_text):
                cursor.execute(statement)
            conn.commit()
            print(f"[SightPay] Applied {filename} to database '{database}'.")
    finally:
        cursor.close()
        conn.close()


if __name__ == "__main__":
    init_database(seed_only=False)
