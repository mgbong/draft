"""
app.py  —  Biyahero Flask Backend
===================================
Serves all HTML pages and exposes API endpoints that store
signup / login data in the SQLite database (database/biyahero.db).

Run (local only):
    python app.py

Run (accessible to other devices on the same Wi-Fi):
    python app.py --host
"""

import os
import sys
import socket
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
                  SESSION_COOKIE_SECURE=os.environ.get("BIYAHERO_HTTPS") == "1")
app.config["MAX_CONTENT_LENGTH"] = MAX_FILE_MB * 1024 * 1024

os.makedirs(UPLOAD_FOLDER, exist_ok=True)
REPORT_UPLOADS = os.path.join(UPLOAD_FOLDER, "reports")
os.makedirs(REPORT_UPLOADS, exist_ok=True)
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
COMMUTER_NAV_PAGES = {"routes.html", "updates.html", "report.html", "commuter-profile.html"}
COMMUTER_REDIRECTS = {"plan-trip.html": COMMUTER_PLANNER, "fare-guide.html": COMMUTER_FARES}
ADMIN_DASHBOARD = "/html/AdminDashboard.html"
STAFF_HOME = {"system_admin": ADMIN_DASHBOARD, "route_admin": ADMIN_DASHBOARD}

# ---------------------------------------------------------------------------
# Transit catalog (file + DB). Live data for Plan Trip / search / fares.
# ---------------------------------------------------------------------------
from services.catalog import file_locations, file_lines
from services.trip_coverage import COVERAGE_ERROR, city_at, route_lgus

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


# ---------------------------------------------------------------------------
# Auth helper  — returns the logged-in user dict from session, or None
# ---------------------------------------------------------------------------
def current_user():
    saved = session.get("user")
    if not saved:
        return None
    db = get_db()
    row = db.execute("SELECT id,fullname,email,role,can_manage_routes,is_active,session_epoch FROM users WHERE id=?", (saved.get("id"),)).fetchone()
    db.close()
    if not row or not row["is_active"] or saved.get("session_epoch", 0) != row["session_epoch"]:
        session.clear()
        return None
    user = dict(saved)
    user.update({k: row[k] for k in ("fullname", "email", "role", "can_manage_routes")})
    session["user"] = user
    return user


WRITE_WINDOWS = OrderedDict()
WRITE_LOCK = Lock()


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
            if not row or not row["is_active"]:
                session.clear()
                return jsonify({"ok": False, "error": "This account is not active."}), 401
            user = dict(row)
            user["initials"] = get_initials(user["fullname"])
            session["user"] = {k: user[k] for k in ("id", "fullname", "email", "role", "initials", "can_manage_routes", "session_epoch")}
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

