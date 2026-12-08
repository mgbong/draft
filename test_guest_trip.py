"""Guest trip API checks with an isolated copy of the Flask app and SQLite schema."""

import runpy
import shutil
import tempfile
import unittest
from pathlib import Path


class GuestTripTest(unittest.TestCase):
    def setUp(self):
        workspace = Path(__file__).resolve().parent
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        for path in ("app.py", "database/schema.sql", "database/route_info_schema.sql",
                     "html/plan-trip.html", "html/partials/guest-header.html"):
            destination = root / path
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(workspace / path, destination)
        module = runpy.run_path(str(root / "app.py"))
        self.client = module["app"].test_client()
        self.db = module["get_db"]()
        self.addCleanup(self.db.close)
        self.start = self.client.get("/api/locations?q=colon%20street").get_json()["results"][0]
        self.end = self.client.get("/api/locations?q=sm%20city%20cebu").get_json()["results"][0]

    def search(self, **changes):
        query = {
            "from": self.start,
            "to": self.end,
            "max_transfers": 0,
            "preferred_modes": ["jeepney"],
            **changes,
        }
        return self.client.post("/api/routes/search", json=query)

    def test_guest_and_location_validation(self):
        with self.client.get("/html/plan-trip.html") as page:
            self.assertEqual(page.status_code, 200)
        self.assertIn(self.client.get("/api/staff/queue").status_code, (401, 403))
        self.assertEqual(self.client.get("/api/locations?limit=bad").status_code, 400)
        self.assertEqual(self.start["name"], "Colon Street")
        self.assertTrue(self.client.get(
            "/api/geocode/reverse?lat=10.2978&lng=123.8988"
        ).get_json()["covered"])
        self.assertFalse(self.client.get("/api/geocode/reverse?lat=0&lng=0").get_json()["covered"])
        self.assertEqual(self.client.get("/api/geocode/reverse?lat=nan&lng=10").status_code, 400)
        for change in (
            {"from": None}, {"to": self.start}, {"from": {"lat": 0, "lng": 0}},
            {"max_transfers": 999}, {"preferred_modes": ["train"]},
        ):
            with self.subTest(change=change):
                self.assertEqual(self.search(**change).status_code, 400)

    def test_guest_fares_and_live_service_notices(self):
        routes = self.search().get_json()["routes"]
        self.assertTrue(routes)
        # Active seeded fare rules make guest estimates numeric (still labeled estimates).
        self.assertTrue(all(isinstance(route["summary"]["fare_php"], (int, float)) for route in routes))
        self.assertTrue(all(route["verification"] == "Pending verification" for route in routes))
        ride = next(leg for leg in routes[0]["legs"] if leg["type"] == "transit")
        self.assertTrue(ride["geometry"]["approximate"])
        self.assertTrue(all(
            leg["mode"] == "jeepney"
            for route in routes for leg in route["legs"] if leg["type"] == "transit"
        ))

        self.db.execute("UPDATE ri_fare_rules SET rule_status='draft' WHERE mode='jeepney'")
        self.db.execute("""
            INSERT INTO ri_fare_rules
                (id, mode, model, fixed_fare, effective_from, source, verified_at, rule_status)
            VALUES ('test-flat', 'jeepney', 'fixed', 17, '2000-01-01', 'test fixture', '2000-01-01', 'active')
        """)
        self.db.commit()
        self.assertEqual(self.search().get_json()["routes"][0]["summary"]["fare_php"], 17)

        code = ride["line_code"]
        self.db.execute("""
            INSERT INTO ri_advisories
                (advisory_type, severity, title, description, affected_route_codes,
                 starts_at, created_at, updated_at)
            VALUES ('delay', 'warning', 'Test delay', 'Test fixture', ?,
                    '2000-01-01', '2000-01-01', '2000-01-01')
        """, (code,))
        self.db.commit()
        self.assertTrue(any(
            leg.get("advisories") for route in self.search().get_json()["routes"] for leg in route["legs"]
        ))
        self.db.execute("UPDATE ri_advisories SET advisory_type = 'service_suspension'")
        self.db.commit()
        self.assertFalse(any(
            leg.get("line_code") == code
            for route in self.search().get_json()["routes"] for leg in route["legs"]
        ))

    def find(self, name):
        results = self.client.get("/api/locations", query_string={"q": name}).get_json()["results"]
        return next(place for place in results if place["name"] == name)

    def test_corridor_coverage_and_mode_comparisons(self):
        places = self.client.get("/api/locations?limit=30").get_json()["results"]
        self.assertEqual({place["city"] for place in places}, {
            "Cebu City", "Mandaue City", "City of Naga", "San Fernando", "Talisay City", "Minglanilla",
        })
        self.assertEqual(self.find("City of Naga Proper")["city"], "City of Naga")
        # Cordova sits next to Lapu-Lapu. Nearby stops must not expand the city boundary.
        outside = {"name": "Cordova", "lat": 10.2511, "lng": 123.9499}
        response = self.client.get("/api/geocode/reverse", query_string=outside)
        self.assertFalse(response.get_json()["covered"])
        self.assertEqual(self.search(to=outside).status_code, 400)

        colon = self.search(compare_modes=True).get_json()["mode_routes"]
        self.assertTrue(colon["jeepney"])
        self.assertFalse(colon["mybus"])
        self.assertGreater(colon["jeepney"][0]["summary"]["distance_m"], 0)
        self.assertEqual(self.client.get("/api/locations?q=Mactan").json["results"], [])
        airport = {"name": "Mactan Airport", "lat": 10.3074, "lng": 123.9794}
        self.assertEqual(self.search(to=airport).status_code, 400)
        public_routes = self.client.get("/api/route-info").json["routes"]
        self.assertTrue(any("City of Naga" in route["lgus"] for route in public_routes))
        self.assertFalse(any("Lapu-Lapu City" in route["lgus"] for route in public_routes))
        southern = self.client.post("/api/routes/search", json={
            "from": self.find("City of Naga Proper"), "to": self.find("Cebu South Bus Terminal"),
        })
        self.assertTrue(southern.json["routes"])
        cibus = self.client.post("/api/routes/search", json={
            "from": self.find("IT Park"), "to": self.find("SM City Seaside"), "compare_modes": True,
        }).get_json()["mode_routes"]
        self.assertTrue(any(
            leg.get("line_code", "").startswith("CIBUS")
            for route in cibus["modern_jeepney"] for leg in route["legs"]
        ))


if __name__ == "__main__":
    unittest.main()
