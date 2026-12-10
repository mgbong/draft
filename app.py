"""
app.py  —  Biyahero Flask Backend
===================================
Serves all HTML pages and exposes API endpoints that store
signup / login data in the SQLite database (database/biyahero.db).

Run (local only):
    python app.py

Run (accessible to other devices on the same Wi-Fi):
    See the phone setup in README.md.
"""

import os
import sys
import argparse
from ipaddress import ip_address, ip_network
import sqlite3
import csv
import io
import secrets
import json
import math
from functools import wraps
from urllib.parse import urlencode, urlsplit
from datetime import date, datetime, timedelta, timezone
from collections import OrderedDict
from threading import Lock
from time import monotonic
from flask import (
    Flask, abort, redirect, render_template, request, jsonify, send_from_directory, session
)
from werkzeug.security import generate_password_hash, check_password_hash
from werkzeug.utils import secure_filename

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
BASE_DIR      = os.path.dirname(os.path.abspath(__file__))
DB_PATH       = os.environ.get("BIYAHERO_DB_PATH") or os.path.join(BASE_DIR, "database", "biyahero.db")
UPLOAD_FOLDER = os.path.join(BASE_DIR, "uploads")
ALLOWED_EXTS  = {"jpg", "jpeg", "png", "pdf"}
MAX_FILE_MB   = 10

app = Flask(__name__, static_folder=None, template_folder=BASE_DIR)
app.secret_key = os.environ.get("BIYAHERO_SECRET_KEY") or secrets.token_hex(32)
app.config.update(SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Lax",
                  SESSION_COOKIE_SECURE=os.environ.get("BIYAHERO_HTTPS") == "1",
                  PERMANENT_SESSION_LIFETIME=timedelta(minutes=480))
app.config["MAX_CONTENT_LENGTH"] = MAX_FILE_MB * 1024 * 1024

os.makedirs(UPLOAD_FOLDER, exist_ok=True)
REPORT_UPLOADS = os.path.join(UPLOAD_FOLDER, "reports")
os.makedirs(REPORT_UPLOADS, exist_ok=True)
AVATAR_UPLOADS = os.path.join(UPLOAD_FOLDER, "avatars")
os.makedirs(AVATAR_UPLOADS, exist_ok=True)
AVATAR_EXTS = {"jpg", "jpeg", "png", "webp"}
ROUTE_INFO_SCHEMA = os.path.join(BASE_DIR, "database", "route_info_schema.sql")
CORE_SCHEMA = os.path.join(BASE_DIR, "database", "schema.sql")
COMMUTER_DASHBOARD = "/html/CommuterDashboard.html"
COMMUTER_PLANNER = "/html/commuter-plan-trip.html"
COMMUTER_FARES = "/html/commuter-fares.html"
COMMUTER_PAGES = {
    COMMUTER_DASHBOARD: "CommuterDashboard.html",
    COMMUTER_PLANNER: "plan-trip.html",
    COMMUTER_FARES: "fare-guide.html",
}
COMMUTER_NAV_PAGES = {"updates.html", "report.html", "commuter-profile.html"}
COMMUTER_REDIRECTS = {"plan-trip.html": COMMUTER_PLANNER, "fare-guide.html": COMMUTER_FARES}
ADMIN_DASHBOARD = "/html/AdminDashboard.html"
STAFF_ROUTE_DESK = "/html/RouteAdminDashboard.html"
# After login, open Overview first (hash is for the browser; page paths stay clean).
STAFF_HOME = {
    "system_admin": ADMIN_DASHBOARD + "#overview",
    "route_admin": STAFF_ROUTE_DESK + "#overview",
}

# ---------------------------------------------------------------------------
# Transit catalog (file + DB). Live data for Plan Trip / search / fares.
# ---------------------------------------------------------------------------
from services.catalog import file_locations, file_lines
from services.trip_coverage import COVERAGE_ERROR, STOP_COVERAGE_ERROR, city_at, route_lgus

LOCATIONS = file_locations()
TRANSIT_LINES = file_lines()


# ---------------------------------------------------------------------------
# Database helpers
# ---------------------------------------------------------------------------
def get_db():
    conn = sqlite3.connect(DB_PATH, timeout=15, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=DELETE")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=8000")
    return conn


def ensure_core_schema(conn):
    """Create account tables when the app opens an empty database."""
    with open(CORE_SCHEMA, encoding="utf-8") as schema_file:
        conn.executescript(schema_file.read())
    from database.role_migrations import apply_role_migrations
    apply_role_migrations(conn)


def apply_session_timeout(conn=None):
    """Keep Flask session lifetime in sync with Security settings."""
    from services.system_settings import get_int_setting
    own = conn is None
    db = conn or get_db()
    try:
        if own:
            ensure_core_schema(db)
        minutes = get_int_setting(db, "session_timeout_minutes")
        app.config["PERMANENT_SESSION_LIFETIME"] = timedelta(minutes=minutes)
        return minutes
    finally:
        if own:
            db.close()


def load_password_settings(conn=None):
    from services.system_settings import load_settings
    own = conn is None
    db = conn or get_db()
    try:
        if own:
            ensure_core_schema(db)
        return load_settings(db)
    finally:
        if own:
            db.close()


def allowed_file(filename):
    return "." in filename and filename.rsplit(".", 1)[1].lower() in ALLOWED_EXTS


def save_upload(file_field_name):
    f = request.files.get(file_field_name)
    if not f or f.filename == "":
        return None
    if not allowed_file(f.filename):
        return None
    filename = secure_filename(f.filename)
    dest = os.path.join(UPLOAD_FOLDER, filename)
    f.save(dest)
    return os.path.join("uploads", filename).replace("\\", "/")


def get_initials(fullname):
    parts = fullname.strip().split()
    if len(parts) >= 2:
        return (parts[0][0] + parts[-1][0]).upper()
    return fullname[:2].upper() if fullname else "??"


def avatar_public_url(path):
    """Turn a stored avatar path into a browser URL."""
    if not path:
        return None
    clean = str(path).replace("\\", "/").lstrip("/")
    if clean.startswith("uploads/"):
        return "/" + clean
    return "/uploads/" + clean.lstrip("/")


def row_avatar_url(row):
    if not row:
        return None
    try:
        path = row["avatar_path"]
    except (KeyError, IndexError, TypeError):
        path = None
    return avatar_public_url(path)


# ---------------------------------------------------------------------------
# Auth helper  — returns the logged-in user dict from session, or None
# ---------------------------------------------------------------------------
ACCOUNT_STATUSES = ("pending", "approved", "suspended", "declined")


def account_is_login_ready(row):
    """Only approved accounts may use the signed-in app."""
    status = row["account_status"] if "account_status" in row.keys() else ("approved" if row["is_active"] else "suspended")
    return bool(row["is_active"]) and status == "approved"


def status_sets_active(status):
    return 1 if status == "approved" else 0


def current_user():
    saved = session.get("user")
    if not saved:
        return None
    db = get_db()
    ensure_core_schema(db)
    row = db.execute(
        """SELECT id,fullname,email,role,can_manage_routes,is_active,account_status,session_epoch,avatar_path
           FROM users WHERE id=?""",
        (saved.get("id"),),
    ).fetchone()
    db.close()
    if not row or not account_is_login_ready(row) or saved.get("session_epoch", 0) != row["session_epoch"]:
        session.clear()
        return None
    user = dict(saved)
    user.update({k: row[k] for k in ("fullname", "email", "role", "can_manage_routes")})
    user["initials"] = get_initials(user["fullname"])
    user["avatar_url"] = row_avatar_url(row)
    session["user"] = user
    return user


WRITE_WINDOWS = OrderedDict()
WRITE_LOCK = Lock()


@app.before_request
def require_router_network():
    network = app.config.get("ROUTER_NETWORK")
    if network is None:
        return None
    try:
        if request.is_secure and ip_address(request.remote_addr) in network:
            return None
    except ValueError:
        pass
    message = "Connect to Biyahero's Wi-Fi and try again."
    if request.path.startswith("/api/"):
        return jsonify({"ok": False, "error": message}), 403
    return message, 403


@app.after_request
def avoid_cached_router_pages(response):
    if app.config.get("ROUTER_NETWORK") is not None:
        response.headers["Cache-Control"] = "no-store"
    return response


@app.before_request
def check_same_origin_write():
    """Block cross-site browser writes that could use a signed-in session."""
    if request.method not in {"POST", "PUT", "PATCH", "DELETE"}:
        return None
    origin = request.headers.get("Origin")
    if origin and urlsplit(origin).netloc.lower() != request.host.lower():
        return jsonify({"ok": False, "error": "Please send this request from Biyahero."}), 403
    if request.headers.get("Sec-Fetch-Site", "").lower() == "cross-site":
        return jsonify({"ok": False, "error": "Please send this request from Biyahero."}), 403
    login_attempt = request.path == "/api/login"
    staff_write = request.path.startswith(("/api/admin/", "/api/staff/"))
    if login_attempt or staff_write:
        identity = (request.remote_addr, "login" if login_attempt else session.get("user", {}).get("id"))
        now = monotonic()
        limit = 30 if login_attempt else 120
        with WRITE_LOCK:
            while WRITE_WINDOWS and next(iter(WRITE_WINDOWS.values()))[0] <= now - 60:
                WRITE_WINDOWS.popitem(last=False)
            start, count = WRITE_WINDOWS.get(identity, (now, 0))
            if count >= limit:
                return jsonify({"ok": False, "error": "Too many tries. Wait a minute and try again."}), 429
            WRITE_WINDOWS[identity] = (start, count + 1)
            if len(WRITE_WINDOWS) > 5000:
                WRITE_WINDOWS.popitem(last=False)
    return None


def require_roles(*roles):
    """Reusable server guard. It checks the live account, not just the page."""
    def decorate(view):
        @wraps(view)
        def wrapped(*args, **kwargs):
            saved = current_user()
            if not saved:
                return jsonify({"ok": False, "error": "Please log in."}), 401
            db = get_db()
            row = db.execute("SELECT * FROM users WHERE id=?", (saved.get("id"),)).fetchone()
            db.close()
            if not row or not account_is_login_ready(row):
                session.clear()
                return jsonify({"ok": False, "error": "This account is not approved for access."}), 401
            user = dict(row)
            user["initials"] = get_initials(user["fullname"])
            user["avatar_url"] = row_avatar_url(row)
            session["user"] = {
                k: user[k] for k in (
                    "id", "fullname", "email", "role", "initials",
                    "can_manage_routes", "session_epoch", "avatar_url",
                ) if k in user
            }
            if user["role"] not in roles:
                return jsonify({"ok": False, "error": "You do not have access to this action."}), 403
            request.current_user = user
            return view(*args, **kwargs)
        return wrapped
    return decorate


def audit(conn, actor, action, target_entity, target_id=None, before=None, after=None):
    conn.execute("""INSERT INTO audit_logs(actor_id,actor_role,action,target_entity,target_id,before_summary,after_summary,ip_address)
        VALUES(?,?,?,?,?,?,?,?)""", (actor["id"], actor["role"], action, target_entity,
        str(target_id) if target_id is not None else None,
        json.dumps(before, ensure_ascii=False) if before is not None else None,
        json.dumps(after, ensure_ascii=False) if after is not None else None,
        request.remote_addr))


def fare_number(value):
    if isinstance(value, bool) or value is None:
        raise ValueError("Fare amount is required.")
    try:
        number = float(value)
    except (TypeError, ValueError) as error:
        raise ValueError("Fare amount must be a number.") from error
    if not math.isfinite(number) or number < 0:
        raise ValueError("Fare amounts must be zero or more.")
    return number


# ---------------------------------------------------------------------------
# Static file serving
# ---------------------------------------------------------------------------
@app.route("/")
def index():
    return render_template("index.html", guest_page="home")


@app.get("/app.webmanifest")
def app_manifest():
    return send_from_directory(os.path.join(BASE_DIR, "mobile"), "app.webmanifest",
                               mimetype="application/manifest+json")


@app.get("/app-worker.js")
def app_worker():
    return send_from_directory(os.path.join(BASE_DIR, "mobile"), "app-worker.js",
                               mimetype="application/javascript")

@app.route("/html/<path:filename>")
def serve_html(filename):
    html_dir = os.path.join(BASE_DIR, "html")
    page_path = "/html/" + filename
    # Old guest home file — send people to the landing page instead.
    if filename == "dashboard.html":
        return redirect("/")
    if page_path == ADMIN_DASHBOARD or filename in {
        "staff-route-desk.html", "RouteAdminDashboard.html", "system-admin.html",
    }:
        user = current_user()
        home = STAFF_HOME.get(user["role"]) if user else None
        if not user:
            return redirect("/html/login.html?" + urlencode({"next": page_path}))
        if not home:
            return redirect(COMMUTER_DASHBOARD)
        # System admin home: accounts, roles, permissions, settings, audit logs.
        if filename in {"AdminDashboard.html", "system-admin.html"}:
            if user["role"] != "system_admin":
                return redirect(home)
            response = app.make_response(render_template(
                "html/AdminDashboard.html", admin_user=user,
            ))
            response.headers["Cache-Control"] = "private, no-store"
            return response
        # Route Information Admin dashboard: route staff, or system admin with route grant.
        can_open_desk = user["role"] == "route_admin" or (
            user["role"] == "system_admin" and bool(user.get("can_manage_routes"))
        )
        if not can_open_desk:
            return redirect(home)
        if filename == "staff-route-desk.html":
            return redirect(STAFF_ROUTE_DESK + "#overview")
        response = app.make_response(render_template(
            "html/RouteAdminDashboard.html", admin_user=user,
        ))
        response.headers["Cache-Control"] = "private, no-store"
        return response
    if page_path in COMMUTER_PAGES:
        user = current_user()
        if not user:
            return redirect("/html/login.html?" + urlencode({"next": request.full_path.rstrip("?")}))
        if user["role"] != "passenger":
            return redirect(STAFF_HOME.get(user["role"], "/"))
        response = app.make_response(render_template(
            "html/" + COMMUTER_PAGES[page_path], commuter_planner=page_path == COMMUTER_PLANNER,
            commuter_nav=True, commuter_page=COMMUTER_PAGES[page_path], commuter_user=user,
        ))
        response.headers["Cache-Control"] = "private, no-store"
        return response
    if filename in COMMUTER_NAV_PAGES:
        user = current_user()
        response = app.make_response(render_template(
            "html/" + filename, commuter_nav=bool(user and user["role"] == "passenger"),
            commuter_page=filename, commuter_user=user, guest_page=filename,
        ))
        response.headers["Cache-Control"] = "private, no-store"
        return response
    if filename in COMMUTER_REDIRECTS:
        user = current_user()
        if user and user["role"] == "passenger":
            query = request.query_string.decode("latin-1")
            response = redirect(COMMUTER_REDIRECTS[filename] + ("?" + query if query else ""))
        else:
            response = app.make_response(render_template(
                "html/" + filename, commuter_planner=False, guest_page=filename,
            ))
        response.headers["Cache-Control"] = "private, no-store"
        return response
    # Only serve exact filenames so filesystem aliases cannot skip access checks.
    if filename not in os.listdir(html_dir):
        abort(404)
    return send_from_directory(html_dir, filename)

@app.route("/css/<path:filename>")
def serve_css(filename):
    return send_from_directory(os.path.join(BASE_DIR, "css"), filename)

@app.route("/js/<path:filename>")
def serve_js(filename):
    return send_from_directory(os.path.join(BASE_DIR, "js"), filename)

@app.route("/img/<path:filename>")
def serve_img(filename):
    return send_from_directory(os.path.join(BASE_DIR, "img"), filename)

@app.route("/api/leaflet/<path:filename>")
def serve_leaflet(filename):
    return send_from_directory(os.path.join(BASE_DIR, "api", "leaflet"), filename)

