"""Municipal coverage for public trip search, GPS, and map pins."""

import json
from functools import lru_cache
from pathlib import Path

TRIP_CITIES = ("City of Naga", "San Fernando", "Minglanilla", "Talisay City", "Cebu City", "Mandaue City")
COVERAGE_ERROR = "Biyahero covers Naga to Mandaue only. Choose a stop within the service area."
# Shown when Route Information Admin tries to save a pin outside the corridor.
STOP_COVERAGE_ERROR = (
    "Invalid pin. That spot is outside Biyahero’s coverage (Naga to Mandaue). "
    "Move the pin inside the service area, then Save."
)
DATA = Path(__file__).resolve().parent.parent / "data"


@lru_cache(maxsize=1)
def _polygons():
    areas = json.loads((DATA / "cebu_trip_boundaries.json").read_text(encoding="utf-8"))["areas"]
    for city in areas:
        shape = areas[city]
        areas[city] = [shape["coordinates"]] if shape["type"] == "Polygon" else shape["coordinates"]
    return areas


def _inside_ring(x, y, ring):
    inside = False
    for (x0, y0), (x1, y1) in zip(ring, ring[1:]):
        if (y0 > y) != (y1 > y) and x < x0 + (x1 - x0) * (y - y0) / (y1 - y0):
            inside = not inside
    return inside


def city_at(lat, lng):
    if not (10.05 <= lat <= 10.60 and 123.60 <= lng <= 124.15):
        return None
    for city in TRIP_CITIES:
        for exterior, *holes in _polygons()[city]:
            if _inside_ring(lng, lat, exterior) and not any(_inside_ring(lng, lat, hole) for hole in holes):
                return city
    return None


def covered_places(places):
    return [
        place for place in places
        if place.get("city") in TRIP_CITIES and city_at(place["lat"], place["lng"]) == place["city"]
    ]


def route_lgus(stops):
    """A route needs two stops, and every stop must be in the corridor."""
    cities = [city_at(stop["lat"], stop["lng"]) for stop in stops]
    if len(cities) < 2 or None in cities:
        return []
    return [city for city in TRIP_CITIES if city in cities]


def route_record_lgus(conn):
    """Include any known in-area stop when finding draft routes for review."""
    by_route = {}
    for stop in conn.execute("""SELECT link.route_id,s.lat,s.lng FROM ri_route_stops link
                               JOIN ri_stops s ON s.id=link.stop_id"""):
        city = city_at(stop["lat"], stop["lng"])
        if city:
            by_route.setdefault(stop["route_id"], set()).add(city)
    return {route_id: [city for city in TRIP_CITIES if city in cities]
            for route_id, cities in by_route.items()}