@app.route("/html/<path:filename>")
def serve_html(filename):
    html_dir = os.path.join(BASE_DIR, "html")
    page_path = "/html/" + filename
    if page_path == ADMIN_DASHBOARD or filename in {"staff-route-desk.html", "system-admin.html"}:
        user = current_user()
        if not user:
            return redirect("/html/login.html?" + urlencode({"next": ADMIN_DASHBOARD}))
        if user["role"] not in STAFF_HOME:
            return redirect(COMMUTER_DASHBOARD)
        if page_path != ADMIN_DASHBOARD:
            return redirect(ADMIN_DASHBOARD)
        from services.trip_coverage import TRIP_CITIES
        response = app.make_response(render_template(
            "html/AdminDashboard.html", admin_user=user, lgus=TRIP_CITIES,
            full_admin=user["role"] == "system_admin",
            route_editor=user["role"] == "system_admin" and bool(user["can_manage_routes"]),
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
    if len(password) < 8:
        return jsonify({"ok": False, "error": "Password must be at least 8 characters."}), 400

    pw_hash = generate_password_hash(password)

    try:
        db = get_db()
        try:
            ensure_core_schema(db)
            db.execute(
                "INSERT INTO users (fullname, email, password_hash, role) VALUES (?, ?, ?, 'passenger')",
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
    if row and row["is_active"] and (not row["locked_until"] or row["locked_until"] < now) and check_password_hash(row["password_hash"], password):
        db = get_db()
        db.execute("UPDATE users SET failed_login_count=0, locked_until=NULL WHERE id=?", (row["id"],))
        db.commit()
        db.close()
        user = {"id": row["id"], "fullname": row["fullname"], "email": row["email"],
                "role": row["role"], "can_manage_routes": row["can_manage_routes"], "initials": get_initials(row["fullname"]),
                "created_at": row["created_at"]}
        session["user"] = {**user, "session_epoch": row["session_epoch"]}
        return jsonify({"ok": True, "redirect": STAFF_HOME.get(user["role"], COMMUTER_DASHBOARD), **user})

    if row and row["is_active"]:
        count = row["failed_login_count"] + 1
        locked = datetime.now(timezone.utc) + timedelta(minutes=15) if count >= 5 else None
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
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Not logged in."}), 401

    db  = get_db()
    row = db.execute(
        "SELECT id, fullname, email, contact, role, can_manage_routes, created_at FROM users WHERE id = ? AND is_active=1",
        (user["id"],)
    ).fetchone()
    db.close()

    if not row:
        return jsonify({"ok": False, "error": "User not found."}), 404

    return jsonify({
        "ok":        True,
        "role":      row["role"],
        "can_manage_routes": bool(row["can_manage_routes"]),
        "id":        row["id"],
        "fullname":  row["fullname"],
        "email":     row["email"],
        "contact":   row["contact"],
        "created_at":row["created_at"],
        "initials":  get_initials(row["fullname"]),
    })


# ---------------------------------------------------------------------------
# PROFILE UPDATE  —  POST /api/profile/update
# Commuters can update fullname. Drivers can update fullname + contact.
# Operators can update fullname + contact + company_name.
# Any role can change their password.
# ---------------------------------------------------------------------------
@app.route("/api/profile/update", methods=["POST"])
def profile_update():
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Not logged in."}), 401

    data         = request.get_json(silent=True) or request.form
    fullname     = (data.get("fullname")          or "").strip()
    contact      = (data.get("contact")           or "").strip()
    new_password = (data.get("new_password")      or "").strip()
    current_pw   = (data.get("current_password")  or "").strip()

    if not fullname:
        return jsonify({"ok": False, "error": "Full name is required."}), 400

    db  = get_db()
    row = db.execute("SELECT password_hash FROM users WHERE id=?", (user["id"],)).fetchone()
    if not row:
        db.close()
        return jsonify({"ok": False, "error": "User not found."}), 404

    if new_password:
        if not current_pw or not check_password_hash(row["password_hash"], current_pw):
            db.close()
            return jsonify({"ok": False, "error": "Current password is incorrect."}), 400
        if len(new_password) < 8:
            db.close()
            return jsonify({"ok": False, "error": "New password must be at least 8 characters."}), 400
        db.execute(
            "UPDATE users SET fullname=?, contact=?, password_hash=?, updated_at=datetime('now') WHERE id=?",
            (fullname, contact, generate_password_hash(new_password), user["id"])
        )
    else:
        db.execute(
            "UPDATE users SET fullname=?, contact=?, updated_at=datetime('now') WHERE id=?",
            (fullname, contact, user["id"])
        )

    db.commit()
    db.close()
    session["user"] = {**user, "fullname": fullname, "initials": get_initials(fullname)}
    return jsonify({"ok": True, "message": "Profile updated.",
                    "fullname": fullname, "initials": get_initials(fullname)})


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
        from services.catalog import comparison_mode
        for mode in ("jeepney", "modern_jeepney", "mybus"):
            lines = [line for line in lines_for_plan if comparison_mode(line) == mode]
            mode_routes[mode] = plan(lines, ["jeepney", "modern_jeepney", "bus"])["routes"]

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
    """
    from services import route_info as ri
    history = request.args.get("history") == "1"
    severity = request.args.get("severity") or None
    conn = get_db()
    bundle = ri.list_updates_bundle(conn, history=history, severity=severity)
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
    if not ri.is_staff(user):
        return jsonify({"ok": False, "error": "Route admin access is needed."}), 403
    body = request.get_json(silent=True) or {}
    # Default traffic advisories to a clear non-verified source unless staff sets one
    body.setdefault("source_label", "operator")
    from services.trip_coverage import TRIP_CITIES
    lgu = body.get("lgu") or None
    if lgu is not None and lgu not in TRIP_CITIES:
        return jsonify({"ok": False, "error": COVERAGE_ERROR}), 400
    conn = get_db()
    try:
        report_id = originating_report(conn, body.get("originating_report_id"))
    except ValueError as exc:
        conn.close()
        return jsonify({"ok": False, "error": str(exc)}), 400
    item, err = ri.create_advisory(conn, body, user)
    if item:
        conn.execute("UPDATE ri_advisories SET originating_report_id=?,lgu=? WHERE id=?", (report_id, lgu, item["id"]))
        audit(conn, user, "route_content_edit", "advisory", item["id"], None, body)
        conn.commit()
    conn.close()
    if err:
        return jsonify({"ok": False, "error": err}), 400
    return jsonify({"ok": True, "advisory": item})


@app.route("/api/staff/reroutes", methods=["POST"])
def api_staff_create_reroute():
    """Create a verified route change (path/stop detour). Admins publish immediately."""
    from services import route_info as ri
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    if not ri.is_staff(user):
        return jsonify({"ok": False, "error": "Route admin access is needed."}), 403
    body = request.get_json(silent=True) or {}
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
def api_staff_review():
    from services import route_info as ri
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    if not ri.is_admin(user):
        return jsonify({"ok": False, "error": "Route admin access is needed."}), 403
    body = request.get_json(silent=True) or {}
    conn = get_db()
    ok, msg = ri.review_entity(
        conn,
        body.get("entity_type"),
        int(body.get("entity_id", 0)),
        bool(body.get("approve")),
        user,
        body.get("note") or "",
        expected_updated_at=body.get("expected_updated_at"),
    )
    if ok:
        audit(conn, user, "route_review", body.get("entity_type", "route_content"), body.get("entity_id"), None,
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
    user = current_user()
    if not user:
        return None, (jsonify({"ok": False, "error": "Please log in."}), 401)
    if not (user.get("role") == "system_admin" and user.get("can_manage_routes")):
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
    now = __import__("services.route_info", fromlist=["utc_now"]).utc_now()
    try:
        cur = conn.execute("""INSERT INTO ri_routes(code,name,mode,operator_name,terminal_start,terminal_end,hours_from,hours_to,frequency_min,fare_reference,status,verified,updated_at,created_at,created_by_role,created_by_name,description)
          VALUES(?,?,?,?,?,?,?,?,?,?, 'draft',0,?,?,?,?,?)""", (code,name,mode,str(body.get("operator_name") or "")[:120],str(body.get("terminal_start") or "")[:160],str(body.get("terminal_end") or "")[:160],str(body.get("hours_from") or "")[:20],str(body.get("hours_to") or "")[:20],body.get("frequency_min"),str(body.get("fare_reference") or "")[:500],now,now,user["role"],user["fullname"],str(body.get("description") or "")[:2000]))
    except sqlite3.IntegrityError:
        conn.close()
        return jsonify({"ok": False, "error": "That route code is already in use."}), 409
    audit(conn, user, "route_content_edit", "route", cur.lastrowid, None, {"code": code, "name": name, "status": "draft"})
    conn.commit()
    conn.close()
    return jsonify({"ok": True, "id": cur.lastrowid}), 201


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
        fields = ("name", "mode", "operator_name", "terminal_start", "terminal_end", "hours_from", "hours_to", "frequency_min", "fare_reference", "description", "source_url", "effective_date", "direction")
        values = {field: body.get(field, row[field]) for field in fields}
        values["name"] = str(values["name"] or "").strip()[:120]
        values["description"] = str(values["description"] or "")[:2000]
        if not values["name"] or values["mode"] not in {"jeepney", "modern_jeepney", "bus"}:
            conn.close()
            return jsonify({"ok": False, "error": "Add a route name and valid travel type."}), 400
        try:
            if values["source_url"] and urlsplit(values["source_url"]).scheme not in {"https", "http"}:
                raise ValueError
            if values["effective_date"]:
                date.fromisoformat(values["effective_date"])
            else:
                values["effective_date"] = None
            if values["direction"] not in {"bidirectional", "loop", "one_way"}:
                raise ValueError
        except (TypeError, ValueError):
            conn.close()
            return jsonify({"ok": False, "error": "Check the source link, effective date, and direction."}), 400
        conn.execute("UPDATE ri_routes SET " + ",".join(f"{field}=?" for field in fields)
                     + ",updated_at=? WHERE id=?", (*values.values(), datetime.now(timezone.utc).isoformat(), route_id))
        after = {**before, **values}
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
    if not isinstance(stop_ids, list) or not 2 <= len(stop_ids) <= 100:
        return jsonify({"ok": False, "error": "Choose 2 to 100 stops in travel order."}), 400
    try:
        stop_ids = [int(value) for value in stop_ids]
    except (TypeError, ValueError):
        return jsonify({"ok": False, "error": "Stop ids must be numbers."}), 400
    if len(set(stop_ids)) != len(stop_ids):
        return jsonify({"ok": False, "error": "Each stop can appear only once."}), 400
    conn = get_db()
    route = conn.execute("SELECT id FROM ri_routes WHERE id=?", (route_id,)).fetchone()
    stops = conn.execute("SELECT id,lat,lng FROM ri_stops WHERE id IN (%s)" % ",".join("?" for _ in stop_ids), stop_ids).fetchall()
    available = {r["id"] for r in stops}
    if not route or available != set(stop_ids):
        conn.close()
        return jsonify({"ok": False, "error": "Choose an existing route and valid stops."}), 400
    if not route_lgus(stops):
        conn.close()
        return jsonify({"ok": False, "error": COVERAGE_ERROR}), 400
    before = [r[0] for r in conn.execute("SELECT stop_id FROM ri_route_stops WHERE route_id=? ORDER BY stop_order", (route_id,)).fetchall()]
    conn.execute("DELETE FROM ri_route_stops WHERE route_id=?", (route_id,))
    conn.executemany("INSERT INTO ri_route_stops(route_id,stop_id,stop_order) VALUES(?,?,?)", [(route_id, stop_id, order) for order, stop_id in enumerate(stop_ids, 1)])
    audit(conn, user, "route_content_edit", "route_stops", route_id, {"stop_ids": before}, {"stop_ids": stop_ids})
    conn.commit()
    conn.close()
    return jsonify({"ok": True, "stop_ids": stop_ids})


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
        return jsonify({"ok": False, "error": COVERAGE_ERROR}), 400
    cur = conn.execute("INSERT INTO ri_stops(name,lat,lng,city,barangay,landmark) VALUES(?,?,?,?,?,?)", (name,lat,lng,city,str(body.get("barangay") or "")[:80],str(body.get("landmark") or "")[:160]))
    audit(conn, user, "route_content_edit", "stop", cur.lastrowid, None, {"name": name, "lat": lat, "lng": lng})
    conn.commit()
    conn.close()
    return jsonify({"ok": True, "id": cur.lastrowid}), 201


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
                return jsonify({"ok": False, "error": COVERAGE_ERROR}), 400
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
    from services.route_info import is_staff
    user = current_user()
    if not is_staff(user):
        return jsonify({"ok": False, "error": "Staff access is needed."}), 403 if user else 401
    conn = get_db()
    selected_id = request.args.get("advisory", type=int)
    advisories = [dict(row) for row in conn.execute(
        "SELECT * FROM ri_advisories ORDER BY CASE WHEN id=? THEN 0 ELSE 1 END,id DESC LIMIT 300",
        (selected_id,),
    ).fetchall()]
    reroutes = [dict(row) for row in conn.execute("SELECT * FROM ri_reroutes ORDER BY id DESC LIMIT 300").fetchall()]
    conn.close()
    return jsonify({"ok": True, "advisories": advisories, "reroutes": reroutes})


@app.route("/api/staff/updates/<entity_type>/<int:entity_id>", methods=["PUT", "DELETE"])
@app.route("/api/admin/advisories/<entity_type>/<int:entity_id>", methods=["PUT", "DELETE"])
def api_staff_update_detail(entity_type, entity_id):
    from services.route_info import is_staff
    user = current_user()
    if not is_staff(user):
        return jsonify({"ok": False, "error": "Staff access is needed."}), 403 if user else 401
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
        conn.execute("UPDATE ri_fare_rules SET effective_to=COALESCE(effective_to,CASE WHEN date('now') < effective_from THEN effective_from ELSE date('now') END) WHERE id=?", (fare_id,))
        after = {**before, "effective_to": row["effective_to"] or "closed today"}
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
@require_roles("route_admin", "system_admin")
def api_admin_overview():
    from services import route_info as ri
    from services.trip_coverage import TRIP_CITIES, route_record_lgus
    conn = get_db()
    try:
        articles = ri.list_published_routes(conn)
        counts = dict(conn.execute("""SELECT
          (SELECT COUNT(*) FROM ur_reports WHERE status='pending') AS pending_reports,
          (SELECT COUNT(*) FROM ur_reports WHERE status='resolved'
            AND datetime(updated_at) >= datetime('now','-7 days')) AS resolved_reports,
          (SELECT COUNT(*) FROM users WHERE role='passenger') AS commuters""").fetchone())
        notices = ri.list_active_advisories(conn)
        counts.update(active_advisories=len(notices), published_routes=len(articles),
                      unverified_routes=sum(not article["verified"] for article in articles))
        areas = route_record_lgus(conn)
        verified_ids = {article["id"] for article in articles if article["verified"] and not article["stale_warning"]}
        records = conn.execute("""SELECT id,mode,confidence FROM ri_routes
            WHERE status IN ('published','draft','pending_review')""").fetchall()
        coverage = []
        for lgu in TRIP_CITIES:
            routes = [row for row in records if lgu in areas.get(row["id"], [])]
            verified = sum(row["id"] in verified_ids for row in routes)
            conflicting = sum(row["confidence"] == "conflicting" and row["id"] not in verified_ids for row in routes)
            coverage.append({"lgu": lgu, "verified": verified, "conflicting": conflicting,
                             "unverified": len(routes) - verified - conflicting,
                             "modes": {mode: sum(route["mode"] == mode for route in routes)
                                       for mode in ("jeepney", "modern_jeepney", "bus")}})
        pending = conn.execute("""SELECT id,ref_code,created_at FROM ur_reports
            WHERE status='pending' ORDER BY created_at LIMIT 5""").fetchall()
        activity = []
        if request.current_user["role"] == "system_admin":
            activity = conn.execute("""SELECT action,target_entity,created_at FROM audit_logs
                ORDER BY id DESC LIMIT 8""").fetchall()
        attention = {
            "can_review": ri.is_staff(request.current_user),
            "reports": [dict(row) for row in pending],
            "routes": [{"id": row["id"], "code": row["code"], "name": row["name"]} for row in articles
                       if row["stale_warning"] or not row["verified"]][:8],
            "advisories": sorted(
                [notice for notice in notices if notice["ends_at"]],
                key=lambda notice: notice["ends_at"],
            )[:5],
        }
        coverage.sort(key=lambda area: area["verified"] > 0)
        return jsonify({"ok": True, "counts": counts, "coverage": coverage, "attention": attention,
                        "activity": [dict(row) for row in activity]})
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
    if status not in {"under_review", "approved", "rejected", "resolved", "needs_more_info"}:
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


@app.route("/api/admin/users", methods=["GET"])
@require_roles("system_admin")
def api_admin_users():
    user = current_user()
    if not user:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    if user.get("role") != "system_admin":
        return jsonify({"ok": False, "error": "System admin access is needed."}), 403
    conn = get_db()
    rows = conn.execute("""SELECT id,fullname,email,username,role,is_active,can_manage_routes,created_at,
         (SELECT COUNT(*) FROM ur_reports r WHERE r.user_id=users.id) AS report_count
         FROM users ORDER BY id""").fetchall()
    conn.close()
    return jsonify({"ok": True, "users": [dict(row) for row in rows]})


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
                session_epoch=session_epoch+1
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
    conn.execute("BEGIN IMMEDIATE")
    row = conn.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
    if not row:
        conn.close()
        return jsonify({"ok": False, "error": "User not found."}), 404
    before = {k: row[k] for k in ("role", "is_active", "can_manage_routes")}
    role = body.get("role", row["role"])
    active = body.get("is_active", row["is_active"])
    grant = body.get("can_manage_routes", row["can_manage_routes"])
    if role not in {"passenger", "route_admin", "system_admin"} or active not in (0, 1, False, True) or grant not in (0, 1, False, True):
        conn.close()
        return jsonify({"ok": False, "error": "Choose a valid role or account setting."}), 400
    if grant and role != "system_admin":
        conn.close()
        return jsonify({"ok": False, "error": "Route access grants are only for system admins."}), 400
    if user_id == actor["id"] and (role != row["role"] or not active):
        conn.close()
        return jsonify({"ok": False, "error": "You cannot change your own role."}), 400
    if row["role"] == "system_admin" and (role != "system_admin" or not active):
        count = conn.execute("SELECT COUNT(*) FROM users WHERE role='system_admin' AND is_active=1").fetchone()[0]
        if count <= 1:
            conn.close()
            return jsonify({"ok": False, "error": "Keep at least one active system admin."}), 400
    after = {"role": role, "is_active": int(bool(active)), "can_manage_routes": int(bool(grant))}
    conn.execute("UPDATE users SET role=?,is_active=?,can_manage_routes=?,updated_at=datetime('now') WHERE id=?",
                 (role, after["is_active"], after["can_manage_routes"], user_id))
    action = "role_change" if role != row["role"] else ("account_status" if active != row["is_active"] else "permissions_change")
    audit(conn, actor, action, "user", user_id, before, after)
    conn.commit()
    conn.close()
    return jsonify({"ok": True, "user": {"id": user_id, **after}})


@app.route("/api/admin/settings", methods=["GET", "PUT"])
@require_roles("system_admin")
def api_admin_settings():
    actor = current_user()
    if not actor:
        return jsonify({"ok": False, "error": "Please log in."}), 401
    if actor.get("role") != "system_admin":
        return jsonify({"ok": False, "error": "System admin access is needed."}), 403
    conn = get_db()
    if request.method == "GET":
        rows = conn.execute("SELECT setting_key,setting_value,updated_at FROM system_settings ORDER BY setting_key").fetchall()
        conn.close()
        return jsonify({"ok": True, "settings": [dict(row) for row in rows]})
    body = request.get_json(silent=True) or {}
    key, value = str(body.get("key") or "").strip()[:80], str(body.get("value") or "").strip()[:500]
    if not key:
        conn.close()
        return jsonify({"ok": False, "error": "Setting name is required."}), 400
    old = conn.execute("SELECT setting_value FROM system_settings WHERE setting_key=?", (key,)).fetchone()
    conn.execute("INSERT INTO system_settings(setting_key,setting_value,updated_by) VALUES(?,?,?) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_by=excluded.updated_by,updated_at=datetime('now')",
                 (key, value, actor["id"]))
    audit(conn, actor, "config_change", "system_setting", key,
          {"value": old[0]} if old else None, {"value": value})
    conn.commit()
    conn.close()
    return jsonify({"ok": True})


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
    lan_mode = "--host" in sys.argv
    host = "0.0.0.0" if lan_mode else "127.0.0.1"

    print("\n" + "=" * 50)
    print("  Biyahero is running!")
    print("=" * 50)
    if lan_mode:
        try:
            local_ip = socket.gethostbyname(socket.gethostname())
        except Exception:
            local_ip = "<your-ip>"
        print(f"  Local:   http://127.0.0.1:5000")
        print(f"  Network: http://{local_ip}:5000")
        print("\n  Other devices on the same Wi-Fi can use the Network URL.")
    else:
        print(f"  Open:    http://127.0.0.1:5000")
        print("\n  Tip: run  python app.py --host  to share with other devices.")
    print("=" * 50)
    print("  Do NOT open HTML files with Live Server — use the URL above.")
    print("=" * 50 + "\n")

    app.run(debug=False, host=host, port=5000)
80
