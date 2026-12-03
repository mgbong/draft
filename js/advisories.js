const verifiedList = document.querySelector("#verified-list");
const trafficList = document.querySelector("#traffic-list");
const verifiedCount = document.querySelector("#verified-count");
const trafficCount = document.querySelector("#traffic-count");
const searchInput = document.querySelector("#search-input");
const clearSearchButton = document.querySelector("#btn-clear-search");
const severitySelect = document.querySelector("#severity-select");
const historyToggle = document.querySelector("#show-expired");
const refreshButton = document.querySelector("#btn-refresh");
const lastCheckedText = document.querySelector("#last-checked-text");
const refreshDetail = document.querySelector("#refresh-detail");
const sourceList = document.querySelector("#source-list");
const categoryTabs = [...document.querySelectorAll(".cat-tab")];
const heroTitle = document.querySelector("#hero-disruption-title");
const heroDescription = document.querySelector("#hero-disruption-desc");
const heroStatus = document.querySelector("#hero-disruption-status");
const heroSwitcher = document.querySelector("#disruption-switcher");
const heroComparison = document.querySelector("#hero-comparison-container");
const modal = document.querySelector("#alt-modal");
const modalTitle = document.querySelector("#modal-title");
const modalKicker = document.querySelector("#modal-kicker");
const modalSummary = document.querySelector("#modal-summary");
const modalSteps = document.querySelector("#modal-steps");
const modalFallback = document.querySelector("#modal-map-fallback");
const modalLegend = document.querySelector("#modal-map-legend");
const modalPlannerLink = document.querySelector("#modal-open-planner-link");
const modalPlannerCta = document.querySelector("#modal-planner-cta");
const fitMapButton = document.querySelector("#btn-fit-modal-map");

const feed = { routeChanges: [], advisories: [], meta: null, error: null };
let selectedCategory = "all";
let selectedHeroIndex = 0;
let refreshSeconds = 60;
let refreshTimer = null;
let lastFocusedTrigger = null;
let modalMap = null;
let modalRouteLayer = null;
let modalBounds = null;
let requestController = null;
let requestSequence = 0;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

function textList(value) {
  if (Array.isArray(value)) return value.map((item) => String(item ?? "").trim()).filter(Boolean);
  if (typeof value === "string" && value.trim()) return value.split(",").map((item) => item.trim()).filter(Boolean);
  return [];
}

function localTime(value) {
  if (!value) return "Not listed";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return `${date.toLocaleString("en-PH", { timeZone: "Asia/Manila" })} (PHT)`;
}

function timeWindow(item) {
  const start = localTime(item.starts_at);
  if (item.until_further_notice) return `${start} · Until further notice`;
  if (!item.ends_at) return `${start} · End time not listed`;
  return `${start} → ${localTime(item.ends_at)}`;
}

function severityClass(severity) {
  if (severity === "critical") return "sev-high";
  if (severity === "warning") return "sev-moderate";
  return "sev-advisory";
}

function severityLabel(item) {
  return item.severity_label || (item.severity ? item.severity[0].toUpperCase() + item.severity.slice(1) : "Information");
}

function sourceMarkup(source) {
  if (!source) return "Source: <strong>Not listed</strong>";
  const label = escapeHtml(source.label || "Not listed");
  const blurb = source.blurb ? ` — ${escapeHtml(source.blurb)}` : "";
  let link = "";
  if (source.url) {
    try {
      const url = new URL(String(source.url), window.location.origin);
      if (url.protocol === "http:" || url.protocol === "https:") {
        link = ` · <a href="${escapeHtml(url.href)}" target="_blank" rel="noopener noreferrer">Open source</a>`;
      }
    } catch {
      link = " · Source link unavailable";
    }
  }
  return `Source: <strong>${label}</strong>${blurb}${link}`;
}

