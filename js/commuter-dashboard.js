(() => {
  const timeZone = "Asia/Manila";
  const dayFormat = new Intl.DateTimeFormat("en-PH", { dateStyle: "full", timeZone });
  const timeFormat = new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeStyle: "short", timeZone });
  const date = document.querySelector("#dashboard-date");
  const today = new Date();
  date.dateTime = new Intl.DateTimeFormat("sv-SE", { timeZone }).format(today);
  date.textContent = dayFormat.format(today);

  const plannerPath = document.querySelector("#landing-route-search").getAttribute("action");

  function element(tag, text, className) {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function timeLabel(value) {
    const timestamp = new Date(value);
    if (!value || !Number.isFinite(timestamp.getTime())) return element("span", "Time unavailable");
    const time = element("time", timeFormat.format(timestamp));
    time.dateTime = timestamp.toISOString();
    return time;
  }

  async function loadJSON(path) {
    const response = await fetch(path, { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load data.");
    const data = await response.json();
    if (!data.ok) throw new Error("Could not load data.");
    return data;
  }

  const trips = document.querySelector("#dashboard-trips");
  const tripsStatus = document.querySelector("#trips-status");
  const tripsRetry = document.querySelector("#trips-retry");

  function renderTripGroup(title, records) {
    const group = element("section", "", "commuter-trip-group");
    const list = element("ul", "", "commuter-list");
    for (const trip of records) {
      const row = element("li", "", "commuter-row");
      const details = element("div", "", "commuter-row-copy");
      details.append(element("strong", `${trip.from.name} → ${trip.to.name}`), timeLabel(trip.recorded_at));
      const link = element("a", "Plan again", "report-button");
      const places = new URLSearchParams({ from: trip.from.name, to: trip.to.name, search: "1" });
      link.href = plannerPath + "?" + places;
      link.addEventListener("click", (event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        try {
          // The planner can also reopen map pins through its existing trip draft.
          sessionStorage.setItem("biyahero_trip_login_draft", JSON.stringify({
            origin: trip.from, destination: trip.to, searched: true,
          }));
          event.preventDefault();
          location.assign(plannerPath + "?resume=1");
        } catch {
          // Use the place names in the link if tab storage is unavailable.
        }
      });
      row.append(details, link);
      list.append(row);
    }
    group.append(element("h3", title), list);
    return group;
  }

  async function loadTrips() {
    tripsRetry.hidden = true;
    tripsStatus.textContent = "Loading your trips…";
    try {
      const data = await loadJSON("/api/commuter/recent-trips");
      trips.replaceChildren();
      for (const [kind, label] of [["saved", "Saved trips"], ["recent", "Recent searches"]]) {
        const records = data.trips.filter((trip) => trip.kind === kind);
        if (records.length) trips.append(renderTripGroup(label, records));
      }
      tripsStatus.textContent = data.trips.length ? "" : "Your recent searches and saved trips will show up here.";
    } catch {
      tripsStatus.textContent = "Could not load your trips.";
      tripsRetry.hidden = false;
    }
  }

  const updates = document.querySelector("#dashboard-updates");
  const updatesStatus = document.querySelector("#updates-status");
  const updatesRetry = document.querySelector("#updates-retry");
  let refreshTimer;
  let refreshSeconds = 60;

  function renderNotice(notice) {
    const row = element("li", "", "commuter-row");
    const details = element("div", "", "commuter-row-copy");
    const severity = { critical: "rejected", warning: "pending", info: "under_review" };
    const badge = element("span", notice.severity_label || notice.verified_badge || "Information", "report-badge");
    badge.dataset.status = notice.verified ? "approved" : severity[notice.severity] || "under_review";
    const metadata = element("span", "");
    metadata.append(notice.source?.label || "Source unavailable", " · ", timeLabel(notice.last_updated));
    details.append(element("strong", notice.title), metadata);
    row.append(details, badge);
    return row;
  }

  async function loadUpdates() {
    clearTimeout(refreshTimer);
    updatesRetry.hidden = true;
    if (!updates.childElementCount) updatesStatus.textContent = "Loading updates…";
    try {
      const data = await loadJSON("/api/updates");
      const items = [...data.route_changes, ...data.traffic_advisories]
        .sort((a, b) => (Date.parse(b.last_updated) || 0) - (Date.parse(a.last_updated) || 0))
        .slice(0, 3);
      updates.replaceChildren(...items.map(renderNotice));
      updatesStatus.textContent = items.length ? "" : "There are no current notices to compare.";
      refreshSeconds = Number(data.meta?.refresh_seconds) || 60;
    } catch {
      updatesStatus.textContent = updates.childElementCount
        ? "Could not refresh. Showing the last loaded notices."
        : "Public updates could not be loaded.";
      updatesRetry.hidden = false;
    } finally {
      refreshTimer = setTimeout(loadUpdates, refreshSeconds * 1000);
    }
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function cebuanoGreeting(name) {
    const hour = Number(new Intl.DateTimeFormat("en-PH", {
      hour: "numeric", hour12: false, timeZone,
    }).format(new Date()));
    const accent = (mark) =>
      `<span class="user-name-accent">${escapeHtml(name)}${mark}</span>`;
    const greetings = [
      () => `Asa man ka ron, ${accent("?")}`,
      () => `Kumusta, ${accent("?")}`,
      () => `Uy, ${accent("!")}`,
      () => `Laag ta, ${accent("!")}`,
      () => `Laagerns, ${accent("!")}`,
      () => `Unsa'y balita, ${accent("?")}`,
      () => `Maayong adlaw, ${accent("!")}`,
      () => hour < 12
        ? `Maayong buntag, ${accent("!")}`
        : hour < 18
          ? `Maayong hapon, ${accent("!")}`
          : `Maayong gabii, ${accent("!")}`,
      () => `Padayon, ${accent("!")}`,
      () => `Ready na ta, ${accent("?")}`,
    ];
    // Pick a fresh greeting whenever the dashboard opens after log in / visit.
    return greetings[Math.floor(Math.random() * greetings.length)]();
  }

  tripsRetry.addEventListener("click", loadTrips);
  updatesRetry.addEventListener("click", loadUpdates);
  loadUpdates();
  window.biyaheroSessionReady.then((user) => {
    if (user?.role === "passenger") {
      const firstName = user.fullname.trim().split(/\s+/)[0] || "amigo";
      document.querySelector("#dashboard-greeting").innerHTML = cebuanoGreeting(firstName);
    }
    loadTrips();
  });
})();
