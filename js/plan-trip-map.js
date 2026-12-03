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
const validationEl = document.querySelector("#trip-validation-msg");
const sortSelect = document.querySelector("#route-sort");
const maxTransfersEl = document.querySelector("#pref-max-transfers");
const maxWalkEl = document.querySelector("#pref-max-walk");
const fitButton = document.querySelector("#fit-trip");
const mapPickToggle = document.querySelector("#map-pick-toggle");
const mapPickTargetSelect = document.querySelector("#map-pick-target");
const searchForm = document.querySelector("#trip-search-form");
const tripDraftKey = "biyahero_trip_login_draft";
const mainNav = document.querySelector(".trip-nav-menu");
const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
const syncMotionPreference = () => document.body.classList.toggle("motion-reduced", Boolean(reduceMotion?.matches));
syncMotionPreference();
reduceMotion?.addEventListener?.("change", syncMotionPreference);
const syncNavLayout = () => {
  if (!mainNav) return;
  const wide = window.matchMedia("(min-width: 1100px)").matches;
  mainNav.classList.toggle("is-wide", wide);
  mainNav.classList.toggle("is-compact", !wide);
  mainNav.open = wide;
};
syncNavLayout();
window.addEventListener("resize", syncNavLayout, { passive: true });
const leafletAvailable = typeof L !== "undefined";
const legend = leafletAvailable ? L.control({ position: "bottomleft" }) : null;
if (legend) legend.onAdd = () => {
  const element = document.createElement("details");
  element.className = "leaflet-bar trip-map-legend";
  element.open = true;
  L.DomEvent.disableClickPropagation(element);
  L.DomEvent.disableScrollPropagation(element);
  return element;
};
const pickerRequests = new Map();
const mapPickBanner = document.querySelector("#map-pick-banner");
const mapPickLabel = document.querySelector("#map-pick-label");
const mapPickConfirm = document.querySelector("#map-pick-confirm");
const mapPickCancel = document.querySelector("#map-pick-cancel");

if (leafletAvailable) L.Icon.Default.imagePath = "../api/leaflet/dist/images/";

const map = leafletAvailable ? L.map(mapEl, { zoomControl: true, scrollWheelZoom: true }).setView(CEBU_CENTER, 13) : null;
if (map) L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
}).once("tileerror", () => {
  document.querySelector("#map-fallback").hidden = false;
}).addTo(map);
if (!map) document.querySelector("#map-fallback").hidden = false;

const routeLayer = map ? L.layerGroup().addTo(map) : null;
const endpointsLayer = map ? L.layerGroup().addTo(map) : null;
const pickLayer = map ? L.layerGroup().addTo(map) : null;

let routePlans = []; // full Route objects from API
let activeRouteId = null;
let itineraryOpen = false;
let pickTarget = null;
let pickLatLng = null;
let lastQuery = null;
let pendingSearch;
let routeBounds = [];
let renderedLegs = [];
let comparedRoutes = null;
let activeMode = "all";
let searchSuggestions = [];
let selectedOnMap = null;
let livePuck = null;
let streetSteps = [];
let streetMetrics = null;
const streetEstimates = new Map();
let presetRequest = 0;

