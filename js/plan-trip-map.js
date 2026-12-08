/**
 * plan-trip-map.js — Location search + Route Planning UI
 * ======================================================
 * UI layer only. Routing algorithm lives in routing/planner.py.
 *
 * - From/To, swap, GPS, map pick
 * - Ranked alternatives (Fastest / Cheapest / Fewest transfers / Shortest walk)
 * - Detailed legs, transfer warnings
 * - Map: dotted walking legs, solid transit, labeled endpoint and stop markers
 */

const CEBU_CENTER = [10.3157, 123.8854];


const findBtn = document.querySelector("#find-routes-btn");
const swapBtn = document.querySelector("#swap-btn");
const statusEl = document.querySelector("#trip-map-status");
const mapEl = document.querySelector("#trip-map");
const resultsEl = document.querySelector("#results-area");
const resultsHeading = document.querySelector("#results-heading");
const validationEl = document.querySelector("#trip-validation-msg");
const sortGroup = document.querySelector("#route-sort");
const modeButtons = [...document.querySelectorAll("[data-modes]")];
const sortKey = () => sortGroup.querySelector(":checked").value;
const sortOptions = {
  fastest: ["duration_min", "Fastest"],
  cheapest: ["fare_php", "Cheapest"],
  fewest_transfers: ["transfers", "Fewest transfers"],
  shortest_walk: ["walk_meters", "Shortest walk"],
};
const maxTransfersEl = document.querySelector("#pref-max-transfers");
const maxWalkEl = document.querySelector("#pref-max-walk");
const fitButton = document.querySelector("#fit-trip");
const mapPickToggle = document.querySelector("#map-pick-toggle");
const mapPickTargetSelect = document.querySelector("#map-pick-target");
const searchForm = document.querySelector("#trip-search-form");
const tripDraftKey = "biyahero_trip_login_draft";
const mainNav = document.querySelector(".trip-guest-menu");
const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
function syncMotionPreference() {
  document.body.classList.toggle("motion-reduced", Boolean(reduceMotion?.matches));
  const spinner = findBtn.querySelector(".ri-loader-4-line");
  if (!spinner) return;
  spinner.getAnimations().forEach(animation => animation.cancel());
  if (!reduceMotion?.matches) {
    spinner.animate([{ rotate: "0deg" }, { rotate: "360deg" }], { duration: 750, iterations: Infinity });
  }
}
syncMotionPreference();
reduceMotion?.addEventListener?.("change", syncMotionPreference);
const wideLayout = window.matchMedia("(min-width: 1024px)");
const xlLayout = window.matchMedia("(min-width: 1280px)");
const shortViewport = window.matchMedia("(max-height: 700px)");
const compactNav = window.matchMedia("(max-width: 767px)");
const formSummary = document.querySelector("#trip-form-summary");
const formSummaryText = document.querySelector("#trip-form-summary-text");
const formEditBtn = document.querySelector("#trip-form-edit");
function syncWorkspace() {
  document.body.classList.toggle("trip-wide", wideLayout.matches);
  document.body.classList.toggle("trip-xl", xlLayout.matches);
  /* Desktop always locks the viewport so results scroll inside the sidebar. */
  document.body.classList.toggle("trip-locked", wideLayout.matches);
  document.body.classList.toggle("trip-short", shortViewport.matches);
}
for (const query of [wideLayout, xlLayout, shortViewport]) query.addEventListener("change", syncWorkspace);
syncWorkspace();
function syncGuestMenu() {
  if (mainNav) {
    mainNav.classList.toggle("is-compact", compactNav.matches);
    mainNav.open = !compactNav.matches;
  }
}
compactNav.addEventListener("change", syncGuestMenu);
syncGuestMenu();
const leafletAvailable = typeof L !== "undefined";
const theme = getComputedStyle(document.documentElement);
const mapColors = Object.fromEntries(Object.entries({
  selected: "route-selected", alternative: "route-alternative", walking: "route-walk",
  origin: "info", destination: "accent", stop: "text-primary", focus: "warning", outline: "page",
}).map(([key, token]) => [key, theme.getPropertyValue("--biyahero-" + token).trim()]));
const legend = document.querySelector("#trip-map-legend");
const pickerRequests = new Map();
const mapPickBanner = document.querySelector("#map-pick-banner");
const mapPickLabel = document.querySelector("#map-pick-label");
const mapPickConfirm = document.querySelector("#map-pick-confirm");
const mapPickCancel = document.querySelector("#map-pick-cancel");
const mapPickUndo = document.querySelector("#map-pick-undo");
const mapFallback = document.querySelector("#map-fallback");

if (leafletAvailable) L.Icon.Default.imagePath = "../api/leaflet/dist/images/";

const map = leafletAvailable ? L.map(mapEl, {
  zoomControl: false,
  attributionControl: true,
  scrollWheelZoom: true,
}).setView(CEBU_CENTER, 13) : null;
/* Keyless Midnight Navy basemap: OSM + CSS dark filter. */
if (map) L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  className: "dark-osm-tiles",
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
}).on("tileerror", () => {
  mapFallback.hidden = false;
}).on("tileload", () => {
  mapFallback.hidden = true;
}).addTo(map);
if (!map) {
  mapFallback.hidden = false;
  legend.hidden = true;
  document.querySelector(".trip-zoom").hidden = true;
} else {
  map.createPane("tripStepFocus").style.zIndex = "640";
  new ResizeObserver(() => map.invalidateSize({ pan: false, debounceMoveend: true })).observe(mapEl);
  document.querySelector("#trip-zoom-in").addEventListener("click", () => map.zoomIn(1, { animate: !reduceMotion?.matches }));
  document.querySelector("#trip-zoom-out").addEventListener("click", () => map.zoomOut(1, { animate: !reduceMotion?.matches }));
}

const routeLayer = map ? L.layerGroup().addTo(map) : null;
const endpointsLayer = map ? L.layerGroup().addTo(map) : null;
const pickLayer = map ? L.layerGroup().addTo(map) : null;
const stepLayer = map ? L.layerGroup().addTo(map) : null;

let routePlans = []; // full Route objects from API
let activeRouteId = null;
let itineraryOpen = false;