function allRecords() {
  return [
    ...feed.routeChanges.map((item, index) => ({ ...item, _group: "verified", _index: index, _recordIndex: index })),
    ...feed.advisories.map((item, index) => ({
      ...item,
      _group: "traffic",
      _index: index,
      _recordIndex: feed.routeChanges.length + index
    }))
  ];
}

function plannerUrl(item) {
  const params = new URLSearchParams();
  const stops = textList(item.detour_stops);
  if (stops.length >= 2) {
    params.set("from", stops[0]);
    params.set("to", stops[stops.length - 1]);
  }
  return `plan-trip.html${params.toString() ? `?${params.toString()}` : ""}`;
}

function recordMatches(item) {
  if (selectedCategory === "verified" && item._group !== "verified") return false;
  if (selectedCategory === "traffic" && item._group !== "traffic") return false;
  const severity = severitySelect?.value || "all";
  if (severity !== "all" && item.severity !== severity) return false;
  const query = (searchInput?.value || "").trim().toLocaleLowerCase();
  if (!query) return true;
  const source = item.source || {};
  const searchable = [
    item.title,
    item.description,
    item.route_code,
    item.change_type_label,
    item.type_label,
    item.severity_label,
    item.affected_stops,
    item.affected_areas,
    source.label,
    source.blurb,
    ...textList(item.original_stops),
    ...textList(item.detour_stops),
    ...textList(item.affected_routes)
  ].filter(Boolean).join(" ").toLocaleLowerCase();
  return searchable.includes(query);
}

function matchingRecords() {
  return allRecords().filter(recordMatches);
}

function emptyMarkup(message) {
  return `
    <div class="empty-box" role="status">
      <p>${escapeHtml(message)}</p>
      <button type="button" class="btn-reset-filters" data-action="reset">Reset filters</button>
    </div>`;
}

