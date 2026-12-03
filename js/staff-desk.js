(() => {
/**
 * staff-desk.js — operator/admin maintenance UI
 */
const statusEl = document.querySelector("#staff-status");
const staffGrid = document.querySelector(".staff-grid");
const reportLinks = new Map();
let reportPage = 1;
const publishDialog = document.querySelector("#admin-publish-preview");

function publishPreview(title, description, details, allowDraft = false) {
  const content = publishDialog.querySelector("#admin-publish-content");
  const paragraph = (value) => Object.assign(document.createElement("p"), { textContent: value });
  const card = document.createElement("article");
  card.className = "ri-card";
  card.append(Object.assign(document.createElement("h3"), { textContent: title }));
  if (description) card.append(paragraph(description));
  for (const value of details.filter(Boolean)) card.append(paragraph(value));
  content.replaceChildren(card);
  publishDialog.querySelector("#admin-preview-save-draft").hidden = !allowDraft;
  publishDialog.returnValue = "cancel";
  return new Promise((resolve) => {
    publishDialog.addEventListener("close", () => resolve(publishDialog.returnValue), { once: true });
    publishDialog.showModal();
  });
}

function previewNotice(item) {
  return publishPreview(item.title || item.label || item.name, item.description, [
    item.severity ? `Severity: ${item.severity}` : "",
    item.lgu ? `Area: ${item.lgu}` : "",
    item.affected_route_codes || item.route_code ? `Routes: ${item.affected_route_codes || item.route_code}` : "",
    item.terminal_start && item.terminal_end ? `${item.terminal_start} → ${item.terminal_end}` : "",
    item.detour_stops ? `Detour: ${item.detour_stops}` : "",
    item.starts_at ? `Starts: ${reportTime(item.starts_at)}` : "",
    item.ends_at ? `Ends: ${reportTime(item.ends_at)}` : "",
    item.source_label || item.source_url ? `Source: ${[item.source_label, item.source_url].filter(Boolean).join(" · ")}` : "",
  ]);
}

function farePreviewLine(row) {
  return `${row.km} km · ₱${row.regular} regular · ₱${row.discounted} discounted`;
}

function previewFarePublication(body, rows, allowDraft = false) {
  return publishPreview(
    `${body.mode.replaceAll("_", " ")} · ${body.model} fare`,
    `Effective ${body.effective_from} · ${body.source}`,
    rows.map(farePreviewLine), allowDraft,
  );
}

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
    ...((document.querySelector("#route-form") && data.routes) || []).map((item) => ({ ...item, entity_type: "route", label: `${item.code} · ${item.name}` })),
    ...(data.advisories || []).map((item) => ({ ...item, entity_type: "advisory", label: item.title })),
    ...(data.reroutes || []).map((item) => ({ ...item, entity_type: "reroute", label: item.title })),
  ];
  const rows = queue
    .map((item) => `
    <div class="ri-card">
      <strong>${esc(item.entity_type)} · ${esc(item.label || `#${item.id}`)}</strong>
      <p class="ri-meta">${esc(item.status)} · ${esc(item.updated_at || "")}</p>
      <div class="admin-actions">
      <button type="button" class="report-button report-primary" data-approve="${item.entity_type}:${item.id}">Publish</button>
      <button type="button" class="report-button admin-danger" data-reject="${item.entity_type}:${item.id}">Reject</button>
      </div>
    </div>`
    ).join("") || "<p class='ri-empty'>Queue is empty.</p>";
  box.innerHTML = rows;
  box.querySelectorAll("[data-approve]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const key = btn.dataset.approve;
      const item = queue.find((entry) => `${entry.entity_type}:${entry.id}` === key);
      if (!item) return;
      const detour = item.detour_stops_json ? JSON.parse(item.detour_stops_json).join(" → ") : "";
      if (await previewNotice({ ...item, detour_stops: detour }) === "publish") {
        await review(key, true, "", item.updated_at);
      }
    });
  });
  box.querySelectorAll("[data-reject]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const note = prompt("Reject reason (required):");
      if (!note) return;
      review(btn.getAttribute("data-reject"), false, note);
    });
  });
}

async function review(key, approve, note = "", expectedUpdatedAt) {
  const [entity_type, entity_id] = key.split(":");
  const { data } = await api("/api/staff/review", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ entity_type, entity_id: Number(entity_id), approve, note, expected_updated_at: expectedUpdatedAt }),
  });
  alert(data.ok ? `Done: ${data.result}` : data.error);
  loadQueue();
  loadUpdateTools();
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
    source_url: document.querySelector("#rr-url").value,
    status: document.querySelector("#rr-status").value,
    originating_report_id: reportLinks.get("route"),
    starts_at: document.querySelector("#rr-start").value,
    ends_at: document.querySelector("#rr-end").value || null,
    until_further_notice: document.querySelector("#rr-ufn").checked,
  };
  if (body.status === "published" && await previewNotice(body) !== "publish") return;
  const { data } = await api("/api/staff/reroutes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  document.querySelector("#rr-msg").textContent = data.ok
    ? `Saved as ${data.reroute.status}${data.reroute.verified ? " (Verified)" : " (needs admin)"}`
    : data.error;
  if (data.ok) reportLinks.delete("route");
  loadQueue();
  loadUpdateTools();
});

document.querySelector("#adv-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = {
    advisory_type: document.querySelector("#adv-type").value,
    severity: document.querySelector("#adv-sev").value,
    title: document.querySelector("#adv-title-in").value,
    description: document.querySelector("#adv-desc").value,
    affected_route_codes: [...document.querySelector("#adv-routes").selectedOptions].map((option) => option.value).join(","),
    lgu: document.querySelector("#adv-area").value,
    starts_at: document.querySelector("#adv-start").value,
    ends_at: document.querySelector("#adv-end").value || null,
    source_label: document.querySelector("#adv-source")?.value || "operator",
    source_url: document.querySelector("#adv-url").value,
    status: document.querySelector("#adv-status").value,
    originating_report_id: reportLinks.get("advisory"),
  };
  if (body.status === "published" && await previewNotice(body) !== "publish") return;
  const { data } = await api("/api/staff/advisories", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  document.querySelector("#adv-msg").textContent = data.ok
    ? `Saved as ${data.advisory.status}`
    : data.error;
  if (data.ok) reportLinks.delete("advisory");
  loadQueue();
  loadUpdateTools();
});

const reportLabels = {
  pending: "Pending review", under_review: "Under review", needs_more_info: "Needs more info",
  approved: "Approved", rejected: "Rejected", resolved: "Resolved", published: "Published",
};
const reportTime = (date) => new Date(date).toLocaleString("en-PH", { timeZone: "Asia/Manila" });
const attentionItem = () => /^#(report|route|advisory)-(\d+)$/.exec(location.hash);
let reportRequest = 0;

async function loadReports() {
  const requestId = ++reportRequest;
  const item = attentionItem();
  const selectedId = item?.[1] === "report" ? item[2] : null;
  const params = new URLSearchParams({
    page: reportPage, q: document.querySelector("#rep-q").value,
    status: document.querySelector("#rep-status").value,
    category: document.querySelector("#rep-category").value,
    since: document.querySelector("#rep-date").value,
    lgu: document.querySelector("#rep-lgu").value,
  });
  const box = document.querySelector("#report-queue");
  document.querySelector("#rep-all").hidden = !selectedId;
  box.textContent = "Loading reports?";
  const { data } = await api(selectedId ? "/api/admin/reports/" + selectedId : "/api/admin/reports?" + params);
  if (requestId !== reportRequest) return;
  if (!data.ok) {
    box.textContent = data.error;
    return;
  }
  const reports = selectedId ? [data.report] : data.reports;
  box.innerHTML = reports.map((r) => `
    <details class="ri-card admin-attention-target" id="report-${r.id}" tabindex="-1"${selectedId ? " open" : ""}>
      <summary><strong>${esc(r.ref_code)}</strong> ? ${esc(reportLabels[r.status] || r.status)}
        ? ${esc(r.category_label)} ? ${esc(r.route_code || r.stop_name || "Area unavailable")}
        ? ${esc(reportTime(r.created_at))}</summary>
      <p>Submitted by ${esc(r.reporter?.name || "Commuter")}</p>
      <p>${esc(r.description)}</p>
      ${r.review_notes ? `<p>Review note ? ${esc(r.review_notes)}</p>` : ""}
      ${r.duplicate_of ? `<p>Duplicate of report #${esc(r.duplicate_of)}</p>` : ""}
      <ol>${r.timeline.map((item) => `<li>${esc(reportLabels[item.to] || item.to)} ? ${esc(reportTime(item.at))} ? ${esc(item.note || "")}</li>`).join("")}</ol>
      ${r.followup_contact ? `<p>Follow-up contact ? ${esc(r.followup_contact)}</p>` : ""}
      <div class="admin-actions">
      ${["pending", "needs_more_info"].includes(r.status) ? `<button type="button" class="report-button report-primary" data-st="under_review:${r.id}">Start review</button>` : ""}
      ${["under_review", "needs_more_info"].includes(r.status) ? `<button type="button" class="report-button report-primary" data-st="approved:${r.id}">Approve</button>` : ""}
      ${["pending", "under_review", "needs_more_info"].includes(r.status) ? `<button type="button" class="report-button admin-danger" data-st="rejected:${r.id}">Reject</button><button type="button" class="report-button" data-st="duplicate:${r.id}">Mark duplicate</button>` : ""}
      ${["pending", "under_review"].includes(r.status) ? `<button type="button" class="report-button" data-st="needs_more_info:${r.id}">Request more info</button>` : ""}
      ${["under_review", "approved"].includes(r.status) ? `<button type="button" class="report-button" data-st="resolved:${r.id}">Mark resolved</button>` : ""}
      </div>
      <div class="admin-actions">
      <button type="button" class="report-button" data-convert="advisory:${r.id}">Convert to advisory</button>
      <button type="button" class="report-button" data-convert="route:${r.id}">Convert to route change</button>
      ${document.querySelector("#fare-form") ? `<button type="button" class="report-button" data-convert="fare:${r.id}">Convert to fare update</button>` : ""}
      </div>
    </details>`
  ).join("") || "<p class='ri-empty'>No reports match your filters.</p>";

  document.querySelector("#rep-previous").disabled = Boolean(selectedId) || reportPage === 1;
  document.querySelector("#rep-next").disabled = Boolean(selectedId) || reportPage * 20 >= data.total;
  document.querySelector("#report-analytics").textContent = selectedId ? "" : `${data.total} report(s) · Page ${reportPage}`;
  box.querySelectorAll("[data-st]").forEach((button) => button.addEventListener("click", async () => {
    const [action, id] = button.dataset.st.split(":");
    const duplicateRef = action === "duplicate" ? prompt("Enter the original report?s tracking ID:") : "";
    if (action === "duplicate" && !duplicateRef?.trim()) return;
    const next = action === "duplicate" ? "rejected" : action;
    const note = next === "under_review" ? "" : prompt("Add a short review note:");
    if (next !== "under_review" && (!note || note.trim().length < 3)) return;
    button.disabled = true;
    try {
      const { data } = await api(`/api/admin/reports/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: next, review_notes: note, duplicate_ref: duplicateRef }),
      });
      document.querySelector("#report-message").textContent = data.ok ? "Report review saved." : data.error;
      if (data.ok) await loadReports();
    } finally {
      button.disabled = false;
    }
  }));

  box.querySelectorAll("[data-convert]").forEach((button) => button.addEventListener("click", async () => {
    const [target, id] = button.dataset.convert.split(":");
    const { data } = await api(`/api/admin/reports/${id}/convert`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target }),
    });
    if (!data.ok) {
      document.querySelector("#report-message").textContent = data.error;
      return;
    }
    const draft = data.draft;
    reportLinks.set(target, draft.originating_report_id);
    const fields = {
      advisory: { "adv-title-in": draft.title, "adv-desc": draft.description, "adv-routes": draft.route_code },
      route: { "rr-code": draft.route_code, "rr-title-in": draft.title, "rr-desc": draft.description },
      fare: { "fare-mode": draft.route_mode, "fare-source": "" },
    }[target];
    const message = { advisory: "adv-msg", route: "rr-msg", fare: "fare-msg" }[target];
    for (const [field, value] of Object.entries(fields)) document.getElementById(field).value = value || "";
    const notice = document.getElementById(message);
    notice.textContent = "Draft linked to this report. Review the details before saving.";
    notice.closest("section").scrollIntoView({ block: "start" });
    document.getElementById(Object.keys(fields)[0]).focus({ preventScroll: true });
  }));
}

