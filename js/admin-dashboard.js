(() => {
  const status = document.querySelector("#overview-status");
  const labels = {
    pending_reports: "Pending reports", resolved_reports: "Resolved in 7 days",
    active_advisories: "Active advisories", published_routes: "Published routes",
    unverified_routes: "Unverified routes", commuters: "Commuter accounts",
  };
  const overviewTime = new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short",
  });
  function text(tag, value, className) {
    const element = document.createElement(tag);
    element.textContent = value;
    if (className) element.className = className;
    return element;
  }
  function renderCoverage(areas) {
    const list = document.querySelector("#admin-coverage");
    const canEditRoutes = Boolean(document.querySelector("#route-lgu"));
    const items = areas.map((area) => {
      const item = text("li", "");
      const row = canEditRoutes ? text("a", "", "commuter-row admin-attention-link") : text("div", "", "commuter-row");
      if (canEditRoutes) row.href = "#coverage-routes=" + encodeURIComponent(area.lgu);
      const summary = text("div", "", "commuter-row-copy");
      summary.append(text("strong", area.lgu),
        text("span", `${area.verified} verified · ${area.unverified} unverified · ${area.conflicting} conflicting`));
      row.append(summary);
      if (!area.verified) row.append(text("span", "No verified routes", "report-badge admin-attention-code"));
      item.append(row);
      return item;
    });
    list.replaceChildren(...(items.length ? items : [text("li", "No coverage data.")]));
  }
  function appendTime(row, value, prefix = "") {
    const timestamp = new Date(value);
    if (!value || !Number.isFinite(timestamp.getTime())) return;
    const time = text("time", prefix + overviewTime.format(timestamp));
    time.dateTime = timestamp.toISOString();
    row.append(time);
  }
  function renderAttention({ reports, advisories, routes, can_review: canReview }) {
    const container = document.querySelector("#admin-attention");
    const canEditRoutes = Boolean(document.querySelector("#route-form"));
    const groups = [
      ["Pending reports", reports.map((item) => ({
        title: item.ref_code, time: item.created_at, prefix: "Sent", href: canReview ? `#report-${item.id}` : "",
      }))],
      ["Advisories with an end time", advisories.map((item) => ({
        title: item.title, time: item.ends_at, prefix: "Ends", href: canReview ? `#advisory-${item.id}` : "",
      }))],
      ["Routes to review", routes.map((item) => ({
        title: item.name, code: item.code,
        href: canEditRoutes ? `#route-${item.id}` : `routes.html?route=${encodeURIComponent(item.code)}`,
      }))],
    ];
    container.replaceChildren();
    for (const [title, items] of groups) {
      if (!items.length) continue;
      const group = text("div", "", "admin-attention-group");
      const rows = text("ul", "", "commuter-list");
      for (const item of items) {
        const entry = text("li", "");
        const row = item.href ? text("a", "", "commuter-row admin-attention-link") : text("div", "", "commuter-row");
        if (item.href) row.href = item.href;
        const label = text("span", "", "admin-attention-title");
        if (item.code) label.append(text("span", item.code, "report-badge admin-attention-code"));
        label.append(text("strong", item.title));
        row.append(label);
        appendTime(row, item.time, item.prefix ? item.prefix + " " : "");
        entry.append(row);
        rows.append(entry);
      }
      group.append(text("h4", title), rows);
      container.append(group);
    }
    if (!container.childElementCount) container.append(text("p", "Nothing needs attention."));
  }
  function renderActivity(items) {
    const container = document.querySelector("#admin-activity");
    if (!container) return;
    const rows = items.map((item) => {
      const row = text("li", "", "commuter-row");
      const details = text("span", "", "commuter-row-copy");
      const action = item.action.replaceAll("_", " ");
      details.append(text("strong", action.charAt(0).toUpperCase() + action.slice(1)),
        text("span", item.target_entity.replaceAll("_", " ")));
      row.append(details);
      appendTime(row, item.created_at);
      return row;
    });
    container.replaceChildren(...(rows.length ? rows : [text("li", "No recent changes.")]));
  }
  async function loadOverview() {
    try {
      const response = await fetch("/api/admin/overview", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error();
      document.querySelector("#admin-counts").replaceChildren(...Object.entries(labels).map(([key, label]) => {
        const card = text("div", "", "report-card admin-overview-count");
        card.append(text("strong", data.counts[key]), text("span", label));
        return card;
      }));
      renderAttention(data.attention);
      renderActivity(data.activity);
      renderCoverage(data.coverage);
      status.textContent = "";
    } catch {
      const retry = text("button", "Try again", "report-button");
      retry.type = "button";
      retry.addEventListener("click", loadOverview, { once: true });
      status.replaceChildren("Could not load the dashboard. ", retry);
    }
  }
  loadOverview();
})();