function renderCard(item, index) {
  const isRoute = item._group === "verified";
  const sourceTrust = item.source?.trust || "advisory";
  const verifiedLabel = isRoute
    ? item.verified_badge || (item.verified === false ? "Unverified change" : "Verified Route Change")
    : item.verified_badge || "Traffic & Service Advisory";
  const verifiedClass = isRoute ? item.verified === false ? "operator" : "verified" : sourceTrust === "verified" ? "lgu" : "operator";
  const categoryLabel = isRoute
    ? item.change_type_label || "Route change"
    : item.bucket === "service_advisory" ? "Service Advisory" : "Traffic Advisory";
  const expired = item.active === false;
  const routes = isRoute ? [item.route_code].filter(Boolean) : textList(item.affected_routes);
  const areas = isRoute ? [] : textList(item.affected_areas);
  const stops = textList(item.affected_stops);
  const originalStops = textList(item.original_stops);
  const detourStops = textList(item.detour_stops);
  const hasDetour = isRoute && detourStops.length > 0;
  const mapUrl = plannerUrl(item);
  const recordId = `update-${item._group}-${index}`;
  const detailMarkup = [
    isRoute && originalStops.length
      ? `<div class="detail-item"><span>Usual path</span><strong>${originalStops.map(escapeHtml).join(" → ")}</strong></div>`
      : "",
    isRoute && detourStops.length
      ? `<div class="detail-item"><span>Updated path</span><strong>${detourStops.map(escapeHtml).join(" → ")}</strong></div>`
      : "",
    !isRoute && routes.length
      ? `<div class="detail-item"><span>Affected routes</span><strong>${routes.map(escapeHtml).join(", ")}</strong></div>`
      : "",
    stops.length
      ? `<div class="detail-item"><span>Affected stops</span><strong>${stops.map(escapeHtml).join(", ")}</strong></div>`
      : "",
    `<div class="detail-item"><span>Effective window</span><strong>${escapeHtml(timeWindow(item))}</strong></div>`
  ].filter(Boolean).join("");
  const routeChips = [
    ...routes.map((route) => `<span class="route-code-chip">${escapeHtml(route)}</span>`),
    ...areas.map((area) => `<span class="area-chip">${escapeHtml(area)}</span>`)
  ].join("");
  const actionMarkup = `
    <div class="compare-action-group">
      ${hasDetour ? `
        <button type="button" class="btn-toggle-alt" data-action="toggle-detour" aria-expanded="false" aria-controls="alt-drawer-${recordId}">
          <span>Compare Detour</span><i class="ri-arrow-down-s-line" aria-hidden="true"></i>
        </button>
        <button type="button" class="btn-alt-route" data-action="preview" data-record-index="${index}">
          <span>Preview Steps</span>
        </button>` : ""}
      <a class="btn-view-map" href="${escapeHtml(mapUrl)}">
        <i class="ri-map-2-line" aria-hidden="true"></i><span>View on Map in Plan a Trip</span>
      </a>
    </div>`;
  const detourMarkup = hasDetour ? `
    <div id="alt-drawer-${recordId}" class="card-alt-drawer tabular" hidden>
      <div class="alt-comparison-grid">
        <div class="route-compare-box affected">
          <div>
            <div class="compare-label-row"><span class="compare-tag affected">Usual Path</span></div>
            <p class="compare-sub-note">${originalStops.length ? originalStops.map(escapeHtml).join(" → ") : "No usual path is listed."}</p>
          </div>
        </div>
        <div class="route-compare-box recommended">
          <div>
            <div class="compare-label-row"><span class="compare-tag recommended">Published Detour</span></div>
            <p class="compare-sub-note">${detourStops.map(escapeHtml).join(" → ")}</p>
          </div>
          <div class="compare-action-group">
            <button type="button" class="btn-alt-route" data-action="preview" data-record-index="${index}">Preview route details</button>
            <a class="btn-view-map" href="${escapeHtml(mapUrl)}"><i class="ri-map-2-line" aria-hidden="true"></i><span>View on Map in Plan a Trip</span></a>
          </div>
        </div>
      </div>
    </div>` : "";

  return `
    <article class="frosted-card advisory-card ${expired ? "expired-card" : ""}" data-record-index="${index}">
      <div class="card-top-badges">
        <div class="badge-cluster">
          <span class="badge ${verifiedClass}">${escapeHtml(verifiedLabel)}</span>
          <span class="badge cat-pill">${escapeHtml(categoryLabel)}</span>
          ${!isRoute ? `<span class="badge ${severityClass(item.severity)}">${escapeHtml(severityLabel(item))}</span>` : ""}
          ${expired ? '<span class="badge expired">Expired</span>' : ""}
        </div>
        ${actionMarkup}
      </div>
      <h3 class="advisory-title">${escapeHtml(item.title || categoryLabel)}</h3>
      <p class="advisory-body">${escapeHtml(item.description || "No further details are listed for this update.")}</p>
      ${detourMarkup}
      <div class="detail-grid">${detailMarkup || '<div class="detail-item"><span>Details</span><strong>No additional details are listed.</strong></div>'}</div>
      <div class="card-footer-row">
        <div class="routes-affected">
          <span class="routes-affected-label">Affected:</span>
          ${routeChips || `<span class="area-chip">${stops.length ? stops.map(escapeHtml).join(", ") : "Area not listed"}</span>`}
        </div>
        <div class="provenance-and-action tabular">
          <span class="provenance-text">${sourceMarkup(item.source)} · Last updated: <strong>${escapeHtml(localTime(item.last_updated))}</strong></span>
        </div>
      </div>
    </article>`;
}