@app.route("/uploads/<path:filename>")
def serve_upload(filename):
    return send_from_directory(UPLOAD_FOLDER, filename)


# ---------------------------------------------------------------------------
# COMMUTER SIGNUP  —  POST /api/commuter/signup
# ---------------------------------------------------------------------------
@app.route("/api/commuter/signup", methods=["POST"])
def commuter_signup():
    data = request.get_json(silent=True) or request.form

    fullname = (data.get("fullname") or "").strip()
    email    = (data.get("email")    or "").strip().lower()
    password = (data.get("password") or "").strip()

    if not fullname or not email or not password:
        return jsonify({"ok": False, "error": "All fields are required."}), 400

    try:
        db = get_db()
        try:
            ensure_core_schema(db)
            from services.system_settings import password_policy_error, load_settings
            policy_error = password_policy_error(password, load_settings(db))
            if policy_error:
                return jsonify({"ok": False, "error": policy_error}), 400
            pw_hash = generate_password_hash(password)
            db.execute(
                "INSERT INTO users (fullname, email, password_hash, role, is_active, account_status) VALUES (?, ?, ?, 'passenger', 1, 'approved')",
                (fullname, email, pw_hash)
            )
            db.commit()
        finally:
            db.close()
    except sqlite3.IntegrityError:
        return jsonify({"ok": False, "error": "An account with that email already exists."}), 409
    except sqlite3.Error:
        app.logger.exception("Commuter signup database error")
        return jsonify({"ok": False, "error": "Account storage is unavailable. Try again shortly."}), 503

    return jsonify({"ok": True, "message": "Account created! Redirecting to login…"})


# ---------------------------------------------------------------------------
# LOGIN  —  POST /api/login
# Returns fullname, initials, email, role, id so the client can store them.
# ---------------------------------------------------------------------------
@app.route("/api/login", methods=["POST"])
def login():
    data     = request.get_json(silent=True) or request.form
    email    = (data.get("email")    or "").strip().lower()
    password = (data.get("password") or "").strip()

    if not email or not password:
        return jsonify({"ok": False, "error": "Enter your email or username and password."}), 400

    try:
        db = get_db()
        try:
            ensure_core_schema(db)
            from services.system_settings import get_int_setting
            max_attempts = get_int_setting(db, "login_max_attempts")
            lockout_minutes = get_int_setting(db, "login_lockout_minutes")
            apply_session_timeout(db)
            row = db.execute(
                "SELECT * FROM users WHERE email = ? OR username = ?",
                (email, email)
            ).fetchone()
        finally:
            db.close()
    except sqlite3.Error:
        app.logger.exception("Login database error")
        return jsonify({"ok": False, "error": "Account storage is unavailable. Try again shortly."}), 503

    now = datetime.now(timezone.utc).isoformat()
    if row and row["locked_until"] and row["locked_until"] > now:
        return jsonify({"ok": False, "error": "Too many wrong tries. Wait a bit and try again."}), 429

    password_ok = bool(row) and check_password_hash(row["password_hash"], password)
    if row and password_ok:
        status = row["account_status"] if "account_status" in row.keys() else ("approved" if row["is_active"] else "suspended")
        if status == "pending":
            return jsonify({"ok": False, "error": "This account is still pending approval."}), 403
        if status == "suspended":
            return jsonify({"ok": False, "error": "This account is suspended."}), 403
        if status == "declined":
            return jsonify({"ok": False, "error": "This account was declined."}), 403
        if not account_is_login_ready(row):
            return jsonify({"ok": False, "error": "This account cannot sign in yet."}), 403
        db = get_db()
        db.execute(
            "UPDATE users SET failed_login_count=0, locked_until=NULL, last_login_at=?, updated_at=datetime('now') WHERE id=?",
            (now, row["id"]),
        )
        db.commit()
        db.close()
        user = {
            "id": row["id"],
            "fullname": row["fullname"],
            "email": row["email"],
            "role": row["role"],
            "can_manage_routes": row["can_manage_routes"],
            "initials": get_initials(row["fullname"]),
            "created_at": row["created_at"],
            "avatar_url": row_avatar_url(row),
        }
        session.permanent = True
        session["user"] = {**user, "session_epoch": row["session_epoch"]}
        return jsonify({"ok": True, "redirect": STAFF_HOME.get(user["role"], COMMUTER_DASHBOARD), **user})

    if row and row["is_active"] and (row["account_status"] if "account_status" in row.keys() else "approved") == "approved":
        count = row["failed_login_count"] + 1
        locked = datetime.now(timezone.utc) + timedelta(minutes=lockout_minutes) if count >= max_attempts else None
        db = get_db()
        db.execute("UPDATE users SET failed_login_count=?, locked_until=? WHERE id=?",
                   (count, locked.isoformat() if locked else None, row["id"]))
        db.commit()
        db.close()

    return jsonify({"ok": False, "error": "Email, username, or password is incorrect."}), 401


# ---------------------------------------------------------------------------
# LOGOUT  —  POST /api/logout
# ---------------------------------------------------------------------------
@app.route("/api/logout", methods=["POST"])
def logout():
    session.clear()
    return jsonify({"ok": True, "redirect": "/html/login.html"})


# ---------------------------------------------------------------------------
# ME  —  GET /api/me
# Returns the currently logged-in user's full profile from the DB.
# ---------------------------------------------------------------------------
@app.route("/api/me", methods=["GET"])
def me():
    from services.system_settings import parse_user_preferences
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Not logged in."}), 401

    db  = get_db()
    ensure_core_schema(db)
    row = db.execute(
        """SELECT id, fullname, email, username, contact, role, can_manage_routes, created_at,
                  preferences_json, avatar_path
           FROM users WHERE id = ? AND is_active=1 AND account_status='approved'""",
        (user["id"],)
    ).fetchone()
    db.close()

    if not row:
        return jsonify({"ok": False, "error": "User not found."}), 404

    prefs_raw = row["preferences_json"] if "preferences_json" in row.keys() else "{}"
    avatar_url = row_avatar_url(row)
    return jsonify({
        "ok":        True,
        "role":      row["role"],
        "can_manage_routes": bool(row["can_manage_routes"]),
        "id":        row["id"],
        "fullname":  row["fullname"],
        "email":     row["email"],
        "username":  row["username"] if "username" in row.keys() else None,
        "contact":   row["contact"],
        "created_at":row["created_at"],
        "initials":  get_initials(row["fullname"]),
        "avatar_url": avatar_url,
        "preferences": parse_user_preferences(prefs_raw),
    })


# ---------------------------------------------------------------------------
# PROFILE UPDATE  —  POST /api/profile/update
# Any signed-in user can update their own name, contact, optional username,
# personal preferences, and password (with current password check).
# ---------------------------------------------------------------------------
@app.route("/api/profile/update", methods=["POST"])
def profile_update():
    from services.system_settings import (
        password_policy_error, load_settings, parse_user_preferences, serialize_user_preferences,
    )
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Not logged in."}), 401

    data         = request.get_json(silent=True) or request.form
    fullname     = (data.get("fullname")          or "").strip()[:120]
    contact      = (data.get("contact")           or "").strip()[:40]
    username     = (data.get("username")          or "").strip()[:80]
    new_password = (data.get("new_password")      or "").strip()
    current_pw   = (data.get("current_password")  or "").strip()
    confirm_pw   = (data.get("confirm_password")  or "").strip()
    prefs_in     = data.get("preferences")

    if not fullname:
        return jsonify({"ok": False, "error": "Full name is required."}), 400
    if username and (" " in username or len(username) < 3):
        return jsonify({"ok": False, "error": "Username needs at least 3 characters and no spaces."}), 400
    if new_password and confirm_pw and new_password != confirm_pw:
        return jsonify({"ok": False, "error": "New password and confirm password must match."}), 400

    db  = get_db()
    ensure_core_schema(db)
    row = db.execute(
        "SELECT password_hash, username, preferences_json FROM users WHERE id=?",
        (user["id"],),
    ).fetchone()
    if not row:
        db.close()
        return jsonify({"ok": False, "error": "User not found."}), 404

    if username:
        taken = db.execute(
            "SELECT id FROM users WHERE username=? COLLATE NOCASE AND id<>?",
            (username, user["id"]),
        ).fetchone()
        if taken:
            db.close()
            return jsonify({"ok": False, "error": "That username is already in use."}), 409
    else:
        username = row["username"]

    current_prefs = parse_user_preferences(row["preferences_json"] if "preferences_json" in row.keys() else "{}")
    if isinstance(prefs_in, dict):
        merged = dict(current_prefs)
        merged.update({k: bool(v) for k, v in prefs_in.items() if k in current_prefs})
        prefs_json = serialize_user_preferences(merged)
        current_prefs = parse_user_preferences(prefs_json)
    else:
        prefs_json = serialize_user_preferences(current_prefs)

    if new_password:
        if not current_pw or not check_password_hash(row["password_hash"], current_pw):
            db.close()
            return jsonify({"ok": False, "error": "Current password is incorrect."}), 400
        policy_error = password_policy_error(new_password, load_settings(db))
        if policy_error:
            db.close()
            return jsonify({"ok": False, "error": policy_error}), 400
        db.execute(
            """UPDATE users SET fullname=?, contact=?, username=?, preferences_json=?,
               password_hash=?, updated_at=datetime('now') WHERE id=?""",
            (fullname, contact, username or None, prefs_json,
             generate_password_hash(new_password), user["id"]),
        )
    else:
        db.execute(
            """UPDATE users SET fullname=?, contact=?, username=?, preferences_json=?,
               updated_at=datetime('now') WHERE id=?""",
            (fullname, contact, username or None, prefs_json, user["id"]),
        )

    db.commit()
    db.close()
    initials = get_initials(fullname)
    session["user"] = {
        **user,
        "fullname": fullname,
        "initials": initials,
        "avatar_url": user.get("avatar_url"),
    }
    return jsonify({
        "ok": True,
        "message": "Account settings saved.",
        "fullname": fullname,
        "username": username,
        "contact": contact,
        "initials": initials,
        "avatar_url": user.get("avatar_url"),
        "preferences": current_prefs,
    })


# ---------------------------------------------------------------------------
# PROFILE AVATAR  —  POST /api/profile/avatar
# Passenger (or any signed-in user) uploads a photo for their own account.
# ---------------------------------------------------------------------------
@app.route("/api/profile/avatar", methods=["POST"])
def profile_avatar_upload():
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Not logged in."}), 401

    photo = request.files.get("avatar") or request.files.get("photo")
    if not photo or not photo.filename:
        return jsonify({"ok": False, "error": "Choose a photo to upload."}), 400

    ext = photo.filename.rsplit(".", 1)[-1].lower() if "." in photo.filename else ""
    if ext not in AVATAR_EXTS:
        return jsonify({"ok": False, "error": "Use a JPG, PNG, or WEBP photo."}), 400

    # Peek at size without loading the whole file into memory twice.
    photo.stream.seek(0, os.SEEK_END)
    size = photo.stream.tell()
    photo.stream.seek(0)
    if size <= 0:
        return jsonify({"ok": False, "error": "That photo file is empty."}), 400
    if size > 2 * 1024 * 1024:
        return jsonify({"ok": False, "error": "Keep the photo under 2 MB."}), 400

    filename = secure_filename(f"user_{user['id']}.{ext}")
    dest = os.path.join(AVATAR_UPLOADS, filename)
    # Remove older avatar files for this user (any extension).
    for old_name in os.listdir(AVATAR_UPLOADS):
        if old_name.startswith(f"user_{user['id']}.") and old_name != filename:
            try:
                os.remove(os.path.join(AVATAR_UPLOADS, old_name))
            except OSError:
                pass
    photo.save(dest)

    stored = f"uploads/avatars/{filename}".replace("\\", "/")
    db = get_db()
    ensure_core_schema(db)
    db.execute(
        "UPDATE users SET avatar_path=?, updated_at=datetime('now') WHERE id=?",
        (stored, user["id"]),
    )
    db.commit()
    db.close()

    avatar_url = avatar_public_url(stored)
    session["user"] = {**user, "avatar_url": avatar_url}
    return jsonify({
        "ok": True,
        "message": "Photo saved.",
        "avatar_url": avatar_url,
        "initials": user.get("initials") or get_initials(user.get("fullname") or ""),
    })


# ---------------------------------------------------------------------------
# LOCATIONS SEARCH  —  GET /api/locations?q=<query>&limit=10
# Searches by name, barangay, or city. Supports partial matches.
# ---------------------------------------------------------------------------
@app.route("/api/locations", methods=["GET"])
def locations():
    from services.catalog import locations_for_search
    from services.trip_coverage import TRIP_CITIES, covered_places

    q     = (request.args.get("q") or "").strip().lower()
    try:
        limit = max(1, min(int(request.args.get("limit", 10)), 30))
    except ValueError:
        return jsonify({"ok": False, "error": "Choose a valid location limit."}), 400

    try:
        db = get_db()
        try:
            catalog = locations_for_search(db)
        finally:
            db.close()
    except sqlite3.Error:
        catalog = LOCATIONS

    pool = covered_places(catalog)

    if not q:
        featured = {name: i for i, name in enumerate(("Carbon Market", "Capitol Site", "Colon Street", "SM City Cebu"))}
        pool.sort(key=lambda place: featured.get(place["name"], len(featured)))
        groups = [[place for place in pool if place["city"] == city] for city in TRIP_CITIES]
        # Show choices from each area even when the menu has a small limit.
        results = [group[i] for i in range(limit) for group in groups if i < len(group)][:limit]
    else:
        results = [
            loc for loc in pool
            if q in (loc.get("name") or "").lower()
            or q in (loc.get("barangay") or "").lower()
            or q in (loc.get("city") or "").lower()
        ][:limit]

    return jsonify({"ok": True, "results": results})


def _haversine_km(lat1, lng1, lat2, lng2):
    from math import radians, sin, cos, sqrt, atan2
    r = 6371.0
    dlat = radians(lat2 - lat1)
    dlng = radians(lng2 - lng1)
    a = sin(dlat / 2) ** 2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(dlng / 2) ** 2
    return 2 * r * atan2(sqrt(a), sqrt(1 - a))


def _nearest_location(lat, lng, places):
    best, best_d = None, 1e9
    for loc in places:
        d = _haversine_km(lat, lng, loc["lat"], loc["lng"])
        if d < best_d:
            best, best_d = loc, d
    return best, best_d


# ---------------------------------------------------------------------------
# REVERSE GEOCODE  —  GET /api/geocode/reverse?lat=&lng=
# Uses the local trip catalog without sending coordinates to a third party.
# ---------------------------------------------------------------------------
@app.route("/api/geocode/reverse", methods=["GET"])
def geocode_reverse():
    from math import isfinite

    try:
        lat = float(request.args.get("lat", ""))
        lng = float(request.args.get("lng", ""))
    except ValueError:
        return jsonify({"ok": False, "error": "Bad coordinates."}), 400
    if not (isfinite(lat) and isfinite(lng) and abs(lat) <= 90 and abs(lng) <= 180):
        return jsonify({"ok": False, "error": "Bad coordinates."}), 400

    from services.catalog import locations_for_search
    from services.trip_coverage import city_at, covered_places

    try:
        city = city_at(lat, lng)
        if not city:
            return jsonify({"ok": True, "covered": False, "place": None})
        db = get_db()
        try:
            candidates = [place for place in covered_places(locations_for_search(db)) if place["city"] == city]
            nearest, distance = _nearest_location(lat, lng, candidates)
        finally:
            db.close()
    except sqlite3.Error:
        return jsonify({"ok": False, "error": "Location data is unavailable. Try again shortly."}), 503
    if nearest is None or distance > 1.2:
        return jsonify({"ok": True, "covered": False, "place": None})
    name = nearest["name"] if distance < 0.02 else f"Near {nearest['name']}"
    return jsonify({
        "ok": True, "covered": True,
        "place": {**nearest, "name": name, "lat": lat, "lng": lng, "source": "catalog"},
    })


