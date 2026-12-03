/**
 * staff-desk.js — operator/admin maintenance UI
 */
const statusEl = document.querySelector("#staff-status");
const staffGrid = document.querySelector(".staff-grid");

async function api(url, opts) {
  const res = await fetch(url, { credentials: "same-origin", ...opts });
  const data = await res.json();
  return { res, data };
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}

async function loadQueue() {
  const { res, data } = await api("/api/staff/queue");
  const box = document.querySelector("#approval-queue");
  staffGrid.hidden = !res.ok || !data.ok;
  if (staffGrid.hidden) {
    statusEl.textContent = data.error || "Log in with a staff account to open this desk.";
    box.textContent = data.error;
    return;
  }
  statusEl.textContent = "Signed in with route access.";
  const queue = [
    ...(data.routes || []).map((item) => ({ ...item, entity_type: "route", label: `${item.code} · ${item.name}` })),
    ...(data.advisories || []).map((item) => ({ ...item, entity_type: "advisory", label: item.title })),
    ...(data.reroutes || []).map((item) => ({ ...item, entity_type: "reroute", label: item.title })),
  ];
  const rows = queue
    .map((item) => `
    <div class="ri-card">
      <strong>${esc(item.entity_type)} · ${esc(item.label || `#${item.id}`)}</strong>
      <p class="ri-meta">${esc(item.status)} · ${esc(item.updated_at || "")}</p>
      <button type="button" class="trip-mini-btn" data-approve="${item.entity_type}:${item.id}">Publish</button>
      <button type="button" class="trip-mini-btn" data-reject="${item.entity_type}:${item.id}">Reject</button>
    </div>`
    ).join("") || "<p class='ri-empty'>Queue is empty.</p>";
  box.innerHTML = rows;
  box.querySelectorAll("[data-approve]").forEach((btn) => {
    btn.addEventListener("click", () => review(btn.getAttribute("data-approve"), true));
  });
  box.querySelectorAll("[data-reject]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const note = prompt("Reject reason (required):");
      if (!note) return;
      review(btn.getAttribute("data-reject"), false, note);
    });
  });
}

async function review(key, approve, note = "") {
  const [entity_type, entity_id] = key.split(":");
  const { data } = await api("/api/staff/review", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ entity_type, entity_id: Number(entity_id), approve, note }),
  });
  alert(data.ok ? `Done: ${data.result}` : data.error);
  loadQueue();
}

document.querySelector("#rr-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = {
    route_code: document.querySelector("#rr-code").value.trim(),
    change_type: document.querySelector("#rr-type").value,
    title: document.querySelector("#rr-title-in").value,
    description: document.querySelector("#rr-desc").value,
    detour_stops: document.querySelector("#rr-detour").value,
    original_stops: document.querySelector("#rr-original").value,
    source_label: document.querySelector("#rr-source").value,
    starts_at: document.querySelector("#rr-start").value,
    ends_at: document.querySelector("#rr-end").value || null,
    until_further_notice: document.querySelector("#rr-ufn").checked,
  };
  const { data } = await api("/api/staff/reroutes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  document.querySelector("#rr-msg").textContent = data.ok
    ? `Saved as ${data.reroute.status}${data.reroute.verified ? " (Verified)" : " (needs admin)"}`
    : data.error;
  loadQueue();
});

document.querySelector("#adv-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = {
    advisory_type: document.querySelector("#adv-type").value,
    severity: document.querySelector("#adv-sev").value,
    title: document.querySelector("#adv-title-in").value,
    description: document.querySelector("#adv-desc").value,
    affected_route_codes: document.querySelector("#adv-routes").value,
    starts_at: document.querySelector("#adv-start").value,
    ends_at: document.querySelector("#adv-end").value || null,
    source_label: document.querySelector("#adv-source")?.value || "operator",
  };
  const { data } = await api("/api/staff/advisories", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  document.querySelector("#adv-msg").textContent = data.ok
    ? `Saved as ${data.advisory.status}`
    : data.error;
  loadQueue();
});

async function loadReports() {
  const q = document.querySelector("#rep-q")?.value || "";
  const status = document.querySelector("#rep-status")?.value || "";
  const { data } = await api(
    `/api/staff/reports?q=${encodeURIComponent(q)}&status=${encodeURIComponent(status)}`
  );
  const box = document.querySelector("#report-queue");
  if (!data.ok) {
    box.textContent = data.error;
    return;
  }
  document.querySelector("#report-analytics").textContent = JSON.stringify(data.analytics, null, 2);
  box.innerHTML =
    (data.reports || [])
      .slice(0, 20)
      .map(
        (r) => `
    <div class="ri-card">
      <strong>${r.ref_code}</strong> · ${r.status}
      <p>${esc(r.category_label)} · ${esc(r.route_code || "—")}</p>
      <p class="ri-meta">${esc(r.description.slice(0, 120))}</p>
      <p class="ri-meta">${esc(r.review_notes || "No review note yet.")}</p>
      ${r.followup_contact ? `<p class="ri-meta">Follow-up contact · ${esc(r.followup_contact)}</p>` : ""}
      ${r.status === "pending" ? `<button type="button" class="trip-mini-btn" data-st="under_review:${r.id}">Start review</button><button type="button" class="trip-mini-btn" data-st="rejected:${r.id}">Reject</button>` : ""}
      ${r.status === "under_review" ? `<button type="button" class="trip-mini-btn" data-st="approved:${r.id}">Approve</button><button type="button" class="trip-mini-btn" data-st="rejected:${r.id}">Reject</button><button type="button" class="trip-mini-btn" data-st="resolved:${r.id}">Mark resolved</button>` : ""}
      ${r.status === "approved" ? `<button type="button" class="trip-mini-btn" data-st="resolved:${r.id}">Mark resolved</button>` : ""}
    </div>`
      )
      .join("") || "<p class='ri-empty'>No reports.</p>";

  box.querySelectorAll("[data-st]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const [status, id] = btn.getAttribute("data-st").split(":");
      let note = "";
      if (status !== "under_review") {
        note = prompt("Add a short review note:") || "";
        if (note.trim().length < 3) return;
      }
      const { data: d } = await api(`/api/staff/reports/${id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, review_notes: note }),
      });
      alert(d.ok ? `Report ${status}.` : d.error);
      loadReports();
    });
  });
}