function renderFeed() {
  const records = matchingRecords();
  const verifiedItems = records.filter((item) => item._group === "verified");
  const trafficItems = records.filter((item) => item._group === "traffic");
  const hasQuery = Boolean((searchInput?.value || "").trim());
  const hasFilters = selectedCategory !== "all" || (severitySelect?.value || "all") !== "all" || hasQuery;

  if (verifiedCount) verifiedCount.textContent = `${verifiedItems.length} ${verifiedItems.length === 1 ? "notice" : "notices"}`;
  if (trafficCount) trafficCount.textContent = `${trafficItems.length} ${trafficItems.length === 1 ? "advisory" : "advisories"}`;
  if (verifiedList) {
    verifiedList.innerHTML = verifiedItems.length
      ? verifiedItems.map((item) => renderCard(item, item._recordIndex)).join("")
      : emptyMarkup(feed.error
        ? "Route updates are unavailable. Try Refresh to check again."
        : hasFilters
          ? "No verified route changes match these filters."
          : historyToggle?.checked
            ? "Past route changes are not included in this history view."
            : "No verified route changes are listed right now. Plan Trip continues to use its published lines.");
  }
  if (trafficList) {
    trafficList.innerHTML = trafficItems.length
      ? trafficItems.map((item) => renderCard(item, item._recordIndex)).join("")
      : emptyMarkup(feed.error
        ? "Traffic and service notices are unavailable. Try Refresh to check again."
        : hasFilters
          ? "No traffic or service advisories match these filters."
          : historyToggle?.checked
            ? "No past traffic or service advisories were found."
            : "No active traffic or service advisories are listed right now.");
  }
  renderHeroDisruption(selectedHeroIndex);
}

function renderHeroSwitches(records) {
  if (!heroSwitcher) return;
  heroSwitcher.innerHTML = records.map((item, index) => `
    <button type="button" class="corridor-switch-btn" role="radio" aria-checked="${index === selectedHeroIndex}" tabindex="${index === selectedHeroIndex ? "0" : "-1"}" data-hero-index="${index}">
      ${escapeHtml(item.title || (item._group === "verified" ? item.route_code : "Public notice") || "Public update")}
    </button>`).join("");
}

function routeCompareBox(tag, title, note, state, actions = "") {
  return `
    <div class="route-compare-box ${state}">
      <div>
        <div class="compare-label-row"><span class="compare-tag ${state}">${escapeHtml(tag)}</span></div>
        <div class="compare-corridor-title">${escapeHtml(title)}</div>
        <p class="compare-sub-note">${escapeHtml(note)}</p>
      </div>
      ${actions ? `<div class="compare-metrics-footer">${actions}</div>` : ""}
    </div>`;
}