# ---------------------------------------------------------------------------
# ROUTE PLANNING  —  POST /api/routes/search
# Body: {
#   from, to,
#   max_transfers?, max_walk_m?, passenger?, preferred_modes?,
# }
# Returns ranked Route alternatives with full legs (walk + transit).
# Routing logic lives in routing/planner.py (swap-friendly).
# ---------------------------------------------------------------------------
_route_search_limits = OrderedDict()
_route_search_lock = Lock()


def _route_search_allowed(client):
    now = monotonic()
    with _route_search_lock:
        while _route_search_limits and next(iter(_route_search_limits.values()))[0] <= now - 60:
            _route_search_limits.popitem(last=False)
        if client not in _route_search_limits and len(_route_search_limits) >= 1024:
            return False
        start, count = _route_search_limits.get(client, (now, 0))
        if count >= 60:
            return False
        _route_search_limits[client] = (start, count + 1)
        return True


@app.route("/api/routes/search", methods=["POST"])
def routes_search():
    from math import isfinite
    from routing.planner import plan_routes

    if not _route_search_allowed(request.remote_addr):
        return jsonify({"ok": False, "error": "Too many searches. Try again in a minute."}), 429
    request.max_content_length = 16 * 1024
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return jsonify({"ok": False, "error": "Pick a start and destination."}), 400
    frm, to = body.get("from"), body.get("to")
    prefs = body.get("preferences", {})
    if not all(isinstance(value, dict) for value in (frm, to, prefs)):
        return jsonify({"ok": False, "error": "Pick valid places and preferences."}), 400

    try:
        flat, flng = float(frm["lat"]), float(frm["lng"])
        tlat, tlng = float(to["lat"]), float(to["lng"])
        max_transfers = int(body.get("max_transfers", prefs.get("max_transfers", 3)))
        max_walk_m = int(body.get("max_walk_m", prefs.get("max_walk_m", 1800)))
    except (KeyError, TypeError, ValueError, OverflowError):
        return jsonify({"ok": False, "error": "Pick valid places and preferences."}), 400

    if not (all(map(isfinite, (flat, flng, tlat, tlng))) and
            max(abs(flat), abs(tlat)) <= 90 and max(abs(flng), abs(tlng)) <= 180):
        return jsonify({"ok": False, "error": "Pick valid map points."}), 400
    if (flat, flng) == (tlat, tlng):
        return jsonify({"ok": False, "error": "Start and end cannot be the same place."}), 400
    if not (0 <= max_transfers <= 3 and 0 <= max_walk_m <= 2500):
        return jsonify({"ok": False, "error": "Pick up to three transfers and up to 2.5 km of walking."}), 400

    passenger = body.get("passenger", prefs.get("passenger", "regular"))
    if passenger not in ("regular", "student", "senior", "pwd"):
        return jsonify({"ok": False, "error": "Pick a supported passenger type."}), 400
    preferred_modes = body.get("preferred_modes", prefs.get("preferred_modes"))
    if preferred_modes is not None and (not isinstance(preferred_modes, list)
            or len(preferred_modes) > 3
            or any(mode not in ("jeepney", "modern_jeepney", "bus") for mode in preferred_modes)):
        return jsonify({"ok": False, "error": "Pick a supported vehicle type."}), 400

    from services.catalog import lines_for_planner, locations_for_search
    from services.trip_coverage import COVERAGE_ERROR, city_at, covered_places
    try:
        db = get_db()
        try:
            lines_for_plan = lines_for_planner(db, verified_fares_only=True)
            locs = covered_places(locations_for_search(db))
        finally:
            db.close()
    except sqlite3.Error:
        return jsonify({"ok": False, "error": "Route data is unavailable. Try again shortly."}), 503

    for lat, lng in ((flat, flng), (tlat, tlng)):
        city = city_at(lat, lng)
        if not city or not any(loc["city"] == city and _haversine_km(lat, lng, loc["lat"], loc["lng"]) <= 1.2 for loc in locs):
            return jsonify({"ok": False, "error": COVERAGE_ERROR}), 400

    origin = {"name": str(frm.get("name") or "Start")[:160], "lat": flat, "lng": flng}
    destination = {"name": str(to.get("name") or "Destination")[:160], "lat": tlat, "lng": tlng}

    def plan(lines, modes):
        return plan_routes(origin, destination, locs, lines, max_transfers=max_transfers,
                           max_walk_m=max_walk_m, passenger=passenger, preferred_modes=modes)

    result = plan(lines_for_plan, preferred_modes)
    mode_routes = {}
    if body.get("compare_modes") is True:
        # Build mode tabs from the full connected network (every published line,
        # both directions). Prefer trips that use that vehicle family; if none
        # match, keep the full result so every Plan Trip place still shows a path.
        all_routes = list(result.get("routes") or [])

        def transit_modes(route):
            return {
                leg.get("mode")
                for leg in route.get("legs") or []
                if leg.get("type") == "transit" and leg.get("mode")
            }

        def route_label_blob(route):
            parts = []
            for leg in route.get("legs") or []:
                if leg.get("type") != "transit":
                    continue
                parts.extend([
                    str(leg.get("line_code") or ""),
                    str(leg.get("line_name") or ""),
                    str(leg.get("operator_name") or ""),
                ])
            return " ".join(parts).casefold()

        def pick_mode_routes(*modes, allow_fallback=True):
            wanted = set(modes)
            matched = [
                route for route in all_routes
                if transit_modes(route) & wanted
            ]
            if matched or not allow_fallback:
                return matched
            return list(all_routes)

        mode_routes = {
            "jeepney": pick_mode_routes("jeepney"),
            "modern_jeepney": pick_mode_routes("modern_jeepney", "bus"),
            "mybus": [
                route for route in all_routes
                if "mybus" in route_label_blob(route) or "my bus" in route_label_blob(route)
            ],
        }

    # Back-compat: also expose `options` summary cards for older clients
    options = []
    for route in result.get("routes", []):
        s = route["summary"]
        options.append({
            "id": route["id"],
            "title": s["mode_chain_text"],
            "mode": next((m["mode"] for m in s["mode_chain"] if m["mode"] != "walk"), "jeepney"),
            "line_code": next((m["label"] for m in s["mode_chain"] if m["mode"] != "walk"), "LOCAL"),
            "transfers": s["transfers"],
            "duration_min": s["duration_min"],
            "fare_php": s["fare_php"],
            "walk_meters": s["walk_meters"],
            "departure_label": s["departure_label"],
            "arrival_label": s["arrival_label"],
            "is_recommended": route.get("is_recommended", False),
            "tags": route.get("tags", []),
            "from": route["from"],
            "to": route["to"],
        })

    return jsonify({
        "ok": True,
        "disclaimer": "Times and fares are estimates — not live arrivals.",
        "routes": result.get("routes", []),
        **({"mode_routes": mode_routes} if mode_routes else {}),
        "options": options,
        "count": result.get("count", 0),
        "suggestions": result.get("suggestions", []),
        "assumptions": result.get("assumptions", {}),
        "cached": result.get("cached", False),
    })


# ---------------------------------------------------------------------------
# ROUTE INFORMATION + UPDATES  (public read / staff write)
# ---------------------------------------------------------------------------
def _init_route_info_db():
    from services import route_info as ri
    conn = get_db()
    ri.ensure_schema(conn, ROUTE_INFO_SCHEMA)
    ri.clear_demo_content(conn)
    if not conn.execute("SELECT 1 FROM ri_catalog_migrations WHERE name='five_lgu_trip'").fetchone():
        ri.seed_from_catalog(conn, TRANSIT_LINES, LOCATIONS, add_missing=True)
        corrections = {
            "Bulacao": (10.262, 123.864),
            "Cebu South Bus Terminal": (10.2851, 123.882),
            "SM City Seaside": (10.276, 123.886),
            "Tabunok": (10.242, 123.847),
        }
        for place in LOCATIONS:
            if place["name"] in corrections:
                conn.execute(
                    "UPDATE OR IGNORE ri_stops SET lat=?, lng=?, city=?, barangay=? WHERE name=? AND lat=? AND lng=?",
                    (place["lat"], place["lng"], place["city"], place["barangay"],
                     place["name"], *corrections[place["name"]]),
                )
        conn.execute("INSERT OR IGNORE INTO ri_catalog_migrations(name) VALUES ('five_lgu_trip')")
        conn.commit()
    if not conn.execute("SELECT 1 FROM ri_catalog_migrations WHERE name='naga_mandaue'").fetchone():
        ri.seed_from_catalog(conn, TRANSIT_LINES, LOCATIONS, add_missing=True)
        conn.execute("""UPDATE ri_routes SET status='archived' WHERE created_by_role='system'
            AND EXISTS (SELECT 1 FROM ri_route_stops link JOIN ri_stops s ON s.id=link.stop_id
                WHERE link.route_id=ri_routes.id AND s.city='Lapu-Lapu City')""")
        conn.execute("INSERT INTO ri_catalog_migrations(name) VALUES ('naga_mandaue')")
        conn.commit()
    if not conn.execute("SELECT 1 FROM ri_catalog_migrations WHERE name='corridor_stop_coordinates'").fetchone():
        places = {place["name"]: place for place in LOCATIONS}
        for name, old_lat, old_lng in (
            ("Cebu South Bus Terminal", 10.2851, 123.882),
            ("Tabunok", 10.242, 123.847),
            ("SM City Seaside", 10.276, 123.886),
        ):
            place = places[name]
            canonical = conn.execute("SELECT id FROM ri_stops WHERE name=? AND lat=? AND lng=?",
                                     (name, place["lat"], place["lng"])).fetchone()
            legacy = conn.execute("SELECT id FROM ri_stops WHERE name=? AND lat=? AND lng=?",
                                  (name, old_lat, old_lng)).fetchone()
            if canonical and legacy:
                conn.execute("UPDATE ri_route_stops SET stop_id=? WHERE stop_id=?", (canonical["id"], legacy["id"]))
                conn.execute("UPDATE ri_stops SET city=NULL WHERE id=?", (legacy["id"],))
        conn.execute("INSERT INTO ri_catalog_migrations(name) VALUES ('corridor_stop_coordinates')")
        conn.commit()
    ensure_core_schema(conn)
    if not conn.execute("SELECT 1 FROM ri_catalog_migrations WHERE name='southern_route_candidates'").fetchone():
        stamp = datetime.now(timezone.utc).isoformat()
        candidates = (
            ("43", "Minglanilla – Cebu City", "Minglanilla Municipal Hall", None),
            ("44", "Naga – Pardo or Colon", "City of Naga Proper", None),
            ("44A", "Naga – Basak", "City of Naga Proper", "Basak Pardo"),
            ("45", "San Fernando – Basak or Colon", "San Fernando Town Hall", None),
        )
        for code, name, origin, destination in candidates:
            inserted = conn.execute("""INSERT OR IGNORE INTO ri_routes
                (code,name,mode,terminal_start,terminal_end,status,verified,confidence,description,created_at,updated_at)
                VALUES(?,?,'jeepney',?,?,'draft',0,'conflicting',?,?,?)""",
                (code, name, origin, destination,
                 "Candidate from the project brief. Confirm terminals, route code, and stops in the field.", stamp, stamp))
            if inserted.rowcount:
                conn.executemany("""INSERT INTO ri_route_stops(route_id,stop_id,stop_order)
                    SELECT ?,id,? FROM ri_stops WHERE name=? ORDER BY id LIMIT 1""",
                    [(inserted.lastrowid, order, stop) for order, stop in enumerate((origin, destination), 1) if stop])
        conn.execute("INSERT INTO ri_catalog_migrations(name) VALUES ('southern_route_candidates')")
        conn.commit()
    # Link Minglanilla/Basak into the south corridor so Plan Trip can transfer at Tabunok / South Bus.
    if not conn.execute("SELECT 1 FROM ri_catalog_migrations WHERE name='connect_43d_corridor'").fetchone():
        route = conn.execute("SELECT id FROM ri_routes WHERE code='43D'").fetchone()
        corridor = (
            "Minglanilla Municipal Hall",
            "Tabunok",
            "Bulacao",
            "Basak Pardo",
            "Cebu South Bus Terminal",
        )
        if route:
            conn.execute("DELETE FROM ri_route_stops WHERE route_id=?", (route["id"],))
            for order, stop_name in enumerate(corridor, 1):
                stop = conn.execute(
                    "SELECT id FROM ri_stops WHERE name=? ORDER BY id LIMIT 1",
                    (stop_name,),
                ).fetchone()
                if stop:
                    conn.execute(
                        "INSERT INTO ri_route_stops(route_id, stop_id, stop_order) VALUES (?,?,?)",
                        (route["id"], stop["id"], order),
                    )
            conn.execute(
                """UPDATE ri_routes
                   SET terminal_start=?, terminal_end=?, updated_at=?
                   WHERE id=?""",
                (
                    corridor[0],
                    corridor[-1],
                    datetime.now(timezone.utc).isoformat(),
                    route["id"],
                ),
            )
        conn.execute("INSERT INTO ri_catalog_migrations(name) VALUES ('connect_43d_corridor')")
        conn.commit()
    # Put San Fernando on the published south bus so Plan Trip can search and route it.
    if not conn.execute("SELECT 1 FROM ri_catalog_migrations WHERE name='connect_san_fernando_bus03'").fetchone():
        route = conn.execute("SELECT id FROM ri_routes WHERE code='BUS-03'").fetchone()
        corridor = (
            "San Fernando Town Hall",
            "City of Naga Proper",
            "Inayagan",
            "Tinaan",
            "Colon Naga",
            "Tabunok",
            "Bulacao",
            "Cebu South Bus Terminal",
        )
        if route:
            conn.execute("DELETE FROM ri_route_stops WHERE route_id=?", (route["id"],))
            for order, stop_name in enumerate(corridor, 1):
                stop = conn.execute(
                    "SELECT id FROM ri_stops WHERE name=? ORDER BY id LIMIT 1",
                    (stop_name,),
                ).fetchone()
                if stop:
                    conn.execute(
                        "INSERT INTO ri_route_stops(route_id, stop_id, stop_order) VALUES (?,?,?)",
                        (route["id"], stop["id"], order),
                    )
            conn.execute(
                """UPDATE ri_routes
                   SET terminal_start=?, terminal_end=?, name=?, updated_at=?
                   WHERE id=?""",
                (
                    corridor[0],
                    corridor[-1],
                    "San Fernando / Naga – South Bus Terminal",
                    datetime.now(timezone.utc).isoformat(),
                    route["id"],
                ),
            )
        conn.execute("INSERT INTO ri_catalog_migrations(name) VALUES ('connect_san_fernando_bus03')")
        conn.commit()
    # Jeepney 43D continues to Carbon / Colon so Basak ↔ downtown works both ways.
    if not conn.execute("SELECT 1 FROM ri_catalog_migrations WHERE name='connect_43d_carbon_colon'").fetchone():
        route = conn.execute("SELECT id FROM ri_routes WHERE code='43D'").fetchone()
        corridor = (
            "Minglanilla Municipal Hall",
            "Tabunok",
            "Bulacao",
            "Basak Pardo",
            "Cebu South Bus Terminal",
            "Carbon Market",
            "Colon Street",
        )
        if route:
            conn.execute("DELETE FROM ri_route_stops WHERE route_id=?", (route["id"],))
            for order, stop_name in enumerate(corridor, 1):
                stop = conn.execute(
                    "SELECT id FROM ri_stops WHERE name=? ORDER BY id LIMIT 1",
                    (stop_name,),
                ).fetchone()
                if stop:
                    conn.execute(
                        "INSERT INTO ri_route_stops(route_id, stop_id, stop_order) VALUES (?,?,?)",
                        (route["id"], stop["id"], order),
                    )
            conn.execute(
                """UPDATE ri_routes
                   SET terminal_start=?, terminal_end=?, name=?, updated_at=?
                   WHERE id=?""",
                (
                    corridor[0],
                    corridor[-1],
                    "Minglanilla – Basak – Colon",
                    datetime.now(timezone.utc).isoformat(),
                    route["id"],
                ),
            )
        conn.execute("INSERT INTO ri_catalog_migrations(name) VALUES ('connect_43d_carbon_colon')")
        conn.commit()
    # Every published Plan Trip line runs both ways in the planner.
    if not conn.execute("SELECT 1 FROM ri_catalog_migrations WHERE name='publish_all_routes_bidirectional'").fetchone():
        conn.execute(
            """UPDATE ri_routes
               SET direction='bidirectional', updated_at=?
               WHERE status='published'
                 AND COALESCE(direction, '') != 'loop'""",
            (datetime.now(timezone.utc).isoformat(),),
        )
        conn.execute("INSERT INTO ri_catalog_migrations(name) VALUES ('publish_all_routes_bidirectional')")
        conn.commit()
    from services.gap_fill import apply_canonical_coords, apply_gap_fill
    apply_gap_fill(conn)
    apply_canonical_coords(conn)
    conn.close()


