(() => {
const statusBox = document.querySelector("#admin-status");
const adminGrid = document.querySelector("#admin-grid");
async function adminApi(url, options = {}) {
  const response = await fetch(url, { credentials: "same-origin", ...options });
  const data = await response.json();
  return { response, data };
}
function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
async function loadAccounts() {
  const { response, data } = await adminApi("/api/admin/users");
  if (!response.ok) { statusBox.textContent = data.error || "Could not load accounts."; return; }
  adminGrid.hidden = false;
  statusBox.textContent = "System admin access is ready.";
  const name = document.querySelector("#admin-user-search").value.trim().toLowerCase();
  const role = document.querySelector("#admin-user-role").value;
  const active = document.querySelector("#admin-user-active").value;
  const users = (data.users || []).filter((user) =>
    (!name || [user.fullname, user.email, user.username].some((value) => String(value || "").toLowerCase().includes(name))) &&
    (!role || user.role === role) && (!active || String(user.is_active) === active));
  document.querySelector("#admin-users").innerHTML = users.map((u) => `
    <article class="ri-card admin-record">
      <div class="admin-record-heading"><strong>${esc(u.fullname)}</strong><p class="ri-meta">${esc(u.email)} · ${esc(u.report_count)} report(s)</p></div>
      <div class="admin-fields">
      <label>Role<select data-role="${u.id}"><option value="passenger" ${u.role === "passenger" ? "selected" : ""}>Passenger</option><option value="route_admin" ${u.role === "route_admin" ? "selected" : ""}>Route admin</option><option value="system_admin" ${u.role === "system_admin" ? "selected" : ""}>System admin</option></select></label>
      <div class="admin-checks">
        <label><input type="checkbox" data-active="${u.id}" ${u.is_active ? "checked" : ""}> Account active</label>
        <label><input type="checkbox" data-route="${u.id}" ${u.can_manage_routes ? "checked" : ""} ${u.role !== "system_admin" ? "disabled" : ""}> Can manage routes</label>
      </div>
      </div>
      <div class="admin-actions">
        <button class="report-button report-primary" data-save-user="${u.id}">Save access</button>
        <button class="report-button" data-reset-user="${u.id}">Reset password</button>
      </div>
    </article>`).join("") || "<p>No matching accounts.</p>";
  document.querySelectorAll("[data-save-user]").forEach((button) => button.addEventListener("click", async () => {
    const id = button.dataset.saveUser;
    const body = { role: document.querySelector(`[data-role="${id}"]`).value, is_active: document.querySelector(`[data-active="${id}"]`).checked, can_manage_routes: document.querySelector(`[data-route="${id}"]`).checked };
    if (!body.is_active && !confirm("Deactivate this account?")) return;
    const { data: result } = await adminApi(`/api/admin/users/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    document.querySelector("#admin-user-message").textContent = result.ok ? "Account access saved." : result.error;
    if (result.ok) loadAccounts();
  }));
  document.querySelectorAll("[data-reset-user]").forEach((button) => button.addEventListener("click", async () => {
    if (!confirm("Reset the password and log this user out?")) return;
    const { data } = await adminApi(`/api/admin/users/${button.dataset.resetUser}/reset-password`, { method: "POST" });
    if (data.ok) prompt("Copy this password and give it to the account owner privately:", data.temporary_password);
    document.querySelector("#admin-user-message").textContent = data.ok ? "Password reset." : data.error;
  }));
  document.querySelectorAll("[data-role]").forEach((select) => select.addEventListener("change", () => {
    const grant = document.querySelector(`[data-route="${select.dataset.role}"]`);
    grant.disabled = select.value !== "system_admin";
    if (grant.disabled) grant.checked = false;
  }));
}
async function loadSettings() {
  const { data } = await adminApi("/api/admin/settings");
  document.querySelector("#settings-list").innerHTML = (data.settings || []).map((s) => `<p class="ri-meta"><strong>${esc(s.setting_key)}</strong>: ${esc(s.setting_value)}</p>`).join("");
}
async function loadAudit() {
  const params = new URLSearchParams({
    entity: document.querySelector("#audit-entity").value.trim(),
    action: document.querySelector("#audit-action").value.trim(),
    actor_id: document.querySelector("#audit-actor").value.trim(),
    from: document.querySelector("#audit-from").value,
    to: document.querySelector("#audit-to").value,
  });
  document.querySelector("#audit-export").href = `/api/admin/audit-logs?${params}&format=csv`;
  const { data } = await adminApi(`/api/admin/audit-logs?${params}`);
  document.querySelector("#audit-list").innerHTML = (data.logs || []).map((log) => `<article class="ri-card"><strong>${esc(log.action)}</strong> · ${esc(log.target_entity)} ${esc(log.target_id || "")}<p class="ri-meta">${esc(log.actor_role)} · ${esc(log.created_at)} · ${esc(log.ip_address || "no IP")}</p><p>${esc(log.before_summary || "")} → ${esc(log.after_summary || "")}</p></article>`).join("") || "<p>No changes found.</p>";
}
document.querySelector("#setting-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const { data } = await adminApi("/api/admin/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: document.querySelector("#setting-key").value, value: document.querySelector("#setting-value").value }) });
  document.querySelector("#setting-status").textContent = data.ok ? "Setting saved." : data.error;
  if (data.ok) loadSettings();
});
document.querySelector("#audit-reload").addEventListener("click", loadAudit);
for (const id of ["admin-user-search", "admin-user-role", "admin-user-active"]) {
  document.getElementById(id).addEventListener("change", loadAccounts);
}
loadAccounts().then(() => { loadSettings(); loadAudit(); });

})();