function renderHeroDisruption(index = 0) {
  if (!heroTitle || !heroDescription || !heroComparison) return;
  const records = matchingRecords();
  if (!records.length) {
    selectedHeroIndex = 0;
    renderHeroSwitches([]);
    const hasFilters = Boolean(searchInput?.value.trim())
      || (severitySelect?.value || "all") !== "all"
      || selectedCategory !== "all";
    heroTitle.textContent = feed.error
      ? "We couldn't load the public updates"
      : hasFilters
        ? "No updates match these filters"
        : historyToggle?.checked
          ? "No past updates are listed right now"
          : "No active updates are listed right now";
    heroDescription.textContent = feed.error
      ? "Check your connection, then try Refresh. This page will check again automatically."
      : "Check again before you travel. The feed refreshes automatically, and each posted notice includes its source and time.";
    if (heroStatus) {
      heroStatus.className = `disruption-alert-pill disruption-alert-pill--${feed.error ? "error" : "info"}`;
      heroStatus.innerHTML = `<i class="${feed.error ? "ri-error-warning-line" : "ri-information-line"}" aria-hidden="true"></i><span>${feed.error ? "Updates unavailable" : "Public update feed"}</span>`;
    }
    heroComparison.innerHTML = feed.error
      ? `<div class="empty-box" role="alert">Public updates could not be loaded. Use Refresh to try again.</div>`
      : `<div class="empty-box" role="status">${historyToggle?.checked ? "Only past advisories are shown when you turn on this history filter." : "There are no current notices to compare."} <a class="btn-alt-route" href="plan-trip.html">Open Plan a Trip</a></div>`;
    return;
  }

  selectedHeroIndex = Math.max(0, Math.min(index, records.length - 1));
  const item = records[selectedHeroIndex];
  const isRoute = item._group === "verified";
  const expired = item.active === false;
  const statusTone = expired
    ? "expired"
    : isRoute
      ? "verified"
      : item.severity === "critical"
        ? "error"
        : item.severity === "warning" ? "warning" : "info";
  const detourStops = textList(item.detour_stops);
  const usualStops = textList(item.original_stops);
  const affectedRoutes = isRoute ? [item.route_code].filter(Boolean) : textList(item.affected_routes);
  const affectedStops = textList(item.affected_stops);
  renderHeroSwitches(records);

  heroTitle.textContent = item.title || (isRoute ? "Verified route change" : "Traffic or service advisory");
  heroDescription.textContent = item.description || "Read the notice details and source before you travel.";
  if (heroStatus) {
    heroStatus.className = `disruption-alert-pill disruption-alert-pill--${statusTone}`;
    heroStatus.innerHTML = `
      <i class="${expired ? "ri-time-line" : isRoute ? "ri-shield-check-line" : "ri-alert-line"}" aria-hidden="true"></i>
      <span>${expired ? "Past notice" : isRoute ? "Verified route change" : "Traffic & service advisory"}</span>`;
  }

  const viewButton = `<button type="button" class="btn-alt-route" data-action="preview-hero" data-hero-index="${selectedHeroIndex}">Preview Steps</button>`;
  const mapLink = `<a class="btn-view-map" href="${escapeHtml(plannerUrl(item))}"><i class="ri-map-2-line" aria-hidden="true"></i><span>View on Map in Plan a Trip</span></a>`;
  const routeCodes = affectedRoutes.length ? affectedRoutes.join(", ") : "Routes not listed";
  const affectedPath = [...affectedStops, ...textList(item.affected_areas)].join(", ") || "Affected stops or area not listed";

  if (isRoute) {
    const usual = usualStops.length ? usualStops.join(" → ") : "Usual path not listed";
    const detour = detourStops.length ? detourStops.join(" → ") : "No detour stops are listed for this update.";
    heroComparison.innerHTML = `
      ${routeCompareBox("Usual Path", item.route_code || "Affected route", usual, "affected")}
      ${routeCompareBox(detourStops.length ? "Published Detour" : "Next step", detourStops.length ? routeCodes : "Detour not listed", detour, "recommended", `${detourStops.length ? viewButton : ""}${mapLink}`)}`;
  } else {
    const affected = `${routeCodes} · ${affectedPath}`;
    const explanation = "This notice does not include a verified detour. Open Plan a Trip to check current route options.";
    heroComparison.innerHTML = `
      ${routeCompareBox("Affected Corridor", categoryLabelFor(item), affected, "affected")}
      ${routeCompareBox("Plan a trip", "Check current route options", explanation, "recommended", mapLink)}`;
  }
}

function categoryLabelFor(item) {
  return item.bucket === "service_advisory" ? "Service notice" : "Traffic advisory";
}

function switchHeroDisruption(index, button) {
  selectedHeroIndex = Number(index) || 0;
  if (button) {
    heroSwitcher?.querySelectorAll(".corridor-switch-btn").forEach((item) => {
      item.setAttribute("aria-checked", String(item === button));
    });
  }
  renderHeroDisruption(selectedHeroIndex);
}

function toggleCardAltDrawer(id, button) {
  const drawer = document.getElementById(id);
  if (!drawer) return;
  const isOpen = button.getAttribute("aria-expanded") !== "true";
  drawer.hidden = !isOpen;
  drawer.classList.toggle("open", isOpen);
  button.setAttribute("aria-expanded", String(isOpen));
}

function plannerLinkFor(item) {
  const url = plannerUrl(item);
  if (modalPlannerLink) modalPlannerLink.href = url;
  if (modalPlannerCta) modalPlannerCta.href = url;
}

