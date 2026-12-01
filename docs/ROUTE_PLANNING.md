# Guest trip planning

## What was already in place

Guests could open Plan Trip without logging in. The Flask app already served the page and exposed location and route search. SQLite held public routes, ordered stops, reroutes, and advisories. The page used Leaflet and OpenStreetMap. It already supported autocomplete, a map picker, browser location, route cards, trip steps, and save-on-device.

The old planner searched direct rides and single transfers at a fixed hub list. For some long trips it copied a result and added a second transfer without adding a third ride. It also treated stored stop order as reversible and could reuse cached results after a service notice changed.

## What changed

- The guest form supports catalog search, map selection, one-time browser location, swapping, clearing, and vehicle filters. The server validates map points against the trip catalog. Coordinate lookups stay on Biyahero. Precise map picks and GPS fixes stay out of recent places.
- The comparison view offers Fastest, Cheapest, Fewest Transfers, and Shortest Walk. Open View Itinerary for a selected route, then use Back to Route Results to keep the search. The page keeps those views in memory. Save on this device still saves a trip locally when requested.
- Results, itinerary, map, and legend use the same leg data. A legend entry is added when its marker or line is drawn. Rides get distinct line patterns and leg numbers. Selecting a segment opens and focuses its itinerary step. A step's Show on map button highlights the path and fits its bounds.
- Active published reroutes can replace a route's stop order. Route-specific notices show the line, source, dates, and verification label. A route-wide suspension removes the line. Exact stop names in a stop-specific suspension break travel through those stops. General traffic notices remain advisory.

## Graph and ranking

The planner builds a directed graph from published stop sequences. At each boardable stop, it can travel forward to a later stop on the same line or board another line at the same catalog stop. Consecutive stops on one vehicle form a single ride and one fare. Return service requires a separate ordered line.

The search allows up to four rides. It rejects repeated lines, repeated stops, unresolved stop names, and suspended connections. Start and end connectors use up to six nearby served stops and a maximum straight-line distance of 900 m per endpoint. The total walk budget also applies. A short walking-only option can appear with All vehicles.

The API retains up to five alternatives. It preserves the best candidate per metric and fills remaining slots by the weighted score. Metric ties use estimated duration, then the route ID. The score uses normalized time (45%), fare (25%), transfers (20%), and walk distance (10%). Unknown fare receives the highest normalized fare penalty and is excluded from cheapest rankings. Route verification appears separately from the comparative best match.

## Fare, time, and map data

| Metric | Method |
| --- | --- |
| Fare | An active, reviewed SQLite rule applies per ride. Route rules take priority over mode rules. Fixed fares use the entered amount. Distance fares use the base plus the rate above the base distance. Amounts use the existing peso rounding. A missing fare stays unavailable. The guest flow uses regular fares. |
| Ride | Distance along a surveyed path when available, else distance along ordered stop points, divided by the existing mode speed assumption. |
| Wait | Half the recorded frequency when present, otherwise half the planner's assumed mode frequency. |
| Walking | Straight-line distance at 75 m/min. Shared-stop transfers add zero walking. This excludes separate-stop paths, street crossings, and turn-by-turn directions. |
| Geometry | A recent staff-verified route can supply a GeoJSON LineString with quality set to surveyed. Every stop must match a vertex in travel order. The planner clips it at the boarding and drop-off points. Other ride paths are labeled schematic, and walking lines are dashed distance guides. |

A staff verification timestamp is required for a Verified label. The existing 90-day review window marks potentially outdated records. Seed rows are pending even if the old catalog seed set the verification flag. A shared-stop transfer prevents an overall Verified label until transfer validation data exists. Geometry and fares have separate availability labels.

## API and migration

| Endpoint | Behavior |
| --- | --- |
| GET /api/locations | Partial search across names, barangays, and cities. The limit is validated and capped. |
| GET /api/geocode/reverse | Looks up coordinates in the local catalog. Returns covered and place. A point over 1.2 km from a catalog place is outside the lookup area. |
| POST /api/routes/search | Accepts from, to, max_transfers, max_walk_m, and preferred_modes. Returns routes with summary, legs, verification, and advisories alongside the existing options summaries. Bad requests return 400, rate limits return 429, and unavailable route data returns 503. |
| POST /api/fares/estimate | Keeps the separate fare guide's existing estimate rules and uses the updated planner. |

Startup creates the ri_fare_rules table and its uniqueness index through existing schema initialization. Existing tables stay in place. A reviewed rule needs a source, verification date, dates of effect, mode, and fixed or distance inputs. An optional route ID scopes a rule to a single route. The migration seeds zero guest fare rules.

## Files and checks

- app.py and services/catalog.py read live route records and validate guest requests.
- routing/planner.py builds and ranks journeys. routing/estimation.py accepts database fare rules.
- database/route_info_schema.sql adds the fare rules table and index.
- html/plan-trip.html, js/location-search.js, js/plan-trip-map.js, and css/route-search.css wire the form, comparison, itinerary, and legend.
- test_routing.py covers routes, ranking, and estimates. test_guest_trip.py uses an isolated SQLite database and Flask test client.

Run python -B test_routing.py and python -B test_guest_trip.py. The routing suite passed 29 checks. Both Flask integration tests passed, covering guest access, staff denial, coordinate validation, vehicle filters, unavailable and configured fares, notices, and suspensions. Both JavaScript files passed node --check. A mock-map script also passed checks for route switching, direct and transfer legend entries, line styles, and missing-fare ranking. The in-app browser timed out reaching the local Flask server. Browser interaction and device geolocation still need an end-to-end check.

## Data still needed

The pasted request was available. The separate evaluation guide and GIS reference image were absent from the provided files. The catalog and its 1.2 km lookup radius are the current coverage rule until an approved boundary is supplied. The bundled records lack reviewed guest fare rules and field-confirmed road geometry, pedestrian links, transfer records, and measured wait and ride times. Published seed routes remain available for planning estimates with a pending label. Exact walking guidance and field accuracy require validated records.
