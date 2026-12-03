(() => {
  const draftKey = "biyahero_report_draft";
  const form = document.querySelector("#report-form");
  const fields = form.elements;
  const draftFields = ["category", "location", "description", "contact", "suggested_correction", "observed_at", "lat", "lng"];
  const draftStatus = document.querySelector("#draft-status");
  const count = document.querySelector("#description-count");
  const error = document.querySelector("#form-error");
  const similarBox = document.querySelector("#similar-box");
  const confirmation = document.querySelector("#report-confirm");
  const history = document.querySelector("#my-reports-list");
  const historyStatus = document.querySelector("#reports-status");
  const refresh = document.querySelector("#refresh-reports");
  const submit = document.querySelector("#submit-report");
  const extras = document.querySelector("#report-extras");
  const locationButton = document.querySelector("#use-my-location");
  const next = new URLSearchParams({ next: location.pathname + location.search });
  const loginURL = "/html/login.html?" + next;
  const statusLabels = {
    pending: "Pending review", under_review: "Under review", approved: "Approved",
    rejected: "Rejected", resolved: "Resolved", submitted: "Pending review",
    published: "Published",
    needs_more_info: "Needs more info", implemented: "Resolved", withdrawn: "Withdrawn",
  };
  let signedInUser = null;
  let sending = false;

  function setText(element, message) {
    if (element.textContent !== message) element.textContent = message;
  }

  function updateCount() {
    setText(count, fields.description.value.length + " / " + fields.description.maxLength);
  }

  function affectedLocation(route, stop) {
    return [route, stop].filter(Boolean).join(" ");
  }

  function restoreDraft() {
    let draft;
    try {
      draft = JSON.parse(sessionStorage.getItem(draftKey)) || {};
    } catch {
      draft = {};
    }
    const query = new URLSearchParams(location.search);
    const initialLocation = affectedLocation(query.get("route"), query.get("stop"));
    const storedLocation = draft.location ?? affectedLocation(draft.route_code, draft.stop_name);
    fields.location.value = draft.location ?? (initialLocation || storedLocation);
    for (const name of draftFields.slice(2)) {
      if (typeof draft[name] === "string") fields[name].value = draft[name];
    }

    const category = draft.category || query.get("category");
    const choice = Array.from(fields.category).find((radio) => radio.value === category);
    if (choice) {
      choice.disabled = false;
      choice.closest("label").hidden = false;
      choice.checked = true;
    }
    if (draft.location !== undefined || draft.category) draftStatus.textContent = "Draft saved locally";
    updateCount();
  }

  function saveDraft() {
    const draft = Object.fromEntries(draftFields.map((name) => [name, fields[name].value]));
    try {
      sessionStorage.setItem(draftKey, JSON.stringify(draft));
      setText(draftStatus, "Draft saved locally");
    } catch {
      setText(draftStatus, "This browser could not save your draft.");
    }
    updateCount();
  }

  function showError(message = "") {
    error.hidden = !message;
    setText(error, message);
  }

  function onDraftEdit() {
    showError();
    similarBox.hidden = true;
    confirmation.textContent = "";
    saveDraft();
  }

  function clearDraft(message) {
    form.reset();
    extras.open = false;
    for (const radio of fields.category) {
      if (["missing_stop", "other"].includes(radio.value)) {
        radio.disabled = true;
        radio.closest("label").hidden = true;
      }
    }
    try {
      // Keep a blank draft so that a prefilled link cannot restore a cleared report.
      sessionStorage.setItem(draftKey, JSON.stringify({ location: "", category: fields.category.value }));
      setText(draftStatus, message);
    } catch {
      setText(draftStatus, "This browser could not save your draft.");
    }
    updateCount();
    showError();
    similarBox.hidden = true;
    confirmation.textContent = "";
  }

  function updateSession(user) {
    signedInUser = user;
    const guest = !user;
    const passenger = user?.role === "passenger";
    for (const [id, hidden] of [
      ["guest-gate", !guest], ["guest-submit", !guest],
      ["staff-report-notice", guest || passenger], ["reports-gate-badge", !guest],
    ]) {
      const element = document.getElementById(id);
      if (element) element.hidden = hidden;
    }
    submit.hidden = !passenger;
    extras.hidden = !passenger;
    refresh.hidden = guest;
  }

  function textElement(tag, value, className) {
    const element = document.createElement(tag);
    element.textContent = value;
    if (className) element.className = className;
    return element;
  }

  function dateLabel(value) {
    const date = new Date(value);
    return value && Number.isFinite(date.getTime())
      ? date.toLocaleString("en-PH", { timeZone: "Asia/Manila" })
      : "";
  }

  function labelFor(status) {
    return Object.hasOwn(statusLabels, status) ? statusLabels[status] : "Status unavailable";
  }

  function renderReport(report) {
    const entry = document.createElement("details");
    entry.dataset.reportId = report.id;
    const summary = document.createElement("summary");
    const heading = document.createElement("span");
    const badge = textElement("span", labelFor(report.status), "report-badge");
    badge.dataset.status = report.status;
    heading.append(textElement("strong", report.ref_code), badge);
    const caption = [report.category_label, affectedLocation(report.route_code, report.stop_name)]
      .filter(Boolean).join(" · ");
    const submittedAt = textElement("time", dateLabel(report.created_at));
    if (submittedAt.textContent) submittedAt.dateTime = report.created_at;
    const metadata = textElement("span", "");
    metadata.append(textElement("span", caption), submittedAt);
    summary.append(heading, metadata);
    entry.append(summary, textElement("p", report.description));

    const timeline = document.createElement("ol");
    timeline.setAttribute("aria-label", "Report status history");
    for (const change of report.timeline || []) {
      const item = document.createElement("li");
      const time = textElement("time", dateLabel(change.at));
      if (time.textContent) time.dateTime = change.at;
      item.append(textElement("strong", labelFor(change.to)), " · ", time);
      if (change.note) item.append(textElement("p", change.note));
      timeline.append(item);
    }
    if (timeline.childElementCount) entry.append(timeline);
    return entry;
  }

  async function loadReports() {
    if (!signedInUser || refresh.disabled) return;
    refresh.disabled = true;
    historyStatus.hidden = false;
    setText(historyStatus, "Loading your reports…");
    try {
      const response = await fetch("/api/reports/mine", { cache: "no-store" });
      if (response.status === 401) {
        history.replaceChildren();
        updateSession(null);
        setText(historyStatus, "Log in again to see your reports.");
        return;
      }
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error();
      const expanded = new Set(Array.from(history.querySelectorAll("details[open]"), (entry) => entry.dataset.reportId));
      history.replaceChildren(...data.reports.map((report) => {
        const entry = renderReport(report);
        entry.open = expanded.has(String(report.id));
        return entry;
      }));
      historyStatus.hidden = data.reports.length > 0;
      setText(historyStatus, data.reports.length ? data.reports.length + " reports loaded." : "Your reports will appear here after you send one.");
    } catch {
      setText(historyStatus, "Could not load your reports. Select Refresh to try again.");
    } finally {
      refresh.disabled = false;
    }
  }

  function buildPayload(confirmSimilar) {
    const payload = new FormData(form);
    const place = fields.location.value.trim();
    const route = /^(?:route\s+)?(\d{1,3}[a-z]{0,2})(?:\s+at\s+|\s*[,:–-]\s*|\s+|$)/i.exec(place);
    payload.delete("location");
    if (route) payload.set("route_code", route[1].toUpperCase());
    const stop = route ? place.slice(route[0].length) : place;
    if (stop) payload.set("stop_name", stop);
    if (confirmSimilar) payload.set("confirm_similar", "1");
    return payload;
  }

  function validateReport(payload) {
    const description = fields.description.value.trim();
    if (!fields.location.value.trim()) {
      showError("Enter the route or stop where you saw the issue.");
      fields.location.focus();
    } else if (payload.get("stop_name")?.length > 120) {
      showError("Use 120 characters or fewer for the stop name.");
      fields.location.focus();
    } else if (description.length < 10 || description.length > 400) {
      showError("Use 10 to 400 characters to describe the issue.");
      fields.description.focus();
    } else if (fields.contact.value.trim() &&
      !/^[^\s@<>]+@[^\s@<>.]+(?:\.[^\s@<>.]+)+$/.test(fields.contact.value.trim()) &&
      !/^(?:\+63|0)9[0-9]{9}$/.test(fields.contact.value.replace(/[ ()-]/g, ""))) {
      showError("Enter a valid email or mobile number, or leave contact blank.");
      fields.contact.focus();
    } else if (Boolean(fields.lat.value) !== Boolean(fields.lng.value)) {
      showError("Enter both latitude and longitude, or leave both blank.");
    } else if (fields.photos.files.length > 3 || Array.from(fields.photos.files).some((file) => file.size > 5 * 1024 * 1024)) {
      showError("Choose up to 3 photos, each 5 MB or smaller.");
      extras.open = true;
      fields.photos.focus();
    } else {
      return true;
    }
    return false;
  }

  async function sendReport(confirmSimilar = false) {
    if (sending || signedInUser?.role !== "passenger" || !form.reportValidity()) return;
    showError();
    const payload = buildPayload(confirmSimilar);
    if (!validateReport(payload)) return;
    saveDraft();
    sending = true;
    const controls = Array.from(form.elements).filter((control) => !control.disabled);
    controls.forEach((control) => { control.disabled = true; });
    submit.textContent = "Sending report…";
    let reference;

    try {
      const response = await fetch("/api/reports", { method: "POST", body: payload });
      const data = await response.json();
      if (response.status === 401 && data.login_required) {
        location.assign(loginURL);
      } else if (data.needs_confirm) {
        similarBox.hidden = false;
      } else if (!response.ok || !data.ok) {
        showError(data.error || "Could not send your report. Try again.");
      } else {
        // Leave a draft in place until Flask confirms it received the report.
        reference = data.report.ref_code;
      }
    } catch {
      showError("Could not reach Biyahero. Your draft is still here. Try again.");
    } finally {
      sending = false;
      controls.forEach((control) => { control.disabled = false; });
      submit.textContent = "Send report →";
    }

    if (reference) {
      clearDraft("Draft stays in this tab");
      confirmation.textContent = "Report sent for review. Tracking ID " + reference + ". Staff verify reports before updating routes.";
      loadReports();
    }
  }

  document.querySelectorAll("[data-login]").forEach((link) => { link.href = loginURL; });
  document.querySelectorAll("[data-signup]").forEach((link) => {
    link.href = "/html/commuter-signup.html?" + next;
  });
  const login = document.querySelector(".landing-login");
  if (login) login.href = loginURL;
  form.addEventListener("input", (event) => {
    if (event.target.name !== "photos") onDraftEdit();
  });
  fields.photos.addEventListener("change", () => { similarBox.hidden = true; showError(); });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!signedInUser) location.assign(loginURL);
    else sendReport();
  });
  document.querySelector("#confirm-similar").addEventListener("click", () => sendReport(true));
  document.querySelector("#clear-draft").addEventListener("click", () => clearDraft("Draft cleared"));
  document.querySelectorAll("[data-location]").forEach((button) => {
    button.addEventListener("click", () => {
      fields.location.value = button.dataset.location;
      onDraftEdit();
      fields.location.focus();
    });
  });

  locationButton.addEventListener("click", () => {
    if (!navigator.geolocation) {
      showError("Location is unavailable. You can enter the stop name instead.");
      return;
    }
    locationButton.disabled = true;
    locationButton.textContent = "Finding your location…";
    const finish = () => {
      locationButton.disabled = false;
      locationButton.textContent = "Use my location";
    };
    navigator.geolocation.getCurrentPosition((position) => {
      finish();
      if (sending) return;
      fields.lat.value = position.coords.latitude.toFixed(5);
      fields.lng.value = position.coords.longitude.toFixed(5);
      onDraftEdit();
    }, () => {
      finish();
      if (!sending) showError("Could not get your location. You can enter the stop name instead.");
    }, { timeout: 10000 });
  });
  refresh.addEventListener("click", loadReports);
  restoreDraft();
  window.biyaheroSessionReady.then((user) => {
    updateSession(user);
    loadReports();
    if (user?.role === "passenger") {
      window.addEventListener("focus", loadReports);
      window.setInterval(() => {
        if (!document.hidden) loadReports();
      }, 60000);
    }
  }).catch(() => updateSession(null));
})();
