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
const modeSelect = document.querySelector("#pref-mode");
const fitButton = document.querySelector("#fit-trip");
const mapPickToggle = document.querySelector("#map-pick-toggle");
const mapPickTargetSelect = document.querySelector("#map-pick-target");
const searchForm = document.querySelector("#trip-search-form");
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
if (map) L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: "&copy; OpenStreetMap contributors",
}).once("tileerror", () => {
  setValidation("Map tiles could not load. Your route steps are still available below.");
  setStatus("Map unavailable. Use the route steps below for full directions.");
}).addTo(map);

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
let activeModes = [];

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

function modeIcon(mode) {
  if (mode === "walk") return "ri-walk-line";
  if (mode === "bus") return "ri-bus-2-line";
  if (mode === "ferry") return "ri-ship-line";
  if (mode === "train") return "ri-train-line";
  return "ri-bus-line";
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
    <p>Walking lines show straight-line distance. Transit paths follow catalog stop geometry.</p>`;
  container.open = isOpen;
}

function drawRoutePlan(route) {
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
    const coords = (leg.geometry?.coordinates || []).map(([lng, lat]) => [lat, lng]);
    const walking = leg.type === "walk";
    if (!walking) ride += 1;
    const label = walking ? "Walking distance guide" :
      `Leg ${ride} · ${leg.mode.replaceAll("_", " ")} ${leg.line_code}${leg.geometry?.approximate ? " (schematic)" : ""}`;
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
      routeBounds.push(...coords);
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
  setStatus(`Showing: ${route.summary.mode_chain_text}`);
}

function renderLegDetail(leg, index) {
  const mapButton = map && leg.distance_m > 0 ?
    `<button type="button" class="trip-mini-btn" data-map-leg="${index}">Show on map</button>` : "";
  if (leg.type === "walk") {
    const steps = (leg.steps || [])
      .map((s) => `<li>${escapeHtml(s.instruction)}${s.accessibility ? ` <em>(${escapeHtml(s.accessibility)})</em>` : ""}</li>`)
      .join("");
    return `
      <div class="rs-leg rs-leg--walk">
        <div class="rs-leg__head"><i class="${modeIcon("walk")}" aria-hidden="true"></i> Walk · ${leg.distance_m} m · ~${leg.duration_min} min</div>
        <p>${escapeHtml(leg.from.name)} → ${escapeHtml(leg.to.name)}</p>
        <ol>${steps}</ol>
        ${mapButton}
      </div>`;
  }

  const steps = (leg.steps || []).map((s) => `<li>${escapeHtml(s.instruction)}</li>`).join("");
  return `
    <div class="rs-leg rs-leg--transit">
      <div class="rs-leg__head">
        <i class="${modeIcon(leg.mode)}" aria-hidden="true"></i>
        ${escapeHtml(leg.line_code)} · ${escapeHtml(leg.line_name || "")} · ~${leg.duration_min} min
      </div>
      <p><span class="rs-dot rs-dot--board"></span> Board: <strong>${escapeHtml(leg.boarding.name)}</strong>
        ${leg.boarding.landmark ? `(near ${escapeHtml(leg.boarding.landmark)})` : ""}</p>
      <p class="rs-muted">${escapeHtml(leg.vehicle_sign || "")} · ${leg.stops_count} stop(s) · wait ~${leg.expected_wait_min} min</p>
      <p><span class="rs-dot rs-dot--drop"></span> Get off: <strong>${escapeHtml(leg.dropoff.name)}</strong></p>
      <p class="rs-fare">${escapeHtml(leg.fare?.label || "Fare unknown")}</p>
      <ol>${steps}</ol>
        ${mapButton}
    </div>`;
}

function renderResults(suggestions = []) {
  if (!resultsEl) return;

  if (!routePlans.length) {
    resultsEl.innerHTML = `
      <div class="rs-empty" role="status">
        <i class="ri-route-line" aria-hidden="true"></i>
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

  const cards = (itineraryOpen ? sorted.filter(route => route.id === activeRouteId) : sorted)
    .map((route) => {
      const s = route.summary;
      const active = route.id === activeRouteId ? " is-active" : "";
      const metric = { fastest: "duration_min", cheapest: "fare_php", fewest_transfers: "transfers", shortest_walk: "walk_meters" }[sortKey];
      const metricValue = s[metric];
      const topHasMetric = !metric || (metricValue !== null && metricValue !== undefined && metricValue !== "" && Number.isFinite(Number(metricValue)));
      const criterion = { fastest: "Fastest", cheapest: "Cheapest", fewest_transfers: "Fewest transfers", shortest_walk: "Shortest walk" }[sortKey];
      const rec = route.id === sorted[0].id && topHasMetric
        ? `<span class="rs-pill rs-pill--rec">${criterion}</span>`
        : `<span class="rs-pill">${s.transfers === 0 ? "Direct" : s.transfers + " transfer(s)"}</span>`;

      const transitLegs = route.legs.filter(leg => leg.type === "transit");
      const codes = [...new Set(transitLegs.map(leg => leg.line_code).filter(Boolean))];
      const modeNames = [...new Set(transitLegs.map(leg => {
        if (leg.mode === "bus") return "Modern Bus";
        if (leg.mode === "modern_jeepney") return "Modern Jeepney";
        if (leg.mode === "jeepney") return "Jeepney";
        return leg.mode.replaceAll("_", " ");
      }))];
      const routeCodes = codes.length
        ? codes.map(code => `<span class="trip-route-code">${escapeHtml(code)}</span>`).join("")
        : '<span class="trip-route-code">Walk only</span>';
      const modeTags = (modeNames.length ? modeNames : ["Walking"]).map(name =>
        `<span class="trip-mode-tag"><i class="${modeIcon(name === "Walking" ? "walk" : transitLegs.find(leg => (leg.mode === "bus" ? "Modern Bus" : leg.mode === "modern_jeepney" ? "Modern Jeepney" : "Jeepney") === name)?.mode || "jeepney")}" aria-hidden="true"></i>${escapeHtml(name)}</span>`
      ).join("");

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
        itineraryOpen
          ? `<div class="rs-detail" id="route-detail"><h3 class="trip-guide-title">Step-by-step boarding &amp; drop-off guide</h3>${route.legs.map(renderLegDetail).join("")}${xfers}
              ${route.legs.flatMap(leg => (leg.advisories || []).map(notice =>
                `<p><strong>${escapeHtml(notice.title)}</strong> · ${escapeHtml(leg.line_code)} ·
                ${escapeHtml(notice.verified_badge)}<br>${escapeHtml(notice.description)}<br>
                ${escapeHtml(notice.source?.label)} · ${escapeHtml(notice.last_updated)}<br>
                Effective: ${escapeHtml(notice.starts_at)} ${notice.ends_at ? "to " + escapeHtml(notice.ends_at) : ""}</p>`
              )).join("")}
              <button type="button" class="trip-mini-btn" data-save-route="${escapeHtml(route.id)}">
                <i class="ri-heart-line" aria-hidden="true"></i> Save on this device
              </button>
            </div>`
          : "";

      return `
      <article class="rs-card${active}">
        <div class="rs-card__top">
          <div class="trip-card-identity"><div class="trip-route-codes">${routeCodes}</div><div class="trip-mode-tags">${modeTags}</div></div>
          ${rec}
        </div>
        <div class="rs-card__meta">
          <span><strong>${escapeHtml(s.time_label || `About ${s.duration_min} min`)}</strong></span>
          <span><strong>${escapeHtml(s.fare_label || "Fare estimate unavailable.")}</strong></span>
          <span><strong>${s.transfers ?? "Unavailable"}</strong> ${s.transfers === 1 ? "transfer" : "transfers"}</span>
          <span><strong>${s.walk_meters == null ? "Unavailable" : `~${s.walk_meters} m`}</strong> straight-line walk</span>
        </div>
        <p class="rs-card__times">${escapeHtml(s.departure_label)} · ${escapeHtml(s.arrival_label)}</p>
        ${
          s.time_breakdown
            ? `<p class="rs-card__hint">Ride ${s.time_breakdown.riding_min ?? "—"} · Walk ${s.time_breakdown.walking_min ?? "—"} · Wait ${s.time_breakdown.waiting_min ?? "—"} min</p>`
            : `<p class="rs-card__hint">Tap to open steps and update the map.</p>`
        }
        <p class="rs-card__hint">${escapeHtml(route.verification)}</p>
        ${!itineraryOpen ? route.legs.flatMap(leg => (leg.advisories || []).map(notice =>
          `<p class="rs-card__hint">${escapeHtml(leg.line_code)} · ${escapeHtml(notice.title)}</p>`
        )).join("") : ""}
        ${itineraryOpen ? legs : `
          ${map ? `<button type="button" class="trip-mini-btn" data-route-id="${escapeHtml(route.id)}"
            aria-pressed="${route.id === activeRouteId}">Show route on map</button>` : ""}
          <button type="button" class="trip-mini-btn" data-view-itinerary="${escapeHtml(route.id)}" aria-expanded="false" aria-controls="route-detail">View itinerary</button>`}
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
      <div>
        <h2 class="rs-title" id="results-heading">${itineraryOpen ? "Trip itinerary" : "Route options"}</h2>
        <p class="rs-sub">${escapeHtml(sorted[0].from.name)} → ${escapeHtml(sorted[0].to.name)}. ${itineraryOpen ? "" : sorted.length + (sorted.length === 1 ? " option. " : " options. ")}Times and fares are estimates. Walking distances are straight-line estimates.</p>
        ${itineraryOpen
          ? '<button type="button" class="trip-mini-btn" id="back-to-results">Back to route results</button>'
          : '<button type="button" class="trip-mini-btn" id="edit-trip">Edit search</button>'}
        ${itineraryOpen ? "" : `<p class="trip-results-count"><i class="ri-checkbox-circle-line" aria-hidden="true"></i>${sorted.length} route${sorted.length === 1 ? "" : "s"} found · Estimated fare &amp; time</p>`}
      </div>
      ${itineraryOpen ? "" : `<div class="trip-sort-group" role="radiogroup" aria-label="Sort route results"><span class="trip-sort-label">Sort by</span>${sortControls}</div>`}
    </div>
    <div class="rs-list">${cards}</div>
    <p class="rs-foot">Wrong info? <a href="report.html">Report Issue</a></p>`;

  resultsEl.querySelectorAll("[data-route-id]").forEach((button, index) => {
    button.addEventListener("click", () => {
      activeRouteId = button.dataset.routeId;
      renderResults(suggestions);
      drawRoutePlan(routePlans.find(route => route.id === activeRouteId));
      resultsEl.querySelectorAll("[data-route-id]")[index]?.focus();
    });
  });

  resultsEl.querySelectorAll("[data-sort-key]").forEach(button => {
    button.addEventListener("click", () => {
      if (sortSelect) sortSelect.value = button.dataset.sortKey;
      activeRouteId = null;
      renderResults(suggestions);
      const route = routePlans.find(item => item.id === activeRouteId);
      if (route) drawRoutePlan(route);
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
      itineraryOpen = true;
      renderResults(suggestions);
      drawRoutePlan(routePlans.find(route => route.id === activeRouteId));
      resultsEl.focus();
    });
  });
  resultsEl.querySelector("#back-to-results")?.addEventListener("click", () => {
    itineraryOpen = false;
    renderResults(suggestions);
    resultsEl.focus();
  });
  resultsEl.querySelector("#edit-trip")?.addEventListener("click", () => {
    document.querySelector("#start-picker input")?.focus();
  });
  resultsEl.querySelectorAll("[data-map-leg]").forEach(button => {
    button.addEventListener("click", () => focusLeg(Number(button.dataset.mapLeg), false));
  });

  resultsEl.querySelectorAll("[data-save-route]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.getAttribute("data-save-route");
      const route = routePlans.find((r) => r.id === id);
      if (!route) return;
      // Guests can keep a trip on this device — no account needed
      const saved = {
        route,
        query: lastQuery,
        saved_at: new Date().toISOString(),
      };
      try {
        const key = "biyahero_saved_routes";
        const list = JSON.parse(localStorage.getItem(key) || "[]");
        list.unshift(saved);
        localStorage.setItem(key, JSON.stringify(list.slice(0, 20)));
        setStatus(`Saved on this device: ${route.summary.mode_chain_text}`);
        btn.innerHTML = '<i class="ri-heart-fill" aria-hidden="true"></i> Saved here';
      } catch (_) {
        setValidation("Could not save on this device. Try again.");
      }
    });
  });
}

