"""Small, repeatable SQLite upgrades for role access and report review."""
import os
import sqlite3


def apply_role_migrations(conn: sqlite3.Connection) -> None:
    with open(os.path.join(os.path.dirname(__file__), "role_system.sql"), encoding="utf-8") as source:
        conn.executescript(source.read())
    user_columns = {row[1] for row in conn.execute("PRAGMA table_info(users)")}
    if "username" not in user_columns:
        conn.execute("ALTER TABLE users ADD COLUMN username TEXT COLLATE NOCASE")
    if "session_epoch" not in user_columns:
        conn.execute("ALTER TABLE users ADD COLUMN session_epoch INTEGER NOT NULL DEFAULT 0")
    if "last_login_at" not in user_columns:
        conn.execute("ALTER TABLE users ADD COLUMN last_login_at TEXT")
        # Existing active accounts stay Active until we know a real login stamp.
        conn.execute("UPDATE users SET last_login_at=created_at WHERE is_active=1 AND last_login_at IS NULL")
    # Refresh columns after possible ALTER above.
    user_columns = {row[1] for row in conn.execute("PRAGMA table_info(users)")}
    if "account_status" not in user_columns:
        conn.execute("ALTER TABLE users ADD COLUMN account_status TEXT NOT NULL DEFAULT 'approved'")
        conn.execute("UPDATE users SET account_status='approved' WHERE is_active=1")
        conn.execute("UPDATE users SET account_status='suspended' WHERE is_active=0")
    # Refresh again after possible account_status alter.
    user_columns = {row[1] for row in conn.execute("PRAGMA table_info(users)")}
    if "preferences_json" not in user_columns:
        conn.execute("ALTER TABLE users ADD COLUMN preferences_json TEXT NOT NULL DEFAULT '{}'")
    user_columns = {row[1] for row in conn.execute("PRAGMA table_info(users)")}
    if "avatar_path" not in user_columns:
        conn.execute("ALTER TABLE users ADD COLUMN avatar_path TEXT")
    conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS users_username ON users(username)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_users_account_status ON users(account_status)")
    # Preserve older commuter accounts and their password hashes.
    if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='commuters'").fetchone():
        conn.execute("""INSERT OR IGNORE INTO users(id, fullname, email, password_hash, contact, role, created_at, updated_at)
            SELECT id, fullname, email, password_hash, contact, 'passenger', created_at, updated_at FROM commuters""")
    report_columns = {row[1] for row in conn.execute("PRAGMA table_info(ur_reports)")}
    for name, declaration in (
        ("reviewer_id", "INTEGER"), ("reviewed_at", "TEXT"), ("review_notes", "TEXT"),
        ("followup_contact", "TEXT"),
        ("review_stage", "TEXT"),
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
    if route_columns:
        for name, definition in (("confidence", "TEXT NOT NULL DEFAULT 'unverified'"),
                                 ("effective_date", "TEXT"), ("direction", "TEXT NOT NULL DEFAULT 'bidirectional'")):
            if name not in route_columns:
                conn.execute(f"ALTER TABLE ri_routes ADD COLUMN {name} {definition}")
    for table in ("ri_advisories", "ri_reroutes", "ri_fare_rules"):
        columns = {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}
        if columns and "originating_report_id" not in columns:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN originating_report_id INTEGER REFERENCES ur_reports(id)")
    advisory_columns = {row[1] for row in conn.execute("PRAGMA table_info(ri_advisories)")}
    if advisory_columns and "lgu" not in advisory_columns:
        conn.execute("ALTER TABLE ri_advisories ADD COLUMN lgu TEXT")
    fare_columns = {row[1] for row in conn.execute("PRAGMA table_info(ri_fare_rules)")}
    if fare_columns and "rule_status" not in fare_columns:
        conn.execute("ALTER TABLE ri_fare_rules ADD COLUMN rule_status TEXT NOT NULL DEFAULT 'active'")
    if fare_columns:
        for name, definition in (("ac_surcharge", "REAL NOT NULL DEFAULT 0"),
                                 ("editor_note", "TEXT")):
            if name not in fare_columns:
                conn.execute(f"ALTER TABLE ri_fare_rules ADD COLUMN {name} {definition}")
    if fare_columns:
        conn.executemany("""INSERT OR IGNORE INTO ri_fare_rules
            (id,mode,model,base_fare,base_distance_km,per_km_rate,effective_from,source,verified_at,rule_status)
            VALUES (?,?,'distance',?,4,?,'2026-09-28','Unconfirmed proposal. Check the official LTFRB matrix before publishing.','pending','draft')""",
            [("ltfrb-proposed-2026-traditional", "jeepney", 14, 2),
             ("ltfrb-proposed-2026-modern", "modern_jeepney", 17, 2.4)])
    from services.system_settings import seed_system_settings
    seed_system_settings(conn)
    conn.commit()
