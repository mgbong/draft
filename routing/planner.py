"""
Route Planning and Recommendation — graph-style planner
=======================================================
Clean separation from Flask/UI. Swap this module later for RAPTOR/GTFS
without rewriting the client.

Assumptions (documented):
  - Walking speed: 4.5 km/h (~75 m/min)
  - Boarding wait: half of headway (default headway 8–12 min by mode)
  - Jeepney fare: ₱13 base + ₱1.80/km after 4 km (estimate)
  - Bus / modern jeepney: higher base
  - Times & fares are ESTIMATES (no live vehicle GPS in MVP)
"""

from __future__ import annotations

from copy import deepcopy
from collections import defaultdict
from math import atan2, cos, isfinite, radians, sin, sqrt
from typing import Any

# ── Constants ───────────────────────────────────────────────────────────────
WALK_SPEED_M_PER_MIN = 75.0
MAX_TRANSFERS_DEFAULT = 3
MAX_WALK_TO_STOP_M = 900
MAX_TRANSFER_WALK_M = 400
MAX_TOTAL_WALK_M = 1800
MAX_OPTIONS = 5

def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    dlat = radians(lat2 - lat1)
    dlng = radians(lng2 - lng1)
    a = sin(dlat / 2) ** 2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(dlng / 2) ** 2
    return 2 * r * atan2(sqrt(a), sqrt(max(0.0, 1 - a)))


def walk_minutes(meters: float) -> int:
    return max(1, int(round(meters / WALK_SPEED_M_PER_MIN)))


def headway_minutes(mode: str) -> int:
    return {
        "jeepney": 8,
        "modern_jeepney": 10,
        "bus": 12,
        "uv": 10,
        "tricycle": 5,
    }.get(mode, 10)


def fare_for_leg(distance_km: float, mode: str, passenger: str = "regular", **kwargs) -> dict:
    """Delegate to Fare & Time Estimation module (never invent missing fares)."""
    from routing.estimation import estimate_leg_fare

    return estimate_leg_fare(
        mode=mode,
        distance_km=distance_km,
        passenger=passenger,
        line_code=kwargs.get("line_code"),
        board_stop=kwargs.get("board_stop"),
        alight_stop=kwargs.get("alight_stop"),
        air_conditioned=kwargs.get("air_conditioned", False),
        peak=kwargs.get("peak", False),
        rules=kwargs.get("rules"),
    )


def nearest_stops(lat: float, lng: float, locations: list[dict], limit: int = 6) -> list[tuple[dict, float]]:
    ranked = []
    for loc in locations:
        d = haversine_m(lat, lng, loc["lat"], loc["lng"])
        if d <= MAX_WALK_TO_STOP_M * 1.4:
            ranked.append((loc, d))
    ranked.sort(key=lambda x: x[1])
    return ranked[:limit]


def match_shape_stops(shape, stops):
    """Accept an ordered surveyed shape only when every stop anchors to a vertex."""
    if not isinstance(shape, list) or len(shape) < len(stops):
        return []
    if any(not isinstance(point, list) or len(point) != 2 or
           not all(isinstance(value, (int, float)) and isfinite(value) for value in point)
           or abs(point[0]) > 180 or abs(point[1]) > 90 for point in shape):
        return []

    vertices = iter(enumerate(shape))
    indices = []
    for stop in stops:
        anchor = (round(stop["lng"], 6), round(stop["lat"], 6))
        for index, (lng, lat) in vertices:
            if (round(lng, 6), round(lat, 6)) == anchor:
                indices.append(index)
                break
        else:
            return []
    return indices