function modalDetailLines(item) {
  const lines = [];
  if (item._group === "verified") {
    const original = textList(item.original_stops);
    const detour = textList(item.detour_stops);
    lines.push(`<li><strong>Usual path:</strong> ${original.length ? original.map(escapeHtml).join(" → ") : "Not listed"}</li>`);
    lines.push(`<li><strong>Updated path:</strong> ${detour.length ? detour.map(escapeHtml).join(" → ") : "Not listed"}</li>`);
  } else {
    lines.push(`<li><strong>Affected routes:</strong> ${textList(item.affected_routes).map(escapeHtml).join(", ") || "Not listed"}</li>`);
    lines.push(`<li><strong>Affected stops:</strong> ${textList(item.affected_stops).map(escapeHtml).join(", ") || "Not listed"}</li>`);
  }
  lines.push(`<li><strong>Effective window:</strong> ${escapeHtml(timeWindow(item))}</li>`);
  lines.push(`<li><strong>${sourceMarkup(item.source)}</strong></li>`);
  lines.push(`<li><strong>Last updated:</strong> ${escapeHtml(localTime(item.last_updated))}</li>`);
  return lines.join("");
}

function geometryCoordinates(item) {
  const geometry = item.geometry;
  if (!geometry || geometry.type !== "LineString" || !Array.isArray(geometry.coordinates)) return [];
  return geometry.coordinates
    .filter((point) => Array.isArray(point) && point.length >= 2 && Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1])))
    .map(([lng, lat]) => [Number(lat), Number(lng)]);
}

function clearModalMap() {
  if (!modalMap || !modalRouteLayer) return;
  modalMap.removeLayer(modalRouteLayer);
  modalRouteLayer = null;
  modalBounds = null;
}

function renderModalGisData(item) {
  clearModalMap();
  const coordinates = geometryCoordinates(item);
  if (!coordinates || coordinates.length < 2 || typeof L === "undefined") {
    modalFallback.hidden = false;
    if (modalLegend) modalLegend.hidden = true;
    fitMapButton.hidden = true;
    return;
  }

  if (!modalMap) {
    modalMap = L.map("alt-gis-map", { scrollWheelZoom: false }).setView(coordinates[0], 13);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19,
      className: "dark-osm-tiles"
    }).addTo(modalMap);
  }
  modalRouteLayer = L.polyline(coordinates, { color: "#F97316", weight: 5, opacity: 0.96 }).addTo(modalMap);
  modalBounds = modalRouteLayer.getBounds();
  modalFallback.hidden = true;
  if (modalLegend) modalLegend.hidden = false;
  fitMapButton.hidden = false;
  window.setTimeout(() => {
    modalMap?.invalidateSize();
    if (modalBounds) modalMap?.fitBounds(modalBounds, { padding: [36, 36] });
  }, 50);
}

function openAltModal(item, trigger) {
  if (!modal) return;
  lastFocusedTrigger = trigger || document.activeElement;
  modalTitle.textContent = item.title || "Update details";
  if (modalKicker) modalKicker.textContent = item._group === "verified" ? "Verified route update" : "Public advisory";
  modalSummary.innerHTML = `
    <span>${escapeHtml(item.route_code || categoryLabelFor(item))}</span>
    ${!item.route_code ? "" : `<span>${escapeHtml(item.change_type_label || "Route change")}</span>`}
    ${item._group === "traffic" ? `<span>${escapeHtml(severityLabel(item))}</span>` : ""}
  `;
  modalSteps.innerHTML = modalDetailLines(item);
  plannerLinkFor(item);
  renderModalGisData(item);
  modal.classList.add("open");
  modal.setAttribute("aria-hidden", "false");
  document.querySelector("#btn-close-modal")?.focus();
}

function closeAltModal() {
  if (!modal) return;
  modal.classList.remove("open");
  modal.setAttribute("aria-hidden", "true");
  lastFocusedTrigger?.focus();
}