try:
    _init_route_info_db()
except Exception as _e:
    print("Route info schema init skipped:", _e)


@app.route("/api/fares/estimate", methods=["POST"])
def api_fares_estimate():
    """Live fare estimate using Route Planning + Fare Estimation (no sample matrix)."""
    from routing.planner import plan_routes
    from services.catalog import lines_for_planner, locations_for_search
    from routing.estimation import estimate_leg_fare, estimation_meta, pick_fare_rule, summarize_journey_fare
    from services.trip_coverage import COVERAGE_ERROR, city_at, covered_places

    body = request.get_json(silent=True) or {}
    frm = body.get("from") or {}
    to = body.get("to") or {}
    passenger = (body.get("passenger") or "regular").lower()
    preferred_modes = body.get("preferred_modes")
    allowed_modes = {"jeepney", "modern_jeepney", "bus"}
    if preferred_modes is not None and (
        not isinstance(preferred_modes, list)
        or not preferred_modes
        or any(not isinstance(mode, str) or mode not in allowed_modes for mode in preferred_modes)
    ):
        return jsonify({"ok": False, "error": "Choose a valid vehicle mode."}), 400
    try:
        flat, flng = float(frm["lat"]), float(frm["lng"])
        tlat, tlng = float(to["lat"]), float(to["lng"])
    except (KeyError, TypeError, ValueError):
        return jsonify({"ok": False, "error": "Pick valid From and To places."}), 400
    if not city_at(flat, flng) or not city_at(tlat, tlng):
        return jsonify({"ok": False, "error": COVERAGE_ERROR}), 400

    db = get_db()
    try:
        lines = lines_for_planner(db)
        rules = [dict(row) for row in db.execute("""SELECT f.*,r.code AS line_code,
            f.verified_at AS last_updated FROM ri_fare_rules f LEFT JOIN ri_routes r ON r.id=f.route_id
            WHERE f.rule_status='active'""")]
        locs = covered_places(locations_for_search(db))
    finally:
        db.close()

    result = plan_routes(
        {"name": frm.get("name"), "lat": flat, "lng": flng},
        {"name": to.get("name"), "lat": tlat, "lng": tlng},
        locs,
        lines,
        max_transfers=int(body.get("max_transfers", 3)),
        max_walk_m=int(body.get("max_walk_m", 1800)),
        passenger=passenger,
        preferred_modes=preferred_modes,
    )
    routes = result.get("routes") or []
    if not routes:
        return jsonify({
            "ok": True,
            "found": False,
            "suggestions": result.get("suggestions") or [],
            "meta": estimation_meta(),
        })

    best = routes[0]
    summaries = {}
    fare_by_leg = []
    for passenger_type in ("regular", "student", "senior", "pwd"):
        leg_fares = []
        for leg in best.get("legs", []):
            mode = leg.get("mode") or "walk"
            line_code = leg.get("line_code")
            rule = pick_fare_rule(mode, line_code, rules=rules)
            if rule and passenger_type != "regular":
                from routing.estimation import _compute_raw_fare, apply_discount
                amount = _compute_raw_fare(rule, float(leg.get("distance_m") or 0) / 1000, None, None)
                amount += rule["ac_surcharge"] if mode == "modern_jeepney" else 0
                discounted = apply_discount(amount, passenger_type)[0]
                leg_fares.append({"mode": mode, "amount": discounted, "available": True,
                                  "last_updated": rule["last_updated"], "confidence": "medium"})
                continue
            fare = estimate_leg_fare(
                mode=mode,
                distance_km=float(leg.get("distance_m") or 0) / 1000,
                line_code=line_code,
                board_stop=(leg.get("boarding") or {}).get("name"),
                alight_stop=(leg.get("dropoff") or {}).get("name"),
                passenger=passenger_type,
                air_conditioned=(mode == "modern_jeepney"),
                rules=[rule] if rule else None,
            )
            leg_fares.append({**fare, "mode": mode})
        summaries[passenger_type] = summarize_journey_fare(leg_fares)
        if passenger_type == "regular":
            fare_by_leg = leg_fares

    route_legs = best.get("legs", [])
    return jsonify({
        "ok": True,
        "found": True,
        "route": {
            "id": best["id"],
            "mode_chain": best["summary"]["mode_chain_text"],
            "fare_label": summaries["regular"]["label"],
            "fare_php": summaries["regular"]["total_php"],
            "fare_summary": summaries["regular"],
            "time_label": best["summary"].get("time_label"),
            "duration_min": best["summary"]["duration_min"],
            "time_breakdown": best["summary"].get("time_breakdown"),
            "transfers": best["summary"]["transfers"],
            "distance_meters": sum(leg.get("distance_m", 0) for leg in route_legs),
            "discounted_fares": {key: summaries[key] for key in ("student", "senior", "pwd")},
            "legs": [
                {
                    "type": leg.get("type"),
                    "mode": leg.get("mode"),
                    "line_code": leg.get("line_code"),
                    "line_name": leg.get("line_name"),
                    "from_name": (leg.get("from") or leg.get("boarding") or {}).get("name"),
                    "to_name": (leg.get("to") or leg.get("dropoff") or {}).get("name"),
                    "distance_m": leg.get("distance_m", 0),
                    "fare": fare,
                    "duration_min": leg.get("duration_min"),
                }
                for leg, fare in zip(route_legs, fare_by_leg)
            ],
            "is_recommended": best.get("is_recommended"),
        },
        "alternatives": [
            {
                "id": r["id"],
                "mode_chain": r["summary"]["mode_chain_text"],
                "fare_label": r["summary"]["fare_label"],
                "duration_min": r["summary"]["duration_min"],
            }
            for r in routes[:5]
        ],
        "meta": estimation_meta(),
        "disclaimer": "Estimates only — actual fares may differ.",
    })


@app.route("/api/route-info", methods=["GET"])
def api_route_info_list():
    from services import route_info as ri
    q = request.args.get("q")
    stop = request.args.get("stop")
    conn = get_db()
    routes = ri.list_published_routes(conn, q=q, stop=stop)
    advisories = ri.list_active_advisories(conn)
    conn.close()
    resp = jsonify({"ok": True, "routes": routes, "advisories": advisories, "count": len(routes)})
    resp.headers["Cache-Control"] = "public, max-age=60"
    return resp


@app.route("/api/route-info/<code>", methods=["GET"])
def api_route_info_detail(code):
    from services import route_info as ri
    conn = get_db()
    item = ri.get_route(conn, code)
    conn.close()
    if not item:
        return jsonify({"ok": False, "error": "Route not found."}), 404
    resp = jsonify({"ok": True, "route": item})
    resp.headers["Cache-Control"] = "public, max-age=60"
    return resp


@app.route("/api/advisories", methods=["GET"])
def api_advisories():
    from services import route_info as ri
    history = request.args.get("history") == "1"
    route_code = request.args.get("route")
    severity = request.args.get("severity")
    conn = get_db()
    items = ri.list_active_advisories(conn, route_code=route_code, history=history)
    conn.close()
    if severity:
        items = [a for a in items if a["severity"] == severity]
    resp = jsonify({
        "ok": True,
        "advisories": items,
        "count": len(items),
        "meta": ri.updates_meta(),
    })
    resp.headers["Cache-Control"] = "public, max-age=30"
    return resp


@app.route("/api/reroutes", methods=["GET"])
def api_reroutes():
    from services import route_info as ri
    conn = get_db()
    items = ri.list_active_reroutes(conn)
    conn.close()
    resp = jsonify({
        "ok": True,
        "reroutes": items,
        "count": len(items),
        "meta": ri.updates_meta(),
    })
    resp.headers["Cache-Control"] = "public, max-age=30"
    return resp


@app.route("/api/updates", methods=["GET"])
def api_updates_bundle():
    """
    Public Updates feed split into:
      - verified route_changes
      - general traffic_advisories
    Includes data source labels + refresh frequency meta.
    Notification settings can hide whole buckets system-wide.
    """
    from services import route_info as ri
    from services.system_settings import is_truthy, load_settings
    history = request.args.get("history") == "1"
    severity = request.args.get("severity") or None
    conn = get_db()
    ensure_core_schema(conn)
    settings = load_settings(conn)
    bundle = ri.list_updates_bundle(conn, history=history, severity=severity)
    if not is_truthy(settings.get("notify_route_changes")):
        bundle["route_changes"] = []
    if not is_truthy(settings.get("notify_traffic_alerts")):
        bundle["traffic_advisories"] = [
            item for item in bundle.get("traffic_advisories", [])
            if item.get("bucket") != "traffic_advisory"
        ]
    if not is_truthy(settings.get("notify_live_route_updates")):
        bundle["traffic_advisories"] = [
            item for item in bundle.get("traffic_advisories", [])
            if item.get("bucket") != "service_advisory"
        ]
    meta = bundle.get("meta") or {}
    counts = meta.get("counts") or {}
    counts["route_changes"] = len(bundle.get("route_changes") or [])
    counts["traffic_advisories"] = len(bundle.get("traffic_advisories") or [])
    meta["counts"] = counts
    meta["notifications"] = {
        "live_route_updates": is_truthy(settings.get("notify_live_route_updates")),
        "traffic_alerts": is_truthy(settings.get("notify_traffic_alerts")),
        "route_changes": is_truthy(settings.get("notify_route_changes")),
    }
    bundle["meta"] = meta
    conn.close()
    resp = jsonify({"ok": True, **bundle})
    resp.headers["Cache-Control"] = f"public, max-age={ri.UPDATES_REFRESH_SECONDS}"
    return resp


@app.route("/api/staff/advisories", methods=["POST"])
@app.route("/api/admin/advisories", methods=["POST"])
def api_staff_create_advisory():
    from services import route_info as ri
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    # System admins may post Live updates from Admin Dashboard without route grant.
    if not ri.can_manage_live_updates(user):
        return jsonify({"ok": False, "error": "Admin or route staff access is needed."}), 403
    body = request.get_json(silent=True) or {}
    # Route desk submits service advisories for System Admin review (draft until approved).
    # Legacy /api/admin/advisories POST is no longer used to compose Live updates.
    if request.path.startswith("/api/admin/"):
        return jsonify({
            "ok": False,
            "error": "System Admin Live updates only Approve or Decline. Create updates on the Route Information desk.",
        }), 403
    if not ri.is_staff(user):
        return jsonify({
            "ok": False,
            "error": "Route desk updates need route admin access.",
        }), 403
    body.setdefault("scope", "route_ops")
    body.setdefault("source_label", "admin" if user.get("role") == "system_admin" else "operator")
    body["status"] = "draft"
    from services.trip_coverage import TRIP_CITIES
    lgu = body.get("lgu") or None
    if lgu is not None and lgu not in TRIP_CITIES:
        return jsonify({"ok": False, "error": COVERAGE_ERROR}), 400
    conn = get_db()
    ensure_core_schema(conn)
    from services.route_info import ensure_schema
    ensure_schema(conn, ROUTE_INFO_SCHEMA)
    try:
        report_id = originating_report(conn, body.get("originating_report_id"))
    except ValueError as exc:
        conn.close()
        return jsonify({"ok": False, "error": str(exc)}), 400
    item, err = ri.create_advisory(conn, body, user)
    if item:
        conn.execute("UPDATE ri_advisories SET originating_report_id=?,lgu=? WHERE id=?", (report_id, lgu, item["id"]))
        audit(conn, user, "route_content_edit", "advisory", item["id"], None, {
            "title": body.get("title"),
            "advisory_type": body.get("advisory_type"),
            "severity": body.get("severity"),
            "status": item.get("status"),
            "scope": item.get("scope"),
        })
        conn.commit()
    conn.close()
    if err:
        return jsonify({"ok": False, "error": err}), 400
    return jsonify({"ok": True, "advisory": item})


@app.route("/api/staff/reroutes", methods=["POST"])
def api_staff_create_reroute():
    """Create a verified route change (path/stop detour). Saved as draft for System Admin review."""
    from services import route_info as ri
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    if not ri.is_staff(user):
        return jsonify({"ok": False, "error": "Route admin access is needed."}), 403
    body = request.get_json(silent=True) or {}
    body["status"] = "draft"
    conn = get_db()
    try:
        report_id = originating_report(conn, body.get("originating_report_id"))
    except ValueError as exc:
        conn.close()
        return jsonify({"ok": False, "error": str(exc)}), 400
    item, err = ri.create_reroute(conn, body, user)
    if item:
        conn.execute("UPDATE ri_reroutes SET originating_report_id=? WHERE id=?", (report_id, item["id"]))
        audit(conn, user, "route_content_edit", "reroute", item["id"], None, body)
        conn.commit()
    conn.close()
    if err:
        return jsonify({"ok": False, "error": err}), 400
    return jsonify({"ok": True, "reroute": item})


@app.route("/api/staff/review", methods=["POST"])
@app.route("/api/admin/live-updates/review", methods=["POST"])
def api_staff_review():
    from services import route_info as ri
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    body = request.get_json(silent=True) or {}
    entity_type = body.get("entity_type")
    # System Admin reviews live advisories/reroutes; route publish stays with route staff.
    if request.path.startswith("/api/admin/"):
        if user.get("role") != "system_admin":
            return jsonify({"ok": False, "error": "System admin access is needed."}), 403
        if entity_type not in {"advisory", "reroute"}:
            return jsonify({"ok": False, "error": "Choose an advisory or reroute to review."}), 400
    elif not ri.is_staff(user):
        return jsonify({"ok": False, "error": "Route admin access is needed."}), 403
    conn = get_db()
    ok, msg = ri.review_entity(
        conn,
        entity_type,
        int(body.get("entity_id", 0)),
        bool(body.get("approve")),
        user,
        body.get("note") or "",
        expected_updated_at=body.get("expected_updated_at"),
    )
    if ok:
        audit(conn, user, "route_review", entity_type or "route_content", body.get("entity_id"), None,
              {"approved": bool(body.get("approve")), "note": (body.get("note") or "")[:1000]})
        conn.commit()
    conn.close()
    if not ok:
        return jsonify({"ok": False, "error": msg}), 400
    return jsonify({"ok": True, "result": msg})


@app.route("/api/staff/queue", methods=["GET"])
def api_staff_queue():
    from services import route_info as ri
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    if not ri.is_staff(user):
        return jsonify({"ok": False, "error": "Route admin access is needed."}), 403
    conn = get_db()
    data = ri.staff_queue(conn)
    conn.close()
    return jsonify({"ok": True, **data, "is_admin": ri.is_admin(user)})


