"""
Load the live transit catalog from data/transit_catalog.json
and from the Route Information database (with active reroutes applied).
"""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CATALOG_PATH = ROOT / "data" / "transit_catalog.json"


def load_file_catalog() -> dict:
    with open(CATALOG_PATH, encoding="utf-8") as f:
        return json.load(f)


def file_locations() -> list[dict]:
    return list(load_file_catalog().get("locations") or [])


def file_lines() -> list[dict]:
    """Shape expected by routing.planner: code, name, mode, stops[], base_fare."""
    out = []
    for line in load_file_catalog().get("lines") or []:
        out.append({
            "code": line["code"],
            "name": line["name"],
            "mode": line["mode"],
            "stops": list(line.get("stops") or []),
            "base_fare": line.get("base_fare", 13),
            "hours_from": line.get("hours_from"),
            "hours_to": line.get("hours_to"),
            "frequency_min": line.get("frequency_min"),
            "operator_name": line.get("operator_name"),
            "source_url": line.get("source_url"),
        })
    return out


def comparison_mode(line: dict) -> str:
    label = " ".join(str(line.get(key) or "") for key in ("code", "name", "operator_name")).casefold()
    if line["mode"] == "bus" and ("mybus" in label or "my bus" in label):
        return "mybus"
    if "cibus" in label:
        return "modern_jeepney"
    return line["mode"]


def lines_for_planner(conn, *, verified_fares_only=False) -> list[dict]:
    """
    Use published DB routes only.
    Apply active temporary/permanent reroutes to stop lists.
    """
    from services import route_info as ri
    from services.trip_coverage import covered_places, route_lgus

    coverage_stops = {place["name"] for place in covered_places(locations_for_search(conn))}

    rows = conn.execute(
        """SELECT * FROM ri_routes WHERE status = 'published'
           AND (effective_date IS NULL OR effective_date <= date('now','+8 hours'))
           AND mode IN ('jeepney', 'modern_jeepney', 'bus') ORDER BY code"""
    ).fetchall()
    reroutes = ri.list_active_reroutes(conn)
    advisories = ri.list_active_advisories(conn)
    fare_rules = []
    if verified_fares_only:
        fare_rules = [dict(rule) for rule in conn.execute(
            """SELECT f.*, r.code AS line_code, f.verified_at AS last_updated
               FROM ri_fare_rules f LEFT JOIN ri_routes r ON r.id = f.route_id
               WHERE f.rule_status='active' AND (f.route_id IS NULL OR (r.code IS NOT NULL AND r.mode = f.mode))"""
        )]
    lines = []
    for row in rows:
        code = row["code"]
        notices = [notice for notice in advisories if code in notice["affected_routes"]]
        if any(notice["type"] == "service_suspension" and not notice["affected_stops"]
               for notice in notices):
            continue
        changes = [change for change in reroutes if change["route_code"] == code]
        blocked_stops = {
            stop.strip().casefold()
            for notice in notices if notice["type"] == "service_suspension"
            for stop in (notice["affected_stops"] or "").split(",") if stop.strip()
        }
        detour = next((change["detour_stops"] for change in changes if change["detour_stops"]), None)
        stops = conn.execute(
            """SELECT s.name,s.lat,s.lng FROM ri_route_stops rs
               JOIN ri_stops s ON s.id = rs.stop_id
               WHERE rs.route_id=? ORDER BY rs.stop_order""",
            (row["id"],),
        ).fetchall()
        if not route_lgus(stops) or (detour and not set(detour) <= coverage_stops):
            continue
        confirmed = bool(row["verified"] and row["verified_at"] and row["created_by_role"] != "system")
        verification = "Pending verification"
        if confirmed:
            verification = "Potentially outdated" if ri._stale(row["last_reviewed_at"] or row["verified_at"]) else "Verified"
        stop_names = detour or [stop["name"] for stop in stops]
        direction = (row["direction"] or "bidirectional").strip().casefold()
        if direction not in {"bidirectional", "loop", "one_way"}:
            direction = "bidirectional"
        line = {
            "code": code,
            "name": row["name"],
            "mode": row["mode"],
            "operator_name": row["operator_name"],
            "stops": stop_names,
            "direction": direction,
            "line_family": code,
            "planner_key": code,
            "blocked_stops": blocked_stops,
            "frequency_min": row["frequency_min"] if row["created_by_role"] != "system" else None,
            "verification": verification,
            "verification_record": {
                "verified_at": row["verified_at"] if confirmed else None,
                "last_reviewed_at": row["last_reviewed_at"] if confirmed else None,
                "source_label": row["source_label"] if confirmed else None,
                "source_url": row["source_url"] if confirmed else None,
            },
            "advisories": [*changes, *notices],
        }
        if verification == "Verified" and not detour and row["geometry_json"]:
            try:
                shape = json.loads(row["geometry_json"])
                if isinstance(shape, dict) and shape.get("quality") == "surveyed" and shape.get("type") == "LineString":
                    line["surveyed_shape"] = shape.get("coordinates")
            except (ValueError, TypeError):
                pass
        if verified_fares_only:
            line["fare_rules"] = [
                rule for rule in fare_rules
                if rule["mode"] == row["mode"] and rule["line_code"] in (None, code)
            ]
        lines.append(line)
        # Bidirectional published lines run both ways; expose the return stop order too.
        if direction == "bidirectional" and len(stop_names) >= 2:
            reverse = deepcopy(line)
            reverse["stops"] = list(reversed(stop_names))
            reverse["planner_key"] = f"{code}::return"
            reverse["surveyed_shape"] = None
            reverse.pop("shape_stop_indices", None)
            if reverse.get("verification_record"):
                reverse["verification_record"] = dict(reverse["verification_record"])
            lines.append(reverse)
    return lines


def locations_for_search(conn) -> list[dict]:
    """
    Places for Plan Trip / Fare Guide pickers.
    Only stops on published (active) routes. No route/jeepney codes.
    Deduped by name + city so dropdowns stay clean.
    """
    rows = conn.execute(
        """SELECT s.name, s.lat, s.lng, s.city, s.barangay, s.landmark
           FROM ri_stops s
           JOIN ri_route_stops rs ON rs.stop_id = s.id
           JOIN ri_routes r ON r.id = rs.route_id
           WHERE r.status = 'published'
             AND (r.effective_date IS NULL OR r.effective_date <= date('now','+8 hours'))
           ORDER BY s.city, s.name, s.id"""
    ).fetchall()
    if not rows:
        # Fallback: any stops, still without route codes
        rows = conn.execute(
            "SELECT name, lat, lng, city, barangay, landmark FROM ri_stops ORDER BY city, name"
        ).fetchall()
    if not rows:
        return file_locations()

    kinds = {place["name"]: place.get("type", "stop") for place in file_locations()}
    seen = set()
    out = []
    for r in rows:
        name = (r["name"] or "").strip()
        if not name:
            continue
        city = (r["city"] or "").strip()
        key = (name.casefold(), city.casefold())
        if key in seen:
            continue
        seen.add(key)
        place_type = kinds.get(name, "stop")
        if r["landmark"] and place_type == "stop":
            place_type = "landmark"
        out.append({
            "name": name,
            "type": place_type,
            "city": city or None,
            "barangay": r["barangay"],
            "lat": r["lat"],
            "lng": r["lng"],
        })
    return out