document.querySelector("#rep-reload")?.addEventListener("click", loadReports);

async function loadRouteTools() {
  const { data } = await api("/api/staff/routes");
  const box = document.querySelector("#route-list");
  if (!data.ok) { box.textContent = data.error; return; }
  box.innerHTML = (data.routes || []).map((route) => `
    <article class="ri-card"><strong>${esc(route.code)} · ${esc(route.name)}</strong><p class="ri-meta">${esc(route.mode)} · ${esc(route.status)}</p>
      <p>${esc(route.description || route.fare_reference || "No route notes yet.")}</p>
      <p class="ri-meta">Stop IDs: ${esc(route.stop_ids || "none")}</p>
      <button class="trip-mini-btn" data-edit-route="${route.id}">Edit details</button>
      <button class="trip-mini-btn" data-route-stops="${route.id}" data-current-stops="${esc(route.stop_ids || "")}">Set stop order</button>
      <button class="trip-mini-btn" data-archive-route="${route.id}">Archive</button></article>`).join("") || "<p>No routes yet.</p>";
  box.querySelectorAll("[data-edit-route]").forEach((button) => button.addEventListener("click", async () => {
    const current = data.routes.find((item) => item.id === Number(button.dataset.editRoute));
    const name = prompt("Route name:", current.name);
    if (name === null || !name.trim()) return;
    const description = prompt("Route notes:", current.description || "") ?? current.description;
    const result = await api(`/api/staff/routes/${current.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, description }) });
    document.querySelector("#route-msg").textContent = result.data.ok ? "Route saved." : result.data.error;
    loadRouteTools();
  }));
  box.querySelectorAll("[data-route-stops]").forEach((button) => button.addEventListener("click", async () => {
    const raw = prompt("Enter stop IDs in travel order, separated by commas:", button.dataset.currentStops);
    if (raw === null) return;
    const stop_ids = raw.trim() ? raw.split(",").map((part) => Number(part.trim())) : [];
    if (stop_ids.some((id) => !Number.isInteger(id))) { alert("Use only stop numbers separated by commas."); return; }
    const result = await api(`/api/staff/routes/${button.dataset.routeStops}/stops`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ stop_ids }) });
    document.querySelector("#route-msg").textContent = result.data.ok ? "Route stops saved." : result.data.error;
    loadRouteTools();
  }));
  box.querySelectorAll("[data-archive-route]").forEach((button) => button.addEventListener("click", async () => {
    if (!confirm("Archive this route? It will no longer show in public route search.")) return;
    const result = await api(`/api/staff/routes/${button.dataset.archiveRoute}`, { method: "DELETE" });
    document.querySelector("#route-msg").textContent = result.data.ok ? "Route archived." : result.data.error;
    loadRouteTools();
  }));
}

document.querySelector("#route-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = { code: document.querySelector("#route-code").value, name: document.querySelector("#route-name").value, mode: document.querySelector("#route-mode").value, terminal_start: document.querySelector("#route-start").value, terminal_end: document.querySelector("#route-end").value, fare_reference: document.querySelector("#route-fare").value, description: document.querySelector("#route-description").value };
  const { data } = await api("/api/staff/routes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  document.querySelector("#route-msg").textContent = data.ok ? "Route added." : data.error;
  if (data.ok) { event.target.reset(); loadRouteTools(); }
});

async function loadStopTools() {
  const { data } = await api("/api/staff/stops");
  const box = document.querySelector("#stop-list");
  if (!data.ok) { box.textContent = data.error; return; }
  box.innerHTML = (data.stops || []).map((stop) => `<article class="ri-card"><strong>#${stop.id} · ${esc(stop.name)}</strong><p class="ri-meta">${stop.lat}, ${stop.lng} · ${esc(stop.city || "Cebu")}</p><button class="trip-mini-btn" data-edit-stop="${stop.id}">Edit</button><button class="trip-mini-btn" data-delete-stop="${stop.id}">Remove</button></article>`).join("") || "<p>No stops yet.</p>";
  box.querySelectorAll("[data-edit-stop]").forEach((button) => button.addEventListener("click", async () => {
    const stop = data.stops.find((item) => item.id === Number(button.dataset.editStop));
    const name = prompt("Stop name:", stop.name);
    if (name === null || !name.trim()) return;
    const result = await api(`/api/staff/stops/${stop.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
    document.querySelector("#stop-msg").textContent = result.data.ok ? "Stop saved." : result.data.error;
    loadStopTools();
  }));
  box.querySelectorAll("[data-delete-stop]").forEach((button) => button.addEventListener("click", async () => {
    if (!confirm("Remove this stop? A stop linked to a route must be unlinked first.")) return;
    const result = await api(`/api/staff/stops/${button.dataset.deleteStop}`, { method: "DELETE" });
    document.querySelector("#stop-msg").textContent = result.data.ok ? "Stop removed." : result.data.error;
    loadStopTools();
  }));
}

document.querySelector("#stop-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = { name: document.querySelector("#stop-name").value, lat: Number(document.querySelector("#stop-lat").value), lng: Number(document.querySelector("#stop-lng").value), city: document.querySelector("#stop-city").value, barangay: document.querySelector("#stop-barangay").value, landmark: document.querySelector("#stop-landmark").value };
  const { data } = await api("/api/staff/stops", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  document.querySelector("#stop-msg").textContent = data.ok ? "Stop added." : data.error;
  if (data.ok) { event.target.reset(); loadStopTools(); }
});

async function loadFareTools() {
  const { data } = await api("/api/staff/fares");
  const box = document.querySelector("#fare-list");
  if (!data.ok) { box.textContent = data.error; return; }
  box.innerHTML = (data.fares || []).map((fare) => `<article class="ri-card"><strong>${esc(fare.mode)} · ${esc(fare.model)}</strong><p class="ri-meta">${fare.model === "fixed" ? `₱${esc(fare.fixed_fare)}` : `₱${esc(fare.base_fare)} base + ₱${esc(fare.per_km_rate)}/km`} · ${esc(fare.effective_from)} · ${esc(fare.source)}</p>${fare.effective_to ? `<span class="ri-badge">Closed ${esc(fare.effective_to)}</span>` : `<button class="trip-mini-btn" data-edit-fare="${esc(fare.id)}">Edit</button><button class="trip-mini-btn" data-close-fare="${esc(fare.id)}">Close rule</button>`}</article>`).join("") || "<p>No fare rules yet.</p>";
  box.querySelectorAll("[data-edit-fare]").forEach((button) => button.addEventListener("click", async () => {
    const fare = data.fares.find((item) => item.id === button.dataset.editFare);
    const key = fare.model === "fixed" ? "fixed_fare" : "base_fare";
    const amount = prompt(fare.model === "fixed" ? "Fixed fare amount:" : "Base fare amount:", fare[key]);
    if (amount === null || !Number.isFinite(Number(amount)) || Number(amount) < 0) return;
    const result = await api(`/api/staff/fares/${encodeURIComponent(fare.id)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ [key]: Number(amount) }) });
    document.querySelector("#fare-msg").textContent = result.data.ok ? "Fare saved." : result.data.error;
    loadFareTools();
  }));
  box.querySelectorAll("[data-close-fare]").forEach((button) => button.addEventListener("click", async () => {
    if (!confirm("Close this fare rule? Its history will stay saved.")) return;
    const result = await api(`/api/staff/fares/${encodeURIComponent(button.dataset.closeFare)}`, { method: "DELETE" });
    document.querySelector("#fare-msg").textContent = result.data.ok ? "Fare rule closed." : result.data.error;
    loadFareTools();
  }));
}

document.querySelector("#fare-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const model = document.querySelector("#fare-model").value;
  const body = { mode: document.querySelector("#fare-mode").value, model, fixed_fare: model === "fixed" ? Number(document.querySelector("#fare-fixed").value) : null, base_fare: model === "distance" ? Number(document.querySelector("#fare-base").value) : null, base_distance_km: model === "distance" ? Number(document.querySelector("#fare-distance").value) : null, per_km_rate: model === "distance" ? Number(document.querySelector("#fare-rate").value) : null, effective_from: document.querySelector("#fare-from").value, source: document.querySelector("#fare-source").value, verified_at: new Date().toISOString() };
  const { data } = await api("/api/staff/fares", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  document.querySelector("#fare-msg").textContent = data.ok ? "Fare rule added." : data.error;
  if (data.ok) { event.target.reset(); loadFareTools(); }
});

async function loadUpdateTools() {
  const { data } = await api("/api/staff/updates");
  const box = document.querySelector("#update-list");
  if (!data.ok) { box.textContent = data.error; return; }
  const rows = [...(data.advisories || []).map((item) => ({ ...item, kind: "advisory" })), ...(data.reroutes || []).map((item) => ({ ...item, kind: "reroute" }))];
  box.innerHTML = rows.map((item) => `<article class="ri-card"><strong>${esc(item.title)}</strong><p class="ri-meta">${esc(item.kind)} · ${esc(item.status)}</p><p>${esc(item.description || "")}</p><button class="trip-mini-btn" data-edit-update="${item.kind}:${item.id}">Edit</button>${item.status !== "archived" ? `<button class="trip-mini-btn" data-archive-update="${item.kind}:${item.id}">Archive</button>` : ""}</article>`).join("") || "<p>No updates yet.</p>";
  box.querySelectorAll("[data-edit-update]").forEach((button) => button.addEventListener("click", async () => {
    const [kind, id] = button.dataset.editUpdate.split(":");
    const current = rows.find((item) => item.kind === kind && item.id === Number(id));
    const title = prompt("Update title:", current.title);
    if (title === null || !title.trim()) return;
    const description = prompt("Update note:", current.description || "") ?? current.description;
    const result = await api(`/api/staff/updates/${kind}/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title, description }) });
    document.querySelector("#adv-msg").textContent = result.data.ok ? "Update saved." : result.data.error;
    loadUpdateTools();
  }));
  box.querySelectorAll("[data-archive-update]").forEach((button) => button.addEventListener("click", async () => {
    if (!confirm("Archive this update?")) return;
    const [kind, id] = button.dataset.archiveUpdate.split(":");
    const result = await api(`/api/staff/updates/${kind}/${id}`, { method: "DELETE" });
    document.querySelector("#adv-msg").textContent = result.data.ok ? "Update archived." : result.data.error;
    loadUpdateTools();
  }));
}

// Default start times
const isoNow = new Date().toISOString().slice(0, 19) + "Z";
["#adv-start", "#rr-start"].forEach((sel) => {
  const el = document.querySelector(sel);
  if (el && !el.value) el.value = isoNow;
});
const fareDate = document.querySelector("#fare-from");
if (fareDate && !fareDate.value) fareDate.value = new Date().toISOString().slice(0, 10);

loadQueue().then(() => {
  if (!staffGrid.hidden) return Promise.all([loadReports(), loadRouteTools(), loadStopTools(), loadFareTools(), loadUpdateTools()]);
}).catch(() => {
  statusEl.textContent = "Could not load the staff desk. Refresh to try again.";
});