def _route_writer():
    """Route admins, or system admins with explicit route access, may edit transit data."""
    from services.route_info import is_staff
    user = current_user()
    if not user:
        return None, (jsonify({"ok": False, "error": "Please log in."}), 401)
    if not is_staff(user):
        return None, (jsonify({"ok": False, "error": "Route admin access is needed."}), 403)
    return user, None


def originating_report(conn, value):
    if value is None or value == "":
        return None
    if not isinstance(value, int) or isinstance(value, bool) or not conn.execute(
        "SELECT 1 FROM ur_reports WHERE id=?", (value,),
    ).fetchone():
        raise ValueError("Choose an existing report.")
    return value


@app.route("/api/staff/overview", methods=["GET"])
def api_staff_overview():
    """Route Information Admin home counts and recent service updates."""
    from services.route_info import is_staff
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    if not is_staff(user):
        return jsonify({"ok": False, "error": "Route admin access is needed."}), 403
    conn = get_db()
    ensure_core_schema(conn)
    from services.route_info import ensure_schema
    ensure_schema(conn, ROUTE_INFO_SCHEMA)
    try:
        counts = dict(conn.execute("""SELECT
          (SELECT COUNT(*) FROM ri_routes) AS total_routes,
          (SELECT COUNT(*) FROM ri_stops) AS total_stops,
          (SELECT COUNT(*) FROM ri_routes WHERE status='published') AS active_routes,
          (SELECT COUNT(*) FROM ri_routes WHERE status IN ('draft','archived')) AS inactive_routes,
          (SELECT COUNT(*) FROM ur_reports WHERE status IN ('pending','under_review','needs_more_info')) AS pending_reports
        """).fetchone())
        updates = conn.execute("""
            SELECT * FROM (
              SELECT id, title, status, created_at, 'advisory' AS kind FROM ri_advisories
              WHERE status='published'
              UNION ALL
              SELECT id, title, status, created_at, 'reroute' AS kind FROM ri_reroutes
              WHERE status='published'
            )
            ORDER BY created_at DESC LIMIT 8
        """).fetchall()
        return jsonify({
            "ok": True,
            "counts": counts,
            "recent_updates": [dict(row) for row in updates],
        })
    finally:
        conn.close()


@app.route("/api/staff/routes", methods=["GET", "POST"])
@app.route("/api/admin/routes", methods=["GET", "POST"])
def api_staff_routes():
    user, denied = _route_writer()
    if denied:
        return denied
    conn = get_db()
    if request.method == "GET":
        from services.trip_coverage import route_record_lgus
        rows = conn.execute("""SELECT r.*,
            (SELECT group_concat(stop_id, ',') FROM (SELECT stop_id FROM ri_route_stops WHERE route_id=r.id ORDER BY stop_order)) AS stop_ids
            FROM ri_routes r ORDER BY r.code""").fetchall()
        areas = route_record_lgus(conn)
        items = [{**dict(row), "lgus": areas.get(row["id"], [])} for row in rows]
        conn.close()
        return jsonify({"ok": True, "routes": items})
    body = request.get_json(silent=True) or {}
    code, name = str(body.get("code") or "").strip().upper()[:24], str(body.get("name") or "").strip()[:120]
    mode = body.get("mode")
    if not code or not name or mode not in {"jeepney", "modern_jeepney", "bus"}:
        conn.close()
        return jsonify({"ok": False, "error": "Add a route code, name, and valid travel type."}), 400
    # New routes start draft (or archived). Published needs a later review pass.
    requested_status = str(body.get("status") or "draft").strip()
    if requested_status not in {"draft", "published", "archived"}:
        conn.close()
        return jsonify({"ok": False, "error": "Choose draft, published, or archived."}), 400
    insert_status = "draft" if requested_status == "published" else requested_status
    now = __import__("services.route_info", fromlist=["utc_now"]).utc_now()
    try:
        cur = conn.execute("""INSERT INTO ri_routes(code,name,mode,operator_name,terminal_start,terminal_end,hours_from,hours_to,frequency_min,fare_reference,status,verified,updated_at,created_at,created_by_role,created_by_name,description,source_url,source_label)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?,?,?)""", (
            code, name, mode,
            str(body.get("operator_name") or "")[:120],
            str(body.get("terminal_start") or "")[:160],
            str(body.get("terminal_end") or "")[:160],
            str(body.get("hours_from") or "")[:20],
            str(body.get("hours_to") or "")[:20],
            body.get("frequency_min"),
            str(body.get("fare_reference") or "")[:500],
            insert_status,
            now, now, user["role"], user["fullname"],
            str(body.get("description") or "")[:2000],
            str(body.get("source_url") or "")[:500] or None,
            str(body.get("source_label") or "admin")[:80],
        ))
    except sqlite3.IntegrityError:
        # Draft and archived codes still count — point staff at the existing row.
        existing = conn.execute(
            "SELECT id, code, name, status FROM ri_routes WHERE upper(code)=?",
            (code,),
        ).fetchone()
        conn.close()
        if existing:
            status_word = {"published": "Active", "draft": "Inactive", "archived": "Archived"}.get(
                existing["status"], existing["status"]
            )
            return jsonify({
                "ok": False,
                "error": (
                    f"Route code {existing['code']} is already used by "
                    f"“{existing['name']}” ({status_word}). "
                    "Open that route and Edit it, or pick a different code."
                ),
                "existing_id": existing["id"],
                "existing_status": existing["status"],
            }), 409
        return jsonify({"ok": False, "error": "That route code is already in use."}), 409
    route_id = cur.lastrowid
    from services.route_terminals import ensure_route_terminal_stops
    # Optional stop order from the form; otherwise build from Origin / Destination.
    body_stops = body.get("stop_ids")
    linked_stops = []
    place_warning = None
    if isinstance(body_stops, list) and body_stops:
        try:
            stop_ids = [int(value) for value in body_stops]
        except (TypeError, ValueError):
            conn.close()
            return jsonify({"ok": False, "error": "Stop ids must be numbers."}), 400
        if len(stop_ids) < 2:
            conn.close()
            return jsonify({
                "ok": False,
                "error": (
                    "Stop order needs at least two stop ids (start and end), "
                    "like 12, 15. Or leave Stop order empty and fill Origin / Destination "
                    "with place names instead."
                ),
            }), 400
        stops = conn.execute(
            "SELECT id,name,lat,lng FROM ri_stops WHERE id IN (%s)" % ",".join("?" for _ in stop_ids),
            stop_ids,
        ).fetchall()
        if {r["id"] for r in stops} != set(stop_ids):
            conn.close()
            return jsonify({"ok": False, "error": "One or more stop ids were not found. Check the Stops tab."}), 400
        if not route_lgus(stops):
            bad = [
                f"#{row['id']} {row['name']}"
                for row in stops
                if city_at(row["lat"], row["lng"]) is None
            ]
            conn.close()
            return jsonify({
                "ok": False,
                "error": (
                    ("These stops are outside Biyahero’s Naga to Mandaue area: " + ", ".join(bad) + ". ")
                    if bad else
                    "Choose at least two stops inside Biyahero’s Naga to Mandaue area. "
                ) + "Tip: leave Stop order empty to use Origin / Destination names.",
            }), 400
        conn.execute("DELETE FROM ri_route_stops WHERE route_id=?", (route_id,))
        conn.executemany(
            "INSERT INTO ri_route_stops(route_id,stop_id,stop_order) VALUES(?,?,?)",
            [(route_id, stop_id, order) for order, stop_id in enumerate(stop_ids, 1)],
        )
        linked_stops = stop_ids
    else:
        linked_stops = ensure_route_terminal_stops(conn, route_id, force=True)
        if len(linked_stops) < 2:
            place_warning = (
                "Route saved, but Origin/Destination need map pins. "
                "Create those stops under Stops (with a pin inside Naga to Mandaue), "
                "then Edit this route and paste their ids in Stop order — "
                "or use known place names like Naga, Basak Pardo, Tabunok."
            )
    audit(conn, user, "route_content_edit", "route", route_id, None, {
        "code": code, "name": name, "status": insert_status, "stop_ids": linked_stops,
    })
    conn.commit()
    conn.close()
    return jsonify({
        "ok": True,
        "id": route_id,
        "status": insert_status,
        "requested_status": requested_status,
        "stop_ids": linked_stops,
        "warning": place_warning,
    }), 201


@app.route("/api/staff/routes/<int:route_id>", methods=["PUT", "DELETE"])
@app.route("/api/admin/routes/<int:route_id>", methods=["PUT", "DELETE"])
def api_staff_route_detail(route_id):
    user, denied = _route_writer()
    if denied:
        return denied
    conn = get_db()
    row = conn.execute("SELECT * FROM ri_routes WHERE id=?", (route_id,)).fetchone()
    if not row:
        conn.close()
        return jsonify({"ok": False, "error": "Route not found."}), 404
    before = dict(row)
    if request.method == "DELETE":
        conn.execute("UPDATE ri_routes SET status='archived',updated_at=datetime('now') WHERE id=?", (route_id,))
        after = {**before, "status": "archived"}
    else:
        body = request.get_json(silent=True) or {}
        if body.get("if_updated_at", row["updated_at"]) != row["updated_at"]:
            conn.close()
            return jsonify({"ok": False, "error": "This route changed. Refresh before saving."}), 409
        fields = (
            "name", "mode", "operator_name", "terminal_start", "terminal_end",
            "hours_from", "hours_to", "frequency_min", "fare_reference", "description",
            "source_url", "source_label", "effective_date", "direction", "status",
        )
        values = {field: body.get(field, row[field]) for field in fields}
        values["name"] = str(values["name"] or "").strip()[:120]
        values["description"] = str(values["description"] or "")[:2000]
        values["source_label"] = str(values.get("source_label") or row["source_label"] or "admin")[:80]
        if not values["name"] or values["mode"] not in {"jeepney", "modern_jeepney", "bus"}:
            conn.close()
            return jsonify({"ok": False, "error": "Add a route name and valid travel type."}), 400
        if values["status"] not in {"draft", "published", "archived"}:
            conn.close()
            return jsonify({"ok": False, "error": "Choose draft, published, or archived."}), 400
        try:
            if values["source_url"] and urlsplit(str(values["source_url"])).scheme not in {"https", "http"}:
                raise ValueError
            if values["effective_date"]:
                date.fromisoformat(values["effective_date"])
            else:
                values["effective_date"] = None
            if values["direction"] not in {"bidirectional", "loop", "one_way"}:
                values["direction"] = row["direction"] if row["direction"] in {"bidirectional", "loop", "one_way"} else "bidirectional"
        except (TypeError, ValueError):
            conn.close()
            return jsonify({"ok": False, "error": "Check the source link, effective date, and direction."}), 400
        # Publishing still goes through review checks when coming from draft → published.
        if before["status"] != "published" and values["status"] == "published":
            values["status"] = "draft"
        conn.execute("UPDATE ri_routes SET " + ",".join(f"{field}=?" for field in fields)
                     + ",updated_at=? WHERE id=?", (*values.values(), datetime.now(timezone.utc).isoformat(), route_id))
        from services.route_terminals import ensure_route_terminal_stops
        # Terminals changed → rebuild ends; otherwise keep middle stops and fill missing ends.
        terminals_changed = (
            str(before.get("terminal_start") or "") != str(values.get("terminal_start") or "")
            or str(before.get("terminal_end") or "") != str(values.get("terminal_end") or "")
        )
        linked_stops = ensure_route_terminal_stops(conn, route_id, force=terminals_changed)
        after = {**before, **values, "stop_ids": linked_stops}
        if len(linked_stops) < 2:
            after["warning"] = (
                "Route saved, but it still needs two in-area stops for Plan Trip and Fare Guide. "
                "Create stops under Stops, then paste their ids in Stop order."
            )
    audit(conn, user, "route_content_edit", "route", route_id, before, after)
    conn.commit()
    conn.close()
    return jsonify({"ok": True, "route": after})


@app.route("/api/admin/routes/<int:route_id>/revisions", methods=["GET", "POST"])
def api_route_revisions(route_id):
    user, denied = _route_writer()
    if denied:
        return denied
    conn = get_db()
    try:
        rows = conn.execute("""SELECT id,action,before_summary,after_summary,created_at FROM audit_logs
            WHERE target_entity='route' AND target_id=? ORDER BY id DESC LIMIT 100""", (str(route_id),)).fetchall()
        if request.method == "GET":
            return jsonify({"ok": True, "revisions": [dict(row) for row in rows]})
        body = request.get_json(silent=True) or {}
        revision = next((row for row in rows if row["id"] == body.get("revision_id")), None)
        before = json.loads(revision["before_summary"] or "{}") if revision else {}
        fields = ("name", "mode", "operator_name", "terminal_start", "terminal_end", "hours_from",
                  "hours_to", "frequency_min", "fare_reference", "description", "source_url", "effective_date", "direction")
        if not all(field in before for field in fields):
            return jsonify({"ok": False, "error": "This revision has no earlier route details to restore."}), 400
        row = conn.execute("SELECT * FROM ri_routes WHERE id=?", (route_id,)).fetchone()
        if not row:
            return jsonify({"ok": False, "error": "Route not found."}), 404
        if body.get("if_updated_at") != row["updated_at"]:
            return jsonify({"ok": False, "error": "This route changed. Refresh before restoring."}), 409
        restored = {field: before[field] for field in fields}
        with conn:
            conn.execute("UPDATE ri_routes SET " + ",".join(f"{field}=?" for field in fields)
                         + ",updated_at=? WHERE id=?", (*restored.values(), datetime.now(timezone.utc).isoformat(), route_id))
            audit(conn, user, "route_rollback", "route", route_id, dict(row), restored)
        return jsonify({"ok": True})
    finally:
        conn.close()


@app.route("/api/staff/routes/<int:route_id>/stops", methods=["PUT"])
def api_staff_set_route_stops(route_id):
    user, denied = _route_writer()
    if denied:
        return denied
    body = request.get_json(silent=True) or {}
    stop_ids = body.get("stop_ids")
    # Empty list clears stop order (optional). Otherwise 1–100 stops.
    if not isinstance(stop_ids, list) or len(stop_ids) > 100:
        return jsonify({"ok": False, "error": "Stop order is optional, or choose up to 100 stops."}), 400
    try:
        stop_ids = [int(value) for value in stop_ids]
    except (TypeError, ValueError):
        return jsonify({"ok": False, "error": "Stop ids must be numbers."}), 400
    if len(set(stop_ids)) != len(stop_ids):
        return jsonify({"ok": False, "error": "Each stop can appear only once."}), 400
    conn = get_db()
    route = conn.execute("SELECT id FROM ri_routes WHERE id=?", (route_id,)).fetchone()
    if not route:
        conn.close()
        return jsonify({"ok": False, "error": "Route not found."}), 404
    before = [r[0] for r in conn.execute("SELECT stop_id FROM ri_route_stops WHERE route_id=? ORDER BY stop_order", (route_id,)).fetchall()]
    if stop_ids:
        if len(stop_ids) < 2:
            conn.close()
            return jsonify({
                "ok": False,
                "error": (
                    "Stop order needs at least two stop ids (start and end), "
                    "like 12, 15. One id alone is not enough for a route."
                ),
            }), 400
        stops = conn.execute(
            "SELECT id,name,lat,lng FROM ri_stops WHERE id IN (%s)" % ",".join("?" for _ in stop_ids),
            stop_ids,
        ).fetchall()
        available = {r["id"] for r in stops}
        if available != set(stop_ids):
            conn.close()
            return jsonify({"ok": False, "error": "One or more stop ids were not found. Check the Stops tab."}), 400
        if not route_lgus(stops):
            bad = [
                f"#{stop['id']} {stop['name']}"
                for stop in stops
                if city_at(stop["lat"], stop["lng"]) is None
            ]
            conn.close()
            if bad:
                return jsonify({
                    "ok": False,
                    "error": (
                        "These stops are outside Biyahero’s Naga to Mandaue area: "
                        + ", ".join(bad)
                        + ". Use stops like Basak Pardo (#63), not Basak Lapu-Lapu."
                    ),
                }), 400
            return jsonify({
                "ok": False,
                "error": "Choose at least two stops inside Biyahero’s Naga to Mandaue area.",
            }), 400
    conn.execute("DELETE FROM ri_route_stops WHERE route_id=?", (route_id,))
    if stop_ids:
        conn.executemany(
            "INSERT INTO ri_route_stops(route_id,stop_id,stop_order) VALUES(?,?,?)",
            [(route_id, stop_id, order) for order, stop_id in enumerate(stop_ids, 1)],
        )
    audit(conn, user, "route_content_edit", "route_stops", route_id, {"stop_ids": before}, {"stop_ids": stop_ids})
    conn.commit()
    conn.close()
    return jsonify({"ok": True, "stop_ids": stop_ids})