function clearResults() {
  pendingSearch?.abort();
  itineraryOpen = false;
  drawRoutePlan(null);
  routePlans = [];
  activeRouteId = null;
  if (resultsEl) resultsEl.innerHTML = "";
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
    preferred_modes: activeModes,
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

    routePlans = data.routes || [];
    renderResults(data.suggestions || []);
    const active = routePlans.find((r) => r.id === activeRouteId);
    if (active) drawRoutePlan(active);
    else setStatus("No validated route found. Try another location.");
  } catch (_) {
    if (search.signal.aborted) return;
    const message = "Could not load routes. Check your connection and try again. Your places are still here.";
    setValidation(message);
    renderNetworkError(message);
  } finally {
    if (pendingSearch === search) pendingSearch = null;
    findBtn.disabled = false;
    findBtn.removeAttribute("aria-busy");
    findBtn.classList.remove("is-loading");
    findBtn.innerHTML = '<i class="ri-search-line" aria-hidden="true"></i> Find Route <i class="ri-arrow-right-line" aria-hidden="true"></i>';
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
        setValidation("Location access is unavailable. Enter your starting point manually.");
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
    mapPickLabel.textContent = "Could not match that point. Tap near a catalog stop or landmark.";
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
sortSelect?.addEventListener("change", () => {
  if (!routePlans.length) return;
  activeRouteId = null;
  renderResults();
  const route = routePlans.find((r) => r.id === activeRouteId);
  if (route) drawRoutePlan(route);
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
    activeModes = button.dataset.modes ? button.dataset.modes.split(",") : [];
    if (modeSelect) modeSelect.value = button.dataset.modes || "";
    document.querySelectorAll("[data-modes]").forEach(pill => {
      const selected = pill === button;
      pill.classList.toggle("is-selected", selected);
      pill.setAttribute("aria-pressed", String(selected));
    });
    refreshSelection();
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
  input.addEventListener("input", () => pickerRequests.delete(input.closest("[data-location-picker]").id));
});
for (const field of [modeSelect, maxTransfersEl, maxWalkEl]) {
  field?.addEventListener("change", refreshSelection);
}

window.addEventListener("load", () => {
  map?.invalidateSize();
  setStatus(map ? "Select From and To, then tap Find Routes." : "Map unavailable. Search by place name to plan your trip.");

  if (sortSelect && !["fastest", "cheapest", "fewest_transfers", "shortest_walk"].includes(sortSelect.value)) {
    sortSelect.value = "fastest";
  }

  const params = new URLSearchParams(window.location.search);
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