const navigation = TripNavigation.create({
  onGeometry: (route, parts, steps) => {
    streetSteps = steps;
    if (parts.every((part, index) => part || !route.legs[index].distance_m)) {
      streetMetrics = parts.reduce((total, part, index) => ({
        minutes: total.minutes + (part?.minutes || 0) + (route.legs[index].expected_wait_min || 0),
        meters: total.meters + (part?.meters || 0),
      }), { minutes: 0, meters: 0 });
      streetEstimates.set(route.id, streetMetrics);
      updateModeTimes();
    }
    drawRoutePlan(route, parts);
    paintStreetGuide();
    const metrics = resultsEl.querySelector(".rs-card.is-active [data-trip-metrics]");
    if (metrics) metrics.innerHTML = routeMetrics(route);
    if (streetMetrics) document.querySelector("#trip-mode-distance").textContent = TripNavigation.formatDistance(streetMetrics.meters);
  },
  onStateChange: syncGuideButtons,
  describeRoute: route => {
    const rides = route.legs.filter(leg => leg.type === "transit");
    return {
      codes: [...new Set(rides.map(leg => leg.line_code))].join(" / ") || "Walk",
      mode: [...new Set(rides.map(modeLabel))].join(" / ") || "Walking",
      fare: Number.isFinite(route.summary.fare_php) ? formatFare(route.summary.fare_php) : "Fare unavailable",
    };
  },
  onPreview: place => map?.panTo([place.lat, place.lng]),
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

drawRoutePlan(null);

function escapeHtml(value) {
  const element = document.createElement("span");
  element.textContent = String(value ?? "");
  return element.innerHTML.replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function fitTrip() {
  if (map && routeBounds.length) map.fitBounds(routeBounds, { padding: [36, 36], maxZoom: 15 });
}

fitButton?.addEventListener("click", fitTrip);

function focusLeg(index, fromMap) {
  const layer = renderedLegs[index];
  if (!layer) return;
  renderedLegs.forEach((item, i) => {
    if (item) item.path.setStyle({ weight: i === index ? item.weight + 3 : item.weight });
  });
  if (fromMap) {
    if (!itineraryOpen) {
      itineraryOpen = true;
      renderResults();
    }
    document.querySelector(`[data-map-leg="${index}"]`)?.focus();
  } else {
    map.fitBounds(layer.path.getBounds(), { padding: [40, 40], maxZoom: 16 });
    layer.path.openPopup();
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

function displayRoute(route) {
  if (selectedOnMap === route) return;
  selectedOnMap = route;
  streetSteps = [];
  streetMetrics = null;
  paintStreetGuide();
  const modeDistance = document.querySelector("#trip-mode-distance");
  modeDistance.textContent = route ? TripNavigation.formatDistance(route.summary.distance_m) : "";
  drawRoutePlan(route);
  navigation.select(route);
}

const formatFare = value => new Intl.NumberFormat("en-PH", {
  style: "currency", currency: "PHP", currencyDisplay: "narrowSymbol",
}).format(value);

function routeMetrics(route) {
  const estimate = streetEstimates.get(route.id);
  const minutes = estimate?.minutes ?? route.summary.duration_min;
  const meters = estimate?.meters ?? route.summary.distance_m;
  return `<strong>${Number.isFinite(minutes) ? TripNavigation.formatTime(minutes) : "Time unavailable"}</strong>${
    Number.isFinite(meters) ? ` <span>(${TripNavigation.formatDistance(meters)})</span>` : ""
  }`;
}

function syncGuideButtons() {
  for (const button of resultsEl.querySelectorAll("[data-start-live]")) {
    button.disabled = !navigation.canStart();
  }
}

function paintStreetGuide() {
  const list = resultsEl.querySelector("[data-street-steps]");
  if (!list) return;
  list.parentElement.hidden = !streetSteps.some(step => Number.isFinite(step.meters));
  const count = streetSteps.filter(step => step.meters > 0).length;
  list.parentElement.querySelector("[data-street-count]").textContent =
    count ? ` (${count} segment${count === 1 ? "" : "s"})` : "";
  const rows = streetSteps.map(step => {
    const row = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = step.title;
    row.append(label);
    if (Number.isFinite(step.meters) && step.meters > 0) {
      const length = document.createElement("span");
      length.textContent = TripNavigation.turnDistance(step.meters);
      row.append(length);
    }
    return row;
  });
  list.replaceChildren(...rows);
}

function sortRoutes(list, sortKey) {
  const metric = {
    cheapest: "fare_php", fastest: "duration_min",
    fewest_transfers: "transfers", shortest_walk: "walk_meters",
  }[sortKey];
  const score = route => metric ? route.summary[metric] ?? Infinity : route.scores.recommended;
  return [...list].sort((a, b) => score(a) - score(b) ||
    a.summary.duration_min - b.summary.duration_min || a.id.localeCompare(b.id));
}

function showSkeleton() {
  if (!resultsEl) return;
  setStatus("Finding validated routes. Please wait.");
  resultsEl.innerHTML = `
    <div class="rs-head">
      <div>
        <h2 class="rs-title" id="results-heading">Finding routes…</h2>
        <p class="rs-sub">Usually under a few seconds.</p>
      </div>
    </div>
    <div class="rs-list" aria-busy="true">
      <div class="rs-skeleton"></div>
      <div class="rs-skeleton"></div>
      <div class="rs-skeleton"></div>
    </div>`;
}

function renderNetworkError(message) {
  if (!resultsEl) return;
  resultsEl.innerHTML = `
    <div class="rs-empty trip-network-error" role="alert">
      <i class="ri-wifi-off-line" aria-hidden="true"></i>
      <h2 id="results-heading">Could not load routes</h2>
      <p>${escapeHtml(message || "Check your connection and try again. Your places are still here.")}</p>
      <button type="button" class="trip-mini-btn" id="retry-route-search"><i class="ri-refresh-line" aria-hidden="true"></i> Try again</button>
    </div>`;
  resultsEl.querySelector("#retry-route-search")?.addEventListener("click", showRoute);
}

function mapLegend(entries, verification = "") {
  if (!legend.getContainer()) legend.addTo(map);
  const container = legend.getContainer();
  const isOpen = container.open;
  container.innerHTML = `<summary>Map legend</summary><ul>${[...entries.values()].map(entry => `
    <li><svg width="28" height="14" aria-hidden="true">
      ${entry.weight
        ? `<line x1="2" x2="26" y1="7" y2="7" stroke="${entry.color}" stroke-width="${entry.weight}" stroke-dasharray="${entry.dashArray || ""}"/>`
        : `<circle cx="14" cy="7" r="6" fill="${entry.color}" stroke="#fff" stroke-width="2"/>`}
    </svg> ${escapeHtml(entry.label)}</li>`).join("")}</ul>
    ${verification ? `<p>${escapeHtml(verification)}</p>` : ""}
    <p>Dotted lines show walking. Street paths may differ from the vehicle's actual route.</p>`;
  container.open = isOpen;
}

function drawRoutePlan(route, streetParts = []) {
  if (!map) return;
  routeLayer.clearLayers();
  renderedLegs = [];
  routeBounds = [];
  fitButton.hidden = !route?.legs?.length;
  const entries = new Map([
    ["transit", { label: "Transit route", color: "#F97316", weight: 5 }],
    ["walking", { label: "Walking leg", color: "#94A3B8", weight: 4, dashArray: "2 8" }],
    ["origin", { label: "Origin", color: "#38BDF8" }],
    ["destination", { label: "Destination", color: "#F97316" }],
    ["stop", { label: "Boarding, transfer & route stops", color: "#F8FAFC" }],
  ]);
  if (fitButton.hidden) {
    mapLegend(entries);
    return;
  }

  endpointsLayer.clearLayers();
  let ride = 0;
  const marker = (point, label, color, content, index) => {
    const position = [point.lat, point.lng];
    L.circleMarker(position, { radius: 6, color: "#fff", weight: 2, fillColor: color, fillOpacity: 1 })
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
    const color = walking ? "#94A3B8" : "#F97316";
    const dashArray = walking ? "2 8" : null;
    if (coords.length >= 2 && leg.distance_m > 0) {
      const weight = walking ? 4 : 5;
      const popup = walking ? `${escapeHtml(leg.from.name)} → ${escapeHtml(leg.to.name)}` :
        `${escapeHtml(leg.boarding.name)} → ${escapeHtml(leg.dropoff.name)}<br>` +
        `${escapeHtml(leg.fare?.label)} · ~${leg.duration_min} min · ${escapeHtml(leg.verification)}`;
      const path = L.polyline(coords, { color, weight, dashArray }).addTo(routeLayer)
        .bindPopup(`<strong>${escapeHtml(label)}</strong><br>${popup}`)
        .on("click", () => focusLeg(index, true));
      renderedLegs[index] = { path, weight };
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
      marker(stop, "Route stop", "#F8FAFC", escapeHtml(stop.name), index);
    }
    if (ride === 1) {
      marker(leg.boarding, atSamePoint(route.from, leg.boarding) ? "Origin / board" : "Board", "#38BDF8", `${escapeHtml(leg.boarding.name)}<br>${escapeHtml(leg.line_code)} · ${escapeHtml(leg.vehicle_sign)}`, index);
    } else {
      const previous = rides[ride - 2];
      marker(leg.boarding, "Transfer", "#F97316", `${escapeHtml(leg.boarding.name)}<br>Leave ${escapeHtml(previous.line_code)} and board ${escapeHtml(leg.line_code)} · ${escapeHtml(leg.vehicle_sign)}`, index);
    }
    if (ride === rides.length) {
      marker(leg.dropoff, atSamePoint(route.to, leg.dropoff) ? "Drop off / destination" : "Drop off", "#F97316", `${escapeHtml(leg.dropoff.name)}<br>${escapeHtml(leg.line_code)} · Continue to your destination`, index);
    }
    if (leg.advisories?.length && coords.length >= 2) {
      L.polyline(coords, { color: "#FBBF24", weight: 2, dashArray: "2 8" })
        .bindPopup(leg.advisories.map(notice => escapeHtml(notice.title)).join("<br>"))
        .on("click", () => focusLeg(index, true))
        .addTo(routeLayer);
      entries.set("advisory", { label: "Route advisory", color: "#FBBF24", weight: 2, dashArray: "2 8" });
    }
  });

  const board = rides[0]?.boarding;
  const drop = rides.at(-1)?.dropoff;
  if (!board || !atSamePoint(route.from, board)) {
    marker(route.from, "Origin", "#38BDF8", escapeHtml(route.from.name), 0);
  }
  if (!drop || !atSamePoint(route.to, drop)) {
    marker(route.to, "Destination", "#F97316", escapeHtml(route.to.name), Math.max(0, route.legs.length - 1));
  }
  mapLegend(entries, route.verification);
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
        leg.steps?.[0]?.accessibility, mapButton);
    }
    const notes = [
      leg.vehicle_sign,
      Number.isFinite(leg.expected_wait_min) ? `About ${TripNavigation.formatTime(leg.expected_wait_min)} wait` : "",
      Number.isFinite(leg.ride_min) ? `About ${TripNavigation.formatTime(leg.ride_min)} on board` : "",
      Number.isFinite(leg.fare?.amount) ? formatFare(leg.fare.amount) + " fare" : "",
    ].filter(Boolean).join(" · ");
    return row("board", "Board " + leg.line_code,
      `Take ${leg.line_code} (${modeLabel(leg)}) from ${leg.boarding.name}.`, notes, mapButton)
      + row(final ? "arrive" : "drop", final ? "Drop-off & arrive" : "Drop off", `Get off at ${leg.dropoff.name}.`);
  }).join("")}</ol>`;
}

function renderResults(suggestions = []) {
  if (!resultsEl) return;

  if (!routePlans.length) {
    resultsEl.innerHTML = `
      <div class="rs-empty" role="status">
        <h2 id="results-heading">No validated route found. Try another location.</h2>
        <p>We could not build a route within these preferences.</p>
        <ul>${(suggestions.length ? suggestions : [
          "Increase max walking distance.",
          "Allow more transfers.",
          "Pick a nearby landmark or terminal.",
        ]).map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>
      </div>`;
    return;
  }

  const sortKey = sortSelect?.value || "fastest";
  const sorted = sortRoutes(routePlans, sortKey);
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
      const metric = { fastest: "duration_min", cheapest: "fare_php", fewest_transfers: "transfers", shortest_walk: "walk_meters" }[sortKey];
      const metricValue = s[metric];
      const topHasMetric = !metric || (metricValue !== null && metricValue !== undefined && metricValue !== "" && Number.isFinite(Number(metricValue)));
      const criterion = { fastest: "Fastest", cheapest: "Cheapest", fewest_transfers: "Fewest transfers", shortest_walk: "Shortest walk" }[sortKey];
      const ranked = index === 0 && topHasMetric;
      const rec = ranked ? `<span class="rs-pill rs-pill--rec">${criterion}</span>` : "";

      const transitLegs = route.legs.filter(leg => leg.type === "transit");
      const codes = [...new Set(transitLegs.map(leg => leg.line_code).filter(Boolean))];
      const modes = [...new Set(transitLegs.map(modeLabel))];
      const routeCodes = codes.length
        ? codes.map(code => `<span class="trip-route-code">${escapeHtml(code)}</span>`).join("")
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
              <div class="trip-guide-head">
                <h3 class="trip-guide-title">Step-by-step boarding &amp; drop-off guide</h3>
                <button type="button" class="trip-mini-btn trip-live-button" data-start-live disabled>Start Live Navigation</button>
              </div>
              ${renderBoardingTimeline(route.legs)}${xfers}
              ${route.legs.flatMap(leg => (leg.advisories || []).map(notice =>
                `<p><strong>${escapeHtml(notice.title)}</strong> · ${escapeHtml(leg.line_code)} ·
                ${escapeHtml(notice.verified_badge)}<br>${escapeHtml(notice.description)}<br>
                ${escapeHtml(notice.source?.label)} · ${escapeHtml(notice.last_updated)}<br>
                Effective: ${escapeHtml(notice.starts_at)} ${notice.ends_at ? "to " + escapeHtml(notice.ends_at) : ""}</p>`
              )).join("")}
              <details class="trip-street-guide" data-street-guide ${closedGuideId === route.id ? "" : "open"} hidden>
                <summary>OSRM turn-by-turn street path<span data-street-count></span></summary>
                <ol data-street-steps tabindex="0" aria-label="Street instructions"></ol>
              </details>
              <button type="button" class="trip-mini-btn" data-save-route="${escapeHtml(route.id)}">
                ${window.biyaheroUser?.role === "passenger" ? "Save trip" : "Save on this device"}
              </button>
            </div>`
          : `<div id="route-guide-${index}" hidden></div>`;

      return `
      <article class="rs-card${active}${ranked ? " is-ranked" : ""}" data-route-card="${escapeHtml(route.id)}">
        <div class="trip-card-summary">
          <div class="rs-card__top">
            <div class="trip-card-identity"><div class="trip-route-codes">${routeCodes}${modeTags}${rec}</div></div>
            <strong class="trip-result-fare">${Number.isFinite(s.fare_php) ? formatFare(s.fare_php) : "Fare unavailable"}</strong>
          </div>
          <div class="trip-card-metrics">
            <div class="rs-card__meta">
              <span data-trip-metrics>${routeMetrics(route)}</span>
              <span>${s.transfers === 0 ? "<strong>Direct</strong> (0 transfers)" : `<strong>${s.transfers}</strong> ${s.transfers === 1 ? "transfer" : "transfers"}`}</span>
              <span>${s.walk_meters == null ? "Walk unavailable" : `<strong>${s.walk_meters > 0 ? "~" : ""}${s.walk_meters} m</strong> walk`}</span>
            </div>
            <div class="trip-card-actions">
              ${map && !active ? `<button type="button" class="trip-mini-btn" data-route-id="${escapeHtml(route.id)}">Show route on map</button>` : ""}
              <button type="button" class="trip-guide-toggle" data-view-itinerary="${escapeHtml(route.id)}"
                aria-expanded="${expanded}" aria-controls="route-guide-${index}">${expanded ? "Hide boarding guide" : "View boarding guide"}</button>
            </div>
          </div>
          <p class="rs-card__hint">${escapeHtml(route.verification)}</p>
          ${!expanded ? route.legs.flatMap(leg => (leg.advisories || []).map(notice =>
            `<p class="rs-card__hint">${escapeHtml(leg.line_code)} · ${escapeHtml(notice.title)}</p>`
          )).join("") : ""}
        </div>
        ${legs}
      </article>`;
    })
    .join("");

  const sortOptions = [
    ["fastest", "Fastest"], ["cheapest", "Cheapest"],
    ["fewest_transfers", "Fewest transfers"], ["shortest_walk", "Shortest walk"],
  ];
  const sortControls = sortOptions.map(([value, label]) =>
    `<button type="button" role="radio" class="trip-sort-button" data-sort-key="${value}" aria-checked="${sortKey === value}" tabindex="${sortKey === value ? "0" : "-1"}">${label}</button>`
  ).join("");

  resultsEl.innerHTML = `
    <div class="rs-head">
      <div class="trip-results-heading">
        <div class="trip-results-title"><h2 class="rs-title" id="results-heading">Route options</h2>
          <span class="trip-results-total">${sorted.length} found</span></div>
        <p class="rs-sub">${escapeHtml(endpointLabel(lastQuery?.from || sorted[0].from))} → ${escapeHtml(endpointLabel(lastQuery?.to || sorted[0].to))} · Estimated fare &amp; time</p>
      </div>
      <div class="trip-sort-group" role="radiogroup" aria-label="Sort route results">${sortControls}</div>
    </div>
    <div class="rs-list">${cards}</div>
    <p class="rs-foot">Wrong info? <a href="report.html">Report Issue</a></p>`;
  if (selectedOnMap?.id === activeRouteId) paintStreetGuide();
  syncGuideButtons();
  resultsEl.querySelector("[data-start-live]")?.addEventListener("click", () => {
    navigation.startLive();
    document.querySelector("#trip-turn-banner").scrollIntoView({ block: "nearest" });
  });

  const focusGuideToggle = routeId => {
    const toggle = [...resultsEl.querySelectorAll("[data-view-itinerary]")]
      .find(item => item.dataset.viewItinerary === routeId);
    toggle?.focus({ preventScroll: true });
  };
  resultsEl.querySelectorAll("[data-route-id]").forEach(button => {
    button.addEventListener("click", () => {
      activeRouteId = button.dataset.routeId;
      renderResults(suggestions);
      displayRoute(routePlans.find(route => route.id === activeRouteId));
      focusGuideToggle(activeRouteId);
    });
  });

  resultsEl.querySelectorAll("[data-sort-key]").forEach(button => {
    button.addEventListener("click", () => {
      if (sortSelect) sortSelect.value = button.dataset.sortKey;
      activeRouteId = null;
      renderResults(suggestions);
      const route = routePlans.find(item => item.id === activeRouteId);
      if (route) displayRoute(route);
      resultsEl.querySelector(`[data-sort-key="${button.dataset.sortKey}"]`)?.focus();
    });
    button.addEventListener("keydown", event => {
      const keys = ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      const buttons = [...resultsEl.querySelectorAll("[data-sort-key]")];
      const delta = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
      buttons[(buttons.indexOf(button) + delta + buttons.length) % buttons.length]?.click();
    });
  });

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
  itineraryOpen = false;
  displayRoute(null);
  comparedRoutes = null;
  streetEstimates.clear();
  searchSuggestions = [];
  updateModeTimes();
  routePlans = [];
  activeRouteId = null;
  if (resultsEl) resultsEl.innerHTML = "";
}