@app.route("/api/staff/coverage-check", methods=["GET"])
def api_staff_coverage_check():
    """RIA map-pin helper: is this lat/lng inside Naga→Mandaue?"""
    user, denied = _route_writer()
    if denied:
        return denied
    try:
        lat, lng = float(request.args.get("lat")), float(request.args.get("lng"))
    except (TypeError, ValueError):
        return jsonify({"ok": False, "error": "Add a valid map location."}), 400
    if not (-90 <= lat <= 90 and -180 <= lng <= 180):
        return jsonify({"ok": False, "error": "Add a valid map location."}), 400
    city = city_at(lat, lng)
    if city is None:
        return jsonify({
            "ok": True,
            "covered": False,
            "invalid": True,
            "code": "outside_coverage",
            "error": STOP_COVERAGE_ERROR,
            "city": None,
        })
    return jsonify({"ok": True, "covered": True, "invalid": False, "city": city})


@app.route("/api/staff/stops", methods=["GET", "POST"])
def api_staff_create_stop():
    user, denied = _route_writer()
    if denied:
        return denied
    conn = get_db()
    if request.method == "GET":
        rows = conn.execute("SELECT *,city AS lgu FROM ri_stops ORDER BY name").fetchall()
        conn.close()
        return jsonify({"ok": True, "stops": [dict(row) for row in rows]})
    body = request.get_json(silent=True) or {}
    name = str(body.get("name") or "").strip()[:120]
    try:
        lat, lng = float(body.get("lat")), float(body.get("lng"))
    except (TypeError, ValueError):
        conn.close()
        return jsonify({"ok": False, "error": "Add a valid map location."}), 400
    if not name or not (-90 <= lat <= 90 and -180 <= lng <= 180):
        conn.close()
        return jsonify({"ok": False, "error": "Add a stop name and valid map location."}), 400
    city = city_at(lat, lng)
    if city is None:
        conn.close()
        return jsonify({
            "ok": False,
            "error": STOP_COVERAGE_ERROR,
            "code": "outside_coverage",
            "invalid": True,
        }), 400
    cur = conn.execute("INSERT INTO ri_stops(name,lat,lng,city,barangay,landmark) VALUES(?,?,?,?,?,?)", (name,lat,lng,city,str(body.get("barangay") or "")[:80],str(body.get("landmark") or "")[:160]))
    audit(conn, user, "route_content_edit", "stop", cur.lastrowid, None, {"name": name, "lat": lat, "lng": lng, "city": city})
    conn.commit()
    conn.close()
    return jsonify({"ok": True, "id": cur.lastrowid, "city": city}), 201


@app.route("/api/staff/stops/<int:stop_id>", methods=["PUT", "DELETE"])
def api_staff_stop_detail(stop_id):
    user, denied = _route_writer()
    if denied:
        return denied
    conn = get_db()
    row = conn.execute("SELECT * FROM ri_stops WHERE id=?", (stop_id,)).fetchone()
    if not row:
        conn.close()
        return jsonify({"ok": False, "error": "Stop not found."}), 404
    before = dict(row)
    try:
        if request.method == "DELETE":
            conn.execute("DELETE FROM ri_stops WHERE id=?", (stop_id,))
            after = {"deleted": True}
        else:
            body = request.get_json(silent=True) or {}
            name = str(body.get("name", row["name"]) or "").strip()[:120]
            lat, lng = float(body.get("lat", row["lat"])), float(body.get("lng", row["lng"]))
            if not name or not (-90 <= lat <= 90 and -180 <= lng <= 180):
                raise ValueError()
            city = city_at(lat, lng)
            if city is None:
                conn.close()
                return jsonify({
                    "ok": False,
                    "error": STOP_COVERAGE_ERROR,
                    "code": "outside_coverage",
                    "invalid": True,
                }), 400
            barangay = str(body.get("barangay", row["barangay"]) or "")[:80]
            landmark = str(body.get("landmark", row["landmark"]) or "")[:160]
            conn.execute("UPDATE ri_stops SET name=?,lat=?,lng=?,city=?,barangay=?,landmark=? WHERE id=?", (name,lat,lng,city,barangay,landmark,stop_id))
            after = {"name":name,"lat":lat,"lng":lng,"city":city,"barangay":barangay,"landmark":landmark}
    except (TypeError, ValueError, sqlite3.IntegrityError):
        conn.close()
        return jsonify({"ok": False, "error": "Check the stop details. A stop used by a route cannot be removed."}), 400
    audit(conn, user, "route_content_edit", "stop", stop_id, before, after)
    conn.commit()
    conn.close()
    return jsonify({"ok": True, "stop": after})


