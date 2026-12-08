(() => {
  const status = document.querySelector("#overview-status");
  const statusMetrics = [
    { key: "total_accounts", label: "Registered accounts", icon: "ri-group-line", tone: "blue" },
    { key: "pending_accounts", label: "Pending", icon: "ri-time-line", tone: "orange" },
    { key: "approved_accounts", label: "Approved", icon: "ri-checkbox-circle-line", tone: "green" },
    { key: "declined_accounts", label: "Declined", icon: "ri-close-circle-line", tone: "gray" },
  ];
  const roleMetrics = [
    { key: "passengers", label: "Passenger / users", icon: "ri-user-line", tone: "green" },
  ];
  const overviewTime = new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  function text(tag, value, className) {
    const element = document.createElement(tag);
    element.textContent = value;
    if (className) element.className = className;
    return element;
  }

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

  function titleCase(value) {
    if (ACTION_LABELS[value]) return ACTION_LABELS[value];
    const words = String(value || "").replaceAll("_", " ").trim();
    return words ? words.replace(/\b\w/g, (letter) => letter.toUpperCase()) : "Change";
  }

  function metricCard(metric, counts) {
    const card = text("article", "", "admin-metric");
    const copy = text("div", "", "admin-metric__copy");
    copy.append(
      text("strong", String(counts[metric.key] ?? 0), "admin-metric__value"),
      text("span", metric.label, "admin-metric__label"),
    );
    const iconWrap = text("span", "", `admin-metric__icon admin-metric__icon--${metric.tone}`);
    const icon = document.createElement("i");
    icon.className = metric.icon;
    icon.setAttribute("aria-hidden", "true");
    iconWrap.append(icon);
    card.append(copy, iconWrap);
    return card;
  }

  function renderActivity(items) {
    const container = document.querySelector("#admin-activity");
    if (!container) return;
    if (!(items || []).length) {
      container.replaceChildren(text("li", "No recent changes.", "admin-empty"));
      return;
    }
    const rows = items.map((item) => {
      const row = text("li", "", "admin-activity__row");
      const main = text("div", "", "admin-activity__main");
      const title = text("div", "", "admin-activity__title");
      title.append(text("strong", titleCase(item.action)));
      if (item.target_entity) {
        const tag = text("span", String(item.target_entity).replaceAll("_", " "), "admin-tag");
        title.append(tag);
      }
      const metaParts = [
        String(item.action || "").replaceAll("_", " "),
        [item.target_entity, item.target_id].filter(Boolean).join(" ").replaceAll("_", " "),
        item.actor_role ? `by ${String(item.actor_role).replaceAll("_", " ")}` : "",
      ].filter(Boolean);
      main.append(title, text("p", metaParts.join(" · "), "admin-activity__meta"));
      row.append(main);
      const stamp = new Date(item.created_at);
      if (Number.isFinite(stamp.getTime())) {
        const time = text("time", overviewTime.format(stamp), "admin-activity__time");
        time.dateTime = stamp.toISOString();
        row.append(time);
      }
      return row;
    });
    container.replaceChildren(...rows);
  }

  async function loadOverview() {
    if (!status) return;
    try {
      const response = await fetch("/api/admin/overview", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error();
      const counts = data.counts || {};
      const board = document.querySelector("#admin-counts");
      board.replaceChildren(
        ...statusMetrics.map((metric) => metricCard(metric, counts)),
        ...roleMetrics.map((metric) => metricCard(metric, counts)),
      );
      renderActivity(data.activity);
      status.textContent = "";
    } catch {
      const retry = text("button", "Try again", "admin-btn admin-btn--soft");
      retry.type = "button";
      retry.addEventListener("click", loadOverview, { once: true });
      status.replaceChildren("Could not load the dashboard. ", retry);
    }
  }

  window.refreshAdminOverview = loadOverview;
  loadOverview();
})();
