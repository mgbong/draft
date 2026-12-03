"""Small, repeatable SQLite upgrades for role access and report review."""
import os
import sqlite3


def apply_role_migrations(conn: sqlite3.Connection) -> None:
    with open(os.path.join(os.path.dirname(__file__), "role_system.sql"), encoding="utf-8") as source:
        conn.executescript(source.read())
    # Preserve older commuter accounts and their password hashes.
    if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='commuters'").fetchone():
        conn.execute("""INSERT OR IGNORE INTO users(id, fullname, email, password_hash, contact, role, created_at, updated_at)
            SELECT id, fullname, email, password_hash, contact, 'passenger', created_at, updated_at FROM commuters""")
    report_columns = {row[1] for row in conn.execute("PRAGMA table_info(ur_reports)")}
    for name, declaration in (
        ("reviewer_id", "INTEGER"), ("reviewed_at", "TEXT"), ("review_notes", "TEXT"),
        ("followup_contact", "TEXT"),
    ):
        if report_columns and name not in report_columns:
            conn.execute(f"ALTER TABLE ur_reports ADD COLUMN {name} {declaration}")
    # Bring old report states into the new five-state flow.
    if report_columns:
        conn.execute("UPDATE ur_reports SET status='pending' WHERE status IN ('submitted','needs_more_info')")
        conn.execute("UPDATE ur_reports SET status='resolved' WHERE status='implemented'")
        conn.execute("UPDATE ur_reports SET user_role='passenger' WHERE user_role='commuter'")
        conn.execute("UPDATE ur_status_history SET actor_role='passenger' WHERE actor_role='commuter'")
    route_columns = {row[1] for row in conn.execute("PRAGMA table_info(ri_routes)")}
    if route_columns and "description" not in route_columns:
        conn.execute("ALTER TABLE ri_routes ADD COLUMN description TEXT")
    conn.execute("INSERT OR IGNORE INTO system_settings(setting_key,setting_value) VALUES('saved_routes_enabled','false')")
    conn.commit()