function updateModeTimes() {
  document.querySelector("#trip-mode-estimate-note").hidden = !comparedRoutes;
  document.querySelectorAll("[data-modes]").forEach(button => {
    const list = comparedRoutes?.[button.dataset.modes];
    const best = list?.reduce((fastest, route) =>
      !fastest || route.summary.duration_min < fastest.summary.duration_min ? route : fastest, null);
    const street = best && streetEstimates.get(best.id);
    let time = button.querySelector(".trip-mode-time");
    if (!time) {
      time = document.createElement("span");
      time.className = "trip-mode-time";
      button.append(time);
    }
    const distance = document.createElement("span");
    distance.className = "trip-mode-km";
    distance.textContent = best ? TripNavigation.formatDistance(street?.meters ?? best.summary.distance_m) : "";
    time.replaceChildren(best ? TripNavigation.formatTime(street?.minutes ?? best.summary.duration_min)
      : (list ? "No trip found" : ""), distance);
    time.hidden = !list;
  });
}

function showModeResults() {
  activeRouteId = null;
  itineraryOpen = true;
  routePlans = comparedRoutes[activeMode] || [];
  renderResults(searchSuggestions);
  const route = routePlans.find(item => item.id === activeRouteId) || null;
  displayRoute(route);
  if (!route) setStatus("No route found for this mode. Try All or choose another place.");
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
  if (start.name === dest.name && start.lat === dest.lat && start.lng === dest.lng) {
    setValidation("Start and end cannot be the same.");
    return false;
  }
  clearValidation();
  return true;
}

