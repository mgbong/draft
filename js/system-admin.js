(() => {
  const statusBox = document.querySelector("#admin-status");
  const adminGrid = document.querySelector("#admin-grid");
  const usersBox = document.querySelector("#admin-users");
  const userMessage = document.querySelector("#admin-user-message");
  const createDialog = document.querySelector("#admin-create-account");
  const createForm = document.querySelector("#admin-create-form");
  const createMessage = document.querySelector("#admin-create-message");
  const createRole = document.querySelector("#create-role");
  const createGrantWrap = document.querySelector("#create-route-grant-wrap");
  const createGrant = document.querySelector("#create-route-grant");

  const ROLE_LABELS = {
    system_admin: "System Administrator",
    route_admin: "Route Information Administrator",
    passenger: "Passenger / User",
  };

  const STATUS_LABELS = {
    pending: "Pending",
    approved: "Approved",
    suspended: "Suspended",
    declined: "Declined",
  };

  const ACTION_LABELS = {
    account_create: "Account created",
    account_status: "Account status changed",
    role_change: "Role changed",
    permissions_change: "Permissions changed",
    password_reset: "Password reset",
    config_change: "System setting changed",
    report_review: "Report reviewed",
    route_content_edit: "Route content edited",
  };

  const FIELD_LABELS = {
    role: "Role",
    account_status: "Account status",
    is_active: "Account active",
    can_manage_routes: "Can manage routes & stops",
    email: "Email",
    fullname: "Full name",
    username: "Username",
    value: "Value",
    status: "Status",
    title: "Title",
    description: "Description",
    advisory_type: "Advisory type",
    severity: "Severity",
    affected_route_codes: "Affected routes",
    lgu: "Area",
    starts_at: "Starts",
    ends_at: "Ends",
    source_label: "Source",
    source_url: "Source link",
    notes: "Notes",
    system_name: "System name",
    support_email: "Support email",
    support_phone: "Support phone",
    support_address: "Support address",
    public_notice: "Public notice",
    saved_routes_enabled: "Saved trips",
    password_min_length: "Minimum password length",
    password_require_letter: "Require a letter",
    password_require_number: "Require a number",
    login_max_attempts: "Wrong password limit",
    login_lockout_minutes: "Lockout minutes",
    session_timeout_minutes: "Session timeout",
    notify_live_route_updates: "Live route updates",
    notify_traffic_alerts: "Traffic alerts",
    notify_route_changes: "Route changes",
  };

  const dateTime = new Intl.DateTimeFormat("en-PH", {
    dateStyle: "medium",
    timeStyle: "short",
  });

  async function adminApi(url, options = {}) {
    const response = await fetch(url, { credentials: "same-origin", ...options });
    const data = await response.json();
    return { response, data };
  }

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }

  function initials(name) {
    const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return "??";
    return ((parts[0][0] || "") + (parts[1]?.[0] || parts[0][1] || "")).toUpperCase();
  }

  function formatWhen(value) {
    if (!value) return "Never";
    const stamp = new Date(value);
    if (Number.isNaN(stamp.getTime())) return String(value);
    return dateTime.format(stamp);
  }

  function parseSummary(raw) {
    if (raw == null || raw === "") return null;
    if (typeof raw === "object") return raw;
    try {
      return JSON.parse(raw);
    } catch {
      return { note: String(raw) };
    }
  }

  function prettyValue(key, value) {
    if (value == null || value === "") return "None";
    if (typeof value === "boolean" || value === 0 || value === 1) {
      if (key === "is_active" || key === "can_manage_routes") return value ? "Yes" : "No";
      return value ? "Yes" : "No";
    }
    if (key === "role") return ROLE_LABELS[value] || String(value).replaceAll("_", " ");
    if (key === "account_status" || key === "status") {
      return STATUS_LABELS[value] || String(value).replaceAll("_", " ");
    }
    if (typeof value === "object") return JSON.stringify(value);
    return String(value).replaceAll("_", " ");
  }

  function fieldLabel(key) {
    return FIELD_LABELS[key] || String(key).replaceAll("_", " ");
  }

  function actionLabel(action) {
    return ACTION_LABELS[action] || String(action || "Change").replaceAll("_", " ")
      .replace(/\b\w/g, (letter) => letter.toUpperCase());
  }

  function formatAuditChanges(beforeRaw, afterRaw) {
    const before = parseSummary(beforeRaw);
    const after = parseSummary(afterRaw);
    if (!before && !after) return '<p class="admin-audit-card__empty">No extra details.</p>';

    if (!before && after && typeof after === "object") {
      const rows = Object.entries(after)
        .filter(([, value]) => value !== null && value !== "")
        .map(([key, value]) => `
          <li>
            <span>${esc(fieldLabel(key))}</span>
            <strong>${esc(prettyValue(key, value))}</strong>
          </li>`).join("");
      return rows
        ? `<ul class="admin-audit-changes">${rows}</ul>`
        : '<p class="admin-audit-card__empty">Created with no extra details.</p>';
    }

    if (before && !after) {
      return '<p class="admin-audit-card__empty">Details were cleared.</p>';
    }

    if (typeof before !== "object" || typeof after !== "object") {
      return `<p class="admin-audit-card__note">${esc(String(beforeRaw || "—"))} → ${esc(String(afterRaw || "—"))}</p>`;
    }

    const keys = [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])];
    const rows = keys
      .filter((key) => JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key]))
      .map((key) => `
        <li>
          <span>${esc(fieldLabel(key))}</span>
          <strong>${esc(prettyValue(key, before?.[key]))} → ${esc(prettyValue(key, after?.[key]))}</strong>
        </li>`).join("");

    if (!rows) {
      return '<p class="admin-audit-card__empty">Saved with no field changes listed.</p>';
    }
    return `<ul class="admin-audit-changes">${rows}</ul>`;
  }

  function refreshDashboard() {
    if (typeof window.refreshAdminOverview === "function") window.refreshAdminOverview();
  }

  function permissionBadges(user) {
    const perms = user.permissions || {};
    const items = [
      ["Can manage routes & stops", perms.can_manage_routes_stops],
      ["Can review passenger reports", perms.can_review_reports],
      ["Can edit system settings", perms.can_edit_settings],
    ];
    return items.map(([label, on]) => `
      <span class="admin-perm ${on ? "admin-perm--on" : "admin-perm--off"}">${esc(label)}</span>
    `).join("");
  }

  function statusOptions(selected) {
    return Object.entries(STATUS_LABELS).map(([value, label]) =>
      `<option value="${value}" ${selected === value ? "selected" : ""}>${label}</option>`
    ).join("");
  }

  function syncCreateGrant() {
    const isSystemAdmin = createRole.value === "system_admin";
    createGrantWrap.hidden = !isSystemAdmin;
    if (!isSystemAdmin) createGrant.checked = false;
  }

  function confirmCritical(message) {
    return window.confirm(message);
  }

  async function loadAccounts() {
    const { response, data } = await adminApi("/api/admin/users");
    if (!response.ok) {
      statusBox.textContent = data.error || "Could not load accounts.";
      return;
    }
    adminGrid.hidden = false;
    statusBox.textContent = "";
    const name = document.querySelector("#admin-user-search").value.trim().toLowerCase();
    const role = document.querySelector("#admin-user-role").value;
    const status = document.querySelector("#admin-user-status").value;
    const users = (data.users || []).filter((user) =>
      (!name || [user.fullname, user.email, user.username].some((value) => String(value || "").toLowerCase().includes(name))) &&
      (!role || user.role === role) &&
      (!status || user.account_status === status || user.status === status));

    usersBox.innerHTML = users.map((u) => {
      const lockedSelf = Boolean(u.is_last_active_admin);
      const currentStatus = u.account_status || u.status;
      const statusClass = {
        approved: "admin-status--active",
        pending: "admin-status--pending",
        suspended: "admin-status--inactive",
        declined: "admin-status--declined",
      }[currentStatus] || "admin-status--inactive";
      return `
      <article class="admin-account" data-user-id="${u.id}">
        <div class="admin-account__top">
          <div class="admin-account__identity">
            <span class="admin-avatar" aria-hidden="true">${esc(initials(u.fullname))}</span>
            <div class="admin-account__who">
              <strong>${esc(u.fullname)}</strong>
              <div class="admin-account__meta">
                <span>${esc(u.email)}</span>
                ${u.username ? `<span class="admin-pill">@${esc(u.username)}</span>` : ""}
                <span class="admin-pill">${esc(ROLE_LABELS[u.role] || u.role)}</span>
              </div>
            </div>
          </div>
          <span class="admin-status ${statusClass}">${esc(STATUS_LABELS[currentStatus] || currentStatus)}</span>
        </div>

        <div class="admin-account__meta-grid">
          <p><span>Created</span><strong>${esc(formatWhen(u.created_at))}</strong></p>
          <p><span>Last login</span><strong>${esc(formatWhen(u.last_login_at))}</strong></p>
          <p><span>Reports</span><strong>${esc(u.report_count)}</strong></p>
        </div>

        <div class="admin-account__perms" aria-label="Permissions">
          ${permissionBadges(u)}
        </div>

        <div class="admin-account__controls">
          <label class="admin-field">
            <span>Role</span>
            <select data-role="${u.id}" ${lockedSelf ? "disabled" : ""}>
              <option value="system_admin" ${u.role === "system_admin" ? "selected" : ""}>System Administrator</option>
              <option value="route_admin" ${u.role === "route_admin" ? "selected" : ""}>Route Information Administrator</option>
              <option value="passenger" ${u.role === "passenger" ? "selected" : ""}>Passenger / User</option>
            </select>
          </label>
          <label class="admin-field">
            <span>Account status</span>
            <select data-status="${u.id}" ${lockedSelf ? "disabled" : ""}>
              ${statusOptions(currentStatus)}
            </select>
          </label>
          <div class="admin-toggles">
            <label class="admin-toggle">
              <input type="checkbox" data-route="${u.id}" ${u.can_manage_routes ? "checked" : ""} ${u.role !== "system_admin" ? "disabled" : ""}>
              <span class="admin-toggle__track" aria-hidden="true"></span>
              <span>Can manage routes &amp; stops</span>
            </label>
          </div>
          <div class="admin-actions">
            <button class="admin-btn" type="button" data-save-user="${u.id}">Save access</button>
            <button class="admin-btn admin-btn--ghost" type="button" data-reset-user="${u.id}">Reset password</button>
          </div>
        </div>
        ${lockedSelf ? '<p class="admin-account__note">This is the last approved System Administrator. Role and status stay locked.</p>' : ""}
      </article>`;
    }).join("") || '<p class="admin-empty">No matching accounts.</p>';

    usersBox.querySelectorAll("[data-save-user]").forEach((button) => button.addEventListener("click", async () => {
      const id = button.dataset.saveUser;
      const card = button.closest(".admin-account");
      const previousStatus = card?.querySelector(".admin-status")?.textContent?.trim().toLowerCase();
      const nextRole = usersBox.querySelector(`[data-role="${id}"]`).value;
      const nextStatus = usersBox.querySelector(`[data-status="${id}"]`).value;
      const body = {
        role: nextRole,
        account_status: nextStatus,
        can_manage_routes: usersBox.querySelector(`[data-route="${id}"]`).checked,
      };
      const previousKey = Object.keys(STATUS_LABELS).find((key) => STATUS_LABELS[key].toLowerCase() === previousStatus);
      if (nextStatus !== previousKey) {
        if (["suspended", "declined"].includes(nextStatus) &&
            !confirmCritical(`Set this account to ${STATUS_LABELS[nextStatus]}? The person will lose sign-in access.`)) {
          return;
        }
        if (nextStatus === "approved" &&
            !confirmCritical("Approve this account? The person will be able to sign in.")) {
          return;
        }
        if (nextStatus === "pending" &&
            !confirmCritical("Set this account back to Pending? Sign-in will stay blocked until Approved.")) {
          return;
        }
      }
      const { data: result } = await adminApi(`/api/admin/users/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      userMessage.textContent = result.ok ? "Account access saved." : result.error;
      if (result.ok) {
        await loadAccounts();
        refreshDashboard();
        loadAudit();
      }
    }));

    usersBox.querySelectorAll("[data-reset-user]").forEach((button) => button.addEventListener("click", async () => {
      if (!confirmCritical("Reset the password and log this user out?")) return;
      const { data: result } = await adminApi(`/api/admin/users/${button.dataset.resetUser}/reset-password`, { method: "POST" });
      if (result.ok) {
        prompt("Copy this temporary password and share it privately:", result.temporary_password);
        userMessage.textContent = "Password reset. Share the temporary password privately.";
        refreshDashboard();
        loadAudit();
      } else {
        userMessage.textContent = result.error || "Could not reset password.";
      }
    }));

    usersBox.querySelectorAll("[data-role]").forEach((select) => select.addEventListener("change", () => {
      const grant = usersBox.querySelector(`[data-route="${select.dataset.role}"]`);
      grant.disabled = select.value !== "system_admin";
      if (grant.disabled) grant.checked = false;
    }));
  }

  const SETTINGS_TABS = {
    account: {
      title: "Account Settings",
      help: "Your own profile, password, and personal preferences.",
      system: false,
    },
    security: {
      title: "Security",
      help: "System-wide password rules, login lockouts, and session lifetime.",
      keys: [
        "password_min_length",
        "password_require_letter",
        "password_require_number",
        "login_max_attempts",
        "login_lockout_minutes",
        "session_timeout_minutes",
      ],
      system: true,
    },
    notification: {
      title: "Notification",
      help: "Choose which system-wide alerts show on the Updates feed.",
      keys: ["notify_live_route_updates", "notify_traffic_alerts", "notify_route_changes"],
      system: true,
    },
  };

  const ACCOUNT_PREF_META = {
    security_alerts: {
      title: "Security alerts",
      help: "Keep personal reminders about password and login safety turned on.",
    },
    activity_digest: {
      title: "Activity digest",
      help: "Prefer a shorter summary style for your own recent account activity.",
    },
    confirm_sensitive: {
      title: "Confirm sensitive changes",
      help: "Ask again before saving password or other sensitive account changes.",
    },
  };

  const KNOWN_SETTINGS = {
    password_min_length: {
      title: "Minimum password length",
      help: "Shortest password allowed for new or changed passwords.",
      type: "number",
      min: 6,
      max: 64,
    },
    password_require_letter: {
      title: "Require a letter",
      help: "Passwords must include at least one letter.",
      type: "toggle",
      onLabel: "Required",
      offLabel: "Optional",
    },
    password_require_number: {
      title: "Require a number",
      help: "Passwords must include at least one number.",
      type: "toggle",
      onLabel: "Required",
      offLabel: "Optional",
    },
    login_max_attempts: {
      title: "Wrong password limit",
      help: "How many wrong tries before the account locks for a while.",
      type: "number",
      min: 3,
      max: 20,
    },
    login_lockout_minutes: {
      title: "Lockout minutes",
      help: "How long a locked account must wait before trying again.",
      type: "number",
      min: 1,
      max: 1440,
    },
    session_timeout_minutes: {
      title: "Session timeout (minutes)",
      help: "How long someone stays signed in without needing to log in again.",
      type: "number",
      min: 15,
      max: 10080,
    },
    notify_live_route_updates: {
      title: "Live route updates",
      help: "Show live service updates on the public Updates page.",
      type: "toggle",
      onLabel: "On",
      offLabel: "Off",
    },
    notify_traffic_alerts: {
      title: "Traffic alerts",
      help: "Show traffic alerts on the public Updates page.",
      type: "toggle",
      onLabel: "On",
      offLabel: "Off",
    },
    notify_route_changes: {
      title: "Route changes",
      help: "Show verified route changes and detours on the Updates page.",
      type: "toggle",
      onLabel: "On",
      offLabel: "Off",
    },
  };

  let activeSettingsTab = "account";

  function settingMeta(key) {
    if (KNOWN_SETTINGS[key]) return KNOWN_SETTINGS[key];
    return {
      title: String(key || "Setting").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase()),
      help: "Custom system setting.",
      type: "text",
      maxlength: 500,
    };
  }

  function isTruthySetting(value) {
    return ["1", "true", "yes", "on"].includes(String(value || "").trim().toLowerCase());
  }

  function renderSettingField(key, row) {
    const meta = settingMeta(key);
    const value = row?.setting_value ?? "";
    const on = isTruthySetting(value);
    if (meta.type === "toggle") {
      return `
        <article class="admin-setting-card" data-setting-key="${esc(key)}">
          <div class="admin-setting-card__top">
            <div>
              <strong>${esc(meta.title)}</strong>
              <p>${esc(meta.help)}</p>
            </div>
            <span class="admin-status ${on ? "admin-status--active" : "admin-status--inactive"}">${on ? esc(meta.onLabel || "On") : esc(meta.offLabel || "Off")}</span>
          </div>
          <div class="admin-setting-card__actions">
            <label class="admin-toggle">
              <input type="checkbox" data-setting-toggle="${esc(key)}" ${on ? "checked" : ""}>
              <span class="admin-toggle__track" aria-hidden="true"></span>
              <span>${on ? "On" : "Off"}</span>
            </label>
          </div>
        </article>`;
    }
    if (meta.type === "textarea") {
      return `
        <article class="admin-setting-card" data-setting-key="${esc(key)}">
          <div class="admin-setting-card__top">
            <div>
              <strong>${esc(meta.title)}</strong>
              <p>${esc(meta.help)}</p>
            </div>
          </div>
          <label class="admin-field">
            <span>${esc(meta.title)}</span>
            <textarea data-setting-input="${esc(key)}" rows="3" maxlength="${meta.maxlength || 500}">${esc(value)}</textarea>
          </label>
        </article>`;
    }
    const inputType = meta.type === "number" ? "number" : meta.type === "email" ? "email" : "text";
    const minAttr = meta.min != null ? ` min="${meta.min}"` : "";
    const maxAttr = meta.max != null ? ` max="${meta.max}"` : "";
    const maxLengthAttr = meta.maxlength ? ` maxlength="${meta.maxlength}"` : "";
    return `
      <article class="admin-setting-card" data-setting-key="${esc(key)}">
        <div class="admin-setting-card__top">
          <div>
            <strong>${esc(meta.title)}</strong>
            <p>${esc(meta.help)}</p>
          </div>
        </div>
        <label class="admin-field">
          <span>${esc(meta.title)}</span>
          <input type="${inputType}" data-setting-input="${esc(key)}" value="${esc(value)}"${minAttr}${maxAttr}${maxLengthAttr}>
        </label>
      </article>`;
  }

  function collectSettingsFromPanel(panel) {
    const settings = {};
    panel.querySelectorAll("[data-setting-key]").forEach((card) => {
      const key = card.dataset.settingKey;
      const toggle = card.querySelector(`[data-setting-toggle="${key}"]`);
      const input = card.querySelector(`[data-setting-input="${key}"]`);
      settings[key] = toggle ? (toggle.checked ? "true" : "false") : (input?.value || "");
    });
    return settings;
  }

  function bindSettingToggles(root) {
    root.querySelectorAll("[data-setting-toggle]").forEach((input) => {
      input.addEventListener("change", () => {
        const key = input.dataset.settingToggle;
        const meta = settingMeta(key);
        const label = input.closest("label")?.querySelector("span:last-child");
        if (label) label.textContent = input.checked ? "On" : "Off";
        const badge = input.closest(".admin-setting-card")?.querySelector(".admin-status");
        if (badge) {
          badge.textContent = input.checked ? (meta.onLabel || "On") : (meta.offLabel || "Off");
          badge.className = `admin-status ${input.checked ? "admin-status--active" : "admin-status--inactive"}`;
        }
      });
    });
  }

  function setActiveSettingsTab(tab) {
    activeSettingsTab = SETTINGS_TABS[tab] ? tab : "account";
    document.querySelectorAll("[data-settings-tab]").forEach((button) => {
      const selected = button.dataset.settingsTab === activeSettingsTab;
      button.classList.toggle("is-active", selected);
      button.setAttribute("aria-selected", selected ? "true" : "false");
    });
    document.querySelectorAll("[data-settings-panel]").forEach((panel) => {
      const show = panel.dataset.settingsPanel === activeSettingsTab;
      panel.hidden = !show;
      panel.classList.toggle("is-active", show);
    });
  }

  function updateHeaderUser(fullname, nextInitials) {
    const nameEl = document.querySelector(".admin-shell__user .user-name");
    const avatarEl = document.querySelector(".admin-shell__user .admin-avatar");
    if (nameEl && fullname) nameEl.textContent = fullname;
    if (avatarEl && nextInitials) avatarEl.textContent = nextInitials;
  }

  function renderAccountPanel(profile) {
    const prefDefaults = { security_alerts: true, activity_digest: false, confirm_sensitive: true };
    const prefs = { ...prefDefaults, ...(profile.preferences || {}) };
    const prefCards = Object.entries(ACCOUNT_PREF_META).map(([key, meta]) => {
      const on = Boolean(prefs[key]);
      return `
        <article class="admin-setting-card" data-pref-key="${esc(key)}">
          <div class="admin-setting-card__top">
            <div>
              <strong>${esc(meta.title)}</strong>
              <p>${esc(meta.help)}</p>
            </div>
            <span class="admin-status ${on ? "admin-status--active" : "admin-status--inactive"}">${on ? "On" : "Off"}</span>
          </div>
          <div class="admin-setting-card__actions">
            <label class="admin-toggle">
              <input type="checkbox" data-account-pref="${esc(key)}" ${on ? "checked" : ""}>
              <span class="admin-toggle__track" aria-hidden="true"></span>
              <span>${on ? "On" : "Off"}</span>
            </label>
          </div>
        </article>`;
    }).join("");

    return `
      <div class="admin-settings-panel${activeSettingsTab === "account" ? " is-active" : ""}" data-settings-panel="account" ${activeSettingsTab === "account" ? "" : "hidden"}>
        <div class="admin-settings-panel__intro">
          <h3>Account Settings</h3>
          <p>Update your own profile, password, and personal preferences. These changes apply only to your account.</p>
        </div>
        <div class="admin-settings-panel__fields">
          <article class="admin-setting-card">
            <div class="admin-setting-card__top">
              <div>
                <strong>Personal information</strong>
                <p>Name, username, and contact for your admin account.</p>
              </div>
            </div>
            <div class="admin-fields">
              <label class="admin-field">
                <span>Full name</span>
                <input id="account-fullname" value="${esc(profile.fullname || "")}" maxlength="120" autocomplete="name" required>
              </label>
              <label class="admin-field">
                <span>Username</span>
                <input id="account-username" value="${esc(profile.username || "")}" maxlength="80" autocomplete="username">
              </label>
              <label class="admin-field">
                <span>Email</span>
                <input id="account-email" value="${esc(profile.email || "")}" type="email" readonly>
              </label>
              <label class="admin-field">
                <span>Contact number</span>
                <input id="account-contact" value="${esc(profile.contact || "")}" maxlength="40" autocomplete="tel">
              </label>
            </div>
          </article>
          <article class="admin-setting-card">
            <div class="admin-setting-card__top">
              <div>
                <strong>Password</strong>
                <p>Leave blank to keep your current password. New passwords follow Security rules.</p>
              </div>
            </div>
            <div class="admin-fields">
              <label class="admin-field">
                <span>Current password</span>
                <input id="account-current-password" type="password" autocomplete="current-password">
              </label>
              <label class="admin-field">
                <span>New password</span>
                <input id="account-new-password" type="password" autocomplete="new-password">
              </label>
              <label class="admin-field">
                <span>Confirm new password</span>
                <input id="account-confirm-password" type="password" autocomplete="new-password">
              </label>
            </div>
          </article>
          <article class="admin-setting-card">
            <div class="admin-setting-card__top">
              <div>
                <strong>Personal preferences</strong>
                <p>Choices that only affect how you use the admin desk.</p>
              </div>
            </div>
            <div class="admin-settings-panel__fields">${prefCards}</div>
          </article>
        </div>
        <div class="admin-settings-panel__actions">
          <button class="admin-btn" type="button" data-save-account-settings>Save Account Settings</button>
        </div>
      </div>`;
  }

  function bindAccountPrefToggles(root) {
    root.querySelectorAll("[data-account-pref]").forEach((input) => {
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
  }

  async function saveAccountSettings(button) {
    const fullname = document.querySelector("#account-fullname")?.value.trim() || "";
    const username = document.querySelector("#account-username")?.value.trim() || "";
    const contact = document.querySelector("#account-contact")?.value.trim() || "";
    const currentPassword = document.querySelector("#account-current-password")?.value || "";
    const newPassword = document.querySelector("#account-new-password")?.value || "";
    const confirmPassword = document.querySelector("#account-confirm-password")?.value || "";
    const preferences = {};
    document.querySelectorAll("[data-account-pref]").forEach((input) => {
      preferences[input.dataset.accountPref] = input.checked;
    });

    if (!fullname) {
      document.querySelector("#setting-status").textContent = "Full name is required.";
      return;
    }
    if (newPassword && newPassword !== confirmPassword) {
      document.querySelector("#setting-status").textContent = "New password and confirm password must match.";
      return;
    }
    if (newPassword && preferences.confirm_sensitive !== false) {
      if (!confirmCritical("Save your new password?")) return;
    } else if (!confirmCritical("Save Account Settings?")) {
      return;
    }

    button.disabled = true;
    const { data: result } = await adminApi("/api/profile/update", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullname,
        username,
        contact,
        current_password: currentPassword,
        new_password: newPassword,
        confirm_password: confirmPassword,
        preferences,
      }),
    });
    button.disabled = false;
    document.querySelector("#setting-status").textContent = result.ok
      ? (result.message || "Account settings saved.")
      : (result.error || "Could not save account settings.");
    if (result.ok) {
      updateHeaderUser(result.fullname, result.initials);
      loadSettings();
    }
  }

  async function loadSettings() {
    const panels = document.querySelector("#settings-panels");
    if (!panels) return;

    const [{ data: profileData }, { data }] = await Promise.all([
      adminApi("/api/me"),
      adminApi("/api/admin/settings"),
    ]);
    const byKey = Object.fromEntries((data.settings || []).map((row) => [row.setting_key, row]));
    const groups = data.groups || {};
    const profile = profileData.ok ? profileData : {};

    const systemPanels = Object.entries(SETTINGS_TABS)
      .filter(([, meta]) => meta.system)
      .map(([tab, meta]) => {
        const keys = groups[tab] || meta.keys || [];
        return `
          <div class="admin-settings-panel${tab === activeSettingsTab ? " is-active" : ""}" data-settings-panel="${esc(tab)}" ${tab === activeSettingsTab ? "" : "hidden"}>
            <div class="admin-settings-panel__intro">
              <h3>${esc(meta.title)}</h3>
              <p>${esc(meta.help)}</p>
            </div>
            <div class="admin-settings-panel__fields">
              ${keys.map((key) => renderSettingField(key, byKey[key])).join("")}
            </div>
            <div class="admin-settings-panel__actions">
              <button class="admin-btn" type="button" data-save-settings-group="${esc(tab)}">Save ${esc(meta.title)}</button>
            </div>
          </div>`;
      }).join("");

    panels.innerHTML = `${renderAccountPanel(profile)}${systemPanels}`;
    bindSettingToggles(panels);
    bindAccountPrefToggles(panels);
    setActiveSettingsTab(activeSettingsTab);

    const saveAccountBtn = panels.querySelector("[data-save-account-settings]");
    if (saveAccountBtn) {
      saveAccountBtn.addEventListener("click", () => saveAccountSettings(saveAccountBtn));
    }

    panels.querySelectorAll("[data-save-settings-group]").forEach((button) => {
      button.addEventListener("click", async () => {
        const tab = button.dataset.saveSettingsGroup;
        const panel = panels.querySelector(`[data-settings-panel="${tab}"]`);
        if (!panel) return;
        const settings = collectSettingsFromPanel(panel);
        const label = SETTINGS_TABS[tab]?.title || "settings";
        if (!confirmCritical(`Save ${label} settings?`)) return;
        button.disabled = true;
        const { data: result } = await adminApi("/api/admin/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ settings }),
        });
        button.disabled = false;
        document.querySelector("#setting-status").textContent = result.ok
          ? `${label} settings saved.`
          : (result.error || "Could not save settings.");
        if (result.ok) {
          loadSettings();
          refreshDashboard();
          loadAudit();
        }
      });
    });
  }

  document.querySelectorAll("[data-settings-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      setActiveSettingsTab(button.dataset.settingsTab);
      document.querySelector("#setting-status").textContent = "";
    });
  });

  function openAccountSettings() {
    setActiveSettingsTab("account");
    const status = document.querySelector("#setting-status");
    if (status) status.textContent = "";
    document.querySelectorAll(".admin-shell__nav a").forEach((link) => {
      if (link.getAttribute("href") === "#settings") link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
    document.querySelector("#settings")?.scrollIntoView({ block: "start" });
  }

  document.querySelector("#admin-user-profile-link")?.addEventListener("click", (event) => {
    event.preventDefault();
    if (location.hash !== "#settings") location.hash = "settings";
    openAccountSettings();
  });

  if (location.hash === "#settings") {
    openAccountSettings();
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
    document.querySelector("#audit-list").innerHTML = (data.logs || []).map((log) => {
      const who = ROLE_LABELS[log.actor_role] || String(log.actor_role || "Unknown").replaceAll("_", " ");
      const target = [String(log.target_entity || "system").replaceAll("_", " "), log.target_id]
        .filter(Boolean)
        .join(" ");
      return `
      <article class="admin-audit-card">
        <div class="admin-activity__title">
          <strong>${esc(actionLabel(log.action))}</strong>
          <span class="admin-tag">${esc(String(log.target_entity || "system").replaceAll("_", " "))}</span>
        </div>
        <p class="admin-audit-card__meta">${esc(who)} · ${esc(target)} · ${esc(formatWhen(log.created_at))}${log.ip_address ? ` · ${esc(log.ip_address)}` : ""}</p>
        ${formatAuditChanges(log.before_summary, log.after_summary)}
      </article>`;
    }).join("") || '<p class="admin-empty">No changes found.</p>';
  }

  document.querySelector("#admin-create-account-open").addEventListener("click", () => {
    createMessage.textContent = "";
    createForm.reset();
    document.querySelector("#create-status").value = "pending";
    syncCreateGrant();
    if (location.hash !== "#accounts") location.hash = "accounts";
    createDialog.showModal();
    document.querySelector("#create-fullname").focus();
  });

  function returnToAccountsPage() {
    createMessage.textContent = "";
    if (createDialog.open) createDialog.close();
    if (location.hash !== "#accounts") {
      location.hash = "accounts";
    }
    document.querySelector("#accounts")?.scrollIntoView({ block: "start" });
    const accountsNav = document.querySelector('.admin-shell__nav a[href="#accounts"]');
    document.querySelectorAll(".admin-shell__nav a").forEach((link) => {
      if (link === accountsNav) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
  }

  document.querySelector("#admin-create-cancel").addEventListener("click", (event) => {
    event.preventDefault();
    returnToAccountsPage();
  });

  createDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    returnToAccountsPage();
  });

  createRole.addEventListener("change", syncCreateGrant);

  createForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!confirmCritical("Create this account with a temporary password?")) return;
    createMessage.textContent = "Saving…";
    const { response, data } = await adminApi("/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullname: document.querySelector("#create-fullname").value.trim(),
        email: document.querySelector("#create-email").value.trim(),
        username: document.querySelector("#create-username").value.trim(),
        role: createRole.value,
        account_status: document.querySelector("#create-status").value,
        can_manage_routes: createGrant.checked,
      }),
    });
    if (!response.ok || !data.ok) {
      createMessage.textContent = data.error || "Could not create account.";
      return;
    }
    createDialog.close();
    prompt("Account created. Copy this temporary password and share it privately:", data.temporary_password);
    userMessage.textContent = "Account created. Share the temporary password privately.";
    await loadAccounts();
    refreshDashboard();
    loadAudit();
  });

  document.querySelector("#audit-reload").addEventListener("click", loadAudit);
  for (const id of ["audit-entity", "audit-action", "audit-from", "audit-to"]) {
    document.getElementById(id)?.addEventListener("change", loadAudit);
  }
  document.getElementById("audit-actor")?.addEventListener("change", loadAudit);
  document.getElementById("admin-user-search").addEventListener("input", loadAccounts);
  for (const id of ["admin-user-role", "admin-user-status"]) {
    document.getElementById(id).addEventListener("change", loadAccounts);
  }

  const LIVE_TYPE_LABELS = {
    system_notice: "System notice",
    weather: "Weather",
    special_event: "Special event",
    service_suspension: "Service suspension",
    reduced_frequency: "Reduced frequency",
    delay: "Delay",
    road_closure: "Road closure",
    temporary: "Temporary detour",
    permanent: "Permanent change",
  };

  function statusLabel(status) {
    if (status === "draft") return "Waiting";
    if (status === "published") return "Approved";
    if (status === "archived") return "Declined";
    return status || "Unknown";
  }

  function renderReviewCard(row) {
    const kind = row.kind || "advisory";
    const typeKey = row.advisory_type || row.change_type || "";
    const area = row.affected_route_codes || row.route_code || row.lgu || "All routes";
    const canApprove = row.status === "draft";
    const canDecline = row.status === "draft" || row.status === "published";
    return `
      <article class="admin-audit-card" data-live-kind="${esc(kind)}" data-live-id="${esc(row.id)}">
        <div class="admin-activity__title">
          <strong>${esc(row.title || "Untitled update")}</strong>
          <span class="admin-tag">${esc(kind === "reroute" ? "Route change" : "Advisory")}</span>
          <span class="admin-tag">${esc(LIVE_TYPE_LABELS[typeKey] || String(typeKey).replaceAll("_", " ") || "Update")}</span>
          <span class="admin-status ${row.status === "published" ? "admin-status--active" : "admin-status--inactive"}">${esc(statusLabel(row.status))}</span>
        </div>
        <p class="admin-audit-card__meta">${esc(row.severity || row.change_type || "info")} · ${esc(area)} · ${esc(formatWhen(row.starts_at || row.created_at))}</p>
        <p>${esc(row.description || "")}</p>
        <div class="admin-live-card__actions">
          ${canApprove ? `<button class="admin-btn" type="button" data-review-live="approve" data-kind="${esc(kind)}" data-id="${esc(row.id)}">Approve</button>` : ""}
          ${canDecline ? `<button class="admin-btn admin-btn--ghost" type="button" data-review-live="decline" data-kind="${esc(kind)}" data-id="${esc(row.id)}">Decline</button>` : ""}
        </div>
      </article>`;
  }

  function bindReviewButtons(root) {
    root?.querySelectorAll("[data-review-live]").forEach((button) => {
      button.addEventListener("click", async () => {
        const approve = button.dataset.reviewLive === "approve";
        let note = "Approved for public Updates feed.";
        if (!approve) {
          note = window.prompt("Short reason for declining this update:", "Needs more detail or not ready for riders.") || "";
          if (note.trim().length < 3) {
            document.querySelector("#live-update-message").textContent = "Add a short decline reason.";
            return;
          }
        }
        if (!confirmCritical(approve
          ? "Approve this update so it shows on the Updates page?"
          : "Decline this update and hide it from the Updates page?")) return;
        const { data: result } = await adminApi("/api/admin/live-updates/review", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            entity_type: button.dataset.kind,
            entity_id: Number(button.dataset.id),
            approve,
            note: note.trim(),
          }),
        });
        document.querySelector("#live-update-message").textContent = result.ok
          ? (approve ? "Update approved." : "Update declined.")
          : (result.error || "Could not save review.");
        if (result.ok) {
          loadLiveUpdates();
          loadAudit();
          refreshDashboard();
        }
      });
    });
  }

  function fillReviewList(box, rows, emptyText) {
    if (!box) return;
    box.innerHTML = rows.length
      ? rows.map((row) => renderReviewCard(row)).join("")
      : `<p class="admin-empty">${esc(emptyText)}</p>`;
    bindReviewButtons(box);
  }

  async function loadLiveUpdates() {
    const pendingBox = document.querySelector("#live-pending-list");
    const approvedBox = document.querySelector("#live-approved-list");
    const declinedBox = document.querySelector("#live-declined-list");
    if (!pendingBox) return;
    const { data } = await adminApi("/api/admin/advisories");
    const advisories = (data.advisories || []).map((row) => ({ ...row, kind: "advisory" }));
    const reroutes = (data.reroutes || []).map((row) => ({ ...row, kind: "reroute" }));
    const rows = [...advisories, ...reroutes]
      .sort((a, b) => String(b.updated_at || b.created_at || "").localeCompare(String(a.updated_at || a.created_at || "")));
    fillReviewList(pendingBox, rows.filter((row) => row.status === "draft"), "No updates waiting for review.");
    fillReviewList(approvedBox, rows.filter((row) => row.status === "published"), "No approved live updates yet.");
    fillReviewList(declinedBox, rows.filter((row) => row.status === "archived"), "No declined updates yet.");
  }

  document.querySelector("#live-updates-reload")?.addEventListener("click", loadLiveUpdates);

  syncCreateGrant();
  loadAccounts().then(() => {
    loadSettings();
    loadAudit();
    loadLiveUpdates();
  });
})();