function closeModalOnBackdrop(event) {
  if (event.target === modal) closeAltModal();
}

function resetAllFilters() {
  if (searchInput) searchInput.value = "";
  if (severitySelect) severitySelect.value = "all";
  if (historyToggle) historyToggle.checked = false;
  selectedCategory = "all";
  categoryTabs.forEach((button) => {
    const isSelected = button.dataset.cat === "all";
    button.setAttribute("aria-checked", String(isSelected));
    button.tabIndex = isSelected ? 0 : -1;
  });
  if (clearSearchButton) clearSearchButton.hidden = true;
  loadFeed();
}

function handleSearchInput() {
  const hasSearch = Boolean(searchInput?.value.trim());
  if (clearSearchButton) {
    clearSearchButton.hidden = !hasSearch;
    clearSearchButton.classList.toggle("visible", hasSearch);
  }
  selectedHeroIndex = 0;
  renderFeed();
}

function clearSearchInput() {
  if (!searchInput) return;
  searchInput.value = "";
  handleSearchInput();
  searchInput.focus();
}

function selectCategory(button) {
  selectedCategory = button.dataset.cat || "all";
  categoryTabs.forEach((tab) => {
    tab.setAttribute("aria-checked", String(tab === button));
    tab.tabIndex = tab === button ? 0 : -1;
  });
  selectedHeroIndex = 0;
  renderFeed();
}

function manualRefresh() {
  if (!refreshButton) return;
  refreshButton.classList.remove("spinning");
  void refreshButton.offsetWidth;
  refreshButton.classList.add("spinning");
  window.setTimeout(() => refreshButton.classList.remove("spinning"), 500);
  loadFeed();
}

function renderMeta(meta) {
  if (!meta) return;
  refreshSeconds = Math.min(600, Math.max(15, Number(meta.refresh_seconds) || 60));
  const newest = meta.last_data_at ? ` Latest update: ${localTime(meta.last_data_at)}.` : " No published updates yet.";
  if (lastCheckedText) lastCheckedText.textContent = `Checked ${localTime(new Date().toISOString())}.${newest}`;
  if (refreshDetail) {
    refreshDetail.textContent = [
      meta.refresh_label || `This page checks for updates about every ${refreshSeconds} seconds.`,
      meta.publish_sla || "",
      meta.timezone || ""
    ].filter(Boolean).join(" ");
  }
  if (sourceList) {
    const sources = Array.isArray(meta.sources) ? meta.sources : [];
    sourceList.innerHTML = sources.length
      ? sources.map((source) => `
        <li>${escapeHtml(source.label || "Update source")}
          <span>${escapeHtml(source.blurb || "Source details are not listed.")}${source.trust ? ` · ${escapeHtml(source.trust)}` : ""}</span>
        </li>`).join("")
      : "<li>Update sources are not listed yet.</li>";
  }
}

function showLoadError(error) {
  feed.error = error instanceof Error ? error.message : "The update service could not be reached.";
  if (lastCheckedText) lastCheckedText.textContent = "Could not check the update feed. Try Refresh.";
  const hasPriorFeed = feed.routeChanges.length > 0 || feed.advisories.length > 0;
  if (refreshDetail) {
    refreshDetail.textContent = hasPriorFeed
      ? "Could not refresh. Showing the last loaded notices; try again in a moment."
      : "The public update service is unavailable. Try again in a moment.";
  }
  if (sourceList && !hasPriorFeed) sourceList.innerHTML = "<li>Update sources are unavailable.</li>";
  renderFeed();
}

function scheduleRefresh() {
  if (refreshTimer) window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(loadFeed, refreshSeconds * 1000);
}