async function showRoute() {
  if (!validate()) return;
  const start = window.LocationPickers["start-picker"].getSelected();
  const dest = window.LocationPickers["dest-picker"].getSelected();

  clearResults();
  showSkeleton();
  findBtn.disabled = true;
  findBtn.setAttribute("aria-busy", "true");
  findBtn.classList.add("is-loading");
  findBtn.innerHTML = '<i class="ri-loader-4-line" aria-hidden="true"></i> Finding…';
  setStatus(`Planning routes from ${start.name} to ${dest.name}…`);

  const search = new AbortController();
  pendingSearch = search;
  const body = {
    from: start,
    to: dest,
    max_transfers: Number(maxTransfersEl?.value || 3),
    max_walk_m: Number(maxWalkEl?.value || 1800),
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
    comparedRoutes = { all: data.routes || [], ...data.mode_routes };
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
      map?.setView([lat, lng], 15);
      setStatus(`Using your location: ${loc.name}`);
    },
    (err) => {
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
}

map?.on("click", (e) => {
  if (!pickTarget) return;
  pickLatLng = e.latlng;
  pickLayer?.clearLayers();
  L.circleMarker(e.latlng, { radius: 8, color: "#F8FAFC", weight: 2, fillColor: "#38BDF8", fillOpacity: 1 }).addTo(pickLayer);
  mapPickLabel.textContent = `Pin at ${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}. Tap again to move.`;
  mapPickConfirm.disabled = false;
});

searchForm?.addEventListener("submit", event => {
  event.preventDefault();
  showRoute();
});
document.querySelector("#clear-trip")?.addEventListener("click", () => {
  cancelMapPick();
  window.LocationPickers?.["start-picker"]?.clear();
  window.LocationPickers?.["dest-picker"]?.clear();
  clearValidation();
  document.querySelector("#starting-point")?.focus();
});
document.querySelector("#clear-destination")?.addEventListener("click", () => {
  window.LocationPickers?.["dest-picker"]?.clear();
  document.querySelector("#destination")?.focus();
});
swapBtn?.addEventListener("click", swapLocations);
mapPickConfirm?.addEventListener("click", confirmMapPick);
mapPickCancel?.addEventListener("click", cancelMapPick);
mapPickToggle?.addEventListener("click", () => {
  if (pickTarget) {
    cancelMapPick();
    return;
  }
  startMapPick(mapPickTargetSelect?.value || "start-picker");
});
mapPickTargetSelect?.addEventListener("change", () => {
  if (pickTarget) startMapPick(mapPickTargetSelect.value);
});
sortSelect?.addEventListener("change", () => {
  if (!routePlans.length) return;
  activeRouteId = null;
  renderResults();
  const route = routePlans.find((r) => r.id === activeRouteId);
  if (route) displayRoute(route);
});

document.querySelectorAll("[data-use-location]").forEach((btn) => {
  btn.addEventListener("click", () => useCurrentLocation(btn.getAttribute("data-use-location")));
});
if (mapPickToggle) {
  mapPickToggle.disabled = !map;
  mapPickToggle.title = map ? "Pick the selected endpoint on the map" : "Map is unavailable";
}

document.querySelectorAll("[data-modes]").forEach(button => {
  button.addEventListener("click", () => {
    if (activeMode === button.dataset.modes) return;
    activeMode = button.dataset.modes;
    document.querySelectorAll("[data-modes]").forEach(pill => {
      const selected = pill === button;
      pill.classList.toggle("is-selected", selected);
      pill.setAttribute("aria-pressed", String(selected));
    });
    if (comparedRoutes) showModeResults();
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
        color: "#F8FAFC",
        weight: 2,
        fillColor: origin ? "#38BDF8" : "#F97316",
        fillOpacity: 1,
      }).bindTooltip(label).addTo(endpointsLayer);
    }
  }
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
    presetRequest += 1;
    pickerRequests.delete(input.closest("[data-location-picker]").id);
  });
});
document.querySelectorAll("[data-trip-preset]").forEach(button => {
  button.addEventListener("click", async () => {
    const request = ++presetRequest;
    const names = [button.dataset.from, button.dataset.to];
    const matches = await Promise.all(names.map(name => window.LocationSearch.searchLocations(name)));
    if (request !== presetRequest) return;
    const places = matches.map(({ results }, index) => results.find(place => place.name === names[index]));
    if (places.some(place => !place)) {
      setValidation("Could not load those places. Choose them in the search fields or try again.");
      return;
    }
    window.LocationPickers["start-picker"].setValue(places[0]);
    window.LocationPickers["dest-picker"].setValue(places[1]);
    showRoute();
  });
});
for (const field of [maxTransfersEl, maxWalkEl]) {
  field?.addEventListener("change", refreshSelection);
}

