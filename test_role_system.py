"""Role and reviewed-report checks for the Flask app (stdlib unittest)."""
import os
import sqlite3
import tempfile
import unittest

from werkzeug.security import generate_password_hash

_boot_db = tempfile.TemporaryDirectory()
_old_db_env = os.environ.get("BIYAHERO_DB_PATH")
os.environ["BIYAHERO_DB_PATH"] = os.path.join(_boot_db.name, "boot.sqlite")
import app as server
if _old_db_env is None:
    os.environ.pop("BIYAHERO_DB_PATH", None)
else:
    os.environ["BIYAHERO_DB_PATH"] = _old_db_env
from database.role_migrations import apply_role_migrations


class RoleSystemTests(unittest.TestCase):
    def setUp(self):
        self.old_db_path = server.DB_PATH
        self.temp_dir = tempfile.TemporaryDirectory()
        server.DB_PATH = os.path.join(self.temp_dir.name, "roles.sqlite")
        conn = server.get_db()
        server.ensure_core_schema(conn)
        from services.route_info import ensure_schema
        ensure_schema(conn, server.ROUTE_INFO_SCHEMA)
        apply_role_migrations(conn)
        for name, role in (("Pat Passenger", "passenger"), ("Rae Route", "route_admin"), ("Sam System", "system_admin")):
            conn.execute("INSERT INTO users(fullname,email,password_hash,role) VALUES(?,?,?,?)",
                         (name, f"{role}@test.local", generate_password_hash("test-password-123"), role))
        conn.commit()
        conn.close()
        self.client = server.app.test_client()

    def tearDown(self):
        server.DB_PATH = self.old_db_path
        self.temp_dir.cleanup()

    def sign_in(self, role):
        conn = server.get_db()
        user_id = conn.execute("SELECT id FROM users WHERE role=?", (role,)).fetchone()[0]
        conn.close()
        with self.client.session_transaction() as state:
            state["user"] = {"id": user_id, "role": role, "fullname": role, "email": f"{role}@test.local"}
        return user_id

    def test_system_admin_endpoints_need_login_and_right_role(self):
        self.assertEqual(self.client.get("/api/admin/users").status_code, 401)
        self.sign_in("passenger")
        self.assertEqual(self.client.get("/api/admin/users").status_code, 403)
        self.sign_in("system_admin")
        self.assertEqual(self.client.get("/api/admin/users").status_code, 200)

    def test_system_admin_settings_are_saved_and_audited(self):
        self.sign_in("system_admin")
        changed = self.client.put("/api/admin/settings", json={"key": "saved_routes_enabled", "value": "true"})
        self.assertEqual(changed.status_code, 200)
        settings = self.client.get("/api/admin/settings").get_json()["settings"]
        self.assertIn({"setting_key": "saved_routes_enabled", "setting_value": "true", "updated_at": settings[0]["updated_at"]}, settings)
        conn = server.get_db()
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM audit_logs WHERE action='config_change'").fetchone()[0], 1)
        conn.close()
        filtered = self.client.get("/api/admin/audit-logs?action=config_change")
        self.assertEqual(len(filtered.get_json()["logs"]), 1)
        invalid_filter = self.client.get("/api/admin/audit-logs?from=tomorrow")
        self.assertEqual(invalid_filter.status_code, 400)

    def test_login_keeps_one_passenger_role(self):
        result = self.client.post("/api/login", json={"email": "passenger@test.local", "password": "test-password-123"})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.get_json()["role"], "passenger")
        self.assertEqual(result.get_json()["redirect"], "/html/CommuterDashboard.html")
        failed = self.client.post("/api/login", json={"email": "passenger@test.local", "password": "wrong"})
        self.assertEqual(failed.status_code, 401)

    def test_commuter_dashboard_is_private_to_passengers(self):
        path = "/html/CommuterDashboard.html"
        guest = self.client.get(path)
        self.assertEqual(guest.status_code, 302)
        self.assertEqual(guest.location, "/html/login.html?next=%2Fhtml%2FCommuterDashboard.html")
        planner = self.client.get("/html/plan-trip.html")
        self.addCleanup(planner.close)
        self.assertEqual(planner.status_code, 200)
        self.sign_in("route_admin")
        self.assertEqual(self.client.get(path).location, server.STAFF_HOME["route_admin"])
        self.sign_in("system_admin")
        self.assertEqual(self.client.get(path).location, server.STAFF_HOME["system_admin"])
        self.sign_in("passenger")
        dashboard = self.client.get(path)
        self.addCleanup(dashboard.close)
        self.assertEqual(dashboard.status_code, 200)
        self.assertIn("no-store", dashboard.headers["Cache-Control"])
        self.assertIn(b"Saved and recent trips", dashboard.data)

    def test_commuter_trip_history_uses_the_session_owner(self):
        path = "/api/commuter/recent-trips"
        self.assertEqual(self.client.get(path).status_code, 401)
        self.sign_in("system_admin")
        self.assertEqual(self.client.get(path).status_code, 403)
        passenger_id = self.sign_in("passenger")
        conn = server.get_db()
        other_id = conn.execute(
            "INSERT INTO users(fullname,email,password_hash) VALUES(?,?,?)",
            ("Other Passenger", "other@test.local", generate_password_hash("test-password-123")),
        ).lastrowid
        conn.commit()
        conn.close()
        trip = {
            "from": {"name": "IT Park", "lat": 10.33, "lng": 123.91},
            "to": {"name": "Ayala Center Cebu", "lat": 10.32, "lng": 123.90},
            "user_id": other_id,
        }
        self.assertEqual(self.client.post(path, json={"from": []}).status_code, 400)
        self.assertEqual(self.client.post(path, json=trip).status_code, 200)
        self.assertEqual(self.client.post(path, json=trip).status_code, 200)
        self.assertEqual(self.client.post(path, json={**trip, "kind": "saved"}).status_code, 200)
        records = self.client.get(path).get_json()["trips"]
        self.assertEqual([record["kind"] for record in records], ["saved", "recent"])
        with self.client.session_transaction() as state:
            state["user"] = {"id": other_id}
        self.assertNotEqual(other_id, passenger_id)
        self.assertEqual(self.client.get(path).get_json()["trips"], [])

    def test_commuter_planner_has_account_navigation_and_keeps_trip_inputs(self):
        path = "/html/commuter-plan-trip.html"
        trip = "?from=Colon+Street&to=SM+City+Cebu&search=1"
        guest = self.client.get(path + trip)
        self.assertEqual(guest.status_code, 302)
        self.assertIn("next=%2Fhtml%2Fcommuter-plan-trip.html%3Ffrom%3DColon%2BStreet", guest.location)
        public = self.client.get("/html/plan-trip.html")
        self.assertEqual(public.status_code, 200)
        self.assertIn(b'class="landing-login" href="/html/login.html"', public.data)
        self.sign_in("route_admin")
        self.assertEqual(self.client.get(path).location, server.STAFF_HOME["route_admin"])
        self.sign_in("passenger")
        self.assertEqual(self.client.get("/html/plan-trip.html" + trip).location, path + trip)
        planner = self.client.get(path + trip)
        self.assertEqual(planner.status_code, 200)
        self.assertIn(b'href="CommuterDashboard.html"', planner.data)
        self.assertIn(b'href="commuter-plan-trip.html" aria-current="page"', planner.data)
        self.assertIn(b'id="trip-search-form"', planner.data)
        self.assertNotIn(b'class="landing-login"', planner.data)

    def test_commuter_home_link_is_visible_on_feature_pages(self):
        pages = ("routes.html", "fare-guide.html", "updates.html", "report.html", "commuter-profile.html")
        for page in pages:
            with self.subTest(page=page, role="guest"):
                response = self.client.get("/html/" + page)
                self.assertEqual(response.status_code, 200)
                self.assertNotIn(b'class="commuter-account"', response.data)
        self.sign_in("passenger")
        for page in pages:
            with self.subTest(page=page, role="passenger"):
                response = self.client.get("/html/" + page, follow_redirects=True)
                self.assertEqual(response.status_code, 200)
                self.assertIn(b'href="CommuterDashboard.html">Home</a>', response.data)
                self.assertIn(b'class="commuter-account"', response.data)

    def test_routes_links_to_commuter_fares(self):
        path = "/html/commuter-fares.html"
        self.assertEqual(self.client.get(path).status_code, 302)
        self.sign_in("passenger")
        routes = self.client.get("/html/routes.html")
        self.assertIn(b'href="commuter-fares.html">Fares</a>', routes.data)
        self.assertEqual(self.client.get("/html/fare-guide.html").location, path)
        fares = self.client.get(path)
        self.assertEqual(fares.status_code, 200)
        self.assertIn(b'href="CommuterDashboard.html">Home</a>', fares.data)
        self.assertIn(b'id="fare-form"', fares.data)

    def test_public_me_endpoint_keeps_admin_role_and_route_access(self):
        admin_id = self.sign_in("system_admin")
        conn = server.get_db()
        conn.execute("UPDATE users SET can_manage_routes=1 WHERE id=?", (admin_id,))
        conn.commit()
        conn.close()
        response = self.client.get("/api/me")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["role"], "system_admin")
        self.assertTrue(response.get_json()["can_manage_routes"])

    def test_system_admin_route_access_needs_explicit_grant(self):
        admin_id = self.sign_in("system_admin")
        self.assertEqual(self.client.get("/api/staff/routes").status_code, 403)
        changed = self.client.patch(f"/api/admin/users/{admin_id}", json={"can_manage_routes": True})
        self.assertEqual(changed.status_code, 200)
        self.assertEqual(self.client.get("/api/staff/routes").status_code, 200)

    def test_route_access_cannot_be_granted_to_passengers(self):
        self.sign_in("system_admin")
        conn = server.get_db()
        passenger_id = conn.execute("SELECT id FROM users WHERE role='passenger'").fetchone()[0]
        conn.close()
        result = self.client.patch(f"/api/admin/users/{passenger_id}", json={"can_manage_routes": True})
        self.assertEqual(result.status_code, 400)

    def test_last_system_admin_and_self_role_change_are_blocked(self):
        admin_id = self.sign_in("system_admin")
        result = self.client.patch(f"/api/admin/users/{admin_id}", json={"role": "passenger"})
        self.assertEqual(result.status_code, 400)
        conn = server.get_db()
        conn.execute("INSERT INTO users(fullname,email,password_hash,role) VALUES('Second','second@test.local','x','system_admin')")
        conn.commit()
        second_id = conn.execute("SELECT id FROM users WHERE email='second@test.local'").fetchone()[0]
        conn.close()
        result = self.client.patch(f"/api/admin/users/{second_id}", json={"role": "route_admin"})
        self.assertEqual(result.status_code, 200)
        conn = server.get_db()
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM audit_logs WHERE action='role_change'").fetchone()[0], 1)
        with self.assertRaises(sqlite3.DatabaseError):
            conn.execute("DELETE FROM audit_logs")
        conn.close()

    def test_system_admin_can_create_staff_account_with_temp_password(self):
        self.sign_in("system_admin")
        created = self.client.post("/api/admin/users", json={
            "fullname": "Route Desk Lead",
            "email": "route.lead@test.local",
            "username": "routelead",
            "role": "route_admin",
        })
        self.assertEqual(created.status_code, 201)
        body = created.get_json()
        self.assertTrue(body["ok"])
        self.assertTrue(body["temporary_password"])
        self.assertEqual(body["user"]["role"], "route_admin")
        self.assertEqual(body["user"]["status"], "pending")
        listing = self.client.get("/api/admin/users").get_json()
        match = next(user for user in listing["users"] if user["email"] == "route.lead@test.local")
        self.assertEqual(match["account_status"], "pending")
        self.assertTrue(match["permissions"]["can_manage_routes_stops"])
        self.assertFalse(match["permissions"]["can_edit_settings"])
        denied = self.client.post("/api/login", json={"email": "route.lead@test.local", "password": body["temporary_password"]})
        self.assertEqual(denied.status_code, 403)
        approved = self.client.patch(f"/api/admin/users/{match['id']}", json={"account_status": "approved"})
        self.assertEqual(approved.status_code, 200)
        overview = self.client.get("/api/admin/overview").get_json()
        self.assertGreaterEqual(overview["counts"]["pending_accounts"], 0)
        self.assertIn("approved_accounts", overview["counts"])

    def test_report_form_validation_and_private_followup(self):
        payload = {
            "category": "incorrect_stop", "route_code": "01K", "stop_name": "Pier 1",
            "description": "The boarding point has moved beside Fort San Pedro.",
            "contact": "commuter@example.com",
        }
        self.assertEqual(self.client.post("/api/reports", json=payload).status_code, 401)
        self.sign_in("passenger")
        for invalid in (
            {"route_code": "", "stop_name": ""},
            {"description": "x" * 401},
            {"contact": "invalid contact"},
        ):
            self.assertEqual(self.client.post("/api/reports", json=payload | invalid).status_code, 400)

        response = self.client.post("/api/reports", json=payload)
        self.assertEqual(response.status_code, 200, response.get_data(as_text=True))
        report_id = response.get_json()["report"]["id"]
        report = self.client.get("/api/reports/mine").get_json()["reports"][0]
        self.assertEqual(report["followup_contact"], payload["contact"])
        self.assertEqual(report["timeline"][0]["to"], "pending")
        self.assertEqual(self.client.post("/api/reports", json=payload).status_code, 409)

        conn = server.get_db()
        other_id = conn.execute(
            "INSERT INTO users(fullname,email,password_hash,role) VALUES(?,?,?,?)",
            ("Another Passenger", "another@test.local", generate_password_hash("test-password-123"), "passenger"),
        ).lastrowid
        conn.commit()
        conn.close()
        with self.client.session_transaction() as state:
            state["user"] = {"id": other_id}
        self.assertEqual(self.client.get("/api/reports/mine").get_json()["reports"], [])
        self.assertEqual(self.client.get(f"/api/reports/{report_id}").status_code, 403)
        similar = self.client.post("/api/reports", json=payload)
        self.assertEqual(similar.status_code, 409)
        self.assertNotIn("similar", similar.get_json())

    def test_report_review_does_not_edit_published_route(self):
        passenger_id = self.sign_in("passenger")
        conn = server.get_db()
        conn.execute("INSERT INTO ri_routes(code,name,mode,status,updated_at,created_at) VALUES('T1','Original line','jeepney','published','now','now')")
        conn.commit()
        conn.close()
        with self.client.session_transaction() as state:
            state["user"] = {"id": passenger_id, "role": "passenger", "fullname": "Pat Passenger", "email": "passenger@test.local"}
        report = self.client.post("/api/reports", json={"category": "route_change", "route_code": "T1", "description": "The route path shown has changed near the terminal."})
        self.assertEqual(report.status_code, 200, report.get_data(as_text=True))
        report_id = report.get_json()["report"]["id"]
        self.sign_in("route_admin")
        started = self.client.post(f"/api/staff/reports/{report_id}/review", json={"status": "under_review"})
        self.assertEqual(started.status_code, 200, started.get_data(as_text=True))
        reviewed = self.client.post(f"/api/staff/reports/{report_id}/review", json={"status": "approved", "review_notes": "Checked against the source."})
        self.assertEqual(reviewed.status_code, 200, reviewed.get_data(as_text=True))
        conn = server.get_db()
        self.assertEqual(tuple(conn.execute("SELECT name,status FROM ri_routes WHERE code='T1'").fetchone()), ("Original line", "published"))
        self.assertEqual(conn.execute("SELECT status FROM ur_reports WHERE id=?", (report_id,)).fetchone()[0], "approved")
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM audit_logs WHERE action='report_review'").fetchone()[0], 2)
        conn.close()

    def test_route_admin_cannot_manage_system_accounts(self):
        self.sign_in("route_admin")
        self.assertEqual(self.client.get("/api/admin/users").status_code, 403)
        self.assertEqual(self.client.get("/api/admin/settings").status_code, 403)
        self.assertEqual(self.client.get("/api/admin/reports").status_code, 200)

    def test_route_admin_can_manage_routes_stops_and_fares(self):
        self.sign_in("route_admin")
        self.assertEqual(self.client.get("/api/staff/routes").status_code, 200)
        self.assertEqual(self.client.get("/api/staff/overview").status_code, 200)
        desk = self.client.get("/html/RouteAdminDashboard.html")
        self.assertEqual(desk.status_code, 200)
        self.assertIn(b"Route management", desk.data)
        created = self.client.post("/api/staff/routes", json={
            "code": "RA1", "name": "Route Admin Line", "mode": "jeepney",
            "description": "Managed by route admin.", "source_url": "https://example.com/source",
            "terminal_start": "Colon", "terminal_end": "Ayala",
        })
        self.assertEqual(created.status_code, 201, created.get_data(as_text=True))
        self.assertEqual(self.client.get("/api/admin/fares").status_code, 200)

    def test_staff_advisory_from_report_reaches_guest_feed_and_report_owner(self):
        self.assertEqual(self.client.get("/html/AdminDashboard.html").status_code, 302)
        self.sign_in("passenger")
        response = self.client.post("/api/reports", json={
            "category": "service_disruption", "stop_name": "Pardo",
            "description": "Traffic near the stop is being diverted today.",
        })
        report_id = response.json["report"]["id"]
        self.assertEqual(self.client.get("/html/AdminDashboard.html").location, server.COMMUTER_DASHBOARD)
        self.sign_in("route_admin")
        self.assertEqual(self.client.get("/html/AdminDashboard.html").location, server.STAFF_HOME["route_admin"])
        desk = self.client.get("/html/RouteAdminDashboard.html")
        self.addCleanup(desk.close)
        self.assertEqual(desk.status_code, 200)
        legacy = self.client.get("/html/staff-route-desk.html")
        self.assertEqual(legacy.status_code, 302)
        path = f"/api/admin/reports/{report_id}"
        self.assertEqual(self.client.patch(path, json={"status": "under_review"}).status_code, 200)
        self.assertEqual(self.client.patch(path, json={
            "status": "needs_more_info", "review_notes": "Please confirm the exact stop.",
        }).status_code, 200)
        self.assertEqual(self.client.patch(path, json={
            "status": "approved", "review_notes": "Confirmed with staff in the area.",
        }).status_code, 200)
        draft = self.client.post(path + "/convert", json={"target": "advisory"}).json["draft"]
        # Route desk submits a draft; System Admin Approve publishes it to the guest feed.
        submitted = self.client.post("/api/staff/advisories", json={
            "originating_report_id": draft["originating_report_id"], "title": "Pardo traffic diversion",
            "description": draft["description"], "advisory_type": "road_closure",
            "severity": "info", "starts_at": "2000-01-01T00:00:00+00:00",
            "lgu": "Cebu City", "scope": "route_ops",
        })
        self.assertEqual(submitted.status_code, 200, submitted.get_data(as_text=True))
        advisory_id = submitted.get_json()["advisory"]["id"]
        self.assertEqual(submitted.get_json()["advisory"]["status"], "draft")
        self.sign_in("system_admin")
        approved = self.client.post("/api/admin/live-updates/review", json={
            "entity_type": "advisory", "entity_id": advisory_id, "approve": True,
            "note": "Approved for riders.",
        })
        self.assertEqual(approved.status_code, 200, approved.get_data(as_text=True))
        self.sign_in("passenger")
        self.assertEqual(self.client.get("/api/reports/mine").json["reports"][0]["status"], "published")
        self.client.post("/api/logout")
        feed = self.client.get("/api/updates").json["traffic_advisories"]
        self.assertTrue(any(item["title"] == "Pardo traffic diversion" for item in feed))

    def test_system_admin_can_manage_routes_stops_and_fares(self):
        admin_id = self.sign_in("system_admin")
        self.assertEqual(self.client.patch(f"/api/admin/users/{admin_id}", json={"can_manage_routes": True}).status_code, 200)
        created = self.client.post("/api/staff/routes", json={"code": "R7", "name": "Harbor Line", "mode": "jeepney", "description": "A local test route."})
        self.assertEqual(created.status_code, 201, created.get_data(as_text=True))
        route_id = created.get_json()["id"]
        changed = self.client.put(f"/api/staff/routes/{route_id}", json={"description": "Updated after review."})
        self.assertEqual(changed.status_code, 200, changed.get_data(as_text=True))
        stop = self.client.post("/api/staff/stops", json={"name": "Test terminal", "lat": 10.3, "lng": 123.9})
        self.assertEqual(stop.status_code, 201, stop.get_data(as_text=True))
        stop_id = stop.get_json()["id"]
        second = self.client.post("/api/staff/stops", json={"name": "Second terminal", "lat": 10.304, "lng": 123.9})
        self.assertEqual(second.status_code, 201, second.get_data(as_text=True))
        invalid_stop = self.client.post("/api/staff/stops", json={"name": "Airport", "lat": 10.3074, "lng": 123.9794})
        self.assertEqual(invalid_stop.status_code, 400)
        linked = self.client.put(f"/api/staff/routes/{route_id}/stops", json={"stop_ids": [stop_id, second.json["id"]]})
        self.assertEqual(linked.status_code, 200, linked.get_data(as_text=True))
        invalid_fare = self.client.post("/api/staff/fares", json={"mode": "jeepney", "model": "fixed", "effective_from": "2026-01-01", "source": "Test source", "verified_at": "2026-01-01"})
        self.assertEqual(invalid_fare.status_code, 400)
        fare = self.client.post("/api/staff/fares", json={"mode": "jeepney", "model": "fixed", "fixed_fare": 15, "effective_from": "2026-01-01", "source": "Test source", "verified_at": "2026-01-01"})
        self.assertEqual(fare.status_code, 201, fare.get_data(as_text=True))
        conn = server.get_db()
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM audit_logs WHERE target_entity IN ('route','stop','route_stops','fare_rule')").fetchone()[0], 6)
        conn.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