async function loadFeed() {
  if (refreshTimer) window.clearTimeout(refreshTimer);
  const requestId = ++requestSequence;
  requestController?.abort();
  const controller = new AbortController();
  requestController = controller;
  if (refreshButton) refreshButton.disabled = true;
  const params = new URLSearchParams();
  if (historyToggle?.checked) params.set("history", "1");
  const query = params.toString();
  try {
    const response = await fetch(`/api/updates${query ? `?${query}` : ""}`, {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      signal: controller.signal
    });
    if (!response.ok) throw new Error("The update service is unavailable.");
    const data = await response.json();
    if (!data.ok) throw new Error(data.error || "The update service could not load notices.");
    if (requestId !== requestSequence) return;
    feed.error = null;
    feed.routeChanges = Array.isArray(data.route_changes) ? data.route_changes : [];
    feed.advisories = Array.isArray(data.traffic_advisories) ? data.traffic_advisories : [];
    feed.meta = data.meta || null;
    renderMeta(feed.meta);
    renderFeed();
  } catch (error) {
    if (error.name !== "AbortError" && requestId === requestSequence) showLoadError(error);
  } finally {
    if (requestId === requestSequence) {
      requestController = null;
      if (refreshButton) refreshButton.disabled = false;
      scheduleRefresh();
    }
  }
}

categoryTabs.forEach((button) => {
  button.tabIndex = button.getAttribute("aria-checked") === "true" ? 0 : -1;
  button.addEventListener("click", () => selectCategory(button));
  button.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? 1 : -1;
    const currentIndex = categoryTabs.indexOf(button);
    const next = categoryTabs[(currentIndex + direction + categoryTabs.length) % categoryTabs.length];
    next.focus();
    selectCategory(next);
  });
});
searchInput?.addEventListener("input", handleSearchInput);
clearSearchButton?.addEventListener("click", clearSearchInput);
severitySelect?.addEventListener("change", () => {
  selectedHeroIndex = 0;
  renderFeed();
});
historyToggle?.addEventListener("change", loadFeed);
refreshButton?.addEventListener("click", manualRefresh);
heroSwitcher?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-hero-index]");
  if (button) switchHeroDisruption(button.dataset.heroIndex, button);
});
heroSwitcher?.addEventListener("keydown", (event) => {
  if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
  const buttons = [...heroSwitcher.querySelectorAll("[data-hero-index]")];
  const currentIndex = buttons.indexOf(event.target.closest("[data-hero-index]"));
  if (currentIndex < 0 || !buttons.length) return;
  event.preventDefault();
  const direction = event.key === "ArrowRight" ? 1 : -1;
  const nextIndex = (currentIndex + direction + buttons.length) % buttons.length;
  switchHeroDisruption(nextIndex);
  heroSwitcher.querySelector(`[data-hero-index="${nextIndex}"]`)?.focus();
});
document.querySelector(".updates-content")?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  if (button.dataset.action === "reset") resetAllFilters();
  if (button.dataset.action === "toggle-detour") toggleCardAltDrawer(button.getAttribute("aria-controls"), button);
  if (button.dataset.action === "preview") {
    const item = allRecords()[Number(button.dataset.recordIndex)];
    if (item) openAltModal(item, button);
  }
  if (button.dataset.action === "preview-hero") {
    const item = matchingRecords()[Number(button.dataset.heroIndex)];
    if (item) openAltModal(item, button);
  }
});
document.querySelector("#btn-close-modal")?.addEventListener("click", closeAltModal);
document.querySelector("#btn-close-modal-footer")?.addEventListener("click", closeAltModal);
fitMapButton?.addEventListener("click", () => {
  if (modalMap && modalBounds) modalMap.fitBounds(modalBounds, { padding: [36, 36] });
});
modal?.addEventListener("click", closeModalOnBackdrop);
document.addEventListener("keydown", (event) => {
  if (!modal?.classList.contains("open")) return;
  if (event.key === "Escape") {
    closeAltModal();
    return;
  }
  if (event.key === "Tab") {
    const focusable = [...modal.querySelectorAll('a[href], button:not([disabled]):not([hidden])')];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
});

loadFeed();