function syncFormCollapse(forceOpen = false) {
  const hasRoutes = routePlans.length > 0;
  /* Collapse the OD form on short screens so the first route card stays visible. */
  const collapse = !forceOpen && hasRoutes && shortViewport.matches;
  document.body.classList.toggle("trip-form-collapsed", collapse);
  if (!formSummary) return;
  formSummary.hidden = !collapse;
  if (!collapse) return;
  const start = window.LocationPickers?.["start-picker"]?.getSelected()?.name
    || document.querySelector("#starting-point")?.value || "Origin";
  const dest = window.LocationPickers?.["dest-picker"]?.getSelected()?.name
    || document.querySelector("#destination")?.value || "Destination";
  formSummaryText.textContent = `${start} → ${dest}`;
}
formEditBtn?.addEventListener("click", () => syncFormCollapse(true));
for (const query of [wideLayout, shortViewport]) {
  query.addEventListener("change", () => {
    syncFormCollapse();
    map?.invalidateSize({ pan: false });
  });
}
let pickTarget = null;
let pickLatLng = null;
let lastQuery = null;
let pendingSearch;
let routeBounds = [];
let renderedLegs = [];
let comparedRoutes = null;
let activeMode = "jeepney";
let searchSuggestions = [];
let selectedOnMap = null;
let selectedAlternatives = null;
let selectedStreetParts = [];
let livePuck = null;
let streetSteps = [];

const navigation = TripNavigation.create({
  onGeometry: (route, parts, steps) => {
    selectedStreetParts = parts;
    streetSteps = steps;
    drawRoutePlan(route, parts);
    paintStreetGuide();
  },
  onStateChange: (ready, active, failed) => {
    const help = document.querySelector("#trip-live-help");
    help.hidden = ready || active;
    const liveButton = document.querySelector("#trip-live");
    if (help.hidden) liveButton.removeAttribute("aria-describedby");
    else liveButton.setAttribute("aria-describedby", help.id);
    help.textContent = !selectedOnMap ? "Find a route to start navigation."
      : failed ? "Street directions are unavailable." : "Finding street directions...";
  },
  describeRoute: route => {
    const rides = route.legs.filter(leg => leg.type === "transit");
    return {
      codes: [...new Set(rides.map(leg => leg.line_code))].join(" / ") || "Walk",
      fare: fareLabel(route),
    };
  },
  onPreview: (place, index, pan) => {
    for (const button of resultsEl.querySelectorAll("[data-street-step]")) {
      if (Number(button.dataset.streetStep) === index) button.setAttribute("aria-current", "step");
      else button.removeAttribute("aria-current");
    }
    stepLayer?.clearLayers();
    if (!map || !place) return;
    const coords = [place.lat, place.lng];
    L.circleMarker(coords, { pane: "tripStepFocus", radius: 7, color: mapColors.outline, weight: 3,
      fillColor: mapColors.focus, fillOpacity: 1, interactive: false }).addTo(stepLayer);
    if (pan) map.panTo(coords, { animate: !reduceMotion?.matches });
  },
  onPosition: (place, heading) => {
    if (!map) return;
    const coords = [place.lat, place.lng];
    if (!livePuck) {
      livePuck = L.marker(coords, {
        zIndexOffset: 1000,
        interactive: false,
        keyboard: false,
        icon: L.divIcon({
          className: "trip-live-puck",
          html: '<span class="trip-live-puck__arrow"></span>',
          iconSize: [26, 26],
          iconAnchor: [13, 13],
        }),
      }).addTo(map);
    }
    livePuck.setLatLng(coords);
    if (heading !== null) {
      livePuck.getElement()?.style.setProperty("--trip-bearing", heading + "deg");
      livePuck.getElement()?.classList.add("has-bearing");
    }
    if (!map.getBounds().pad(-.2).contains(coords)) map.panTo(coords, { animate: !reduceMotion?.matches });
  },
  onClearPosition: () => {
    livePuck?.remove();
    livePuck = null;
  },
});