@app.route("/api/staff/fares", methods=["GET", "POST"])
@app.route("/api/admin/fares", methods=["GET", "POST"])
def api_staff_create_fare():
    user, denied = _route_writer()
    if denied:
        return denied
    conn = get_db()
    if request.method == "GET":
        rows = conn.execute("SELECT * FROM ri_fare_rules ORDER BY effective_from DESC").fetchall()
        conn.close()
        return jsonify({"ok": True, "fares": [dict(row) for row in rows]})
    body = request.get_json(silent=True) or {}
    try:
        mode, model = body.get("mode"), body.get("model")
        if mode not in {"jeepney", "modern_jeepney", "bus"} or model not in {"fixed", "distance"}:
            raise ValueError()
        fare_id = str(body.get("id") or secrets.token_hex(8))[:64]
        effective_from = str(body.get("effective_from") or "")[:30]
        effective_to = str(body.get("effective_to") or "").strip()[:30] or None
        source = str(body.get("source") or "").strip()[:200]
        verified = str(body.get("verified_at") or "").strip()[:30]
        if not effective_from or not source or not verified:
            raise ValueError()
        date.fromisoformat(effective_from)
        if effective_to:
            date.fromisoformat(effective_to)
            if effective_to < effective_from:
                raise ValueError()
        datetime.fromisoformat(verified.replace("Z", "+00:00"))
        if model == "fixed":
            fixed_fare = fare_number(body.get("fixed_fare"))
            base_fare = base_distance = per_km = None
        else:
            fixed_fare = None
            base_fare = fare_number(body.get("base_fare"))
            base_distance = fare_number(body.get("base_distance_km"))
            per_km = fare_number(body.get("per_km_rate"))
        route_id = body.get("route_id")
        report_id = originating_report(conn, body.get("originating_report_id"))
        status = body.get("rule_status", "active")
        ac_surcharge = fare_number(body.get("ac_surcharge", 0))
        editor_note = str(body.get("editor_note") or "")[:500]
        if status not in {"active", "draft"}:
            raise ValueError()
        conn.execute("""INSERT INTO ri_fare_rules(id,route_id,mode,model,fixed_fare,base_fare,
            base_distance_km,per_km_rate,effective_from,effective_to,source,verified_at,rule_status,
            originating_report_id,ac_surcharge,editor_note)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (fare_id,route_id,mode,model,fixed_fare,base_fare,base_distance,per_km,effective_from,effective_to,
             source,verified,status,report_id,ac_surcharge,editor_note))
    except (ValueError, sqlite3.IntegrityError, sqlite3.OperationalError):
        conn.close()
        return jsonify({"ok": False, "error": "Check the fare fields and date range."}), 400
    audit(conn, user, "fare_edit", "fare_rule", fare_id, None, body)
    conn.commit()
    conn.close()
    return jsonify({"ok": True, "id": fare_id}), 201


@app.route("/api/admin/fares/preview", methods=["POST"])
def api_admin_fare_preview():
    from routing.estimation import _compute_raw_fare, apply_discount
    _, denied = _route_writer()
    if denied:
        return denied
    body = request.get_json(silent=True) or {}
    try:
        model = body.get("model")
        keys = {"fixed": ("fixed_fare",), "distance": ("base_fare", "base_distance_km", "per_km_rate")}[model]
        rule = {"model": model, **{key: fare_number(body.get(key)) for key in keys}}
        surcharge = fare_number(body.get("ac_surcharge", 0))
    except (KeyError, TypeError, ValueError):
        return jsonify({"ok": False, "error": "Add valid fare amounts to see a preview."}), 400
    rows = []
    for distance in (4, 6, 8, 10, 12, 15):
        amount = _compute_raw_fare(rule, distance, None, None) + surcharge
        rows.append({"km": distance, "regular": apply_discount(amount, "regular")[0],
                     "discounted": apply_discount(amount, "student")[0]})
    return jsonify({"ok": True, "rows": rows})


@app.route("/api/fares/active")
def api_active_fares():
    conn = get_db()
    try:
        rows = conn.execute("""SELECT f.mode,f.model,f.fixed_fare,f.base_fare,f.base_distance_km,
                f.per_km_rate,f.ac_surcharge,f.source,f.verified_at,f.effective_from
            FROM ri_fare_rules f WHERE f.rule_status='active' AND f.route_id IS NULL
            AND f.effective_from <= date('now','+8 hours')
            AND (f.effective_to IS NULL OR f.effective_to >= date('now','+8 hours'))
            ORDER BY f.effective_from DESC, f.verified_at DESC""").fetchall()
        active = {}
        for row in rows:
            active.setdefault(row["mode"], dict(row))
        return jsonify({"ok": True, "fares": list(active.values())})
    finally:
        conn.close()


@app.route("/api/staff/updates", methods=["GET"])
@app.route("/api/admin/advisories", methods=["GET"])
def api_staff_list_updates():
    from services.route_info import can_manage_live_updates, is_staff
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    if not (can_manage_live_updates(user) or is_staff(user)):
        return jsonify({"ok": False, "error": "Staff access is needed."}), 403
    conn = get_db()
    ensure_core_schema(conn)
    from services.route_info import ensure_schema
    ensure_schema(conn, ROUTE_INFO_SCHEMA)
    selected_id = request.args.get("advisory", type=int)
    # System Admin Live updates = review queue only (Approve / Decline).
    if request.path.startswith("/api/admin/"):
        advisories = [dict(row) for row in conn.execute(
            """SELECT * FROM ri_advisories
               WHERE advisory_type != 'system_notice'
               ORDER BY CASE status WHEN 'draft' THEN 0 WHEN 'published' THEN 1 ELSE 2 END, id DESC
               LIMIT 300"""
        ).fetchall()]
        reroutes = [dict(row) for row in conn.execute(
            """SELECT a.*, r.code AS route_code FROM ri_reroutes a
               LEFT JOIN ri_routes r ON r.id=a.route_id
               ORDER BY CASE a.status WHEN 'draft' THEN 0 WHEN 'published' THEN 1 ELSE 2 END, a.id DESC
               LIMIT 300"""
        ).fetchall()]
        conn.close()
        return jsonify({
            "ok": True,
            "scope": "review",
            "advisories": advisories,
            "reroutes": reroutes,
            "pending": [row for row in advisories + [
                {**row, "advisory_type": row.get("change_type"), "kind": "reroute"} for row in reroutes
            ] if row.get("status") == "draft"],
        })
    advisories = [dict(row) for row in conn.execute(
        "SELECT * FROM ri_advisories ORDER BY CASE WHEN id=? THEN 0 ELSE 1 END,id DESC LIMIT 300",
        (selected_id,),
    ).fetchall()]
    advisories = [
        row for row in advisories
        if row.get("source_label") != "system" and row.get("advisory_type") != "system_notice"
    ]
    reroutes = [dict(row) for row in conn.execute("SELECT * FROM ri_reroutes ORDER BY id DESC LIMIT 300").fetchall()]
    conn.close()
    return jsonify({"ok": True, "scope": "route_ops", "advisories": advisories, "reroutes": reroutes})


@app.route("/api/staff/updates/<entity_type>/<int:entity_id>", methods=["PUT", "DELETE"])
@app.route("/api/admin/advisories/<entity_type>/<int:entity_id>", methods=["PUT", "DELETE"])
def api_staff_update_detail(entity_type, entity_id):
    from services.route_info import can_manage_live_updates, is_staff
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    if entity_type == "advisory":
        if not can_manage_live_updates(user):
            return jsonify({"ok": False, "error": "Admin or route staff access is needed."}), 403
    elif not is_staff(user):
        return jsonify({"ok": False, "error": "Staff access is needed."}), 403
    tables = {"advisory": ("ri_advisories", ("advisory_type", "severity", "title", "description", "affected_route_codes", "affected_stops", "starts_at", "ends_at", "source_label", "source_url", "status")),
              "reroute": ("ri_reroutes", ("route_id", "title", "change_type", "description", "affected_stops", "detour_stops_json", "original_stops_json", "starts_at", "ends_at", "until_further_notice", "source_label", "source_url", "status"))}
    if entity_type not in tables:
        return jsonify({"ok": False, "error": "Choose an advisory or reroute."}), 404
    table, allowed = tables[entity_type]
    conn = get_db()
    row = conn.execute(f"SELECT * FROM {table} WHERE id=?", (entity_id,)).fetchone()
    if not row:
        conn.close()
        return jsonify({"ok": False, "error": "Update not found."}), 404
    before = dict(row)
    if request.method == "DELETE":
        conn.execute(f"UPDATE {table} SET status='archived',updated_at=datetime('now') WHERE id=?", (entity_id,))
        after = {**before, "status": "archived"}
    else:
        body = request.get_json(silent=True) or {}
        if body.get("if_updated_at", row["updated_at"]) != row["updated_at"]:
            conn.close()
            return jsonify({"ok": False, "error": "This update changed. Refresh before saving."}), 409
        values = {key: body.get(key, row[key]) for key in allowed}
        if values.get("status") not in {"draft", "published", "archived"}:
            conn.close()
            return jsonify({"ok": False, "error": "Choose draft, published, or archived."}), 400
        for key in ("title", "description", "affected_route_codes", "affected_stops", "detour_stops_json", "original_stops_json"):
            if key in values and values[key] is not None:
                values[key] = str(values[key])[:2000]
        if not str(values.get("title") or "").strip():
            conn.close()
            return jsonify({"ok": False, "error": "Add a title."}), 400
        if entity_type == "reroute" and values["status"] == "published" and not values["source_url"]:
            conn.close()
            return jsonify({"ok": False, "error": "Add a source link before publishing a route change."}), 400
        assignments = ",".join(f"{key}=?" for key in allowed) + ",updated_at=?"
        conn.execute(f"UPDATE {table} SET {assignments} WHERE id=?", (*values.values(), datetime.now(timezone.utc).isoformat(), entity_id))
        after = {**before, **values}
    audit(conn, user, "route_content_edit", entity_type, entity_id, before, after)
    conn.commit()
    conn.close()
    return jsonify({"ok": True, "update": after})


@app.route("/api/staff/fares/<fare_id>", methods=["PUT", "DELETE"])
@app.route("/api/admin/fares/<fare_id>", methods=["PUT", "DELETE"])
def api_staff_fare_detail(fare_id):
    user, denied = _route_writer()
    if denied:
        return denied
    conn = get_db()
    row = conn.execute("SELECT * FROM ri_fare_rules WHERE id=?", (fare_id,)).fetchone()
    if not row:
        conn.close()
        return jsonify({"ok": False, "error": "Fare rule not found."}), 404
    before = dict(row)
    if request.method == "DELETE":
        # Close the rule instead of erasing its published history.
        # Also mark draft so filters/status show Closed (not still Active).
        closed_to = row["effective_to"]
        if not closed_to:
            closed_to = conn.execute(
                "SELECT CASE WHEN date('now') < ? THEN ? ELSE date('now') END",
                (row["effective_from"], row["effective_from"]),
            ).fetchone()[0]
        conn.execute(
            "UPDATE ri_fare_rules SET effective_to=?, rule_status='draft' WHERE id=?",
            (closed_to, fare_id),
        )
        after = {**before, "effective_to": closed_to, "rule_status": "draft"}
    else:
        body = request.get_json(silent=True) or {}
        if row["rule_status"] != "draft":
            conn.close()
            return jsonify({"ok": False, "error": "Create a new fare rule to keep the old one in history."}), 409
        if body.get("rule_status", "draft") not in {"active", "draft"}:
            conn.close()
            return jsonify({"ok": False, "error": "Choose Draft or Publish."}), 400
        names = ("route_id", "mode", "model", "fixed_fare", "base_fare", "base_distance_km", "per_km_rate", "effective_from", "effective_to", "source", "verified_at")
        values = {name: body.get(name, row[name]) for name in names}
        values["source"] = str(values["source"] or "").strip()[:200]
        try:
            if values["mode"] not in {"jeepney", "modern_jeepney", "bus"} or values["model"] not in {"fixed", "distance"} or not values["source"]:
                raise ValueError()
            if values["model"] == "fixed":
                values["fixed_fare"] = fare_number(values["fixed_fare"])
                values["base_fare"] = values["base_distance_km"] = values["per_km_rate"] = None
            else:
                values["fixed_fare"] = None
                values["base_fare"] = fare_number(values["base_fare"])
                values["base_distance_km"] = fare_number(values["base_distance_km"])
                values["per_km_rate"] = fare_number(values["per_km_rate"])
            values["effective_from"] = str(values["effective_from"] or "")[:30]
            values["effective_to"] = str(values["effective_to"] or "").strip()[:30] or None
            values["verified_at"] = str(values["verified_at"] or "").strip()[:30]
            date.fromisoformat(values["effective_from"])
            if values["effective_to"]:
                date.fromisoformat(values["effective_to"])
                if values["effective_to"] < values["effective_from"]:
                    raise ValueError()
            datetime.fromisoformat(values["verified_at"].replace("Z", "+00:00"))
            if body.get("rule_status") == "active" and (values["verified_at"] == "pending" or values["source"].startswith("Unconfirmed proposal")):
                raise ValueError()
            conn.execute("UPDATE ri_fare_rules SET route_id=?,mode=?,model=?,fixed_fare=?,base_fare=?,base_distance_km=?,per_km_rate=?,effective_from=?,effective_to=?,source=?,verified_at=?,rule_status=? WHERE id=?", (*values.values(), body.get("rule_status", "draft"), fare_id))
        except (ValueError, sqlite3.IntegrityError):
            conn.close()
            return jsonify({"ok": False, "error": "Check the fare fields and date range."}), 400
        after = values
    audit(conn, user, "fare_edit", "fare_rule", fare_id, before, after)
    conn.commit()
    conn.close()
    return jsonify({"ok": True, "fare": after})





# ---------------------------------------------------------------------------
# COMMUTER TRIP HISTORY
# ---------------------------------------------------------------------------
def trip_endpoint(place):
    if not isinstance(place, dict) or not isinstance(place.get("name"), str):
        raise ValueError
    name = place["name"].strip()
    lat, lng = float(place["lat"]), float(place["lng"])
    if not 0 < len(name) <= 160 or not (-90 <= lat <= 90 and -180 <= lng <= 180):
        raise ValueError
    return {"name": name, "lat": lat, "lng": lng}


@app.route("/api/commuter/recent-trips", methods=["GET", "POST"])
@require_roles("passenger")
def commuter_trips():
    user_id = request.current_user["id"]
    if request.method == "POST":
        body = request.get_json(silent=True)
        try:
            if not isinstance(body, dict) or body.get("kind", "recent") not in ("recent", "saved"):
                raise ValueError
            kind = body.get("kind", "recent")
            origin = trip_endpoint(body.get("from"))
            destination = trip_endpoint(body.get("to"))
            if (origin["lat"], origin["lng"]) == (destination["lat"], destination["lng"]):
                raise ValueError
        except (KeyError, TypeError, ValueError, OverflowError):
            return jsonify({"ok": False, "error": "Choose two valid places."}), 400

    conn = get_db()
    try:
        if request.method == "POST":
            if kind == "saved":
                from services.system_settings import get_setting, is_truthy
                if not is_truthy(get_setting(conn, "saved_routes_enabled")):
                    return jsonify({
                        "ok": False,
                        "error": "Saved trips are turned off right now. Your recent search can still be kept.",
                    }), 403
            with conn:
                conn.execute(
                    """INSERT INTO commuter_trips(user_id,kind,origin,destination,recorded_at)
                       VALUES(?,?,?,?,?) ON CONFLICT(user_id,kind,origin,destination)
                       DO UPDATE SET recorded_at=excluded.recorded_at""",
                    (user_id, kind, json.dumps(origin), json.dumps(destination),
                     datetime.now(timezone.utc).isoformat()),
                )
                conn.execute(
                    """DELETE FROM commuter_trips WHERE user_id=? AND kind=? AND rowid IN (
                       SELECT rowid FROM commuter_trips WHERE user_id=? AND kind=?
                       ORDER BY recorded_at DESC, rowid DESC LIMIT -1 OFFSET 20)""",
                    (user_id, kind, user_id, kind),
                )
            return jsonify({"ok": True})
        rows = conn.execute(
            """SELECT kind,origin,destination,recorded_at FROM commuter_trips
               WHERE user_id=? ORDER BY recorded_at DESC, rowid DESC""",
            (user_id,),
        ).fetchall()
        response = jsonify({"ok": True, "trips": [
            {"kind": row["kind"], "from": json.loads(row["origin"]),
             "to": json.loads(row["destination"]), "recorded_at": row["recorded_at"]}
            for row in rows
        ]})
        response.headers["Cache-Control"] = "private, no-store"
        return response
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# USER REPORTS
# ---------------------------------------------------------------------------
@app.route("/api/admin/overview")
@require_roles("system_admin")
def api_admin_overview():
    """System-admin home stats: status totals, role mix, and recent audit activity."""
    conn = get_db()
    ensure_core_schema(conn)
    try:
        counts = dict(conn.execute("""SELECT
          (SELECT COUNT(*) FROM users) AS total_accounts,
          (SELECT COUNT(*) FROM users WHERE account_status='pending') AS pending_accounts,
          (SELECT COUNT(*) FROM users WHERE account_status='approved') AS approved_accounts,
          (SELECT COUNT(*) FROM users WHERE account_status='suspended') AS suspended_accounts,
          (SELECT COUNT(*) FROM users WHERE account_status='declined') AS declined_accounts,
          (SELECT COUNT(*) FROM users WHERE role='system_admin') AS system_admins,
          (SELECT COUNT(*) FROM users WHERE role='route_admin') AS route_admins,
          (SELECT COUNT(*) FROM users WHERE role='passenger') AS passengers
        """).fetchone())
        activity = conn.execute("""SELECT action,target_entity,target_id,actor_role,created_at FROM audit_logs
            ORDER BY id DESC LIMIT 8""").fetchall()
        return jsonify({
            "ok": True,
            "counts": counts,
            "activity": [dict(row) for row in activity],
        })
    finally:
        conn.close()


@app.route("/api/reports", methods=["POST"])
def api_reports_create():
    from services import reports as ur
    user = current_user()
    if not user:
        return jsonify({
            "ok": False,
            "error": "Please log in to send a report.",
            "login_required": True,
            "redirect": "/html/login.html?next=/html/report.html",
        }), 401

    body = request.get_json(silent=True) or {}
    # Also accept multipart
    if not body and request.form:
        body = {k: request.form.get(k) for k in request.form}
        if body.get("lat"):
            try:
                body["lat"] = float(body["lat"])
                body["lng"] = float(body["lng"])
            except (TypeError, ValueError):
                body["lat"] = body["lng"] = None
        body["confirm_similar"] = body.get("confirm_similar") in ("1", "true", "True", True)

    conn = get_db()
    # Similar check pass-through
    if body.get("confirm_similar") in (True, "true", "1"):
        body["confirm_similar"] = True
    item, err = ur.create_report(conn, user, body)
    if err == "similar":
        conn.close()
        return jsonify({
            "ok": False,
            "error": "Staff already have a similar report. Confirm if yours adds something new.",
            "needs_confirm": True,
        }), 409
    if err:
        conn.close()
        return jsonify({"ok": False, "error": err}), 400

    # Save photos if multipart
    files = request.files.getlist("photos") if request.files else []
    for f in files[: ur.MAX_PHOTOS]:
        if not f or not f.filename:
            continue
        raw = f.read()
        if len(raw) > ur.MAX_PHOTO_BYTES:
            continue
        fname = secure_filename(f.filename)
        path = os.path.join(REPORT_UPLOADS, f"{item['ref_code']}_{fname}")
        with open(path, "wb") as out:
            out.write(raw)
        rel = os.path.relpath(path, BASE_DIR).replace("\\", "/")
        ur.attach_file(conn, item["id"], rel, fname, len(raw))

    conn.close()
    return jsonify({"ok": True, "report": item})


@app.route("/api/reports/mine", methods=["GET"])
def api_reports_mine():
    from services import reports as ur
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Please log in.", "login_required": True}), 401
    conn = get_db()
    items = ur.list_my_reports(conn, user)
    conn.close()
    return jsonify({"ok": True, "reports": items})


@app.route("/api/reports/<int:report_id>", methods=["GET"])
def api_reports_detail(report_id):
    from services import reports as ur
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Please log in.", "login_required": True}), 401
    conn = get_db()
    item, err = ur.get_report_for_user(conn, report_id, user)
    conn.close()
    if err:
        code = 403 if "own" in err else 404
        return jsonify({"ok": False, "error": err}), code
    return jsonify({"ok": True, "report": item})


@app.route("/api/reports/<int:report_id>/status", methods=["POST"])
def api_reports_status(report_id):
    from services import reports as ur
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    body = request.get_json(silent=True) or {}
    conn = get_db()
    from services import route_info as ri
    if not ri.is_staff(user):
        conn.close()
        return jsonify({"ok": False, "error": "Route admin access is needed."}), 403
    before = conn.execute("SELECT status FROM ur_reports WHERE id=?", (report_id,)).fetchone()
    item, err = ur.transition(
        conn, report_id, body.get("status"), user,
        note=body.get("note") or "",
        duplicate_of=body.get("duplicate_of"),
    )
    if err:
        conn.close()
        return jsonify({"ok": False, "error": err}), 400
    if before:
        stamp = __import__("services.route_info", fromlist=["utc_now"]).utc_now()
        conn.execute("UPDATE ur_reports SET reviewer_id=?,reviewed_at=?,review_notes=? WHERE id=?",
                     (user["id"], stamp, (body.get("note") or "")[:1000], report_id))
        audit(conn, user, "report_review", "report", report_id, {"status": before["status"]},
              {"status": body.get("status"), "notes": (body.get("note") or "")[:1000]})
        conn.commit()
    conn.close()
    return jsonify({"ok": True, "report": item})





@app.route("/api/staff/reports", methods=["GET"])
@app.route("/api/admin/reports", methods=["GET"])
def api_staff_reports():
    from services import reports as ur
    from services import route_info as ri
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    if not ri.is_staff(user):
        return jsonify({"ok": False, "error": "Route admin access is needed."}), 403
    filters = {
        "category": request.args.get("category"),
        "since": request.args.get("since"),
        "route_code": request.args.get("route"),
        "q": request.args.get("q"),
        "sort": request.args.get("sort"),
    }
    conn = get_db()
    items = ur.list_admin_reports(conn, filters)
    lgu = request.args.get("lgu")
    status = request.args.get("status")
    if lgu:
        from services.route_info import get_route
        def matches_lgu(item):
            if item["lat"] is not None and item["lng"] is not None:
                return city_at(item["lat"], item["lng"]) == lgu
            route = get_route(conn, item["route_code"], include_unpublished=True) if item["route_code"] else None
            if route and lgu in route["lgus"]:
                return True
            return bool(conn.execute("SELECT 1 FROM ri_stops WHERE name=? AND city=?", (item["stop_name"], lgu)).fetchone())
        items = [item for item in items if matches_lgu(item)]
    if status:
        items = [item for item in items if item["status"] == status]
    stats = ur.analytics(conn)
    conn.close()
    page = max(1, request.args.get("page", 1, type=int))
    return jsonify({"ok": True, "reports": items[(page-1)*20:page*20], "total": len(items), "page": page, "analytics": stats})


@app.route("/api/admin/reports/<int:report_id>", methods=["GET"])
@app.route("/api/admin/reports/<int:report_id>/convert", methods=["POST"])
@require_roles("route_admin", "system_admin")
def api_admin_report_details(report_id):
    from services.reports import get_report_for_user
    from services.route_info import get_route
    user = request.current_user
    if user["role"] == "system_admin" and not user["can_manage_routes"]:
        return jsonify({"ok": False, "error": "Staff access is needed."}), 403
    conn = get_db()
    try:
        report, error = get_report_for_user(conn, report_id, user)
        if error:
            return jsonify({"ok": False, "error": error}), 404
        route = get_route(conn, report["route_code"], include_unpublished=True) if report["route_code"] else None
        if request.method == "GET":
            return jsonify({"ok": True, "report": report, "route": route})
        body = request.get_json(silent=True) or {}
        target = body.get("target")
        if target not in ("advisory", "route", "fare"):
            return jsonify({"ok": False, "error": "Choose an editor."}), 400
        if target == "fare" and user["role"] != "system_admin":
            return jsonify({"ok": False, "error": "Admin access is needed."}), 403
        return jsonify({"ok": True, "draft": {
            "originating_report_id": report_id, "title": report["category_label"],
            "description": report["description"], "route_code": report["route_code"],
            "stop_name": report["stop_name"], "route_mode": route["mode"] if route else None,
        }})
    finally:
        conn.close()


@app.route("/api/staff/reports/<int:report_id>/review", methods=["POST"])
@app.route("/api/admin/reports/<int:report_id>", methods=["PATCH"])
def api_staff_review_report(report_id):
    from services import reports as ur
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    if user.get("role") != "route_admin" and not (user.get("role") == "system_admin" and user.get("can_manage_routes")):
        return jsonify({"ok": False, "error": "Route admin access is needed."}), 403
    body = request.get_json(silent=True) or {}
    status = body.get("status")
    note = (body.get("review_notes") or "").strip()[:1000]
    if status not in {"pending", "under_review", "approved", "rejected", "resolved", "needs_more_info"}:
        return jsonify({"ok": False, "error": "Choose a valid review action."}), 400
    if status in {"approved", "rejected", "resolved"} and len(note) < 3:
        return jsonify({"ok": False, "error": "Add a short review note."}), 400
    conn = get_db()
    before = conn.execute("SELECT id,status FROM ur_reports WHERE id=?", (report_id,)).fetchone()
    if not before:
        conn.close()
        return jsonify({"ok": False, "error": "Report not found."}), 404
    duplicate_ref = str(body.get("duplicate_ref") or "").strip()
    original = conn.execute("SELECT id FROM ur_reports WHERE ref_code=?", (duplicate_ref,)).fetchone() if duplicate_ref else None
    if duplicate_ref and not original:
        conn.close()
        return jsonify({"ok": False, "error": "Original report tracking ID was not found."}), 400
    item, err = ur.transition(conn, report_id, status, user, note=note, duplicate_of=original["id"] if original else None)
    if err:
        conn.close()
        return jsonify({"ok": False, "error": err}), 400
    if before:
        stamp = __import__("services.route_info", fromlist=["utc_now"]).utc_now()
        conn.execute("UPDATE ur_reports SET reviewer_id=?,reviewed_at=?,review_notes=? WHERE id=?",
                     (user["id"], stamp, note, report_id))
        audit(conn, user, "report_review", "report", report_id, {"status": before["status"]},
              {"status": status, "notes": note})
        conn.commit()
    conn.close()
    return jsonify({"ok": True, "report": item})


def serialize_admin_user(row, approved_admin_count=None):
    data = dict(row)
    status = data.get("account_status") or ("approved" if data.get("is_active") else "suspended")
    can_routes = bool(data.get("can_manage_routes")) or data.get("role") == "route_admin"
    can_settings = data.get("role") == "system_admin"
    return {
        "id": data["id"],
        "fullname": data["fullname"],
        "email": data["email"],
        "username": data.get("username"),
        "role": data["role"],
        "is_active": int(bool(data["is_active"])),
        "account_status": status,
        "status": status,
        "can_manage_routes": int(bool(data.get("can_manage_routes"))),
        "created_at": data.get("created_at"),
        "last_login_at": data.get("last_login_at"),
        "locked_until": data.get("locked_until"),
        "report_count": data.get("report_count") or 0,
        "permissions": {
            "can_manage_routes_stops": can_routes,
            "can_review_reports": can_routes,
            "can_edit_settings": can_settings,
        },
        "is_last_active_admin": bool(
            data.get("role") == "system_admin"
            and status == "approved"
            and approved_admin_count == 1
        ),
    }


@app.route("/api/admin/users", methods=["GET", "POST"])
@require_roles("system_admin")
def api_admin_users():
    actor = current_user()
    if not actor:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    if actor.get("role") != "system_admin":
        return jsonify({"ok": False, "error": "System admin access is needed."}), 403
    conn = get_db()
    ensure_core_schema(conn)
    if request.method == "GET":
        rows = conn.execute("""SELECT id,fullname,email,username,role,is_active,account_status,can_manage_routes,created_at,
             last_login_at,locked_until,
             (SELECT COUNT(*) FROM ur_reports r WHERE r.user_id=users.id) AS report_count
             FROM users ORDER BY id""").fetchall()
        approved_admins = conn.execute(
            "SELECT COUNT(*) FROM users WHERE role='system_admin' AND account_status='approved'"
        ).fetchone()[0]
        conn.close()
        return jsonify({
            "ok": True,
            "users": [serialize_admin_user(row, approved_admins) for row in rows],
            "active_system_admins": approved_admins,
        })

    body = request.get_json(silent=True) or {}
    fullname = str(body.get("fullname") or "").strip()[:120]
    email = str(body.get("email") or "").strip().lower()[:180]
    username = str(body.get("username") or "").strip().lower()[:80] or None
    role = body.get("role") or "route_admin"
    status = body.get("account_status") or body.get("status") or "pending"
    grant = bool(body.get("can_manage_routes"))
    if not fullname or not email or "@" not in email:
        conn.close()
        return jsonify({"ok": False, "error": "Enter a full name and a valid email."}), 400
    if role not in {"passenger", "route_admin", "system_admin"}:
        conn.close()
        return jsonify({"ok": False, "error": "Choose a valid role."}), 400
    if status not in ACCOUNT_STATUSES:
        conn.close()
        return jsonify({"ok": False, "error": "Choose a valid account status."}), 400
    if grant and role != "system_admin":
        conn.close()
        return jsonify({"ok": False, "error": "Route access grants are only for system admins."}), 400
    if role != "system_admin":
        grant = False
    password = secrets.token_urlsafe(18)
    active = status_sets_active(status)
    try:
        with conn:
            cursor = conn.execute(
                """INSERT INTO users(fullname,email,username,password_hash,role,is_active,account_status,can_manage_routes)
                   VALUES(?,?,?,?,?,?,?,?)""",
                (fullname, email, username, generate_password_hash(password), role, active, status, int(grant)),
            )
            user_id = cursor.lastrowid
            audit(
                conn, actor, "account_create", "user", user_id,
                None, {"role": role, "email": email, "account_status": status, "can_manage_routes": int(grant)},
            )
        response = jsonify({
            "ok": True,
            "temporary_password": password,
            "user": {
                "id": user_id,
                "fullname": fullname,
                "email": email,
                "username": username,
                "role": role,
                "is_active": active,
                "can_manage_routes": int(grant),
                "account_status": status,
                "status": status,
            },
        })
        response.headers["Cache-Control"] = "private, no-store"
        return response, 201
    except sqlite3.IntegrityError:
        return jsonify({"ok": False, "error": "That email or username is already in use."}), 409
    finally:
        conn.close()


@app.route("/api/admin/users/<int:user_id>/reset-password", methods=["POST"])
@require_roles("system_admin")
def api_admin_reset_password(user_id):
    if user_id == request.current_user["id"]:
        return jsonify({"ok": False, "error": "Use a separate admin account for this reset."}), 400
    password = secrets.token_urlsafe(18)
    conn = get_db()
    try:
        with conn:
            result = conn.execute("""UPDATE users SET password_hash=?,failed_login_count=0,locked_until=NULL,
                session_epoch=session_epoch+1, updated_at=datetime('now')
                WHERE id=?""", (generate_password_hash(password), user_id))
            if not result.rowcount:
                return jsonify({"ok": False, "error": "User not found."}), 404
            audit(conn, request.current_user, "password_reset", "user", user_id)
        response = jsonify({"ok": True, "temporary_password": password})
        response.headers["Cache-Control"] = "private, no-store"
        return response
    finally:
        conn.close()


@app.route("/api/admin/users/<int:user_id>", methods=["PATCH"])
@require_roles("system_admin")
def api_admin_update_user(user_id):
    actor = current_user()
    if not actor:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    if actor.get("role") != "system_admin":
        return jsonify({"ok": False, "error": "System admin access is needed."}), 403
    body = request.get_json(silent=True) or {}
    conn = get_db()
    ensure_core_schema(conn)
    conn.execute("BEGIN IMMEDIATE")
    row = conn.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
    if not row:
        conn.close()
        return jsonify({"ok": False, "error": "User not found."}), 404
    before_status = row["account_status"] if "account_status" in row.keys() else ("approved" if row["is_active"] else "suspended")
    before = {
        "role": row["role"],
        "is_active": row["is_active"],
        "account_status": before_status,
        "can_manage_routes": row["can_manage_routes"],
    }
    role = body.get("role", row["role"])
    grant = body.get("can_manage_routes", row["can_manage_routes"])
    if "account_status" in body or "status" in body:
        status = body.get("account_status", body.get("status"))
    elif "is_active" in body:
        status = "approved" if body.get("is_active") else "suspended"
    else:
        status = before_status
    if role not in {"passenger", "route_admin", "system_admin"} or status not in ACCOUNT_STATUSES or grant not in (0, 1, False, True):
        conn.close()
        return jsonify({"ok": False, "error": "Choose a valid role, status, or permission."}), 400
    if grant and role != "system_admin":
        conn.close()
        return jsonify({"ok": False, "error": "Route access grants are only for system admins."}), 400
    if role != "system_admin":
        grant = False
    active = status_sets_active(status)
    if user_id == actor["id"] and (role != row["role"] or status != "approved"):
        conn.close()
        return jsonify({"ok": False, "error": "You cannot change your own role or remove your own access."}), 400
    if row["role"] == "system_admin" and before_status == "approved" and (role != "system_admin" or status != "approved"):
        count = conn.execute(
            "SELECT COUNT(*) FROM users WHERE role='system_admin' AND account_status='approved'"
        ).fetchone()[0]
        if count <= 1:
            conn.close()
            return jsonify({"ok": False, "error": "Keep at least one approved system administrator."}), 400
    after = {
        "role": role,
        "is_active": active,
        "account_status": status,
        "can_manage_routes": int(bool(grant)),
    }
    bump_session = status != "approved" and before_status == "approved"
    conn.execute(
        """UPDATE users SET role=?,is_active=?,account_status=?,can_manage_routes=?,
           session_epoch=session_epoch+?, updated_at=datetime('now') WHERE id=?""",
        (role, after["is_active"], status, after["can_manage_routes"], 1 if bump_session else 0, user_id),
    )
    if role != row["role"]:
        action = "role_change"
    elif status != before_status:
        action = "account_status"
    else:
        action = "permissions_change"
    audit(conn, actor, action, "user", user_id, before, after)
    conn.commit()
    approved_admins = conn.execute(
        "SELECT COUNT(*) FROM users WHERE role='system_admin' AND account_status='approved'"
    ).fetchone()[0]
    updated = conn.execute("""SELECT id,fullname,email,username,role,is_active,account_status,can_manage_routes,created_at,
         last_login_at,locked_until,
         (SELECT COUNT(*) FROM ur_reports r WHERE r.user_id=users.id) AS report_count
         FROM users WHERE id=?""", (user_id,)).fetchone()
    conn.close()
    return jsonify({"ok": True, "user": serialize_admin_user(updated, approved_admins)})

@app.route("/api/admin/settings", methods=["GET", "PUT"])
@require_roles("system_admin")
def api_admin_settings():
    from services.system_settings import (
        DEFAULT_SETTINGS, SETTING_GROUPS, load_settings, normalize_setting_value, upsert_setting,
    )
    actor = current_user()
    if not actor:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    if actor.get("role") != "system_admin":
        return jsonify({"ok": False, "error": "System admin access is needed."}), 403
    conn = get_db()
    ensure_core_schema(conn)
    if request.method == "GET":
        current = load_settings(conn)
        rows = conn.execute(
            "SELECT setting_key,setting_value,updated_at FROM system_settings ORDER BY setting_key"
        ).fetchall()
        by_key = {row["setting_key"]: dict(row) for row in rows}
        settings = []
        for key in DEFAULT_SETTINGS:
            row = by_key.get(key) or {
                "setting_key": key,
                "setting_value": current.get(key, DEFAULT_SETTINGS[key]),
                "updated_at": None,
            }
            settings.append(row)
        # Keep any unexpected legacy keys visible too.
        for key, row in by_key.items():
            if key not in DEFAULT_SETTINGS:
                settings.append(dict(row))
        conn.close()
        return jsonify({"ok": True, "settings": settings, "groups": SETTING_GROUPS})

    body = request.get_json(silent=True) or {}
    updates = body.get("settings")
    if isinstance(updates, dict):
        pairs = [(str(k), v) for k, v in updates.items()]
    else:
        key = str(body.get("key") or "").strip()[:80]
        if not key:
            conn.close()
            return jsonify({"ok": False, "error": "Setting name is required."}), 400
        pairs = [(key, body.get("value"))]

    changed = []
    for key, raw_value in pairs:
        key = str(key or "").strip()[:80]
        normalized, error = normalize_setting_value(key, raw_value)
        if error:
            conn.close()
            return jsonify({"ok": False, "error": error}), 400
        old = conn.execute(
            "SELECT setting_value FROM system_settings WHERE setting_key=?", (key,)
        ).fetchone()
        old_value = old["setting_value"] if old else None
        if old_value == normalized:
            continue
        upsert_setting(conn, key, normalized, actor["id"])
        audit(conn, actor, "config_change", "system_setting", key,
              {"value": old_value} if old else None, {"value": normalized})
        changed.append(key)

    if any(key.startswith(("password_", "login_", "session_")) for key in changed):
        apply_session_timeout(conn)

    conn.commit()
    conn.close()
    return jsonify({"ok": True, "changed": changed})


@app.route("/api/admin/audit-logs", methods=["GET"])
@require_roles("system_admin")
def api_admin_audit_logs():
    actor = current_user()
    if not actor:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    if actor.get("role") != "system_admin":
        return jsonify({"ok": False, "error": "System admin access is needed."}), 403
    entity = (request.args.get("entity") or "").strip()[:80]
    action = (request.args.get("action") or "").strip()[:80]
    actor_id = (request.args.get("actor_id") or "").strip()
    start_date = (request.args.get("from") or "").strip()
    end_date = (request.args.get("to") or "").strip()
    try:
        if actor_id:
            actor_id = int(actor_id)
            if actor_id < 1:
                raise ValueError()
        if start_date:
            date.fromisoformat(start_date)
        if end_date:
            date.fromisoformat(end_date)
        if start_date and end_date and end_date < start_date:
            raise ValueError()
    except ValueError:
        return jsonify({"ok": False, "error": "Check the audit filters."}), 400
    where = []
    params = []
    if entity:
        where.append("target_entity=?")
        params.append(entity)
    if action:
        where.append("action=?")
        params.append(action)
    if actor_id:
        where.append("actor_id=?")
        params.append(actor_id)
    if start_date:
        where.append("date(created_at,'+8 hours')>=?")
        params.append(start_date)
    if end_date:
        where.append("date(created_at,'+8 hours')<=?")
        params.append(end_date)
    clause = " WHERE " + " AND ".join(where) if where else ""
    conn = get_db()
    rows = conn.execute(f"SELECT * FROM audit_logs{clause} ORDER BY id DESC LIMIT 200", params).fetchall()
    conn.close()
    if request.args.get("format") == "csv":
        export = io.StringIO()
        writer = csv.writer(export)
        fields = ("created_at", "actor_id", "actor_role", "action", "target_entity", "target_id", "before_summary", "after_summary")
        writer.writerow(fields)
        for row in rows:
            cells = [str(row[field]) if row[field] is not None else "" for field in fields]
            writer.writerow(["'" + cell if cell.lstrip().startswith(("=", "+", "-", "@")) else cell for cell in cells])
        return app.response_class(export.getvalue(), mimetype="text/csv", headers={
            "Content-Disposition": 'attachment; filename="biyahero-audit.csv"',
            "Cache-Control": "private, no-store",
        })
    return jsonify({"ok": True, "logs": [dict(row) for row in rows]})





# ---------------------------------------------------------------------------
# Run
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run Biyahero.")
    parser.add_argument("--host", help="This PC's IPv4 address on the router")
    parser.add_argument("--network", help="Router's IPv4 subnet, for example 192.168.1.0/24")
    parser.add_argument("--cert", help="HTTPS certificate file")
    parser.add_argument("--key", help="HTTPS private key file")
    options = parser.parse_args()
    if any((options.host, options.network, options.cert, options.key)):
        if not all((options.host, options.network, options.cert, options.key)):
            parser.error("Phone access needs --host, --network, --cert, and --key.")
        try:
            host = ip_address(options.host)
            network = ip_network(options.network)
        except ValueError as error:
            parser.error(str(error))
        private_networks = (ip_network("10.0.0.0/8"), ip_network("172.16.0.0/12"),
                            ip_network("192.168.0.0/16"))
        if (network.version != 4 or not any(network.subnet_of(private) for private in private_networks)
                or host not in network or host in (network.network_address, network.broadcast_address)):
            parser.error("Use the PC's private IPv4 address and its router subnet.")
        app.config.update(ROUTER_NETWORK=network, TRUSTED_HOSTS=[str(host)],
                          SESSION_COOKIE_SECURE=True)
        print(f"On your router's Wi-Fi, open https://{host}:5000")
        app.run(host=str(host), port=5000, ssl_context=(options.cert, options.key), debug=False)
    else:
        app.run(host="127.0.0.1", port=5000, debug=True)
