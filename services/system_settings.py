"""System-wide settings stored in SQLite `system_settings`."""

from __future__ import annotations

import re
import sqlite3

# key -> default string value (everything is stored as text)
DEFAULT_SETTINGS = {
    # General
    "system_name": "Biyahero",
    "support_email": "help@biyahero.local",
    "support_phone": "",
    "support_address": "Cebu City, Philippines",
    "public_notice": "",
    "saved_routes_enabled": "true",
    # Security
    "password_min_length": "8",
    "password_require_letter": "true",
    "password_require_number": "true",
    "login_max_attempts": "5",
    "login_lockout_minutes": "15",
    "session_timeout_minutes": "480",
    # Notification (public Updates feed gates)
    "notify_live_route_updates": "true",
    "notify_traffic_alerts": "true",
    "notify_route_changes": "true",
}

SETTING_GROUPS = {
    # Account settings are per-user (profile API), not system_settings.
    "security": (
        "password_min_length",
        "password_require_letter",
        "password_require_number",
        "login_max_attempts",
        "login_lockout_minutes",
        "session_timeout_minutes",
    ),
    "notification": (
        "notify_live_route_updates",
        "notify_traffic_alerts",
        "notify_route_changes",
    ),
}

# Personal preference keys stored on users.preferences_json
DEFAULT_USER_PREFERENCES = {
    "security_alerts": True,
    "activity_digest": False,
    "confirm_sensitive": True,
    "notify_report_queue": True,
}

TOGGLE_KEYS = {
    "saved_routes_enabled",
    "password_require_letter",
    "password_require_number",
    "notify_live_route_updates",
    "notify_traffic_alerts",
    "notify_route_changes",
}

INT_KEYS = {
    "password_min_length": (6, 64),
    "login_max_attempts": (3, 20),
    "login_lockout_minutes": (1, 1440),
    "session_timeout_minutes": (15, 10080),
}


def is_truthy(value) -> bool:
    return str(value or "").strip().lower() in {"1", "true", "yes", "on"}


def seed_system_settings(conn: sqlite3.Connection) -> None:
    for key, value in DEFAULT_SETTINGS.items():
        conn.execute(
            "INSERT OR IGNORE INTO system_settings(setting_key, setting_value) VALUES (?, ?)",
            (key, value),
        )


def load_settings(conn: sqlite3.Connection) -> dict[str, str]:
    """Return all known settings with DB values overriding defaults."""
    out = dict(DEFAULT_SETTINGS)
    try:
        rows = conn.execute(
            "SELECT setting_key, setting_value FROM system_settings"
        ).fetchall()
    except sqlite3.Error:
        return out
    for row in rows:
        key = row["setting_key"] if hasattr(row, "keys") else row[0]
        value = row["setting_value"] if hasattr(row, "keys") else row[1]
        out[key] = str(value if value is not None else "")
    return out


def get_setting(conn: sqlite3.Connection, key: str, default: str | None = None) -> str:
    settings = load_settings(conn)
    if key in settings:
        return settings[key]
    if default is not None:
        return default
    return DEFAULT_SETTINGS.get(key, "")


def get_int_setting(conn: sqlite3.Connection, key: str) -> int:
    raw = get_setting(conn, key)
    low, high = INT_KEYS.get(key, (0, 10**9))
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        value = int(DEFAULT_SETTINGS.get(key, "0") or 0)
    return max(low, min(high, value))


def normalize_setting_value(key: str, value) -> tuple[str | None, str | None]:
    """Validate and normalize one setting. Returns (normalized, error)."""
    if key not in DEFAULT_SETTINGS:
        return None, "Unknown setting."
    text = str(value if value is not None else "").strip()
    if key in TOGGLE_KEYS:
        return ("true" if is_truthy(text) else "false"), None
    if key in INT_KEYS:
        low, high = INT_KEYS[key]
        try:
            number = int(text)
        except (TypeError, ValueError):
            return None, f"{key.replace('_', ' ')} must be a whole number."
        if number < low or number > high:
            return None, f"{key.replace('_', ' ')} must be between {low} and {high}."
        return str(number), None
    if key == "system_name":
        if not text:
            return None, "System name is required."
        return text[:80], None
    if key == "support_email":
        if text and ("@" not in text or " " in text):
            return None, "Enter a valid support email, or leave it blank."
        return text[:180], None
    if key == "support_phone":
        return text[:40], None
    if key == "support_address":
        return text[:200], None
    if key == "public_notice":
        return text[:500], None
    return text[:500], None


def password_policy_error(password: str, settings: dict[str, str] | None = None) -> str | None:
    """Return a kind error message when the password fails policy, else None."""
    cfg = settings or DEFAULT_SETTINGS
    try:
        min_len = int(str(cfg.get("password_min_length") or "8"))
    except ValueError:
        min_len = 8
    min_len = max(6, min(64, min_len))
    if len(password) < min_len:
        return f"Password must be at least {min_len} characters."
    if is_truthy(cfg.get("password_require_letter")) and not re.search(r"[A-Za-z]", password):
        return "Password must include at least one letter."
    if is_truthy(cfg.get("password_require_number")) and not re.search(r"[0-9]", password):
        return "Password must include at least one number."
    return None


def upsert_setting(conn: sqlite3.Connection, key: str, value: str, actor_id: int | None) -> None:
    conn.execute(
        """INSERT INTO system_settings(setting_key, setting_value, updated_by)
           VALUES (?, ?, ?)
           ON CONFLICT(setting_key) DO UPDATE SET
             setting_value=excluded.setting_value,
             updated_by=excluded.updated_by,
             updated_at=datetime('now')""",
        (key, value, actor_id),
    )


def parse_user_preferences(raw) -> dict:
    """Merge stored JSON preferences with safe defaults."""
    import json

    prefs = dict(DEFAULT_USER_PREFERENCES)
    data = raw
    if isinstance(raw, str):
        try:
            data = json.loads(raw or "{}")
        except json.JSONDecodeError:
            data = {}
    if isinstance(data, dict):
        for key in DEFAULT_USER_PREFERENCES:
            if key in data:
                prefs[key] = bool(data[key])
    return prefs


def serialize_user_preferences(data) -> str:
    import json

    prefs = parse_user_preferences(data if isinstance(data, dict) else {})
    if isinstance(data, dict):
        for key in DEFAULT_USER_PREFERENCES:
            if key in data:
                prefs[key] = bool(data[key])
    return json.dumps(prefs)