function escapeHtml(value) {
  const element = document.createElement("span");
  element.textContent = String(value ?? "");
  return element.innerHTML.replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function fitTrip() {
  if (!map || !routeBounds.length) return;
  const topHud = document.querySelector(".trip-map-hud--top");
  const bottomHud = document.querySelector(".trip-map-hud--bottom");
  const topPad = Math.min((topHud?.offsetHeight || 0) + 24, mapEl.clientHeight / 3);
  const bottomPad = Math.min((bottomHud?.offsetHeight || 0) + 24, mapEl.clientHeight / 3);
  map.fitBounds(routeBounds, {
    paddingTopLeft: [32, Math.max(48, topPad)],
    paddingBottomRight: [32, Math.max(64, bottomPad)],
    maxZoom: 16,
    animate: !reduceMotion?.matches,
  });
}

fitButton?.addEventListener("click", fitTrip);

function focusLeg(index, fromMap) {
  const layer = renderedLegs[index];
  if (!layer) return;
  if (fromMap) {
    if (!itineraryOpen) {
      itineraryOpen = true;
      renderResults();
    }
    document.querySelector(`[data-map-leg="${index}"]`)?.focus();
  } else {
    map.fitBounds(layer.getBounds(), { padding: [40, 40], maxZoom: 16, animate: !reduceMotion?.matches });
    layer.openPopup();
  }
}

function setStatus(msg) {
  if (statusEl) statusEl.textContent = msg;
}
function setValidation(msg) {
  if (!validationEl) return;
  const span = validationEl.querySelector("span") || validationEl;
  span.textContent = msg;
  validationEl.hidden = !msg;
}
function clearValidation() {
  setValidation("");
}

function endpointLabel(place) {
  return place?.name ? place.name + (place.city ? " (" + place.city.toUpperCase() + ")" : "") : "";
}

function modeLabel(leg) {
  const description = [leg.line_code, leg.line_name, leg.operator_name].join(" ").toLowerCase();
  if (description.includes("mybus") || description.includes("my bus")) return "MyBus";
  if (description.includes("cibus")) return "CIBUS";
  if (leg.mode === "modern_jeepney") return "Modern Jeepney";
  if (leg.mode === "jeepney") return "Traditional Jeepney";
  return leg.mode === "bus" ? "Bus" : leg.mode.replaceAll("_", " ");
}

function routeUsesModes(route, modes) {
  const wanted = new Set(modes);
  return (route?.legs || []).some((leg) => leg.type === "transit" && wanted.has(leg.mode));
}

function displayRoute(route) {
  if (selectedOnMap === route) {
    if (route && selectedAlternatives !== routePlans) drawRoutePlan(route, selectedStreetParts);
    selectedAlternatives = routePlans;
    return;
  }
  selectedOnMap = route;
  selectedAlternatives = routePlans;
  selectedStreetParts = [];
  stepLayer?.clearLayers();
  streetSteps = [];
  paintStreetGuide();
  drawRoutePlan(route);
  navigation.select(route);
}

const formatFare = value => new Intl.NumberFormat("en-PH", {
  style: "currency", currency: "PHP", currencyDisplay: "narrowSymbol",
}).format(value);

function fareLabel(route) {
  const fare = route.summary.fare_php;
  const walkOnly = route.legs.every(leg => leg.type === "walk");
  return Number.isFinite(fare) && (fare > 0 || (fare === 0 && walkOnly))
    ? formatFare(fare) : "Fare estimate unavailable.";
}

function durationLabel(route) {
  const minutes = route.summary.duration_min;
  return Number.isFinite(minutes) ? "~" + TripNavigation.formatTime(minutes) : "Time unavailable";
}

function routeMetrics(route) {
  const { distance_m: meters, transfers, walk_meters: walk } = route.summary;
  const distance = Number.isFinite(meters) ? TripNavigation.formatDistance(meters) : "Distance unavailable";
  const transferText = !Number.isFinite(transfers)
    ? "Transfers unavailable"
    : transfers === 0 ? "Direct (0 transfers)" : `${transfers} ${transfers === 1 ? "transfer" : "transfers"}`;
  const walkText = !Number.isFinite(walk) ? "Walk unavailable" : `${walk} m walk`;
  return `${distance} · ${transferText} · ${walkText}`;
}

function paintStreetGuide() {
  const list = resultsEl.querySelector("[data-street-steps]");
  if (!list) return;
  list.parentElement.hidden = !streetSteps.some(step => Number.isFinite(step.meters));
  const count = streetSteps.filter(step => step.meters > 0).length;
  list.parentElement.querySelector("[data-street-count]").textContent =
    count ? ` (${count} segment${count === 1 ? "" : "s"})` : "";
  const rows = streetSteps.map((step, index) => {
    if (!Number.isFinite(step.meters)) return null;
    const row = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.streetStep = index;
    button.addEventListener("click", () => navigation.previewStep(index));
    if (navigation.getPreviewIndex() === index) button.setAttribute("aria-current", "step");
    const label = document.createElement("span");
    label.textContent = step.title;
    button.append(label);
    if (Number.isFinite(step.meters) && step.meters > 0) {
      const length = document.createElement("span");
      length.textContent = TripNavigation.turnDistance(step.meters);
      button.append(length);
    }
    row.append(button);
    return row;
  });
  list.replaceChildren(...rows.filter(Boolean));
}

function metricValue(route, metric) {
  const value = route.summary[metric];
  if (metric === "fare_php" && value === 0 && route.legs.some(leg => leg.type === "transit")) return Infinity;
  return Number.isFinite(value) && value >= 0 ? value : Infinity;
}

function sortRoutes(list, criterion) {
  const [metric] = sortOptions[criterion];
  const score = route => metricValue(route, metric);
  return [...list].sort((a, b) => score(a) - score(b) ||
    metricValue(a, "duration_min") - metricValue(b, "duration_min") || a.id.localeCompare(b.id));
}


function showSkeleton() {
  resultsHeading.textContent = "Finding validated routes...";
  resultsEl.setAttribute("aria-busy", "true");
  resultsEl.innerHTML = '<div class="rs-skeleton" aria-hidden="true"></div>';
}

function renderNetworkError(message) {
  resultsHeading.textContent = "Route search unavailable";
  resultsEl.innerHTML = `
    <div class="rs-empty trip-network-error">
      <p>${escapeHtml(message)}</p>
      <button type="button" class="trip-mini-btn" id="retry-route-search">Try again</button>
    </div>`;
  resultsEl.querySelector("#retry-route-search").addEventListener("click", showRoute);
}

function mapLegend(hasAlternatives = false) {
  if (!legend) return;
  const entries = [
    ["Transit route", "transit"], ["Walking leg", "walking"],
    ["Origin", "origin"], ["Destination", "destination"], ["Boarding / transfer stop", "stop"],
    ["Current step", "focus"],
  ];
  if (hasAlternatives) entries.splice(1, 0, ["Alternative route", "alternative"]);
  legend.querySelector("ul").innerHTML = entries.map(([label, kind]) =>
    `<li><span class="trip-legend-mark trip-legend-mark--${kind}" aria-hidden="true"></span><span>${label}</span></li>`
  ).join("");
  /* Stay collapsed unless the rider opened it on purpose. */
  if (!legend.dataset.keepOpen) legend.open = false;
}
legend?.addEventListener("toggle", () => {
  if (legend.open) legend.dataset.keepOpen = "1";
  else delete legend.dataset.keepOpen;
});

function drawRoutePlan(route, streetParts = []) {
  if (!map) return;
  routeLayer.clearLayers();
  renderedLegs = [];
  routeBounds = [];
  fitButton.hidden = !route?.legs?.length;

  if (fitButton.hidden) {
    mapLegend();
    return;
  }

  endpointsLayer.clearLayers();
  let hasAlternatives = false;
  for (const alternative of routePlans) {
    if (alternative === route) continue;
    for (const leg of alternative.legs) {
      const coords = leg.geometry?.coordinates?.map(([lng, lat]) => [lat, lng]);
      if (!coords || coords.length < 2 || !leg.distance_m) continue;
      const walk = leg.type === "walk";
      const label = alternative.legs.filter(part => part.type === "transit").map(part => part.line_code).join(" → ") || "Walk only";
      L.polyline(coords, {
        color: walk ? mapColors.walking : mapColors.alternative,
        opacity: .65, weight: walk ? 3 : 4, dashArray: walk ? "1 7" : null,
      }).bindTooltip("Alternative: " + escapeHtml(label)).addTo(routeLayer);
      hasAlternatives = true;
    }
  }
  let ride = 0;
  const marker = (point, label, fillColor, content, index, color = mapColors.destination) => {
    const position = [point.lat, point.lng];
    L.circleMarker(position, { radius: 6, color, weight: 2, fillColor, fillOpacity: 1 })
      .bindPopup(`<strong>${escapeHtml(label)}</strong><br>${content}`)
      .on("click", () => focusLeg(index, true))
      .addTo(routeLayer);
    routeBounds.push(position);
  };

  const atSamePoint = (a, b) => a.lat === b.lat && a.lng === b.lng;
  const rides = route.legs.filter(leg => leg.type === "transit");
  route.legs.forEach((leg, index) => {
    const street = streetParts[index];
    const coords = (street?.coordinates || leg.geometry?.coordinates || []).map(([lng, lat]) => [lat, lng]);
    const walking = leg.type === "walk";
    if (!walking) ride += 1;
    const label = walking ? (street ? "Walking path" : "Walking distance guide") :
      `Leg ${ride} · ${modeLabel(leg)} ${leg.line_code}${!street && leg.geometry?.approximate ? " (schematic)" : ""}`;
    const color = walking ? mapColors.walking : mapColors.selected;
    const dashArray = walking ? "1 7" : null;
    if (coords.length >= 2 && leg.distance_m > 0) {
      const weight = walking ? 3 : 5;
      const popup = walking ? `${escapeHtml(leg.from.name)} → ${escapeHtml(leg.to.name)}` :
        `${escapeHtml(leg.boarding.name)} → ${escapeHtml(leg.dropoff.name)}<br>` +
        `${escapeHtml(leg.fare?.label)} · ~${leg.duration_min} min · ${escapeHtml(leg.verification)}`;
      const path = L.polyline(coords, { color, weight, dashArray }).addTo(routeLayer)
        .bindPopup(`<strong>${escapeHtml(label)}</strong><br>${popup}`)
        .on("click", () => focusLeg(index, true));
      renderedLegs[index] = path;
      const bounds = path.getBounds();
      routeBounds.push(bounds.getSouthWest(), bounds.getNorthEast());
      if (!walking || leg.distance_m >= 180 || !rides.length) {
        const segmentLengths = coords.slice(1).map((point, i) => map.distance(coords[i], point));
        let half = segmentLengths.reduce((sum, value) => sum + value, 0) / 2;
        const mid = segmentLengths.findIndex(length => {
          if (half <= length) return true;
          half -= length;
          return false;
        });
        if (mid >= 0) {
          const part = segmentLengths[mid] ? half / segmentLengths[mid] : 0;
          const anchor = coords[mid].map((value, axis) => value + (coords[mid + 1][axis] - value) * part);
          const minutes = street ? street.minutes + (leg.expected_wait_min || 0) : leg.duration_min;
          L.tooltip({ permanent: true, direction: "top", offset: [0, -5], className: "trip-map-eta" })
            .setLatLng(anchor)
            .setContent(TripNavigation.measure(minutes, street?.meters ?? leg.distance_m))
            .addTo(routeLayer);
        }
      }
    }
    if (walking) return;

    for (const stop of (leg.stops || []).slice(1, -1)) {
      marker(stop, "Route stop", mapColors.stop, escapeHtml(stop.name), index);
    }

    const previous = rides[ride - 2];
    const boardTitle = previous ? "Transfer / board" : "Board";
    const boardText = `${escapeHtml(leg.boarding.name)}<br>${escapeHtml(leg.line_code)} · ${escapeHtml(leg.vehicle_sign)}`;
    if (!atSamePoint(route.from, leg.boarding)) marker(leg.boarding, boardTitle, mapColors.stop, boardText, index);
    if (!atSamePoint(route.to, leg.dropoff)) {
      marker(leg.dropoff, "Drop off", mapColors.stop, `${escapeHtml(leg.dropoff.name)}<br>${escapeHtml(leg.line_code)}`, index);
    }
    if (leg.advisories?.length && coords.length >= 2) {
      L.polyline(coords, { color: mapColors.focus, weight: 2, dashArray: "2 8" })
        .bindPopup(leg.advisories.map(notice => escapeHtml(notice.title)).join("<br>"))
        .on("click", () => focusLeg(index, true))
        .addTo(routeLayer);
    }
  });


  marker(route.from, "Origin", mapColors.origin, escapeHtml(route.from.name), 0, mapColors.outline);
  marker(route.to, "Destination", mapColors.destination, escapeHtml(route.to.name),
    Math.max(0, route.legs.length - 1), mapColors.outline);
  mapLegend(hasAlternatives);
  map.invalidateSize();
  fitTrip();
  setStatus(endpointLabel(window.LocationPickers?.["start-picker"]?.getSelected()) + " → " +
    endpointLabel(window.LocationPickers?.["dest-picker"]?.getSelected()));
}

function renderBoardingTimeline(legs) {
  const steps = legs.map((leg, index) => ({ leg, index }))
    .filter(({ leg }) => leg.type !== "walk" || leg.distance_m > 0);
  const row = (kind, title, instruction, note = "", mapButton = "") => `
    <li class="trip-guide-step trip-guide-step--${kind}">
      <div>
        <h4>${escapeHtml(title)}</h4>
        <p>${escapeHtml(instruction)}</p>
        ${note ? `<p class="trip-guide-note">${escapeHtml(note)}</p>` : ""}
      </div>
      ${mapButton}
    </li>`;
  return `<ol class="trip-guide-timeline" role="list">${steps.map(({ leg, index }, position) => {
    const final = position === steps.length - 1;
    const mapButton = map && leg.distance_m > 0
      ? `<button type="button" class="trip-mini-btn trip-guide-map" data-map-leg="${index}">Show on map</button>` : "";
    if (leg.type === "walk") {
      const title = final ? "Walk to your destination" : position === 0 ? "Walk to stop" : "Walk to the next stop";
      return row(final ? "arrive" : "walk", title, `Walk about ${leg.distance_m} m to ${leg.to.name}.`,
        [leg.steps?.[0]?.accessibility, formatFare(0)].filter(Boolean).join(" · "), mapButton);
    }
    const notes = [
      leg.vehicle_sign,
      Number.isFinite(leg.expected_wait_min) ? `About ${TripNavigation.formatTime(leg.expected_wait_min)} wait` : "",
      Number.isFinite(leg.ride_min) ? `About ${TripNavigation.formatTime(leg.ride_min)} on board` : "",
      Number.isFinite(leg.fare?.amount) && leg.fare.amount > 0 ? formatFare(leg.fare.amount) + " fare" : "Fare estimate unavailable.",
    ].filter(Boolean).join(" · ");
    return row("board", "Board " + leg.line_code,
      `Take ${leg.line_code} (${modeLabel(leg)}) from ${leg.boarding.name}.`, notes, mapButton)
      + row(final ? "arrive" : "drop", final ? "Drop-off & arrive" : "Drop off", `Get off at ${leg.dropoff.name}.`);
  }).join("")}</ol>`;
}

function renderResults(suggestions = []) {
  if (!resultsEl) return;

  resultsHeading.textContent = routePlans.length === 1 ? "1 route found" : `${routePlans.length} routes found`;
  if (!routePlans.length) {
    resultsEl.innerHTML = `
      <div class="rs-empty" role="status">
        <h3>No validated route found. Try another location.</h3>
        <p>We could not build a route within these preferences.</p>
        <ul>${(suggestions.length ? suggestions : [
          "Increase max walking distance.",
          "Allow more transfers.",
          "Pick a nearby landmark or terminal.",
        ]).map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>
      </div>`;
    return;
  }

  const criterion = sortKey();
  const [metric, rankLabel] = sortOptions[criterion];
  const sorted = sortRoutes(routePlans, criterion);
  if (!activeRouteId || !sorted.find((r) => r.id === activeRouteId)) {
    activeRouteId = sorted[0].id;
  }
  const streetGuide = resultsEl.querySelector(".rs-card.is-active [data-street-guide]");
  const closedGuideId = streetGuide && !streetGuide.open
    ? streetGuide.closest("[data-route-card]").dataset.routeCard : null;

  const cards = sorted
    .map((route, index) => {
      const s = route.summary;
      const active = route.id === activeRouteId ? " is-active" : "";
      const expanded = Boolean(active && itineraryOpen);

      const ranked = index === 0 && Number.isFinite(metricValue(route, metric));
      const rec = ranked ? `<span class="rs-pill rs-pill--rec">${rankLabel}</span>` : "";
      const transitLegs = route.legs.filter(leg => leg.type === "transit");
      const codes = [...new Set(transitLegs.map(leg => leg.line_code).filter(Boolean))];
      const modes = [...new Set(transitLegs.map(modeLabel))];
      const routeCodes = codes.length
        ? codes.map(code => `<span class="trip-route-code">${escapeHtml(code)}</span>`).join(' <span aria-hidden="true">→</span> ')
        : '<span class="trip-route-code">Walk only</span>';
      const modeTags = modes.map(name => `<span class="trip-mode-tag">${escapeHtml(name)}</span>`).join("");

      const xfers = (route.transfers || [])
        .map(
          (t) => `
        <div class="rs-xfer${t.risky ? " is-risky" : ""}">
          <strong>Transfer</strong> — ${escapeHtml(t.message)}
          ${t.risky ? `<span class="rs-warn">Heads up: ${escapeHtml((t.risk_reasons || []).join(", "))}</span>` : ""}
        </div>`
        )
        .join("");

      const legs =
        expanded
          ? `<div class="rs-detail" id="route-guide-${index}">
              ${renderBoardingTimeline(route.legs)}${xfers}
              ${route.legs.flatMap(leg => (leg.advisories || []).map(notice =>
                `<p><strong>${escapeHtml(notice.title)}</strong> · ${escapeHtml(leg.line_code)} ·
                ${escapeHtml(notice.verified_badge)}<br>${escapeHtml(notice.description)}<br>
                ${escapeHtml(notice.source?.label)} · ${escapeHtml(notice.last_updated)}<br>
                Effective: ${escapeHtml(notice.starts_at)} ${notice.ends_at ? "to " + escapeHtml(notice.ends_at) : ""}</p>`
              )).join("")}
              <details class="trip-street-guide" data-street-guide ${closedGuideId === route.id ? "" : "open"} hidden>
                <summary>Turn-by-turn directions<span data-street-count></span></summary>
                <ol data-street-steps aria-label="Street instructions"></ol>
              </details>
            </div>`
          : `<div id="route-guide-${index}" hidden></div>`;


      const discounts = route.discounted_fares || s.discounted_fares;
      const studentFare = discounts?.student?.total_php;
      const pwdFare = discounts?.pwd?.total_php;
      const discountedFare = Number.isFinite(studentFare) && studentFare > 0 && studentFare === pwdFare
        ? "Student/PWD: " + formatFare(studentFare)
        : [[studentFare, "Student"], [pwdFare, "PWD"]].filter(([amount]) => Number.isFinite(amount) && amount > 0)
          .map(([amount, label]) => label + ": " + formatFare(amount)).join(" · ");
      const fareText = fareLabel(route);
      const fareMissing = fareText === "Fare estimate unavailable.";
      const verifyClass = route.verification === "Verified" ? " is-verified"
        : route.verification === "Pending verification" ? " is-pending" : "";
      const saveLabel = window.biyaheroUser?.role === "passenger" ? "Save trip" : "Save on this device";
      return `
      <article class="rs-card${active}${ranked ? " is-ranked" : ""}" data-route-card="${escapeHtml(route.id)}">
        <div class="trip-card-summary">
          <div class="rs-card__top">
            <div class="trip-card-identity"><div class="trip-route-codes">${routeCodes}${modeTags}${rec}</div></div>
            <div class="trip-result-metrics">
              <p class="trip-result-duration">${escapeHtml(durationLabel(route))}</p>
              <p class="trip-result-fare${fareMissing ? " is-missing" : ""}">${escapeHtml(fareText)}${discountedFare ? `<small>${escapeHtml(discountedFare)}</small>` : ""}</p>
            </div>
          </div>
          <p class="rs-card__meta">${escapeHtml(routeMetrics(route))}</p>
          <button type="button" class="trip-guide-toggle" data-view-itinerary="${escapeHtml(route.id)}"
            aria-expanded="${expanded}" aria-controls="route-guide-${index}">
            Step-by-step boarding &amp; drop-off guide
            <span aria-hidden="true">${expanded ? "▴" : "▾"}</span>
          </button>
          ${!expanded ? route.legs.flatMap(leg => (leg.advisories || []).map(notice =>
            `<p class="rs-card__hint">${escapeHtml(leg.line_code)} · ${escapeHtml(notice.title)}</p>`
          )).join("") : ""}
        </div>
        ${legs}
        <div class="trip-card-foot">
          <button type="button" data-save-route="${escapeHtml(route.id)}">${saveLabel}</button>
          <p class="rs-card__hint${verifyClass}">${escapeHtml(route.verification || "Verification unavailable")}</p>
        </div>
      </article>`;
    })
    .join("");


  resultsEl.innerHTML = `<div class="rs-list">${cards}</div>`;
  syncFormCollapse();
  if (selectedOnMap?.id === activeRouteId) paintStreetGuide();

  const focusGuideToggle = routeId => {
    const toggle = [...resultsEl.querySelectorAll("[data-view-itinerary]")]
      .find(item => item.dataset.viewItinerary === routeId);
    toggle?.focus({ preventScroll: true });
  };
  resultsEl.querySelectorAll("[data-view-itinerary]").forEach(button => {
    button.addEventListener("click", () => {
      activeRouteId = button.dataset.viewItinerary;
      itineraryOpen = button.getAttribute("aria-expanded") !== "true";
      renderResults(suggestions);
      displayRoute(routePlans.find(route => route.id === activeRouteId));
      focusGuideToggle(activeRouteId);
    });
  });
  resultsEl.querySelectorAll("[data-map-leg]").forEach(button => {
    button.addEventListener("click", () => focusLeg(Number(button.dataset.mapLeg), false));
  });

  resultsEl.querySelectorAll("[data-save-route]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const id = btn.getAttribute("data-save-route");
      const route = routePlans.find((r) => r.id === id);
      if (!route) return;
      const query = lastQuery;
      const user = await window.biyaheroSessionReady;
      if (user?.role === "passenger") {
        btn.disabled = true;
        if (await recordCommuterTrip(query, "saved")) {
          setStatus("Trip saved to your dashboard.");
          btn.textContent = "Saved";
        } else {
          setValidation("Could not save this trip. Try again.");
          btn.disabled = false;
        }
        return;
      }
      // Guests can keep a trip on this device — no account needed
      const saved = {
        route,
        query,
        saved_at: new Date().toISOString(),
      };
      try {
        const key = "biyahero_saved_routes";
        const list = JSON.parse(localStorage.getItem(key) || "[]");
        list.unshift(saved);
        localStorage.setItem(key, JSON.stringify(list.slice(0, 20)));
        setStatus(`Saved on this device: ${route.summary.mode_chain_text}`);
        btn.textContent = "Saved here";
      } catch (_) {
        setValidation("Could not save on this device. Try again.");
      }
    });
  });
}