def enrich_lines(transit_lines: list[dict], locations: list[dict]) -> list[dict]:
    """Attach coordinates to each stop name on every line."""
    matches = defaultdict(list)
    for loc in locations:
        matches[loc["name"].casefold()].append(loc)
    enriched = []
    for line in transit_lines:
        stops = []
        for stop_name in line["stops"]:
            found = matches[stop_name.casefold()]
            if len(found) != 1:
                break
            loc = found[0]
            stops.append({
                "name": loc["name"],
                "lat": loc["lat"],
                "lng": loc["lng"],
                "city": loc.get("city"),
                "barangay": loc.get("barangay"),
                "landmark": loc.get("barangay"),
            })
        if len(stops) >= 2 and len(stops) == len(line["stops"]):
            item = deepcopy(line)
            item["stop_objs"] = stops
            item["shape_stop_indices"] = match_shape_stops(line.get("surveyed_shape"), stops)
            enriched.append(item)
    return enriched


def ride_geometry(line, stops, start, end):
    indices = line["shape_stop_indices"]
    if indices:
        return line["surveyed_shape"][indices[start]:indices[end] + 1], False
    return [[stop["lng"], stop["lat"]] for stop in stops], True


def ride_minutes(distance_km: float, mode: str) -> int:
    # Urban average speeds (km/h) — conservative for Cebu traffic
    speed = {"bus": 18, "modern_jeepney": 20, "jeepney": 16, "uv": 22}.get(mode, 16)
    return max(5, int(round((distance_km / speed) * 60)))


def make_walk_leg(frm: dict, to: dict, purpose: str) -> dict:
    dist_m = haversine_m(frm["lat"], frm["lng"], to["lat"], to["lng"])
    mins = walk_minutes(dist_m) if dist_m else 0
    return {
        "type": "walk",
        "mode": "walk",
        "purpose": purpose,
        "from": {"name": frm.get("name", "Point"), "lat": frm["lat"], "lng": frm["lng"]},
        "to": {"name": to.get("name", "Point"), "lat": to["lat"], "lng": to["lng"]},
        "distance_m": int(round(dist_m)),
        "duration_min": mins,
        "fare": fare_for_leg(0, "walk"),
        "geometry": {
            "type": "LineString",
            "coordinates": [[frm["lng"], frm["lat"]], [to["lng"], to["lat"]]],
            "style": "dashed",
            "approximate": True,
        },
        "steps": [
            {
                "instruction": f"Continue to {to.get('name', 'next point')}. Distance is a straight-line estimate.",
                "distance_m": int(round(dist_m)),
                "duration_min": mins,
                "accessibility": "Sidewalk conditions vary; watch for stairs or curb ramps.",
            }
        ],
        "accessibility_note": "Walking surface not fully verified for PWD accessibility.",
    }


