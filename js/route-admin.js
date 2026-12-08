(() => {
  const statusEl = document.querySelector("#route-admin-status");
  const grid = document.querySelector("#route-admin-grid");

  const STATUS_LABELS = {
    pending: "Pending",
    under_review: "Under review",
    approved: "Approved",
    rejected: "Declined",
    resolved: "Resolved",
    needs_more_info: "Needs more info",
    published: "Published",
    draft: "Draft",
    archived: "Archived",
  };

  async function api(url, options = {}) {
    const response = await fetch(url, { credentials: "same-origin", ...options });
    const data = await response.json().catch(() => ({ ok: false, error: "Bad response." }));
    return { response, data };
  }

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }

  function confirmCritical(message) {
    return window.confirm(message);
  }

  function toUtcIso(localValue) {
    if (!localValue) return null;
    // Date-only end fields use end of that local day.
    const normalized = /^\d{4}-\d{2}-\d{2}$/.test(localValue)
      ? `${localValue}T23:59:00`
      : localValue;
    const stamp = new Date(normalized);
    if (Number.isNaN(stamp.getTime())) return null;
    return stamp.toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  function defaultLocalNow() {
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    return now.toISOString().slice(0, 16);
  }

  function metric(value, label, icon, tone) {
    return `
      <article class="admin-metric">
        <div class="admin-metric__copy">
          <strong class="admin-metric__value">${esc(value)}</strong>
          <span class="admin-metric__label">${esc(label)}</span>
        </div>
        <span class="admin-metric__icon admin-metric__icon--${esc(tone)}"><i class="${esc(icon)}" aria-hidden="true"></i></span>
      </article>`;
  }

  function initials(value) {
    const text = String(value || "").trim();
    if (!text) return "??";
    const parts = text.split(/[\s·_-]+/).filter(Boolean);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0] || ""}${parts[1][0] || ""}`.toUpperCase();
  }

  function formatWhen(value) {
    if (!value) return "—";
    const stamp = new Date(value);
    if (Number.isNaN(stamp.getTime())) return String(value);
    return stamp.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  }

  function modeLabel(mode) {
    return String(mode || "").replaceAll("_", " ") || "—";
  }

  function routeStatusClass(status) {
    if (status === "published") return "admin-status--active";
    if (status === "draft") return "admin-status--pending";
    return "admin-status--inactive";
  }

  function routeStatusLabel(status) {
    if (status === "published") return "Active";
    if (status === "draft") return "Inactive";
    if (status === "archived") return "Archived";
    return STATUS_LABELS[status] || status || "Draft";
  }

  function fareIsClosed(fare) {
    return Boolean(fare?.effective_to);
  }

  function fareDisplayStatus(fare) {
    if (fareIsClosed(fare)) return "closed";
    return fare?.rule_status || "draft";
  }

  function fareStatusClass(status) {
    if (status === "active") return "admin-status--active";
    if (status === "draft") return "admin-status--pending";
    if (status === "closed") return "admin-status--inactive";
    return "admin-status--inactive";
  }

  function fareStatusLabel(status) {
    if (status === "active") return "Active";
    if (status === "draft") return "Draft";
    if (status === "closed") return "Closed";
    return status || "Draft";
  }

  function updateStatusClass(status) {
    if (status === "published") return "admin-status--active";
    if (status === "draft") return "admin-status--pending";
    return "admin-status--inactive";
  }

  function updateStatusLabel(status) {
    if (status === "published") return "Approved";
    if (status === "draft") return "Waiting";
    if (status === "archived") return "Declined";
    return STATUS_LABELS[status] || status || "—";
  }

  function stopCount(stopIds) {
    if (!stopIds) return 0;
    return String(stopIds).split(",").map((part) => part.trim()).filter(Boolean).length;
  }

  async function boot() {
    const { response, data } = await api("/api/me");
    if (!response.ok || !data.ok) {
      statusEl.textContent = "Please log in with a route staff account.";
      return;
    }
    const ok = data.role === "route_admin" || (data.role === "system_admin" && data.can_manage_routes);
    if (!ok) {
      statusEl.textContent = "Route Information Administrator access is needed.";
      return;
    }
    statusEl.textContent = "";
    grid.hidden = false;
    fillUpdateDefaults();
    await Promise.all([
      loadOverview(),
      loadRoutes(),
      loadStops(),
      loadFares(),
      loadDescriptions(),
      loadUpdates(),
      loadReports(),
      loadSettings(),
    ]);
  }

  async function loadOverview() {
    const { data } = await api("/api/staff/overview");
    const counts = data.counts || {};
    document.querySelector("#overview-counts").innerHTML = [
      metric(counts.total_routes ?? 0, "Routes", "ri-route-line", "blue"),
      metric(counts.total_stops ?? 0, "Stops", "ri-map-pin-line", "orange"),
      metric(counts.active_routes ?? 0, "Active routes", "ri-checkbox-circle-line", "green"),
      metric(counts.inactive_routes ?? 0, "Inactive routes", "ri-forbid-line", "gray"),
      metric(counts.pending_reports ?? 0, "Pending reports", "ri-time-line", "orange"),
    ].join("");
    document.querySelector("#overview-updates").innerHTML = (data.recent_updates || []).map((row) => `
      <article class="admin-audit-card">
        <div class="admin-activity__title">
          <strong>${esc(row.title || "Update")}</strong>
          <span class="admin-tag">${esc(row.kind || "update")}</span>
        </div>
        <p class="admin-audit-card__meta">${esc(STATUS_LABELS[row.status] || row.status)} · ${esc(row.created_at || "")}</p>
      </article>
    `).join("") || '<p class="admin-empty">No published service updates yet.</p>';
  }

  let allRoutes = [];
  const routeEditor = document.querySelector("#route-editor");

  function fillRouteForm(route) {
    document.querySelector("#route-edit-id").value = route?.id || "";
    document.querySelector("#route-code").value = route?.code || "";
    document.querySelector("#route-name").value = route?.name || "";
    document.querySelector("#route-mode").value = route?.mode || "jeepney";
    document.querySelector("#route-status").value = route?.status || "draft";
    document.querySelector("#route-start").value = route?.terminal_start || "";
    document.querySelector("#route-end").value = route?.terminal_end || "";
    document.querySelector("#route-source-url").value = route?.source_url || "";
    document.querySelector("#route-source-label").value = route?.source_label || "admin";
    document.querySelector("#route-fare").value = route?.fare_reference || "";
    document.querySelector("#route-description").value = route?.description || "";
    document.querySelector("#route-stop-ids").value = route?.stop_ids || "";
  }

  function openRouteEditor(route = null) {
    const title = document.querySelector("#route-editor-title");
    const blurb = document.querySelector("#route-editor-blurb");
    const message = document.querySelector("#route-message");
    fillRouteForm(route);
    if (route) {
      title.textContent = "Edit route";
      blurb.textContent = `Update ${route.code || "this route"}. Save to refresh Plan Trip and Fare Guide.`;
      message.textContent = "";
    } else {
      title.textContent = "Create route";
      blurb.textContent = "Add a route code, name, terminals, and stop order. Active routes feed Plan Trip and Fare Guide.";
      message.textContent = "";
    }
    if (routeEditor && typeof routeEditor.showModal === "function") routeEditor.showModal();
    document.querySelector("#route-code")?.focus();
  }

  function closeRouteEditor() {
    if (routeEditor) {
      try { routeEditor.close(); } catch (_) { /* already closed */ }
    }
    resetRouteForm();
  }

  function filteredRoutes() {
    const q = (document.querySelector("#route-search")?.value || "").trim().toLowerCase();
    const mode = document.querySelector("#route-filter-mode")?.value || "";
    const status = document.querySelector("#route-filter-status")?.value || "";
    return allRoutes.filter((route) => {
      const hay = [route.code, route.name, route.terminal_start, route.terminal_end, route.description]
        .map((value) => String(value || "").toLowerCase())
        .join(" ");
      return (!q || hay.includes(q))
        && (!mode || route.mode === mode)
        && (!status || route.status === status);
    });
  }

  function renderRoutesList() {
    const box = document.querySelector("#routes-list");
    if (!box) return;
    const routes = filteredRoutes();
    const routeById = Object.fromEntries(routes.map((route) => [String(route.id), route]));
    box.innerHTML = routes.map((route) => `
      <article class="admin-account" data-route-id="${esc(route.id)}">
        <div class="admin-account__top">
          <div class="admin-account__identity">
            <span class="admin-avatar" aria-hidden="true">${esc(initials(route.code || route.name))}</span>
            <div class="admin-account__who">
              <strong>${esc(route.name || "Untitled route")}</strong>
              <div class="admin-account__meta">
                <span>${esc(route.code || "—")}</span>
                <span class="admin-pill">${esc(modeLabel(route.mode))}</span>
                ${route.source_label ? `<span class="admin-pill">${esc(route.source_label)}</span>` : ""}
              </div>
            </div>
          </div>
          <span class="admin-status ${routeStatusClass(route.status)}">${esc(routeStatusLabel(route.status))}</span>
        </div>
        <div class="admin-account__meta-grid">
          <p><span>Origin</span><strong>${esc(route.terminal_start || "—")}</strong></p>
          <p><span>Destination</span><strong>${esc(route.terminal_end || "—")}</strong></p>
          <p><span>Stops</span><strong>${esc(stopCount(route.stop_ids))}</strong></p>
          <p><span>Updated</span><strong>${esc(formatWhen(route.updated_at || route.created_at))}</strong></p>
        </div>
        <div class="admin-account__perms" aria-label="Route details">
          <span class="admin-perm ${route.status === "published" ? "admin-perm--on" : "admin-perm--off"}">${route.status === "published" ? "In Plan Trip" : "Hidden from Plan Trip"}</span>
          ${route.fare_reference ? `<span class="admin-perm admin-perm--on">${esc(route.fare_reference)}</span>` : `<span class="admin-perm admin-perm--off">No fare note</span>`}
        </div>
        <p class="admin-account__note admin-account__note--muted">${esc(route.description || "No description yet.")}</p>
        <div class="admin-account__controls">
          <div class="admin-actions">
            <button class="admin-btn" type="button" data-edit-route="${esc(route.id)}">Edit route</button>
            <button class="admin-btn admin-btn--ghost" type="button" data-archive-route="${esc(route.id)}">Archive</button>
          </div>
        </div>
      </article>
    `).join("") || '<p class="admin-empty">No matching routes.</p>';

    box.querySelectorAll("[data-edit-route]").forEach((button) => {
      button.addEventListener("click", () => {
        const route = allRoutes.find((item) => String(item.id) === String(button.dataset.editRoute))
          || routeById[button.dataset.editRoute];
        if (!route) return;
        openRouteEditor(route);
      });
    });
    box.querySelectorAll("[data-archive-route]").forEach((button) => {
      button.addEventListener("click", async () => {
        if (!confirmCritical("Archive this route? It will leave Plan Trip results.")) return;
        const { data: result } = await api(`/api/staff/routes/${button.dataset.archiveRoute}`, { method: "DELETE" });
        const listMessage = document.querySelector("#route-list-message");
        if (listMessage) listMessage.textContent = result.ok ? "Route archived." : (result.error || "Could not archive.");
        if (result.ok) {
          loadRoutes();
          loadDescriptions();
          loadOverview();
        }
      });
    });
  }

  async function loadRoutes() {
    const box = document.querySelector("#routes-list");
    const { data } = await api("/api/staff/routes");
    if (!data.ok) {
      box.innerHTML = `<p class="admin-empty">${esc(data.error || "Could not load routes.")}</p>`;
      return;
    }
    allRoutes = data.routes || [];
    renderRoutesList();
    loadDescriptions(allRoutes);
  }

  function resetRouteForm() {
    const form = document.querySelector("#route-form");
    if (form) form.reset();
    document.querySelector("#route-edit-id").value = "";
    document.querySelector("#route-message").textContent = "";
    document.querySelector("#route-editor-title").textContent = "Create route";
    document.querySelector("#route-editor-blurb").textContent = "Add a route code, name, terminals, and stop order. Active routes feed Plan Trip and Fare Guide.";
  }

  document.querySelector("#route-create-open")?.addEventListener("click", () => openRouteEditor(null));
  document.querySelector("#route-editor-cancel")?.addEventListener("click", (event) => {
    event.preventDefault();
    closeRouteEditor();
  });
  routeEditor?.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeRouteEditor();
  });
  document.querySelector("#route-search")?.addEventListener("input", renderRoutesList);
  document.querySelector("#route-filter-mode")?.addEventListener("change", renderRoutesList);
  document.querySelector("#route-filter-status")?.addEventListener("change", renderRoutesList);

  document.querySelector("#route-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const message = document.querySelector("#route-message");
    const editId = document.querySelector("#route-edit-id").value;
    if (!confirmCritical(editId ? "Save changes to this route?" : "Create this route?")) return;
    message.textContent = "Saving…";
    // Allow "#449, 452" style paste from the Stops tab.
    const stopField = document.querySelector("#route-stop-ids").value.trim();
    const stopIds = stopField
      .split(",")
      .map((part) => Number(String(part).trim().replace(/^#/, "")))
      .filter((n) => Number.isInteger(n) && n > 0);
    const body = {
      code: document.querySelector("#route-code").value.trim(),
      name: document.querySelector("#route-name").value.trim(),
      mode: document.querySelector("#route-mode").value,
      status: document.querySelector("#route-status").value,
      terminal_start: document.querySelector("#route-start").value.trim(),
      terminal_end: document.querySelector("#route-end").value.trim(),
      source_url: document.querySelector("#route-source-url").value.trim(),
      source_label: document.querySelector("#route-source-label").value,
      fare_reference: document.querySelector("#route-fare").value.trim(),
      description: document.querySelector("#route-description").value.trim(),
    };
    // On create, send stop ids in one save so places land in the DB together.
    if (!editId && stopIds.length) body.stop_ids = stopIds;
    let result;
    if (editId) {
      ({ data: result } = await api(`/api/staff/routes/${editId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }));
    } else {
      ({ data: result } = await api("/api/staff/routes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }));
    }
    if (!result.ok && result.id == null && !result.route) {
      message.textContent = result.error || "Could not save route.";
      // Duplicate code: jump to the existing route so Create isn't tried again.
      if (result.existing_id) {
        const existing = allRoutes.find((item) => String(item.id) === String(result.existing_id));
        if (existing) {
          openRouteEditor(existing);
          document.querySelector("#route-message").textContent = result.error;
        } else {
          loadRoutes().then(() => {
            const found = allRoutes.find((item) => String(item.id) === String(result.existing_id));
            if (found) {
              openRouteEditor(found);
              document.querySelector("#route-message").textContent = result.error;
            }
          });
        }
      }
      return;
    }
    const routeId = editId || result.id || result.route?.id;
    const listMessage = document.querySelector("#route-list-message");
    let followUpNote = result.warning || result.route?.warning || "Route saved.";
    let stopsOk = !(result.warning || result.route?.warning);
    // Only update stop order when the box has ids — never wipe links on a blank Edit save.
    if (routeId && stopField) {
      const linked = await api(`/api/staff/routes/${routeId}/stops`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stop_ids: stopIds }),
      });
      if (!linked.data.ok) {
        stopsOk = false;
        followUpNote = linked.data.error
          || "Route saved, but stop order failed. Open Edit route to fix the stop ids.";
      } else {
        stopsOk = true;
      }
    }
    if (stopsOk && routeId && body.status === "published") {
      const reviewed = await api("/api/staff/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entity_type: "route",
          entity_id: Number(routeId),
          approve: true,
          note: "Published from route desk.",
        }),
      });
      followUpNote = reviewed.data.ok
        ? "Route is Active. New places are saved for Plan Trip and Fare Guide."
        : (reviewed.data.error || "Route saved as Inactive. Open Edit route and set Active again.");
    } else if (stopsOk && !result.warning && !result.route?.warning) {
      followUpNote = body.status === "published"
        ? "Route is Active. New places are saved for Plan Trip and Fare Guide."
        : "Route saved. Set status to Active so Plan Trip and Fare Guide can show its places.";
    }
    if (listMessage) listMessage.textContent = followUpNote;
    // Always close after the route row itself saved — keep any oops note on the list.
    closeRouteEditor();
    loadRoutes();
    loadOverview();
    loadStops();
  });

  let allStops = [];
  const stopEditor = document.querySelector("#stop-editor");
  // Same home view as Plan Trip (Cebu City).
  const STOP_MAP_CENTER = [10.3157, 123.8854];
  const STOP_MAP_ZOOM = 13;
  const STOP_OUTSIDE_MSG = "Invalid pin. That spot is outside Biyahero’s coverage (Naga to Mandaue). Move the pin inside the service area, then Save.";
  let stopMap = null;
  let stopMarker = null;
  let stopPinCovered = null; // null = unknown, true/false after check
  let stopCoverageSeq = 0;

  function readStopLatLng() {
    const latRaw = String(document.querySelector("#stop-lat")?.value || "").trim();
    const lngRaw = String(document.querySelector("#stop-lng")?.value || "").trim();
    if (!latRaw || !lngRaw) return null;
    const lat = Number(latRaw);
    const lng = Number(lngRaw);
    // Empty fields become 0 with Number("") — that pinned Africa before.
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (lat === 0 && lng === 0) return null;
    if (lat < 9.5 || lat > 11.5 || lng < 123.2 || lng > 124.5) {
      return { lat, lng, outsideCebu: true };
    }
    return { lat, lng, outsideCebu: false };
  }

  function setStopCoverageUi({ covered, city, checking = false } = {}) {
    const wrap = document.querySelector("#stop-map-wrap");
    const hint = document.querySelector("#stop-map-hint");
    const message = document.querySelector("#stop-message");
    const saveBtn = document.querySelector("#stop-save");
    wrap?.classList.toggle("is-invalid", covered === false);
    message?.classList.toggle("is-invalid", covered === false);
    message?.classList.toggle("is-ok", covered === true);
    if (checking) {
      if (hint) hint.textContent = "Checking if this pin is inside Naga to Mandaue…";
      if (saveBtn) saveBtn.disabled = true;
      return;
    }
    if (covered === false) {
      stopPinCovered = false;
      if (hint) hint.textContent = "Invalid pin — outside coverage. Click inside Naga to Mandaue.";
      if (message) message.textContent = STOP_OUTSIDE_MSG;
      if (saveBtn) saveBtn.disabled = true;
      return;
    }
    if (covered === true) {
      stopPinCovered = true;
      if (hint) {
        hint.textContent = city
          ? `Pin is valid in ${city}. Drag to fine-tune, then Save.`
          : "Pin is inside coverage. Drag to fine-tune, then Save.";
      }
      if (message && message.classList.contains("is-ok")) {
        message.textContent = city ? `Valid pin · ${city}` : "Valid pin inside coverage.";
      }
      if (saveBtn) saveBtn.disabled = false;
      return;
    }
    stopPinCovered = null;
    if (hint) hint.textContent = "Click the map to place the pin inside Naga to Mandaue. Drag the pin to fine-tune.";
    if (message) {
      message.textContent = "";
      message.classList.remove("is-invalid", "is-ok");
    }
    if (saveBtn) saveBtn.disabled = false;
  }

  async function checkStopCoverage(lat, lng) {
    const seq = ++stopCoverageSeq;
    setStopCoverageUi({ checking: true });
    try {
      const { data } = await api(
        `/api/staff/coverage-check?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`
      );
      if (seq !== stopCoverageSeq) return;
      const covered = Boolean(data?.ok && data.covered);
      const city = data?.city || null;
      setStopCoverageUi({ covered, city });
      if (covered && city) {
        const cityInput = document.querySelector("#stop-city");
        if (cityInput && !cityInput.value.trim()) cityInput.value = city;
      }
    } catch (_) {
      if (seq !== stopCoverageSeq) return;
      // If the check fails, still allow Save — the server will decide.
      stopPinCovered = null;
      setStopCoverageUi({});
      const hint = document.querySelector("#stop-map-hint");
      if (hint) hint.textContent = "Could not check coverage right now. Server will validate on Save.";
    }
  }

  function setStopLatLngFields(lat, lng) {
    const latInput = document.querySelector("#stop-lat");
    const lngInput = document.querySelector("#stop-lng");
    if (latInput) latInput.value = Number(lat).toFixed(6);
    if (lngInput) lngInput.value = Number(lng).toFixed(6);
  }

  function placeStopMarker(lat, lng, { pan = true, check = true } = {}) {
    if (!stopMap || typeof L === "undefined") return;
    const latNum = Number(lat);
    const lngNum = Number(lng);
    if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) return;
    if (stopMarker) {
      stopMarker.setLatLng([latNum, lngNum]);
    } else {
      stopMarker = L.marker([latNum, lngNum], { draggable: true }).addTo(stopMap);
      stopMarker.on("dragend", () => {
        const pos = stopMarker.getLatLng();
        setStopLatLngFields(pos.lat, pos.lng);
        checkStopCoverage(pos.lat, pos.lng);
      });
    }
    setStopLatLngFields(latNum, lngNum);
    if (pan) stopMap.setView([latNum, lngNum], Math.max(stopMap.getZoom(), 14));
    if (check) checkStopCoverage(latNum, lngNum);
  }

  function showCebuStopMap() {
    if (!stopMap) return;
    stopMap.setView(STOP_MAP_CENTER, STOP_MAP_ZOOM);
    stopMap.invalidateSize();
  }

  function initStopMap() {
    const host = document.querySelector("#stop-map");
    if (!host || typeof L === "undefined") return;
    if (typeof L.Icon !== "undefined" && L.Icon.Default) {
      L.Icon.Default.imagePath = "../api/leaflet/dist/images/";
    }
    if (stopMap) {
      stopMap.invalidateSize();
      return;
    }
    stopMap = L.map(host, {
      zoomControl: true,
      attributionControl: true,
      scrollWheelZoom: true,
    }).setView(STOP_MAP_CENTER, STOP_MAP_ZOOM);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
    }).addTo(stopMap);
    stopMap.on("click", (event) => {
      placeStopMarker(event.latlng.lat, event.latlng.lng, { pan: false });
    });
  }

  function syncStopMapFromFields() {
    const coords = readStopLatLng();
    if (coords && !coords.outsideCebu) {
      placeStopMarker(coords.lat, coords.lng);
      return;
    }
    if (coords && coords.outsideCebu) {
      placeStopMarker(coords.lat, coords.lng, { pan: false });
      setStopCoverageUi({ covered: false });
      showCebuStopMap();
      return;
    }
    if (stopMarker && stopMap) {
      stopMap.removeLayer(stopMarker);
      stopMarker = null;
    }
    setStopCoverageUi({});
    showCebuStopMap();
  }

  function fillStopForm(stop) {
    document.querySelector("#stop-edit-id").value = stop?.id || "";
    document.querySelector("#stop-name").value = stop?.name || "";
    document.querySelector("#stop-city").value = stop?.city || "";
    document.querySelector("#stop-barangay").value = stop?.barangay || "";
    document.querySelector("#stop-landmark").value = stop?.landmark || "";
    document.querySelector("#stop-lat").value = stop?.lat ?? "";
    document.querySelector("#stop-lng").value = stop?.lng ?? "";
  }

  function resetStopForm() {
    document.querySelector("#stop-form")?.reset();
    document.querySelector("#stop-edit-id").value = "";
    document.querySelector("#stop-message").textContent = "";
    document.querySelector("#stop-editor-title").textContent = "Create stop";
    document.querySelector("#stop-editor-blurb").textContent = "Click the map to drop a pin inside Naga to Mandaue. Then save and link it on a route.";
    if (stopMarker && stopMap) {
      stopMap.removeLayer(stopMarker);
      stopMarker = null;
    }
    stopPinCovered = null;
    setStopCoverageUi({});
  }

  function openStopEditor(stop = null) {
    fillStopForm(stop);
    const title = document.querySelector("#stop-editor-title");
    const blurb = document.querySelector("#stop-editor-blurb");
    const message = document.querySelector("#stop-message");
    if (message) {
      message.textContent = "";
      message.classList.remove("is-invalid", "is-ok");
    }
    stopPinCovered = null;
    if (stop) {
      title.textContent = "Edit stop";
      blurb.textContent = `Update ${stop.name || "this stop"}. Click the map or drag the pin, then Save.`;
    } else {
      title.textContent = "Create stop";
      blurb.textContent = "Click the map to drop a pin inside Naga to Mandaue. Outside pins are invalid and cannot be saved.";
    }
    if (stopEditor && typeof stopEditor.showModal === "function") stopEditor.showModal();
    requestAnimationFrame(() => {
      initStopMap();
      syncStopMapFromFields();
      setTimeout(() => {
        stopMap?.invalidateSize();
        if (!readStopLatLng()) showCebuStopMap();
      }, 80);
      setTimeout(() => stopMap?.invalidateSize(), 200);
    });
    document.querySelector("#stop-name")?.focus();
  }

  function closeStopEditor() {
    if (stopEditor) {
      try { stopEditor.close(); } catch (_) { /* already closed */ }
    }
    resetStopForm();
  }

  document.querySelector("#stop-lat")?.addEventListener("change", syncStopMapFromFields);
  document.querySelector("#stop-lng")?.addEventListener("change", syncStopMapFromFields);

  function refreshStopCityFilter() {
    const select = document.querySelector("#stop-filter-city");
    if (!select) return;
    const current = select.value;
    const cities = [...new Set(allStops.map((stop) => String(stop.city || "").trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b));
    select.innerHTML = `<option value="">All cities</option>${cities.map((city) => `<option value="${esc(city)}">${esc(city)}</option>`).join("")}`;
    if (cities.includes(current)) select.value = current;
  }

  function filteredStops() {
    const q = (document.querySelector("#stop-search")?.value || "").trim().toLowerCase();
    const city = document.querySelector("#stop-filter-city")?.value || "";
    return allStops.filter((stop) => {
      const hay = [stop.name, stop.city, stop.barangay, stop.landmark, stop.id]
        .map((value) => String(value || "").toLowerCase())
        .join(" ");
      return (!q || hay.includes(q)) && (!city || stop.city === city);
    });
  }

  function renderStopsList() {
    const box = document.querySelector("#stops-list");
    if (!box) return;
    const stops = filteredStops();
    box.innerHTML = stops.map((stop) => `
      <article class="admin-account" data-stop-id="${esc(stop.id)}">
        <div class="admin-account__top">
          <div class="admin-account__identity">
            <span class="admin-avatar" aria-hidden="true">${esc(initials(stop.name))}</span>
            <div class="admin-account__who">
              <strong>${esc(stop.name || "Untitled stop")}</strong>
              <div class="admin-account__meta">
                <span>#${esc(stop.id)}</span>
                <span class="admin-pill">${esc(stop.city || "No city")}</span>
              </div>
            </div>
          </div>
          <span class="admin-status admin-status--approved">Ready</span>
        </div>
        <div class="admin-account__meta-grid">
          <p><span>Barangay</span><strong>${esc(stop.barangay || "—")}</strong></p>
          <p><span>Landmark</span><strong>${esc(stop.landmark || "—")}</strong></p>
          <p><span>Latitude</span><strong>${esc(stop.lat ?? "—")}</strong></p>
          <p><span>Longitude</span><strong>${esc(stop.lng ?? "—")}</strong></p>
        </div>
        <div class="admin-account__controls">
          <div class="admin-actions">
            <button class="admin-btn" type="button" data-edit-stop="${esc(stop.id)}">Edit stop</button>
            <button class="admin-btn admin-btn--ghost" type="button" data-delete-stop="${esc(stop.id)}">Delete</button>
          </div>
        </div>
      </article>
    `).join("") || '<p class="admin-empty">No matching stops.</p>';

    box.querySelectorAll("[data-edit-stop]").forEach((button) => {
      button.addEventListener("click", () => {
        const stop = allStops.find((item) => String(item.id) === String(button.dataset.editStop));
        if (!stop) return;
        openStopEditor(stop);
      });
    });
    box.querySelectorAll("[data-delete-stop]").forEach((button) => {
      button.addEventListener("click", async () => {
        if (!confirmCritical("Delete this stop? Linked routes must be updated first if it is still used.")) return;
        const { data: result } = await api(`/api/staff/stops/${button.dataset.deleteStop}`, { method: "DELETE" });
        const listMessage = document.querySelector("#stop-list-message");
        if (listMessage) listMessage.textContent = result.ok ? "Stop deleted." : (result.error || "Could not delete stop.");
        if (result.ok) {
          loadStops();
          loadOverview();
        }
      });
    });
  }

  async function loadStops() {
    const box = document.querySelector("#stops-list");
    const { data } = await api("/api/staff/stops");
    if (!data.ok) {
      box.innerHTML = `<p class="admin-empty">${esc(data.error || "Could not load stops.")}</p>`;
      return;
    }
    allStops = data.stops || [];
    refreshStopCityFilter();
    renderStopsList();
  }

  document.querySelector("#stop-create-open")?.addEventListener("click", () => openStopEditor(null));
  document.querySelector("#stop-editor-cancel")?.addEventListener("click", (event) => {
    event.preventDefault();
    closeStopEditor();
  });
  stopEditor?.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeStopEditor();
  });
  document.querySelector("#stop-search")?.addEventListener("input", renderStopsList);
  document.querySelector("#stop-filter-city")?.addEventListener("change", renderStopsList);

  document.querySelector("#stop-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const message = document.querySelector("#stop-message");
    const editId = document.querySelector("#stop-edit-id").value;
    const coords = readStopLatLng();
    if (!coords) {
      message.textContent = "Click the map to place a pin before saving.";
      message.classList.add("is-invalid");
      message.classList.remove("is-ok");
      return;
    }
    if (stopPinCovered === false || coords.outsideCebu) {
      setStopCoverageUi({ covered: false });
      return;
    }
    if (!confirmCritical(editId ? "Save stop changes?" : "Create this stop?")) return;
    message.classList.remove("is-invalid", "is-ok");
    message.textContent = "Saving…";
    const body = {
      name: document.querySelector("#stop-name").value.trim(),
      city: document.querySelector("#stop-city").value.trim(),
      barangay: document.querySelector("#stop-barangay").value.trim(),
      landmark: document.querySelector("#stop-landmark").value.trim(),
      lat: coords.lat,
      lng: coords.lng,
    };
    const { data: result } = await api(editId ? `/api/staff/stops/${editId}` : "/api/staff/stops", {
      method: editId ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!(result.ok || result.id)) {
      const outside = result.code === "outside_coverage" || result.invalid;
      message.textContent = result.error || "Could not save stop.";
      message.classList.toggle("is-invalid", Boolean(outside || result.error));
      message.classList.remove("is-ok");
      if (outside) {
        document.querySelector("#stop-map-wrap")?.classList.add("is-invalid");
        const hint = document.querySelector("#stop-map-hint");
        if (hint) hint.textContent = "Invalid pin — outside coverage. Click inside Naga to Mandaue.";
        stopPinCovered = false;
        document.querySelector("#stop-save").disabled = true;
      }
      return;
    }
    const listMessage = document.querySelector("#stop-list-message");
    if (listMessage) listMessage.textContent = "Stop saved. Link it under Routes to use in Plan Trip.";
    closeStopEditor();
    loadStops();
    loadOverview();
  });

  let allFares = [];
  const fareEditor = document.querySelector("#fare-editor");

  function resetFareForm() {
    document.querySelector("#fare-form")?.reset();
    document.querySelector("#fare-edit-id").value = "";
    document.querySelector("#fare-message").textContent = "";
    document.querySelector("#fare-editor-title").textContent = "Create fare";
    document.querySelector("#fare-editor-blurb").textContent = "Add a fare rule for a vehicle type. Active rules feed Plan Trip and Fare Guide.";
  }

  function openFareEditor() {
    resetFareForm();
    if (fareEditor && typeof fareEditor.showModal === "function") fareEditor.showModal();
    document.querySelector("#fare-mode")?.focus();
  }

  function closeFareEditor() {
    if (fareEditor?.open) fareEditor.close();
    resetFareForm();
  }

  function filteredFares() {
    const q = (document.querySelector("#fare-search")?.value || "").trim().toLowerCase();
    const mode = document.querySelector("#fare-filter-mode")?.value || "";
    const status = document.querySelector("#fare-filter-status")?.value || "";
    return allFares.filter((fare) => {
      const hay = [modeLabel(fare.mode), fare.source, fare.editor_note, fare.model]
        .map((value) => String(value || "").toLowerCase())
        .join(" ");
      const display = fareDisplayStatus(fare);
      return (!q || hay.includes(q))
        && (!mode || fare.mode === mode)
        && (!status || display === status);
    });
  }

  function renderFaresList() {
    const box = document.querySelector("#fares-list");
    if (!box) return;
    box.innerHTML = filteredFares().map((fare) => {
      const id = fare.id;
      const title = modeLabel(fare.mode);
      const modelLabel = fare.model === "fixed" ? "Fixed fare" : "Distance-based";
      const amount = fare.model === "fixed"
        ? `₱${fare.fixed_fare ?? "—"}`
        : `₱${fare.base_fare ?? "—"}`;
      const rate = fare.model === "fixed"
        ? "—"
        : `₱${fare.per_km_rate ?? "—"} / km`;
      const baseKm = fare.model === "fixed" ? "—" : `${fare.base_distance_km ?? "—"} km`;
      return `
        <article class="admin-account" data-fare-id="${esc(id)}">
          <div class="admin-account__top">
            <div class="admin-account__identity">
              <span class="admin-avatar" aria-hidden="true">${esc(initials(title))}</span>
              <div class="admin-account__who">
                <strong>${esc(title)}</strong>
                <div class="admin-account__meta">
                  <span>${esc(fare.source || "Fare rule")}</span>
                  <span class="admin-pill">${esc(modelLabel)}</span>
                </div>
              </div>
            </div>
            <span class="admin-status ${fareStatusClass(fareDisplayStatus(fare))}">${esc(fareStatusLabel(fareDisplayStatus(fare)))}</span>
          </div>
          <div class="admin-account__meta-grid">
            <p><span>Base / fixed</span><strong>${esc(amount)}</strong></p>
            <p><span>Base distance</span><strong>${esc(baseKm)}</strong></p>
            <p><span>Per km</span><strong>${esc(rate)}</strong></p>
            <p><span>Effective from</span><strong>${esc(formatWhen(fare.effective_from))}</strong></p>
          </div>
          <div class="admin-account__perms" aria-label="Fare details">
            <span class="admin-perm ${fareDisplayStatus(fare) === "active" ? "admin-perm--on" : "admin-perm--off"}">${fareDisplayStatus(fare) === "active" ? "Used in estimates" : "Not in estimates"}</span>
            ${fare.editor_note ? `<span class="admin-perm admin-perm--on">${esc(fare.editor_note)}</span>` : `<span class="admin-perm admin-perm--off">No discount note</span>`}
          </div>
          <div class="admin-account__controls">
            <div class="admin-actions">
              ${fareIsClosed(fare)
                ? ""
                : `<button class="admin-btn admin-btn--ghost" type="button" data-close-fare="${esc(id)}">Close rule</button>`}
            </div>
          </div>
        </article>`;
    }).join("") || '<p class="admin-empty">No matching fare rules.</p>';

    box.querySelectorAll("[data-close-fare]").forEach((button) => {
      button.addEventListener("click", async () => {
        if (!confirmCritical("Close this fare rule? It will stop being used in estimates.")) return;
        const { data: result } = await api(`/api/staff/fares/${button.dataset.closeFare}`, { method: "DELETE" });
        const listMessage = document.querySelector("#fare-list-message");
        if (listMessage) listMessage.textContent = result.ok ? "Fare rule closed and saved." : (result.error || "Could not close fare.");
        if (result.ok) loadFares();
      });
    });
  }

  async function loadFares() {
    const box = document.querySelector("#fares-list");
    const { data } = await api("/api/staff/fares");
    if (!data.ok) {
      box.innerHTML = `<p class="admin-empty">${esc(data.error || "Could not load fares.")}</p>`;
      return;
    }
    allFares = data.fares || data.rules || [];
    renderFaresList();
  }

  document.querySelector("#fare-create-open")?.addEventListener("click", openFareEditor);
  document.querySelector("#fare-editor-cancel")?.addEventListener("click", (event) => {
    event.preventDefault();
    closeFareEditor();
  });
  fareEditor?.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeFareEditor();
  });
  document.querySelector("#fare-search")?.addEventListener("input", renderFaresList);
  document.querySelector("#fare-filter-mode")?.addEventListener("change", renderFaresList);
  document.querySelector("#fare-filter-status")?.addEventListener("change", renderFaresList);

  document.querySelector("#fare-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const message = document.querySelector("#fare-message");
    if (!confirmCritical("Save this fare rule for Plan Trip and Fare Guide?")) return;
    message.textContent = "Saving…";
    const body = {
      mode: document.querySelector("#fare-mode").value,
      model: document.querySelector("#fare-model").value,
      base_fare: Number(document.querySelector("#fare-base").value || 0),
      fixed_fare: Number(document.querySelector("#fare-fixed").value || 0),
      base_distance_km: Number(document.querySelector("#fare-distance").value || 0),
      per_km_rate: Number(document.querySelector("#fare-rate").value || 0),
      editor_note: document.querySelector("#fare-note").value.trim(),
      effective_from: document.querySelector("#fare-from").value,
      source: document.querySelector("#fare-source").value.trim(),
      verified_at: `${document.querySelector("#fare-from").value}T00:00:00Z`,
      rule_status: "active",
    };
    const { data: result } = await api("/api/staff/fares", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!(result.ok || result.id)) {
      message.textContent = result.error || "Could not save fare.";
      return;
    }
    const listMessage = document.querySelector("#fare-list-message");
    if (listMessage) listMessage.textContent = "Fare rule saved. Estimates will use active rules.";
    closeFareEditor();
    loadFares();
  });

  let allDescriptions = [];
  const descriptionEditor = document.querySelector("#description-editor");

  function resetDescriptionForm() {
    document.querySelector("#description-form")?.reset();
    document.querySelector("#description-route-id").value = "";
    document.querySelector("#description-message").textContent = "";
    document.querySelector("#description-editor-title").textContent = "Edit description";
    document.querySelector("#description-editor-blurb").textContent = "Update travel notes, directions, and terminals for this route.";
  }

  function openDescriptionEditor(route) {
    if (!route) return;
    document.querySelector("#description-route-id").value = route.id;
    document.querySelector("#description-start").value = route.terminal_start || "";
    document.querySelector("#description-end").value = route.terminal_end || "";
    document.querySelector("#description-text").value = route.description || "";
    document.querySelector("#description-message").textContent = "";
    document.querySelector("#description-editor-title").textContent = "Edit description";
    document.querySelector("#description-editor-blurb").textContent = `Update notes for ${route.code || route.name || "this route"}.`;
    if (descriptionEditor && typeof descriptionEditor.showModal === "function") descriptionEditor.showModal();
    document.querySelector("#description-start")?.focus();
  }

  function closeDescriptionEditor() {
    if (descriptionEditor?.open) descriptionEditor.close();
    resetDescriptionForm();
  }

  function filteredDescriptions() {
    const q = (document.querySelector("#description-search")?.value || "").trim().toLowerCase();
    const status = document.querySelector("#description-filter-status")?.value || "";
    return allDescriptions.filter((route) => {
      const hay = [route.code, route.name, route.terminal_start, route.terminal_end, route.description]
        .map((value) => String(value || "").toLowerCase())
        .join(" ");
      return (!q || hay.includes(q)) && (!status || route.status === status);
    });
  }

  function renderDescriptionsList() {
    const box = document.querySelector("#descriptions-list");
    if (!box) return;
    box.innerHTML = filteredDescriptions().map((route) => `
      <article class="admin-account" data-desc-route="${esc(route.id)}">
        <div class="admin-account__top">
          <div class="admin-account__identity">
            <span class="admin-avatar" aria-hidden="true">${esc(initials(route.code || route.name))}</span>
            <div class="admin-account__who">
              <strong>${esc(route.name || "Untitled route")}</strong>
              <div class="admin-account__meta">
                <span>${esc(route.code || "—")}</span>
                <span class="admin-pill">${esc(modeLabel(route.mode))}</span>
              </div>
            </div>
          </div>
          <span class="admin-status ${routeStatusClass(route.status)}">${esc(routeStatusLabel(route.status))}</span>
        </div>
        <div class="admin-account__meta-grid">
          <p><span>Origin</span><strong>${esc(route.terminal_start || "—")}</strong></p>
          <p><span>Destination</span><strong>${esc(route.terminal_end || "—")}</strong></p>
          <p><span>Updated</span><strong>${esc(formatWhen(route.updated_at || route.created_at))}</strong></p>
        </div>
        <p class="admin-account__note admin-account__note--muted">${esc(route.description || "No description yet.")}</p>
        <div class="admin-account__controls">
          <div class="admin-actions">
            <button class="admin-btn" type="button" data-edit-desc="${esc(route.id)}">Edit description</button>
          </div>
        </div>
      </article>
    `).join("") || '<p class="admin-empty">No matching routes. Add routes first.</p>';

    box.querySelectorAll("[data-edit-desc]").forEach((button) => {
      button.addEventListener("click", () => {
        const route = allDescriptions.find((item) => String(item.id) === String(button.dataset.editDesc));
        if (!route) return;
        openDescriptionEditor(route);
      });
    });
  }

  async function loadDescriptions(routes) {
    if (routes) {
      allDescriptions = routes;
      renderDescriptionsList();
      return;
    }
    const box = document.querySelector("#descriptions-list");
    const { data } = await api("/api/staff/routes");
    if (!data.ok) {
      box.innerHTML = `<p class="admin-empty">${esc(data.error || "Could not load descriptions.")}</p>`;
      return;
    }
    allDescriptions = data.routes || [];
    renderDescriptionsList();
  }

  document.querySelector("#description-editor-cancel")?.addEventListener("click", (event) => {
    event.preventDefault();
    closeDescriptionEditor();
  });
  descriptionEditor?.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeDescriptionEditor();
  });
  document.querySelector("#description-search")?.addEventListener("input", renderDescriptionsList);
  document.querySelector("#description-filter-status")?.addEventListener("change", renderDescriptionsList);
  document.querySelector("#descriptions-reload")?.addEventListener("click", () => loadDescriptions());

  document.querySelector("#description-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const message = document.querySelector("#description-message");
    const routeId = document.querySelector("#description-route-id").value;
    if (!routeId) return;
    if (!confirmCritical("Save this route description?")) return;
    message.textContent = "Saving…";
    const { data: result } = await api(`/api/staff/routes/${routeId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        terminal_start: document.querySelector("#description-start").value.trim(),
        terminal_end: document.querySelector("#description-end").value.trim(),
        description: document.querySelector("#description-text").value.trim(),
      }),
    });
    if (!result.ok) {
      message.textContent = result.error || "Could not save description.";
      return;
    }
    const listMessage = document.querySelector("#description-list-message");
    if (listMessage) listMessage.textContent = "Description saved.";
    closeDescriptionEditor();
    loadRoutes();
  });

  function fillUpdateDefaults() {
    const start = document.querySelector("#update-start");
    if (start && !start.value) start.value = defaultLocalNow();
  }

  function syncUpdateKind() {
    const kind = document.querySelector("#update-kind")?.value;
    const detourWrap = document.querySelector("#update-detour-wrap");
    const type = document.querySelector("#update-type");
    if (!kind || !type) return;
    detourWrap.hidden = kind !== "reroute";
    [...type.options].forEach((option) => {
      const isReroute = option.value === "temporary" || option.value === "permanent";
      option.hidden = kind === "reroute" ? !isReroute : isReroute;
    });
    const first = [...type.options].find((option) => !option.hidden);
    if (first) type.value = first.value;
  }

  document.querySelector("#update-kind")?.addEventListener("change", syncUpdateKind);
  syncUpdateKind();

  async function loadUpdates() {
    const box = document.querySelector("#updates-list");
    const { data } = await api("/api/staff/updates");
    if (!data.ok) {
      box.innerHTML = `<p class="admin-empty">${esc(data.error || "Could not load updates.")}</p>`;
      return;
    }
    const advisories = (data.advisories || []).map((row) => ({ ...row, kind: "advisory" }));
    const reroutes = (data.reroutes || []).map((row) => ({ ...row, kind: "reroute" }));
    const rows = [...advisories, ...reroutes]
      .filter((row) => row.status !== "archived")
      .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    box.innerHTML = rows.map((row) => {
      const typeLabel = String(row.advisory_type || row.change_type || row.kind || "update").replaceAll("_", " ");
      const routes = row.affected_route_codes || row.route_code || "All routes";
      return `
      <article class="admin-account" data-update-kind="${esc(row.kind)}" data-update-id="${esc(row.id)}">
        <div class="admin-account__top">
          <div class="admin-account__identity">
            <span class="admin-avatar" aria-hidden="true">${esc(initials(row.title || typeLabel))}</span>
            <div class="admin-account__who">
              <strong>${esc(row.title || "Untitled update")}</strong>
              <div class="admin-account__meta">
                <span>${esc(routes)}</span>
                <span class="admin-pill">${esc(row.kind === "reroute" ? "Route change" : "Advisory")}</span>
                <span class="admin-pill">${esc(typeLabel)}</span>
              </div>
            </div>
          </div>
          <span class="admin-status ${updateStatusClass(row.status)}">${esc(updateStatusLabel(row.status))}</span>
        </div>
        <div class="admin-account__meta-grid">
          <p><span>Severity</span><strong>${esc(row.severity || row.change_type || "—")}</strong></p>
          <p><span>Starts</span><strong>${esc(formatWhen(row.starts_at || row.created_at))}</strong></p>
          <p><span>Ends</span><strong>${esc(formatWhen(row.ends_at))}</strong></p>
          <p><span>Source</span><strong>${esc(row.source_label || "admin")}</strong></p>
        </div>
        <div class="admin-account__perms" aria-label="Update details">
          <span class="admin-perm ${row.status === "published" ? "admin-perm--on" : "admin-perm--off"}">${row.status === "published" ? "On Updates page" : "Waiting for System Admin"}</span>
        </div>
        <p class="admin-account__note admin-account__note--muted">${esc(row.description || "No details.")}</p>
        <div class="admin-account__controls">
          <div class="admin-actions">
            <button class="admin-btn admin-btn--ghost" type="button" data-archive-update="${esc(row.kind)}:${esc(row.id)}">Decline / archive</button>
          </div>
        </div>
      </article>`;
    }).join("") || '<p class="admin-empty">No service updates yet.</p>';

    box.querySelectorAll("[data-archive-update]").forEach((button) => {
      button.addEventListener("click", async () => {
        if (!confirmCritical("Archive this update?")) return;
        const [kind, id] = button.dataset.archiveUpdate.split(":");
        const { data: result } = await api(`/api/staff/updates/${kind}/${id}`, { method: "DELETE" });
        document.querySelector("#update-message").textContent = result.ok ? "Update archived." : (result.error || "Could not archive.");
        if (result.ok) {
          loadUpdates();
          loadOverview();
        }
      });
    });
  }

  document.querySelector("#update-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const message = document.querySelector("#update-message");
    const kind = document.querySelector("#update-kind").value;
    const startsAt = toUtcIso(document.querySelector("#update-start").value);
    const endsAt = toUtcIso(document.querySelector("#update-end").value);
    if (!startsAt) {
      message.textContent = "Pick a valid start time.";
      return;
    }
    const routeCodes = document.querySelector("#update-routes").value.trim();
    if (kind === "reroute" && !routeCodes) {
      message.textContent = "Verified route changes need one route code. For a general notice, choose Advisory / interruption.";
      return;
    }
    if (!confirmCritical("Send this update for System Admin review?")) return;
    message.textContent = "Sending…";
    let result;
    if (kind === "reroute") {
      ({ data: result } = await api("/api/staff/reroutes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          route_code: routeCodes.split(",")[0]?.trim(),
          change_type: document.querySelector("#update-type").value,
          title: document.querySelector("#update-title").value.trim(),
          description: document.querySelector("#update-description").value.trim(),
          detour_stops: document.querySelector("#update-detour").value.trim(),
          starts_at: startsAt,
          ends_at: endsAt,
          source_label: "admin",
          source_url: "https://biyahero.local/updates",
          status: "draft",
          until_further_notice: !endsAt,
        }),
      }));
    } else {
      ({ data: result } = await api("/api/staff/advisories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          advisory_type: document.querySelector("#update-type").value,
          severity: document.querySelector("#update-severity").value,
          title: document.querySelector("#update-title").value.trim(),
          description: document.querySelector("#update-description").value.trim(),
          affected_route_codes: routeCodes,
          starts_at: startsAt,
          ends_at: endsAt,
          source_label: "admin",
          scope: "route_ops",
          status: "draft",
        }),
      }));
    }
    message.textContent = result.ok
      ? "Update sent for System Admin review. It goes live only after Approve."
      : (result.error || "Could not send update.");
    if (result.ok) {
      document.querySelector("#update-form").reset();
      fillUpdateDefaults();
      syncUpdateKind();
      loadUpdates();
      loadOverview();
    }
  });

  const REPORT_TRANSITIONS = {
    pending: ["under_review", "approved", "rejected"],
    under_review: ["pending", "approved", "rejected", "resolved"],
    approved: ["pending", "under_review", "resolved", "rejected"],
    rejected: ["pending", "under_review"],
    resolved: ["pending", "under_review"],
    needs_more_info: ["pending", "under_review", "approved", "rejected"],
  };

  function reportStatusOptions(current) {
    const currentStatus = current || "pending";
    const allowed = new Set([currentStatus, ...(REPORT_TRANSITIONS[currentStatus] || [])]);
    return ["pending", "under_review", "approved", "rejected", "resolved", "needs_more_info"]
      .filter((status) => allowed.has(status))
      .map((status) => (
        `<option value="${esc(status)}" ${status === currentStatus ? "selected" : ""}>${esc(STATUS_LABELS[status] || status)}</option>`
      ))
      .join("");
  }

  async function loadReports() {
    const box = document.querySelector("#reports-list");
    const params = new URLSearchParams({
      status: document.querySelector("#report-status-filter")?.value || "",
      q: document.querySelector("#report-search")?.value.trim() || "",
    });
    const { data } = await api(`/api/staff/reports?${params}`);
    if (!data.ok) {
      box.innerHTML = `<p class="admin-empty">${esc(data.error || "Could not load reports.")}</p>`;
      return;
    }
    box.innerHTML = (data.reports || []).map((report) => `
      <article class="admin-audit-card">
        <div class="admin-activity__title">
          <strong>#${esc(report.id)} · ${esc(report.category || "report")}</strong>
          <span class="admin-status">${esc(STATUS_LABELS[report.status] || report.status)}</span>
        </div>
        <p class="admin-audit-card__meta">${esc(report.stop_name || report.route_code || "—")} · ${esc(report.created_at || "")}</p>
        <p>${esc(report.description || "")}</p>
        <div class="admin-fields">
          <label class="admin-field">
            <span>Set status</span>
            <select data-report-status="${esc(report.id)}">
              ${reportStatusOptions(report.status)}
            </select>
          </label>
          <label class="admin-field admin-field--wide">
            <span>Review note</span>
            <input data-report-note="${esc(report.id)}" placeholder="Required for approve / decline" value="${esc(report.review_notes || "")}">
          </label>
        </div>
        <div class="admin-live-card__actions">
          <button class="admin-btn" type="button" data-save-report="${esc(report.id)}">Save review</button>
        </div>
        <p class="admin-panel__hint">Approved reports are marked only. Edit Routes / Stops / Fares yourself before publishing changes.</p>
      </article>
    `).join("") || '<p class="admin-empty">No reports match this filter.</p>';

    box.querySelectorAll("[data-save-report]").forEach((button) => {
      button.addEventListener("click", async () => {
        const id = button.dataset.saveReport;
        const status = box.querySelector(`[data-report-status="${id}"]`)?.value;
        const note = box.querySelector(`[data-report-note="${id}"]`)?.value.trim() || "";
        if (!confirmCritical(`Set report #${id} to ${STATUS_LABELS[status] || status}? This will not change published routes by itself.`)) return;
        const { data: result } = await api(`/api/staff/reports/${id}/review`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status, review_notes: note }),
        });
        document.querySelector("#report-message").textContent = result.ok
          ? "Report review saved."
          : (result.error || "Could not save review.");
        if (result.ok) {
          loadReports();
          loadOverview();
        }
      });
    });
  }

  // —— Own settings only (no system-wide config) ——
  let raSettingsTab = "account";
  const PREF_META = {
    security_alerts: { title: "Security alerts", help: "Keep personal reminders about password safety on." },
    activity_digest: { title: "Activity digest", help: "Prefer shorter summaries of your own desk activity." },
    confirm_sensitive: { title: "Confirm sensitive changes", help: "Ask again before saving password or sensitive edits." },
    notify_report_queue: { title: "Report queue tips", help: "Remind yourself when pending reports need review." },
  };

  function setRaSettingsTab(tab) {
    raSettingsTab = ["account", "security", "notification"].includes(tab) ? tab : "account";
    document.querySelectorAll("[data-ra-settings-tab]").forEach((button) => {
      const on = button.dataset.raSettingsTab === raSettingsTab;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-selected", on ? "true" : "false");
    });
    document.querySelectorAll("[data-ra-settings-panel]").forEach((panel) => {
      const on = panel.dataset.raSettingsPanel === raSettingsTab;
      panel.hidden = !on;
      panel.classList.toggle("is-active", on);
    });
  }

  async function loadSettings() {
    const panels = document.querySelector("#ra-settings-panels");
    if (!panels) return;
    const { data } = await api("/api/me");
    if (!data.ok) {
      panels.innerHTML = `<p class="admin-empty">${esc(data.error || "Could not load profile.")}</p>`;
      return;
    }
    const prefs = {
      security_alerts: true,
      activity_digest: false,
      confirm_sensitive: true,
      notify_report_queue: true,
      ...(data.preferences || {}),
    };
    const prefCards = Object.entries(PREF_META).map(([key, meta]) => {
      const on = Boolean(prefs[key]);
      return `
        <article class="admin-setting-card">
          <div class="admin-setting-card__top">
            <div><strong>${esc(meta.title)}</strong><p>${esc(meta.help)}</p></div>
            <span class="admin-status ${on ? "admin-status--active" : "admin-status--inactive"}">${on ? "On" : "Off"}</span>
          </div>
          <label class="admin-toggle">
            <input type="checkbox" data-ra-pref="${esc(key)}" ${on ? "checked" : ""}>
            <span class="admin-toggle__track" aria-hidden="true"></span>
            <span>${on ? "On" : "Off"}</span>
          </label>
        </article>`;
    }).join("");

    panels.innerHTML = `
      <div class="admin-settings-panel is-active" data-ra-settings-panel="account">
        <div class="admin-settings-panel__intro"><h3>Account Settings</h3><p>Your name, username, and contact.</p></div>
        <div class="admin-fields">
          <label class="admin-field"><span>Full name</span><input id="ra-fullname" value="${esc(data.fullname || "")}" maxlength="120" required></label>
          <label class="admin-field"><span>Username</span><input id="ra-username" value="${esc(data.username || "")}" maxlength="80"></label>
          <label class="admin-field"><span>Email</span><input value="${esc(data.email || "")}" readonly></label>
          <label class="admin-field"><span>Contact</span><input id="ra-contact" value="${esc(data.contact || "")}" maxlength="40"></label>
        </div>
        <div class="admin-settings-panel__actions"><button class="admin-btn" type="button" data-ra-save="account">Save Account Settings</button></div>
      </div>
      <div class="admin-settings-panel" data-ra-settings-panel="security" hidden>
        <div class="admin-settings-panel__intro"><h3>Security</h3><p>Change your own password. System-wide login rules are managed by a system administrator.</p></div>
        <div class="admin-fields">
          <label class="admin-field"><span>Current password</span><input id="ra-current-password" type="password" autocomplete="current-password"></label>
          <label class="admin-field"><span>New password</span><input id="ra-new-password" type="password" autocomplete="new-password"></label>
          <label class="admin-field"><span>Confirm new password</span><input id="ra-confirm-password" type="password" autocomplete="new-password"></label>
        </div>
        <div class="admin-settings-panel__actions"><button class="admin-btn" type="button" data-ra-save="security">Save password</button></div>
      </div>
      <div class="admin-settings-panel" data-ra-settings-panel="notification" hidden>
        <div class="admin-settings-panel__intro"><h3>Notification</h3><p>Personal preferences only. These do not change the public Updates feed.</p></div>
        <div class="admin-settings-panel__fields">${prefCards}</div>
        <div class="admin-settings-panel__actions"><button class="admin-btn" type="button" data-ra-save="notification">Save preferences</button></div>
      </div>`;

    setRaSettingsTab(raSettingsTab);
    panels.querySelectorAll("[data-ra-pref]").forEach((input) => {
      input.addEventListener("change", () => {
        const label = input.closest("label")?.querySelector("span:last-child");
        if (label) label.textContent = input.checked ? "On" : "Off";
        const badge = input.closest(".admin-setting-card")?.querySelector(".admin-status");
        if (badge) {
          badge.textContent = input.checked ? "On" : "Off";
          badge.className = `admin-status ${input.checked ? "admin-status--active" : "admin-status--inactive"}`;
        }
      });
    });
    panels.querySelectorAll("[data-ra-save]").forEach((button) => {
      button.addEventListener("click", () => saveRaSettings(button.dataset.raSave));
    });
  }

  async function saveRaSettings(which) {
    const status = document.querySelector("#ra-setting-status");
    const preferences = {};
    document.querySelectorAll("[data-ra-pref]").forEach((input) => {
      preferences[input.dataset.raPref] = input.checked;
    });
    const body = {
      fullname: document.querySelector("#ra-fullname")?.value.trim() || "",
      username: document.querySelector("#ra-username")?.value.trim() || "",
      contact: document.querySelector("#ra-contact")?.value.trim() || "",
      preferences,
    };
    if (which === "security") {
      body.current_password = document.querySelector("#ra-current-password")?.value || "";
      body.new_password = document.querySelector("#ra-new-password")?.value || "";
      body.confirm_password = document.querySelector("#ra-confirm-password")?.value || "";
      if (!body.new_password) {
        status.textContent = "Enter a new password.";
        return;
      }
      if (body.new_password !== body.confirm_password) {
        status.textContent = "New password and confirm password must match.";
        return;
      }
    }
    if (!confirmCritical(which === "security" ? "Save your new password?" : "Save your settings?")) return;
    const { data: result } = await api("/api/profile/update", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    status.textContent = result.ok ? (result.message || "Saved.") : (result.error || "Could not save.");
    if (result.ok) {
      const nameEl = document.querySelector(".admin-shell__user .user-name");
      const avatar = document.querySelector(".admin-shell__user .admin-avatar");
      if (nameEl && result.fullname) nameEl.textContent = result.fullname;
      if (avatar && result.initials) avatar.textContent = result.initials;
      if (which === "security") {
        document.querySelector("#ra-current-password").value = "";
        document.querySelector("#ra-new-password").value = "";
        document.querySelector("#ra-confirm-password").value = "";
      }
      loadSettings();
    }
  }

  document.querySelectorAll("[data-ra-settings-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      setRaSettingsTab(button.dataset.raSettingsTab);
      document.querySelector("#ra-setting-status").textContent = "";
    });
  });

  document.querySelector("#route-admin-profile-link")?.addEventListener("click", (event) => {
    event.preventDefault();
    location.hash = "settings";
    setRaSettingsTab("account");
  });

  document.querySelector("#overview-reload")?.addEventListener("click", loadOverview);
  document.querySelector("#routes-reload")?.addEventListener("click", loadRoutes);
  document.querySelector("#stops-reload")?.addEventListener("click", loadStops);
  document.querySelector("#fares-reload")?.addEventListener("click", loadFares);
  document.querySelector("#reports-reload")?.addEventListener("click", loadReports);
  document.querySelector("#report-status-filter")?.addEventListener("change", loadReports);
  document.querySelector("#report-search")?.addEventListener("change", loadReports);

  boot();
})();