function clearResults() {
  pendingSearch?.abort();
  if (pendingSearch) {
    pendingSearch = null;
    findBtn.disabled = false;
    findBtn.removeAttribute("aria-busy");
    findBtn.classList.remove("is-loading");
    findBtn.innerHTML = 'Find Route <span aria-hidden="true">→</span>';
  }
  itineraryOpen = false;
  displayRoute(null);
  comparedRoutes = null;
  searchSuggestions = [];
  updateModeTimes();
  routePlans = [];
  activeRouteId = null;

  resultsHeading.textContent = "Route results";
  resultsEl.removeAttribute("aria-busy");
  resultsEl.innerHTML = '<p class="rs-empty">Choose an origin and destination to find a route.</p>';
  syncFormCollapse(true);
}

function updateModeTimes() {

  for (const button of modeButtons) {
    const list = comparedRoutes?.[button.dataset.modes];
    const best = sortRoutes(list || [], "fastest")[0];
    const time = button.querySelector(".trip-mode-time");
    const minutes = best?.summary.duration_min;
    const meters = best?.summary.distance_m;
    time.textContent = best ? [
      Number.isFinite(minutes) ? TripNavigation.formatTime(minutes) : "Time unavailable",
      Number.isFinite(meters) ? TripNavigation.formatDistance(meters) : "",
    ].filter(Boolean).join(" · ") : "No trip found";
    time.hidden = !comparedRoutes;
  }
}

