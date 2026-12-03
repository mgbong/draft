"""Municipal coverage for public trip search, GPS, and map pins."""

import json
from functools import lru_cache
from pathlib import Path

TRIP_CITIES = ("Cebu City", "Mandaue City", "Lapu-Lapu City", "Talisay City", "Minglanilla")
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
    if not (10.10 <= lat <= 10.60 and 123.64 <= lng <= 124.15):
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