def make_transit_leg(line: dict, board: dict, alight: dict, i0: int, i1: int, passenger: str) -> dict:
    stops = line["stop_objs"][i0:i1 + 1]
    coords, approximate = ride_geometry(line, stops, i0, i1)
    dist_km = sum(haversine_m(a[1], a[0], b[1], b[0]) for a, b in zip(coords, coords[1:])) / 1000
    mode = line["mode"]
    frequency = line.get("frequency_min") or headway_minutes(mode)
    wait = max(1, frequency // 2)
    ride = ride_minutes(dist_km, mode)
    stops_count = abs(i1 - i0)
    direction = line["stop_objs"][-1]["name"]
    fare = fare_for_leg(
        dist_km,
        mode,
        passenger,
        line_code=line["code"],
        board_stop=board["name"],
        alight_stop=alight["name"],
        air_conditioned=(mode == "modern_jeepney"),
        rules=line.get("fare_rules"),
    )

    return {
        "type": "transit",
        "mode": mode,
        "line_code": line["code"],
        "line_name": line["name"],
        "operator_name": line.get("operator_name"),
        "verification": line.get("verification", "Verification unavailable"),
        "advisories": line.get("advisories", []),
        "stops": stops,
        "vehicle_sign": f"Going to {direction}",
        "headway_min": frequency,
        "wait_assumed": not line.get("frequency_min"),
        "verification_record": line.get("verification_record"),
        "expected_wait_min": wait,
        "boarding": {
            "name": board["name"],
            "lat": board["lat"],
            "lng": board["lng"],
            "landmark": board.get("landmark") or board.get("barangay"),
            "marker": "board",  # green on client
        },
        "dropoff": {
            "name": alight["name"],
            "lat": alight["lat"],
            "lng": alight["lng"],
            "landmark": alight.get("landmark") or alight.get("barangay"),
            "marker": "dropoff",  # red on client
        },
        "stops_count": stops_count,
        "distance_m": int(round(dist_km * 1000)),
        "duration_min": wait + ride,
        "ride_min": ride,
        "fare": fare,
        "geometry": {
            "type": "LineString",
            "coordinates": coords,
            "style": "solid",
            "approximate": approximate,
        },
        "steps": [
            {
                "instruction": f"Wait ~{wait} min for {line['code']} ({mode.replace('_', ' ')}).",
                "duration_min": wait,
            },
            {
                "instruction": f"Board at {board['name']}. Sign: Going to {direction}.",
                "duration_min": 0,
            },
            {
                "instruction": f"Ride ~{stops_count} stop(s) / ~{ride} min to {alight['name']}.",
                "duration_min": ride,
            },
            {
                "instruction": f"Get off at {alight['name']}.",
                "duration_min": 0,
            },
        ],
    }


def make_transfer_note(arrive_line: str, next_line: str, walk_leg: dict, wait_min: int) -> dict:
    risky = walk_leg["distance_m"] > 300 or wait_min >= 12 or walk_leg["duration_min"] >= 6
    reasons = []
    if walk_leg["distance_m"] > 300:
        reasons.append("long walk between stops")
    if wait_min >= 12:
        reasons.append("long expected wait")
    if walk_leg["duration_min"] >= 6:
        reasons.append("connection may feel tight in traffic")
    return {
        "arriving_line": arrive_line,
        "next_line": next_line,
        "walk_meters": walk_leg["distance_m"],
        "expected_wait_min": wait_min,
        "risky": risky,
        "risk_reasons": reasons,
        "message": (
            f"Transfer: leave {arrive_line}, walk ~{walk_leg['distance_m']} m, "
            f"then take {next_line} (wait ~{wait_min} min)."
        ),
    }


def assemble_route(
    route_id: str,
    origin: dict,
    destination: dict,
    legs: list[dict],
    transfers: list[dict],
    tags: list[str],
) -> dict:
    from routing.estimation import summarize_journey_fare, summarize_journey_time

    duration = sum(int(leg.get("duration_min") or 0) for leg in legs)
    walk_m = sum(leg.get("distance_m", 0) for leg in legs if leg["type"] == "walk")

    # Safe fare sum — None means unavailable, never treat as 0 silently for transit
    leg_fares = []
    for leg in legs:
        fare = dict(leg.get("fare") or {})
        fare.setdefault("mode", leg.get("mode"))
        if leg.get("type") == "walk":
            fare.setdefault("available", True)
            fare.setdefault("amount", 0)
        else:
            fare["available"] = fare.get("amount") is not None
        leg_fares.append(fare)
    fare_summary = summarize_journey_fare(leg_fares)
    fare_total = None if fare_summary.get("partial") else fare_summary.get("total_known_php")

    time_components = []
    for leg in legs:
        if leg.get("type") == "walk":
            time_components.append({
                "component": "walking",
                "duration_min": leg.get("duration_min") or 0,
            })
        else:
            time_components.append({
                "component": "waiting",
                "duration_min": leg.get("expected_wait_min"),
            })
            time_components.append({
                "component": "riding",
                "duration_min": leg.get("ride_min") or max(0, (leg.get("duration_min") or 0) - (leg.get("expected_wait_min") or 0)),
            })
    time_summary = summarize_journey_time(time_components)

    modes = []
    for leg in legs:
        if leg["type"] == "walk":
            modes.append({"mode": "walk", "label": "Walk"})
        else:
            modes.append({
                "mode": leg["mode"],
                "label": leg["line_code"],
                "line_name": leg.get("line_name"),
            })

    statuses = {leg["verification"] for leg in legs if leg["type"] == "transit"}
    verification = next((status for status in (
        "Potentially outdated", "Pending verification", "Verification unavailable"
    ) if status in statuses), "Verified" if statuses else "Verification unavailable")

    if transfers and verification == "Verified":
        verification = "Verification unavailable"

    return {
        "id": route_id,
        "verification": verification,
        "summary": {
            "mode_chain": modes,
            "mode_chain_text": " › ".join(m["label"] for m in modes),
            "duration_min": duration,
            "distance_m": sum(leg.get("distance_m", 0) for leg in legs),
            "transfers": len(transfers),
            "fare_php": fare_total,
            "fare_label": fare_summary.get("label") or "Fare unavailable",
            "fare_partial": fare_summary.get("partial", False),
            "fare_confidence": fare_summary.get("confidence"),
            "fare_last_updated": fare_summary.get("last_updated"),
            "time_label": time_summary.get("label") or f"About {duration} min",
            "time_breakdown": {
                "riding_min": time_summary.get("riding_min"),
                "walking_min": time_summary.get("walking_min"),
                "waiting_min": time_summary.get("waiting_min"),
            },
            "walk_meters": walk_m,
            "departure_label": "Leave now (estimate)",
            "arrival_label": f"Arrive in ~{duration} min (estimate)",
        },
        "fare_summary": fare_summary,
        "time_summary": time_summary,
        "legs": legs,
        "transfers": transfers,
        "tags": tags,
        "scores": {},  # filled later
        "from": origin,
        "to": destination,
        "disclaimer": "Times and fares are estimates — not live arrivals.",
    }


def score_routes(routes: list[dict]) -> list[dict]:
    """
    Recommended score (lower is better):
      0.45 * norm(time) + 0.25 * norm(fare) + 0.20 * norm(transfers) + 0.10 * norm(walk)

    Norm = value / max(value across options), or 0 if max is 0.
    """
    if not routes:
        return routes

    times = [r["summary"]["duration_min"] for r in routes]
    fares = [r["summary"]["fare_php"] for r in routes if r["summary"]["fare_php"] is not None] or [0]
    xfers = [r["summary"]["transfers"] for r in routes]
    walks = [r["summary"]["walk_meters"] for r in routes]

    def norm(v, xs):
        m = max(xs) or 1
        return v / m

    for r in routes:
        s = r["summary"]
        recommended = (
            0.45 * norm(s["duration_min"], times)
            + 0.25 * (norm(s["fare_php"], fares) if s["fare_php"] is not None else 1)
            + 0.20 * norm(s["transfers"], xfers)
            + 0.10 * norm(s["walk_meters"], walks)
        )
        r["scores"] = {
            "recommended": round(recommended, 4),
            "fastest": s["duration_min"],
            "cheapest": s["fare_php"],
            "fewest_transfers": s["transfers"],
        }

    best = min(routes, key=lambda r: (r["scores"]["recommended"], r["id"]))
    for r in routes:
        r["is_recommended"] = r["id"] == best["id"]
        if r["is_recommended"] and "recommended" not in r["tags"]:
            r["tags"] = ["recommended"] + r["tags"]
    return routes


def filter_unreasonable(routes: list[dict]) -> list[dict]:
    if not routes:
        return routes
    best_time = min(r["summary"]["duration_min"] for r in routes)
    kept = []
    seen = set()
    for r in routes:
        key = (
            r["summary"]["mode_chain_text"],
            r["summary"]["transfers"],
            round(r["summary"]["duration_min"] / 5),
        )
        if key in seen:
            continue
        if r["summary"]["walk_meters"] > MAX_TOTAL_WALK_M:
            continue
        if r["summary"]["duration_min"] > best_time * 2.4 + 25:
            continue
        seen.add(key)
        kept.append(r)
    return kept


def _line_family(line: dict) -> str:
    """One jeep/bus family (blocks riding both directions in the same trip)."""
    return line.get("line_family") or line["code"]


def _line_path_key(line: dict) -> str:
    """Unique key per directed stop order (forward vs return)."""
    return line.get("planner_key") or line["code"]


def nearby_transfer_links(lines, max_walk_m: float = MAX_TRANSFER_WALK_M) -> dict[str, list[str]]:
    """Allow a short walk between differently named stops when transferring."""
    by_name = {}
    for line in lines:
        for stop in line.get("stop_objs") or []:
            by_name[stop["name"]] = stop
    names = list(by_name)
    links = defaultdict(list)
    for index, left_name in enumerate(names):
        left = by_name[left_name]
        for right_name in names[index + 1:]:
            right = by_name[right_name]
            distance = haversine_m(left["lat"], left["lng"], right["lat"], right["lng"])
            if 0 < distance <= max_walk_m:
                links[left_name].append(right_name)
                links[right_name].append(left_name)
    return links


def transit_paths(lines, starts, ends, max_rides):
    """Follow published stop order; transfer at the same stop or a short walk away."""
    serving = defaultdict(list)
    for line in lines:
        for index, stop in enumerate(line["stop_objs"][:-1]):
            if stop["name"].casefold() in line.get("blocked_stops", ()):
                continue
            serving[stop["name"]].append((line, index))
    walk_links = nearby_transfer_links(lines)

    def visit(name, path, used_lines, visited):
        for line, board_index in serving[name]:
            family = _line_family(line)
            if family in used_lines:
                continue
            stops = line["stop_objs"]
            passed = set()
            for drop_index in range(board_index + 1, len(stops)):
                drop = stops[drop_index]["name"]
                if drop in visited or drop in passed or drop.casefold() in line.get("blocked_stops", ()):
                    break
                passed.add(drop)
                next_path = (*path, (line, board_index, drop_index))
                if drop in ends:
                    yield next_path
                if len(next_path) >= max_rides:
                    continue
                next_used = used_lines | {family}
                next_visited = visited | passed
                if serving[drop]:
                    yield from visit(drop, next_path, next_used, next_visited)
                for neighbor in walk_links.get(drop, ()):
                    if neighbor in next_visited or not serving[neighbor]:
                        continue
                    yield from visit(
                        neighbor,
                        next_path,
                        next_used,
                        next_visited | {neighbor},
                    )

    for name in starts:
        yield from visit(name, (), set(), {name})


def build_journey(origin, destination, path, passenger):
    rides = [
        make_transit_leg(line, line["stop_objs"][start], line["stop_objs"][end], start, end, passenger)
        for line, start, end in path
    ]
    legs = [make_walk_leg(origin, rides[0]["boarding"], "origin_to_board")]
    transfers = []
    for index, ride in enumerate(rides):
        if index:
            previous = rides[index - 1]
            walk = make_walk_leg(previous["dropoff"], ride["boarding"], "transfer")
            transfer = make_transfer_note(
                previous["line_code"], ride["line_code"], walk, ride["expected_wait_min"]
            )
            transfer.update({"dropoff": previous["dropoff"], "boarding": ride["boarding"]})
            transfers.append(transfer)
        legs.append(ride)
    legs.append(make_walk_leg(rides[-1]["dropoff"], destination, "alight_to_destination"))
    journey_id = "|".join(
        f"{_line_path_key(line)}:{start}-{end}" for line, start, end in path
    )
    return assemble_route(journey_id, origin, destination, legs, transfers, ["transfer" if transfers else "direct"])


def build_walk_only(origin: dict, destination: dict) -> dict | None:
    dist = haversine_m(origin["lat"], origin["lng"], destination["lat"], destination["lng"])
    if dist > 1500:
        return None
    walk = make_walk_leg(origin, destination, "walk_only")
    return assemble_route(
        "walk-only",
        origin,
        destination,
        [walk],
        [],
        ["walk_only"],
    )


def plan_routes(
    origin: dict,
    destination: dict,
    locations: list[dict],
    transit_lines: list[dict],
    *,
    max_transfers: int = MAX_TRANSFERS_DEFAULT,
    max_walk_m: int = MAX_TOTAL_WALK_M,
    passenger: str = "regular",
    preferred_modes: list[str] | None = None,
) -> dict[str, Any]:
    """
    Main entry. Returns API-shaped payload with ranked alternatives.
    """
    max_transfers = min(3, max(0, max_transfers))
    lines = enrich_lines(transit_lines, locations)
    if preferred_modes:
        lines = [ln for ln in lines if ln["mode"] in preferred_modes]

    origin_n = {
        "name": origin.get("name") or "Start",
        "lat": float(origin["lat"]),
        "lng": float(origin["lng"]),
    }
    dest_n = {
        "name": destination.get("name") or "End",
        "lat": float(destination["lat"]),
        "lng": float(destination["lng"]),
    }

    served_names = {stop["name"] for line in lines for stop in line["stop_objs"]}
    stops = [loc for loc in locations if loc["name"] in served_names]
    near_o = nearest_stops(origin_n["lat"], origin_n["lng"], stops)
    near_d = nearest_stops(dest_n["lat"], dest_n["lng"], stops)
    starts = {loc["name"] for loc, distance in near_o if distance <= MAX_WALK_TO_STOP_M}
    ends = {loc["name"] for loc, distance in near_d if distance <= MAX_WALK_TO_STOP_M}

    candidates = [
        build_journey(origin_n, dest_n, path, passenger)
        for path in transit_paths(lines, sorted(starts), ends, max_transfers + 1)
    ]
    walk_only = build_walk_only(origin_n, dest_n)
    if walk_only and not preferred_modes:
        candidates.append(walk_only)

    candidates = score_routes([
        route for route in candidates if route["summary"]["walk_meters"] <= max_walk_m
    ])
    candidates.sort(key=lambda route: (route["scores"]["recommended"], route["id"]))
    selected = {}
    for metric in ("duration_min", "fare_php", "transfers", "walk_meters"):
        eligible = [route for route in candidates if route["summary"][metric] is not None]
        if eligible:
            best = min(eligible, key=lambda route: (
                route["summary"][metric], route["summary"]["duration_min"], route["id"]
            ))
            selected[best["id"]] = best
    for route in candidates:
        if len(selected) >= MAX_OPTIONS:
            break
        selected[route["id"]] = route
    candidates = [route for route in candidates if route["id"] in selected]

    suggestions = []
    if not candidates:
        suggestions = [
            "Relax max walking distance.",
            "Allow more transfers.",
            "Pick a nearby terminal or landmark as From/To.",
            "Try all vehicle types if a filter is selected.",
        ]

    payload = {
        "ok": True,
        "routes": candidates,
        "count": len(candidates),
        "suggestions": suggestions,
        "assumptions": _assumptions(),
        "cached": False,
    }

    return payload


def _assumptions() -> dict:
    return {
        "walk_speed_m_per_min": WALK_SPEED_M_PER_MIN,
        "fare_model": "One fare rule per ride. Missing fares remain unknown.",
        "walking_distance_method": "Straight-line estimate. Pedestrian route unavailable.",
        "transit_geometry_method": "Schematic line through ordered catalog stops.",
        "wait_model": "Expected wait ≈ half headway (jeepney ~8 min headway).",
        "realtime": False,
        "max_transfers_default": MAX_TRANSFERS_DEFAULT,
        "recommended_formula": (
            "0.45*norm(time) + 0.25*norm(fare) + 0.20*norm(transfers) + 0.10*norm(walk)"
        ),
    }