function showModeResults() {
  activeRouteId = null;
  itineraryOpen = true;
  routePlans = comparedRoutes[activeMode] || [];
  renderResults(searchSuggestions);
  resultsEl.scrollTop = 0;
  syncFormCollapse();
  const route = routePlans.find(item => item.id === activeRouteId) || null;
  displayRoute(route);
  setStatus(route ? "Routes ready." : "No validated route found. Try another location.");
}

function validate() {
  const pickers = window.LocationPickers;
  if (!pickers) return false;
  const startPicker = pickers["start-picker"];
  const destPicker = pickers["dest-picker"];
  const start = startPicker?.getSelected();
  const dest = destPicker?.getSelected();
  let valid = true;
  if (!start) {
    startPicker?.setError("Please choose a starting place.");
    valid = false;
  } else startPicker?.clearError();
  if (!dest) {
    destPicker?.setError("Please choose a destination.");
    valid = false;
  } else destPicker?.clearError();
  if (!valid) {
    setValidation("Choose both places before finding a route.");
    return false;
  }
  if (start.lat === dest.lat && start.lng === dest.lng) {
    setValidation("Start and end cannot be the same.");
    return false;
  }
  clearValidation();
  return true;
}

async function showRoute() {
  if (findBtn.disabled || !validate()) return;
  const start = window.LocationPickers["start-picker"].getSelected();
  const dest = window.LocationPickers["dest-picker"].getSelected();

  clearResults();
  showSkeleton();
  findBtn.disabled = true;
  findBtn.setAttribute("aria-busy", "true");
  findBtn.classList.add("is-loading");
  findBtn.innerHTML = '<i class="ri-loader-4-line" aria-hidden="true"></i> Finding...';
  syncMotionPreference();

  const search = new AbortController();
  pendingSearch = search;
  const body = {
    from: start,
    to: dest,
    max_transfers: Number(maxTransfersEl.value),
    max_walk_m: Number(maxWalkEl.value),
    compare_modes: true,
  };
  lastQuery = body;

  try {
    const res = await fetch("/api/routes/search", {
      method: "POST",
      signal: search.signal,
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (search.signal.aborted) return;
    if (!res.ok || !data.ok) {
      const message = data.error || "Could not plan routes. Try again.";
      setValidation(message);
      routePlans = [];
      renderNetworkError(message);
      return;
    }

    window.biyaheroSessionReady.then((user) => {
      if (user?.role === "passenger" && !search.signal.aborted) {
        return recordCommuterTrip(body, "recent");
      }
    });
    const byMode = data.mode_routes || {};
    const allRoutes = data.routes || [];
    const mergeRoutes = (...lists) => {
      const out = [];
      const seen = new Set();
      for (const route of lists.flat()) {
        if (!route?.id || seen.has(route.id)) continue;
        seen.add(route.id);
        out.push(route);
      }
      return out;
    };
    // Mode tabs come from the full back-and-forth network. Fall back to every
    // found trip so no Plan Trip place pair looks empty when a path exists.
    const jeepneyRoutes = mergeRoutes(byMode.jeepney || [], allRoutes);
    const modernRoutes = mergeRoutes(
      byMode.modern_jeepney || [],
      byMode.mybus || [],
      allRoutes.filter((route) => routeUsesModes(route, ["modern_jeepney", "bus"])),
      allRoutes,
    );
    comparedRoutes = {
      jeepney: jeepneyRoutes.length ? jeepneyRoutes : allRoutes,
      modern: modernRoutes.length ? modernRoutes : allRoutes,
    };
    searchSuggestions = data.suggestions || [];
    updateModeTimes();
    showModeResults();
  } catch (_) {
    if (search.signal.aborted) return;
    const message = "Could not load routes. Check your connection and try again. Your places are still here.";
    setValidation(message);
    renderNetworkError(message);
  } finally {
    if (pendingSearch === search) {
      pendingSearch = null;
      findBtn.disabled = false;
      findBtn.removeAttribute("aria-busy");
      findBtn.classList.remove("is-loading");
      findBtn.innerHTML = 'Find Route <span aria-hidden="true">→</span>';
      resultsEl.removeAttribute("aria-busy");
    }
  }
}

function swapLocations() {
  const pickers = window.LocationPickers;
  if (!pickers) return;
  const startPicker = pickers["start-picker"];
  const destPicker = pickers["dest-picker"];
  if (!startPicker || !destPicker) return;
  const startLoc = startPicker.getSelected();
  const destLoc = destPicker.getSelected();
  if (destLoc) startPicker.setValue(destLoc);
  else startPicker.clear();
  if (startLoc) destPicker.setValue(startLoc);
  else destPicker.clear();
  clearValidation();
  clearResults();
  setStatus("Places swapped. Choose Find Route to search again.");
}

async function useCurrentLocation(pickerId) {
  const picker = window.LocationPickers?.[pickerId];
  if (!picker) return;
  if (!navigator.geolocation) {
    setValidation("Location access is unavailable. Enter your starting point manually.");
    return;
  }
  const lookup = Symbol();
  pickerRequests.set(pickerId, lookup);
  setStatus("Getting your location…");
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      const place = await window.LocationSearch.reverseGeocode(lat, lng);
      if (pickerRequests.get(pickerId) !== lookup) return;
      if (!place) {
        setValidation("Biyahero covers Naga to Mandaue only. Choose a nearby listed stop.");
        return;
      }
      const loc = { ...place, type: "current" };
      picker.setValue(loc);
      map?.setView([lat, lng], 15, { animate: !reduceMotion?.matches });
      setStatus(`Using your location: ${loc.name}`);
    },
    () => {
      if (pickerRequests.get(pickerId) !== lookup) return;
      setValidation("Location access is unavailable. Enter your starting point manually.");
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
  );
}

function startMapPick(pickerId) {
  if (!map || !mapPickToggle) return;
  pickerRequests.delete(pickerId);
  pickTarget = pickerId;
  pickLatLng = null;
  pickLayer?.clearLayers();
  mapPickUndo.hidden = true;
  mapPickBanner.hidden = false;
  mapPickLabel.textContent = `Tap the map to set the ${pickerId === "start-picker" ? "origin" : "destination"}.`;
  mapPickConfirm.disabled = true;
  mapEl.classList.add("trip-map--picking");
  mapPickToggle.setAttribute("aria-pressed", "true");
  mapPickToggle.innerHTML = '<i class="ri-map-pin-line" aria-hidden="true"></i> Picking on map';
  setStatus(`Pick the ${pickerId === "start-picker" ? "origin" : "destination"} on the map, then confirm.`);
}

function cancelMapPick() {
  pickTarget = null;
  pickLatLng = null;
  pickLayer?.clearLayers();
  mapPickBanner.hidden = true;
  mapPickUndo.hidden = true;
  mapEl.classList.remove("trip-map--picking");
  if (mapPickToggle) {
    mapPickToggle.setAttribute("aria-pressed", "false");
    mapPickToggle.innerHTML = '<i class="ri-map-pin-add-line" aria-hidden="true"></i> Pick on map';
  }
  setStatus("Choose both places, then find a route.");
}

async function confirmMapPick() {
  if (!pickTarget || !pickLatLng) return;
  const picker = window.LocationPickers?.[pickTarget];
  if (!picker) return;
  mapPickConfirm.disabled = true;
  mapPickLabel.textContent = "Getting the address…";
  const point = pickLatLng;
  const target = pickTarget;
  const loc = await window.LocationSearch.reverseGeocode(point.lat, point.lng);
  if (pickLatLng !== point || pickTarget !== target) return;
  if (!loc) {
    mapPickLabel.textContent = "Tap near a listed stop or landmark within the Naga to Mandaue service area.";
    mapPickConfirm.disabled = false;
    return;
  }
  picker.setValue({ ...loc, type: "map" });
  cancelMapPick();
  setStatus(`Map place set: ${loc.name}`);
  mapPickToggle.focus();
}

function setMapPin(point) {
  if (!pickTarget) return;
  pickLatLng = point;
  pickLayer?.clearLayers();
  const origin = pickTarget === "start-picker";
  L.circleMarker(point, { radius: 8, color: mapColors.outline, weight: 2,
    fillColor: origin ? mapColors.origin : mapColors.destination, fillOpacity: 1 }).addTo(pickLayer);
  mapPickLabel.textContent = `${origin ? "Origin" : "Destination"} pin at ${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}.`;
  mapPickConfirm.disabled = false;
  mapPickUndo.hidden = false;
}
map?.on("click", event => setMapPin(event.latlng));
document.querySelector("#map-pick-center").addEventListener("click", () => setMapPin(map.getCenter()));
mapPickUndo.addEventListener("click", () => {
  startMapPick(pickTarget);
  document.querySelector("#map-pick-center").focus();
});

searchForm?.addEventListener("submit", event => {
  event.preventDefault();
  showRoute();
});
document.querySelector("#clear-trip")?.addEventListener("click", () => {
  cancelMapPick();
  maxTransfersEl.value = maxTransfersEl.querySelector("[selected]").value;
  maxWalkEl.value = maxWalkEl.querySelector("[selected]").value;
  sortGroup.querySelector('[value="fastest"]').checked = true;
  window.LocationPickers?.["start-picker"]?.clear();
  window.LocationPickers?.["dest-picker"]?.clear();
  document.querySelector('[data-modes="jeepney"]')?.click();
  clearValidation();
  document.querySelector("#starting-point")?.focus();
});
function syncDestClearButton() {
  const clearBtn = document.querySelector("#clear-destination");
  if (!clearBtn) return;
  const hasDest = Boolean(window.LocationPickers?.["dest-picker"]?.getSelected());
  clearBtn.hidden = !hasDest;
}

document.querySelector("#clear-destination")?.addEventListener("click", () => {
  window.LocationPickers?.["dest-picker"]?.clear();
  syncDestClearButton();
  document.querySelector("#destination")?.focus();
});
swapBtn?.addEventListener("click", swapLocations);
mapPickConfirm?.addEventListener("click", confirmMapPick);
mapPickCancel?.addEventListener("click", () => {
  cancelMapPick();
  mapPickToggle.focus();
});
mapPickToggle?.addEventListener("click", () => {
  if (pickTarget) {
    cancelMapPick();
    return;
  }
  startMapPick(mapPickTargetSelect?.value || "start-picker");
  mapPickTargetSelect.focus();
  if (!wideLayout.matches) mapPickBanner.scrollIntoView({ block: "center" });
});
mapPickTargetSelect?.addEventListener("change", () => {
  if (pickTarget) startMapPick(mapPickTargetSelect.value);
});
sortGroup.addEventListener("change", () => {
  if (comparedRoutes) showModeResults();
});

document.querySelectorAll("[data-use-location]").forEach((btn) => {
  btn.addEventListener("click", () => useCurrentLocation(btn.getAttribute("data-use-location")));
});
if (mapPickToggle) {
  mapPickToggle.disabled = !map;
  mapPickToggle.title = map ? "Pick the selected endpoint on the map" : "Map is unavailable";
}

modeButtons.forEach((button, index) => {
  button.addEventListener("click", () => {
    if (activeMode === button.dataset.modes) return;
    activeMode = button.dataset.modes;
    modeButtons.forEach(pill => {
      const selected = pill === button;
      pill.setAttribute("aria-selected", String(selected));
      pill.tabIndex = selected ? 0 : -1;
    });
    resultsEl.setAttribute("aria-labelledby", button.id + " results-heading");
    if (comparedRoutes) showModeResults();
  });
  button.addEventListener("keydown", event => {
    const last = modeButtons.length - 1;
    const target = {
      ArrowLeft: (index + last) % modeButtons.length,
      ArrowRight: (index + 1) % modeButtons.length,
      Home: 0,
      End: last,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    modeButtons[target].focus();
    modeButtons[target].click();
  });
});

function refreshSelection() {
  clearResults();
  endpointsLayer?.clearLayers();
  for (const [id, label] of [["start-picker", "Start"], ["dest-picker", "Destination"]]) {
    const place = window.LocationPickers?.[id]?.getSelected();
    if (map && place) {
      const origin = id === "start-picker";
      L.circleMarker([place.lat, place.lng], {
        radius: 7,
        color: mapColors.outline,
        weight: 2,
        fillColor: origin ? mapColors.origin : mapColors.destination,
        fillOpacity: 1,
      }).bindTooltip(label).addTo(endpointsLayer);
    }
  }
  syncDestClearButton();
  setStatus("Choose both places, then find a route.");
}

document.addEventListener("location-selected", (event) => {
  pickerRequests.delete(event.target.id);
  clearValidation();
  refreshSelection();
});
document.addEventListener("location-cleared", event => {
  pickerRequests.delete(event.target.id);
  refreshSelection();
});
document.querySelectorAll("[data-location-input]").forEach(input => {
  input.addEventListener("input", () => {
    pickerRequests.delete(input.closest("[data-location-picker]").id);
  });
});
for (const field of [maxTransfersEl, maxWalkEl]) {
  field.addEventListener("change", () => {
    const searched = Boolean(comparedRoutes || pendingSearch);
    refreshSelection();
    if (searched) showRoute();
  });
}

const tripLogin = document.querySelector(".landing-login");
tripLogin?.addEventListener("click", () => {
  const next = new URL(location.href);
  try {
    sessionStorage.setItem(tripDraftKey, JSON.stringify({
      origin: window.LocationPickers["start-picker"]?.getSelected(),
      destination: window.LocationPickers["dest-picker"]?.getSelected(),
      originText: document.querySelector("#starting-point").value,
      destinationText: document.querySelector("#destination").value,
      mode: activeMode,
      transfers: maxTransfersEl.value,
      walk: maxWalkEl.value,
      sort: sortKey(),
      searched: Boolean(comparedRoutes || pendingSearch),
    }));
    next.searchParams.set("resume", "1");
  } catch (_) {
    // Still return to Plan a trip when the browser blocks draft storage.
  }
  tripLogin.href = "/html/login.html?" + new URLSearchParams({next: next.pathname + next.search});
});

async function recordCommuterTrip(query, kind) {
  try {
    const response = await fetch("/api/commuter/recent-trips", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from: query.from, to: query.to, kind }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function resumeTrip(params) {
  if (params.get("resume") !== "1") return false;
  let draft;
  try {
    draft = JSON.parse(sessionStorage.getItem(tripDraftKey));
    sessionStorage.removeItem(tripDraftKey);
  } catch (_) {
    return false;
  }
  if (!draft) return false;
  if (draft.origin) window.LocationPickers["start-picker"]?.setValue(draft.origin);
  else document.querySelector("#starting-point").value = draft.originText || "";
  if (draft.destination) window.LocationPickers["dest-picker"]?.setValue(draft.destination);
  else document.querySelector("#destination").value = draft.destinationText || "";
  const modeAlias = {
    all: "jeepney",
    modern_jeepney: "modern",
    mybus: "modern",
  };
  const modeKey = modeAlias[draft.mode] || draft.mode;
  const mode = modeButtons.find(button => button.dataset.modes === modeKey);
  mode?.click();
  for (const [element, value] of [[maxTransfersEl, draft.transfers], [maxWalkEl, draft.walk]]) {
    if ([...element.options].some(option => option.value === value)) element.value = value;
  }
  const savedSort = [...sortGroup.querySelectorAll("input")].find(input => input.value === draft.sort);
  if (savedSort) savedSort.checked = true;
  if (draft.searched && draft.origin && draft.destination) showRoute();
  params.delete("resume");
  history.replaceState(null, "", location.pathname + (params.size ? "?" + params : "") + location.hash);
  return true;
}

window.addEventListener("load", () => {
  map?.invalidateSize();
  setStatus(map ? "Choose both places, then find a route." : "Map unavailable. Search by place name to plan your trip.");

  const params = new URLSearchParams(window.location.search);
  if (resumeTrip(params)) return;
  const fromQ = params.get("from");
  const toQ = params.get("to");
  const searchOnOpen = params.get("search") === "1";
  (async () => {
    let readyToSearch = true;
    if (fromQ && window.LocationSearch) {
      const { results } = await window.LocationSearch.searchLocations(fromQ);
      const hit = searchOnOpen
        ? results.find((r) => r.name.trim().toLowerCase() === fromQ.trim().toLowerCase())
        : results.find((r) => r.name.toLowerCase().includes(fromQ.toLowerCase())) || results[0];
      if (hit) window.LocationPickers["start-picker"]?.setValue(hit);
      else if (searchOnOpen) readyToSearch = false;
    }
    if (toQ && window.LocationSearch) {
      const { results } = await window.LocationSearch.searchLocations(toQ);
      const hit = searchOnOpen
        ? results.find((r) => r.name.trim().toLowerCase() === toQ.trim().toLowerCase())
        : results.find((r) => r.name.toLowerCase().includes(toQ.toLowerCase())) || results[0];
      if (hit) window.LocationPickers["dest-picker"]?.setValue(hit);
      else if (searchOnOpen) readyToSearch = false;
    }
    if (searchOnOpen && readyToSearch && fromQ && toQ) showRoute();
    else if (searchOnOpen && !readyToSearch) setStatus("A place could not be matched. Please choose both locations again.");
  })();
});

mapLegend();
