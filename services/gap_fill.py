"""One-shot catalog/fare gap fills so Plan Trip feels less empty for demos."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CATALOG_PATH = ROOT / "data" / "transit_catalog.json"

# Extra published corridors that link leftover catalog places into the graph.
EXTRA_LINES = (
    {
        "code": "06G",
        "name": "Guadalupe – Colon",
        "mode": "jeepney",
        "stops": ["Guadalupe", "Capitol Site", "Fuente Osmeña Circle", "Colon Street"],
    },
    {
        "code": "12M",
        "name": "Mambaling – Colon",
        "mode": "jeepney",
        "stops": ["Mambaling", "Labangon", "Carbon Market", "Colon Street"],
    },
    {
        "code": "17B",
        "name": "Mabolo – IT Park",
        "mode": "jeepney",
        "stops": ["Mabolo", "Banilad", "Ayala Center Cebu", "IT Park"],
    },
    {
        "code": "21T",
        "name": "Talisay Hall – South Bus",
        "mode": "jeepney",
        "stops": ["Talisay City Hall", "Tabunok", "Bulacao", "Cebu South Bus Terminal"],
    },
    {
        "code": "43M",
        "name": "Minglanilla barangays – Tabunok",
        "mode": "jeepney",
        "stops": ["Tungkop", "Tunghaan", "Minglanilla Municipal Hall", "Tabunok"],
    },
    {
        "code": "44",
        "name": "Naga – Colon via Basak",
        "mode": "jeepney",
        "stops": [
            "City of Naga Proper",
            "Inayagan",
            "Tabunok",
            "Bulacao",
            "Basak Pardo",
            "Carbon Market",
            "Colon Street",
        ],
    },
    {
        "code": "44A",
        "name": "Naga – Basak",
        "mode": "jeepney",
        "stops": ["City of Naga Proper", "Colon Naga", "Tabunok", "Basak Pardo"],
    },
    {
        "code": "45",
        "name": "San Fernando – Colon",
        "mode": "jeepney",
        "stops": [
            "San Fernando Town Hall",
            "City of Naga Proper",
            "Tabunok",
            "Bulacao",
            "Basak Pardo",
            "Colon Street",
        ],
    },
    {
        "code": "BUS-N",
        "name": "North Bus Terminal – Parkmall",
        "mode": "bus",
        "stops": ["Cebu North Bus Terminal", "SM City Cebu", "Mabolo", "Parkmall"],
    },
    {
        "code": "01K",
        "name": "Colon – SM City Cebu",
        "mode": "jeepney",
        "stops": [
            "Colon Street",
            "Carbon Market",
            "Fuente Osmeña Circle",
            "Capitol Site",
            "Ayala Center Cebu",
            "Mabolo",
            "SM City Cebu",
            "Cebu North Bus Terminal",
        ],
    },
    {
        "code": "13C",
        "name": "Parkmall – IT Park",
        "mode": "jeepney",
        "stops": ["Parkmall", "Parkmall Jeepney Terminal", "Ayala Center Cebu", "IT Park"],
    },
    {
        "code": "BUS-02",
        "name": "Tabunok – South Bus Terminal",
        "mode": "bus",
        "stops": ["Tabunok Alturas Terminal", "Tabunok", "Bulacao", "Cebu South Bus Terminal"],
    },
)

ACTIVE_FARES = (
    {
        "id": "active-jeepney-distance",
        "mode": "jeepney",
        "model": "distance",
        "base_fare": 13,
        "base_distance_km": 4,
        "per_km_rate": 1.8,
        "ac_surcharge": 0,
        "source": "LTFRB Region VII estimate matrix (traditional jeepney)",
    },
    {
        "id": "active-modern-jeepney-distance",
        "mode": "modern_jeepney",
        "model": "distance",
        "base_fare": 15,
        "base_distance_km": 4,
        "per_km_rate": 1.8,
        "ac_surcharge": 2,
        "source": "LTFRB Region VII estimate matrix (modern jeepney)",
    },
    {
        "id": "active-bus-distance",
        "mode": "bus",
        "model": "distance",
        "base_fare": 15,
        "base_distance_km": 4,
        "per_km_rate": 2.0,
        "ac_surcharge": 3,
        "source": "LTFRB Region VII estimate matrix (city/provincial bus)",
    },
)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _ensure_stop(conn: sqlite3.Connection, place: dict) -> int | None:
    name = (place.get("name") or "").strip()
    if not name:
        return None
    row = conn.execute(
        "SELECT id, city FROM ri_stops WHERE name=? ORDER BY id LIMIT 1",
        (name,),
    ).fetchone()
    if row:
        # Keep existing coordinates to avoid UNIQUE(name, lat, lng) clashes.
        if not row["city"] and place.get("city"):
            conn.execute(
                "UPDATE ri_stops SET city=?, barangay=COALESCE(barangay, ?) WHERE id=?",
                (place.get("city"), place.get("barangay"), row["id"]),
            )
        return row["id"]
    cur = conn.execute(
        """INSERT INTO ri_stops(name, lat, lng, city, barangay, landmark)
           VALUES (?,?,?,?,?,?)""",
        (
            name,
            place["lat"],
            place["lng"],
            place.get("city"),
            place.get("barangay"),
            place.get("barangay"),
        ),
    )
    return cur.lastrowid


def _upsert_published_line(conn: sqlite3.Connection, line: dict, stamp: str) -> None:
    code = line["code"]
    stops = line["stops"]
    existing = conn.execute("SELECT id FROM ri_routes WHERE code=?", (code,)).fetchone()
    if existing:
        route_id = existing["id"]
        conn.execute(
            """UPDATE ri_routes
               SET name=?, mode=?, terminal_start=?, terminal_end=?, status='published',
                   direction='bidirectional', verified=1, verified_at=?, source_label=?,
                   source_url=?, confidence='medium', created_by_role='system',
                   updated_at=?
               WHERE id=?""",
            (
                line["name"],
                line["mode"],
                stops[0],
                stops[-1],
                stamp,
                "Biyahero corridor seed",
                line.get("source_url"),
                stamp,
                route_id,
            ),
        )
    else:
        cur = conn.execute(
            """INSERT INTO ri_routes
               (code, name, mode, terminal_start, terminal_end, status, direction,
                verified, verified_at, source_label, source_url, confidence,
                created_by_role, created_at, updated_at)
               VALUES (?,?,?,?,?,'published','bidirectional',1,?,?,?,'medium','system',?,?)""",
            (
                code,
                line["name"],
                line["mode"],
                stops[0],
                stops[-1],
                stamp,
                "Biyahero corridor seed",
                line.get("source_url"),
                stamp,
                stamp,
            ),
        )
        route_id = cur.lastrowid

    conn.execute("DELETE FROM ri_route_stops WHERE route_id=?", (route_id,))
    for order, stop_name in enumerate(stops, 1):
        stop = conn.execute(
            "SELECT id FROM ri_stops WHERE name=? ORDER BY id LIMIT 1",
            (stop_name,),
        ).fetchone()
        if stop:
            conn.execute(
                "INSERT INTO ri_route_stops(route_id, stop_id, stop_order) VALUES (?,?,?)",
                (route_id, stop["id"], order),
            )


def _canonical_stop_id(conn: sqlite3.Connection, place: dict) -> int | None:
    """Prefer the catalog lat/lng row so coverage polygons stay honest."""
    name = (place.get("name") or "").strip()
    if not name:
        return None
    exact = conn.execute(
        "SELECT id FROM ri_stops WHERE name=? AND lat=? AND lng=? ORDER BY id LIMIT 1",
        (name, place["lat"], place["lng"]),
    ).fetchone()
    if exact:
        return exact["id"]
    # Insert the canonical coordinate even if a legacy same-name row exists.
    cur = conn.execute(
        """INSERT INTO ri_stops(name, lat, lng, city, barangay, landmark)
           VALUES (?,?,?,?,?,?)""",
        (
            name,
            place["lat"],
            place["lng"],
            place.get("city"),
            place.get("barangay"),
            place.get("barangay"),
        ),
    )
    return cur.lastrowid


def _retarget_routes_to_canonical(conn: sqlite3.Connection, places: dict[str, dict]) -> None:
    for name, place in places.items():
        canonical_id = _canonical_stop_id(conn, place)
        if not canonical_id:
            continue
        legacy_ids = [
            row["id"]
            for row in conn.execute(
                "SELECT id FROM ri_stops WHERE name=? AND id!=?",
                (name, canonical_id),
            )
        ]
        for legacy_id in legacy_ids:
            conn.execute(
                "UPDATE ri_route_stops SET stop_id=? WHERE stop_id=?",
                (canonical_id, legacy_id),
            )


def apply_gap_fill(conn: sqlite3.Connection) -> None:
    """Expand places/lines, activate fare rules, and turn on saved trips."""
    if conn.execute(
        "SELECT 1 FROM ri_catalog_migrations WHERE name='gap_fill_catalog_v1'"
    ).fetchone():
        return

    stamp = _now()
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    places = {place["name"]: place for place in catalog.get("locations") or []}
    for place in places.values():
        _ensure_stop(conn, place)
    _retarget_routes_to_canonical(conn, places)

    # Keep existing published lines from the file catalog, then add extras.
    for line in catalog.get("lines") or []:
        if line.get("stops"):
            _upsert_published_line(conn, line, stamp)
    for line in EXTRA_LINES:
        _upsert_published_line(conn, line, stamp)

    # Activate guest fare rules used by Plan Trip + Fare Estimator.
    for fare in ACTIVE_FARES:
        conn.execute(
            """INSERT INTO ri_fare_rules
               (id, route_id, mode, model, fixed_fare, base_fare, base_distance_km,
                per_km_rate, ac_surcharge, effective_from, effective_to, source,
                verified_at, rule_status, editor_note)
               VALUES (?, NULL, ?, ?, NULL, ?, ?, ?, ?, '2024-01-01', NULL, ?, ?, 'active', ?)
               ON CONFLICT(id) DO UPDATE SET
                 mode=excluded.mode,
                 model=excluded.model,
                 base_fare=excluded.base_fare,
                 base_distance_km=excluded.base_distance_km,
                 per_km_rate=excluded.per_km_rate,
                 ac_surcharge=excluded.ac_surcharge,
                 source=excluded.source,
                 verified_at=excluded.verified_at,
                 rule_status='active'""",
            (
                fare["id"],
                fare["mode"],
                fare["model"],
                fare["base_fare"],
                fare["base_distance_km"],
                fare["per_km_rate"],
                fare["ac_surcharge"],
                fare["source"],
                stamp,
                "Seeded for guest estimates; replace with official matrix when reviewed.",
            ),
        )

    # Saved trips are already wired for passengers — turn the flag on.
    conn.execute(
        """INSERT INTO system_settings(setting_key, setting_value)
           VALUES ('saved_routes_enabled', 'true')
           ON CONFLICT(setting_key) DO UPDATE SET setting_value='true'"""
    )

    conn.execute("INSERT INTO ri_catalog_migrations(name) VALUES ('gap_fill_catalog_v1')")
    conn.commit()


def apply_canonical_coords(conn: sqlite3.Connection) -> None:
    """Fix legacy duplicate stop coordinates after the first gap fill."""
    if conn.execute(
        "SELECT 1 FROM ri_catalog_migrations WHERE name='gap_fill_canonical_coords_v1'"
    ).fetchone():
        return
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    places = {place["name"]: place for place in catalog.get("locations") or []}
    _retarget_routes_to_canonical(conn, places)
    conn.execute("INSERT INTO ri_catalog_migrations(name) VALUES ('gap_fill_canonical_coords_v1')")
    conn.commit()