const tripLogin = document.querySelector(".landing-login");
tripLogin?.addEventListener("click", () => {
  const next = new URL(location.href);
  try {
    sessionStorage.setItem(tripDraftKey, JSON.stringify({
      origin: window.LocationPickers["start-picker"]?.getSelected(),
      destination: window.LocationPickers["dest-picker"]?.getSelected(),
      mode: activeMode,
      transfers: maxTransfersEl.value,
      walk: maxWalkEl.value,
      sort: sortSelect.value,
      searched: Boolean(comparedRoutes),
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
  if (draft.destination) window.LocationPickers["dest-picker"]?.setValue(draft.destination);
  const mode = [...document.querySelectorAll("[data-modes]")].find(button => button.dataset.modes === draft.mode);
  mode?.click();
  for (const [element, value] of [[maxTransfersEl, draft.transfers], [maxWalkEl, draft.walk], [sortSelect, draft.sort]]) {
    if ([...element.options].some(option => option.value === value)) element.value = value;
  }
  if (draft.searched && draft.origin && draft.destination) showRoute();
  params.delete("resume");
  history.replaceState(null, "", location.pathname + (params.size ? "?" + params : "") + location.hash);
  return true;
}

window.addEventListener("load", () => {
  map?.invalidateSize();
  setStatus(map ? "Select From and To, then tap Find Routes." : "Map unavailable. Search by place name to plan your trip.");

  if (sortSelect && !["fastest", "cheapest", "fewest_transfers", "shortest_walk"].includes(sortSelect.value)) {
    sortSelect.value = "fastest";
  }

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