function refreshReports() {
  loadReports().catch(() => {
    document.querySelector("#report-message").textContent = "Could not load reports. Select Refresh to try again.";
  });
}

document.querySelector("#rep-reload").addEventListener("click", () => { reportPage = 1; refreshReports(); });
document.querySelector("#rep-previous").addEventListener("click", () => { reportPage--; refreshReports(); });
document.querySelector("#rep-next").addEventListener("click", () => { reportPage++; refreshReports(); });

async function loadRouteTools() {
  const box = document.querySelector("#route-list");
  if (!box) return;
  const { data } = await api("/api/admin/routes");
  if (!box) return;
  if (!data.ok) { box.textContent = data.error; return; }
  box.innerHTML = (data.routes || []).filter((route) => !document.querySelector("#route-lgu").value || route.lgus.includes(document.querySelector("#route-lgu").value)).map((route) => `
    <article class="ri-card admin-record admin-attention-target" id="route-${route.id}" tabindex="-1">
      <div class="admin-record-heading"><strong><span class="ri-code">${esc(route.code)}</span> ${esc(route.name)}</strong><p class="ri-meta">${esc(route.mode)} · ${esc(route.status)}</p></div>
      <p>${esc(route.description || route.fare_reference || "No route notes yet.")}</p>
      <p class="ri-meta">Stop IDs: ${esc(route.stop_ids || "none")}</p>
      <div class="admin-actions">
        <button class="report-button" data-edit-route="${route.id}">Edit details</button>
        <button class="report-button" data-route-stops="${route.id}" data-current-stops="${esc(route.stop_ids || "")}">Set stop order</button>
        <button class="report-button" data-route-history="${route.id}">History</button>
        <button class="report-button admin-danger" data-archive-route="${route.id}">Archive</button>
      </div>
      <div id="revisions-${route.id}"></div>
    </article>`).join("") || "<p>No routes yet.</p>";
  box.querySelectorAll("[data-edit-route]").forEach((button) => button.addEventListener("click", async () => {
    const current = data.routes.find((item) => item.id === Number(button.dataset.editRoute));
    const name = prompt("Route name:", current.name);
    if (name === null || !name.trim()) return;
    const description = prompt("Route notes:", current.description || "") ?? current.description;
    const source_url = prompt("Source URL:", current.source_url || "");
    if (source_url === null) return;
    const effective_date = prompt("Effective date (YYYY-MM-DD, or leave blank):", current.effective_date || "");
    if (effective_date === null) return;
    const direction = prompt("Direction (bidirectional, one_way, or loop):", current.direction);
    if (direction === null) return;
    const result = await api(`/api/admin/routes/${current.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, description, source_url, effective_date, direction, if_updated_at: current.updated_at }) });
    document.querySelector("#route-msg").textContent = result.data.ok ? "Route saved." : result.data.error;
    loadRouteTools();
  }));
  box.querySelectorAll("[data-route-history]").forEach((button) => button.addEventListener("click", async () => {
    const id = Number(button.dataset.routeHistory);
    const route = data.routes.find((item) => item.id === id);
    const path = `/api/admin/routes/${id}/revisions`;
    const { data: result } = await api(path);
    const revisions = document.getElementById(`revisions-${id}`);
    revisions.innerHTML = (result.revisions || []).map((item) => `
      <details><summary>${esc(reportTime(item.created_at))} · ${esc(item.action)}</summary>
      <p>${esc(item.before_summary || "First version")}</p><p>${esc(item.after_summary || "")}</p>
      ${item.before_summary ? `<button type="button" class="report-button" data-restore="${item.id}">Restore earlier details</button>` : ""}
      </details>`).join("") || "<p>No earlier edits.</p>";
    revisions.querySelectorAll("[data-restore]").forEach((restore) => restore.addEventListener("click", async () => {
      if (!confirm("Restore the route details from before this edit?")) return;
      const { data } = await api(path, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision_id: Number(restore.dataset.restore), if_updated_at: route.updated_at }),
      });
      document.querySelector("#route-msg").textContent = data.ok ? "Route details restored." : data.error;
      if (data.ok) loadRouteTools();
    }));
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
  const box = document.querySelector("#stop-list");
  if (!box) return;
  const { data } = await api("/api/staff/stops");
  if (!data.ok) { box.textContent = data.error; return; }
  box.innerHTML = (data.stops || []).filter((stop) => !document.querySelector("#stop-lgu").value || stop.lgu === document.querySelector("#stop-lgu").value).map((stop) => `<article class="ri-card"><strong>#${stop.id} · ${esc(stop.name)}</strong><p class="ri-meta">${stop.lat}, ${stop.lng} · ${esc(stop.city || "Cebu")}</p><div class="admin-actions"><button type="button" class="report-button" data-edit-stop="${stop.id}">Edit</button><button type="button" class="report-button admin-danger" data-delete-stop="${stop.id}">Remove</button></div></article>`).join("") || "<p>No stops yet.</p>";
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
  const box = document.querySelector("#fare-list");
  if (!box) return;
  const { data } = await api("/api/admin/fares");
  if (!data.ok) { box.textContent = data.error; return; }
  box.innerHTML = (data.fares || []).map((fare) => `<article class="ri-card"><strong>${esc(fare.mode)} · ${esc(fare.model)}</strong><p class="ri-meta">${fare.model === "fixed" ? `₱${esc(fare.fixed_fare)}` : `₱${esc(fare.base_fare)} base + ₱${esc(fare.per_km_rate)}/km`} · ${esc(fare.effective_from)} · ${esc(fare.source)}</p><div class="admin-actions">${fare.effective_to ? `<span class="ri-badge">Closed ${esc(fare.effective_to)}</span>` : `${fare.rule_status === "draft" ? `<button type="button" class="report-button" data-edit-fare="${esc(fare.id)}">Review draft</button>` : ""}<button type="button" class="report-button admin-danger" data-close-fare="${esc(fare.id)}">Close rule</button>`}</div></article>`).join("") || "<p>No fare rules yet.</p>";
  box.querySelectorAll("[data-edit-fare]").forEach((button) => button.addEventListener("click", async () => {
    const fare = data.fares.find((item) => item.id === button.dataset.editFare);
    const key = fare.model === "fixed" ? "fixed_fare" : "base_fare";
    const amount = prompt(fare.model === "fixed" ? "Fixed fare amount:" : "Base fare amount:", fare[key]);
    if (amount === null || !Number.isFinite(Number(amount)) || Number(amount) < 0) return;
    const source = prompt("Source, checked against the official fare matrix:", fare.source.startsWith("Unconfirmed") ? "" : fare.source);
    if (!source?.trim()) return;
    const draft = { ...fare, [key]: Number(amount), source, verified_at: new Date().toISOString() };
    const rows = await previewFare(draft);
    if (!rows) return;
    const decision = await previewFarePublication(draft, rows, true);
    if (!["publish", "draft"].includes(decision)) return;
    const publish = decision === "publish";
    const result = await api(`/api/admin/fares/${encodeURIComponent(fare.id)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ [key]: Number(amount), source, verified_at: new Date().toISOString(), rule_status: publish ? "active" : "draft" }) });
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

function fareInputs() {
  const model = document.querySelector("#fare-model").value;
  const value = (name) => document.getElementById(`fare-${name}`).value;
  const amount = (name) => value(name) === "" ? null : Number(value(name));
  return {
    mode: value("mode"), model, fixed_fare: amount("fixed"), base_fare: amount("base"),
    base_distance_km: amount("distance"), per_km_rate: amount("rate"), ac_surcharge: amount("ac") ?? 0,
    effective_from: value("from"), source: value("source"), editor_note: value("note"),
    verified_at: new Date().toISOString(), rule_status: value("status"),
    originating_report_id: reportLinks.get("fare"),
  };
}

const fareModel = document.querySelector("#fare-model");
function showFareFields() {
  for (const field of document.querySelectorAll("[data-fare-fields]")) {
    const shown = field.dataset.fareFields === fareModel.value;
    field.hidden = !shown;
    const input = field.querySelector("input");
    input.disabled = !shown;
    input.required = shown;
  }
  document.querySelector("#admin-fare-preview").replaceChildren();
}
if (fareModel) {
  fareModel.addEventListener("change", showFareFields);
  showFareFields();
}

async function previewFare(body) {
  const { data } = await api("/api/admin/fares/preview", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const preview = document.querySelector("#admin-fare-preview");
  preview.replaceChildren(...(data.rows || []).map((row) => {
    const item = document.createElement("li");
    item.textContent = farePreviewLine(row);
    return item;
  }));
  document.querySelector("#fare-msg").textContent = data.ok ? "" : data.error;
  return data.ok ? data.rows : null;
}

document.querySelector("#fare-preview-button")?.addEventListener("click", async () => {
  try {
    await previewFare(fareInputs());
  } catch {
    document.querySelector("#fare-msg").textContent = "Could not load the preview. Try again.";
  }
});
document.querySelector("#fare-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  try {
    const body = fareInputs();
    const rows = await previewFare(body);
    if (!rows) return;
    if (body.rule_status === "active" && await previewFarePublication(body, rows) !== "publish") return;
    const { data } = await api("/api/admin/fares", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    document.querySelector("#fare-msg").textContent = data.ok ? "Fare rule saved." : data.error;
    if (data.ok) {
      reportLinks.delete("fare");
      await loadFareTools();
    }
  } catch {
    document.querySelector("#fare-msg").textContent = "Could not save the fare. Try again.";
  } finally {
    button.disabled = false;
  }
});

async function loadUpdateTools() {
  const item = attentionItem();
  const query = item?.[1] === "advisory" ? "?advisory=" + item[2] : "";
  const { data } = await api("/api/staff/updates" + query);
  const box = document.querySelector("#update-list");
  if (!data.ok) { box.textContent = data.error; return; }
  const rows = [...(data.advisories || []).map((item) => ({ ...item, kind: "advisory" })), ...(data.reroutes || []).map((item) => ({ ...item, kind: "reroute" }))];
  box.innerHTML = rows.map((item) => `<article class="ri-card admin-attention-target" id="${item.kind}-${item.id}" tabindex="-1"><strong>${esc(item.title)}</strong><p class="ri-meta">${esc(item.kind)} · ${esc(item.status)}</p><p>${esc(item.description || "")}</p><div class="admin-actions"><button type="button" class="report-button" data-edit-update="${item.kind}:${item.id}">Edit</button>${item.status !== "archived" ? `<button type="button" class="report-button admin-danger" data-archive-update="${item.kind}:${item.id}">Archive</button>` : ""}</div></article>`).join("") || "<p>No updates yet.</p>";
  box.querySelectorAll("[data-edit-update]").forEach((button) => button.addEventListener("click", async () => {
    const [kind, id] = button.dataset.editUpdate.split(":");
    const current = rows.find((item) => item.kind === kind && item.id === Number(id));
    const title = prompt("Update title:", current.title);
    if (title === null || !title.trim()) return;
    const description = prompt("Update note:", current.description || "") ?? current.description;
    const source_url = prompt("Source link:", current.source_url || "");
    if (source_url === null) return;
    const result = await api(`/api/admin/advisories/${kind}/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title, description, source_url, if_updated_at: current.updated_at }) });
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

document.querySelector("#route-lgu")?.addEventListener("change", loadRouteTools);
document.querySelector("#stop-lgu")?.addEventListener("change", loadStopTools);

async function loadAdvisoryRoutes() {
  const { data } = await api("/api/route-info");
  const select = document.querySelector("#adv-routes");
  if (data.ok) select.replaceChildren(...data.routes.map((route) => new Option(`${route.code} · ${route.name}`, route.code)));
}

async function openAttentionItem() {
  const hash = location.hash;
  const selected = attentionItem();
  if (!selected) {
    if (!document.querySelector("#rep-all").hidden) await loadReports();
    const area = new URLSearchParams(hash.slice(1)).get("coverage-routes");
    const filter = document.querySelector("#route-lgu");
    if (area && filter && [...filter.options].some((option) => option.value === area)) {
      filter.value = area;
      await loadRouteTools();
      if (hash === location.hash) {
        document.querySelector("#routes").scrollIntoView({ block: "start" });
        filter.focus({ preventScroll: true });
      }
    }
    return;
  }
  const [, kind, id] = selected;
  if (kind === "report") await loadReports();
  else if (kind === "advisory") await loadUpdateTools();
  else {
    const filter = document.querySelector("#route-lgu");
    if (!filter) return;
    filter.value = "";
    await loadRouteTools();
  }
  if (hash !== location.hash) return;
  const target = document.getElementById(`${kind}-${id}`);
  if (target) {
    target.scrollIntoView({ block: "start" });
    target.focus({ preventScroll: true });
  } else {
    const section = document.getElementById({ report: "reports", route: "routes", advisory: "admin-updates" }[kind]);
    section.querySelector('[role="status"]').textContent = "This item is unavailable. Refresh the overview to see current items.";
    section.scrollIntoView({ block: "start" });
  }
}

loadQueue().then(async () => {
  if (staffGrid.hidden) return;
  await Promise.all([loadReports(), loadRouteTools(), loadStopTools(), loadFareTools(), loadUpdateTools(), loadAdvisoryRoutes()]);
  const followAttention = () => openAttentionItem().catch(() => {
    statusEl.textContent = "Could not open this item. Try again.";
  });
  window.addEventListener("hashchange", followAttention);
  await followAttention();
}).catch(() => {
  statusEl.textContent = "Could not load the staff desk. Refresh to try again.";
});

})();
