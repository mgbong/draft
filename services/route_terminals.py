"""Link route origin/destination names to stops so Plan Trip / Fare Guide can find them."""

from __future__ import annotations

# Friendly aliases → in-corridor city hub (name, lat, lng, barangay).
# Used when staff types a short place like "Naga" or "Sanfer".
_CITY_HUBS = {
    "naga": ("City of Naga", 10.2205, 123.7572, "Poblacion North"),
    "cityofnaga": ("City of Naga", 10.2205, 123.7572, "Poblacion North"),
    "nagacity": ("City of Naga", 10.2205, 123.7572, "Poblacion North"),
    "sanfernando": ("San Fernando", 10.16259, 123.70730, "North Poblacion"),
    "sanfer": ("San Fernando", 10.16259, 123.70730, "North Poblacion"),
    "minglanilla": ("Minglanilla", 10.24603, 123.79552, "Poblacion"),
    "talisay": ("Talisay City", 10.253283, 123.829416, "Lawaan"),
    "talisaycity": ("Talisay City", 10.253283, 123.829416, "Lawaan"),
    "cebu": ("Cebu City", 10.2978, 123.8988, "Parian"),
    "cebucity": ("Cebu City", 10.2978, 123.8988, "Parian"),
    "mandaue": ("Mandaue City", 10.3250, 123.9290, "Mantuyong"),
    "mandauecity": ("Mandaue City", 10.3250, 123.9290, "Mantuyong"),
    "basak": ("Cebu City", 10.2883, 123.8648, "Basak Pardo"),
    "basakpardo": ("Cebu City", 10.2883, 123.8648, "Basak Pardo"),
}


def _compact(value: str) -> str:
    return "".join(ch for ch in (value or "").casefold() if ch.isalnum())


def _score(label: str, candidate: str) -> int:
    a, b = _compact(label), _compact(candidate)
    if not a or not b:
        return 0
    if a == b:
        return 100
    if a.startswith(b) or b.startswith(a):
        return 80
    if a in b or b in a:
        return 60
    return 0


def _best_place(label: str, places: list[dict], *, min_score: int = 60) -> dict | None:
    scored = []
    for place in places:
        score = max(
            _score(label, place.get("name") or ""),
            _score(label, place.get("barangay") or ""),
            _score(label, place.get("landmark") or ""),
        )
        if score >= min_score:
            scored.append((score, place))
    if not scored:
        return None
    scored.sort(key=lambda item: (-item[0], len(item[1].get("name") or "")))
    return scored[0][1]


def _labels_from_route(row) -> list[str]:
    labels = []
    for value in (row["terminal_start"], row["terminal_end"]):
        text = (value or "").strip()
        if not text:
            continue
        if "–" in text or " - " in text or " — " in text:
            parts = [p.strip() for p in text.replace("—", "–").replace(" - ", "–").split("–")]
            for part in parts:
                if part and part not in labels:
                    labels.append(part)
        elif text not in labels:
            labels.append(text)
    # Route name "A – B" can fill missing terminals.
    name = (row["name"] or "").strip()
    if name and ("–" in name or " - " in name or " — " in name):
        parts = [p.strip() for p in name.replace("—", "–").replace(" - ", "–").split("–")]
        for part in parts:
            if part and part not in labels:
                labels.append(part)
    return labels


def ensure_stop_for_label(conn, label: str) -> int | None:
    """Find or create a stop for a terminal/route place label. Returns stop id."""
    name = (label or "").strip()[:120]
    if not name:
        return None

    from services.catalog import file_locations
    from services.trip_coverage import city_at

    def _in_area(place: dict) -> bool:
        try:
            lat = float(place["lat"])
            lng = float(place["lng"])
        except (TypeError, ValueError, KeyError):
            return False
        return city_at(lat, lng) is not None

    # Prefer an exact in-area name. Skip Lapu-Lapu / out-of-corridor twins.
    for row in conn.execute(
        "SELECT id, name, lat, lng, city, barangay, landmark FROM ri_stops WHERE lower(name)=lower(?) ORDER BY id",
        (name,),
    ):
        place = dict(row)
        if _in_area(place):
            return int(place["id"])

    db_stops = [
        {
            "id": row["id"],
            "name": row["name"],
            "lat": row["lat"],
            "lng": row["lng"],
            "city": row["city"],
            "barangay": row["barangay"],
            "landmark": row["landmark"],
        }
        for row in conn.execute(
            "SELECT id, name, lat, lng, city, barangay, landmark FROM ri_stops"
        ).fetchall()
        if _in_area(row)
    ]
    catalog = [place for place in file_locations() if _in_area(place)]
    hint = _best_place(name, db_stops) or _best_place(name, catalog)

    # Short city / area names → known corridor hub.
    if not hint:
        hub = _CITY_HUBS.get(_compact(name))
        if hub:
            city, lat, lng, barangay = hub
            hint = {
                "name": name,
                "lat": lat,
                "lng": lng,
                "city": city,
                "barangay": barangay,
                "landmark": name,
            }

    if not hint:
        return None

    # Reuse a close in-area stop when the names are nearly the same.
    if hint.get("id") and _score(name, hint.get("name") or "") >= 80:
        return int(hint["id"])

    lat = float(hint["lat"])
    lng = float(hint["lng"])
    city = city_at(lat, lng) or hint.get("city")
    if city is None:
        return None

    cur = conn.execute(
        """INSERT INTO ri_stops(name, lat, lng, city, barangay, landmark)
           VALUES(?,?,?,?,?,?)""",
        (
            name,
            lat,
            lng,
            city,
            str(hint.get("barangay") or "")[:80],
            str(hint.get("landmark") or hint.get("name") or "")[:160],
        ),
    )
    return int(cur.lastrowid)


def ensure_route_terminal_stops(conn, route_id: int, *, force: bool = False) -> list[int]:
    """
    Make sure origin/destination exist as stops and are linked on the route.
    Returns the stop ids now linked to the route.

    force=False keeps an existing middle stop chain and only adds missing ends.
    force=True rebuilds from origin/destination labels (and route name pieces).
    """
    row = conn.execute(
        "SELECT id, name, terminal_start, terminal_end FROM ri_routes WHERE id=?",
        (route_id,),
    ).fetchone()
    if not row:
        return []

    linked = [
        int(r["stop_id"])
        for r in conn.execute(
            "SELECT stop_id FROM ri_route_stops WHERE route_id=? ORDER BY stop_order",
            (route_id,),
        ).fetchall()
    ]

    labels = _labels_from_route(row)
    resolved = []
    for label in labels:
        stop_id = ensure_stop_for_label(conn, label)
        if stop_id and stop_id not in resolved:
            resolved.append(stop_id)

    if force or not linked:
        stop_ids = resolved
    else:
        stop_ids = list(linked)
        if resolved:
            start_id, end_id = resolved[0], resolved[-1]
            if start_id not in stop_ids:
                stop_ids.insert(0, start_id)
            if end_id not in stop_ids:
                stop_ids.append(end_id)

    if len(stop_ids) < 2:
        return linked if linked else []

    conn.execute("DELETE FROM ri_route_stops WHERE route_id=?", (route_id,))
    conn.executemany(
        "INSERT INTO ri_route_stops(route_id, stop_id, stop_order) VALUES(?,?,?)",
        [(route_id, stop_id, order) for order, stop_id in enumerate(stop_ids, 1)],
    )
    return stop_ids

