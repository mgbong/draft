const fareForm = document.querySelector("#fare-form");
const fareError = document.querySelector("#fare-error");
const fareTotal = document.querySelector("#fare-total");
const fareDiscountTotal = document.querySelector("#fare-discount-total");
const fareDiscountNote = document.querySelector("#fare-discount-note");
const fareRouteLabel = document.querySelector("#fare-route-label");
const fareBreakdownRoute = document.querySelector("#fare-breakdown-route");
const fareBreakdown = document.querySelector("#fare-breakdown");
const fareMeta = document.querySelector("#fare-meta");
const fareStats = document.querySelector("#fare-trip-stats");
const fareSubmit = document.querySelector("#fare-submit");
const fareSubmitLabel = document.querySelector("#fare-submit-label");

let preferredModes = ["modern_jeepney", "bus"];

function setError(message) {
  if (!fareError) return;
  fareError.textContent = message || "";
  fareError.classList.toggle("is-visible", Boolean(message));
}

function formatFare(amount) {
  return `₱${Number(amount).toFixed(2)}`;
}

function formatDistance(meters) {
  const distance = Number(meters) || 0;
  return distance >= 1000 ? `${(distance / 1000).toFixed(1)} km` : `${Math.round(distance)} m`;
}

function addTextElement(parent, tagName, className, text) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  element.textContent = text;
  parent.append(element);
  return element;
}

function clearEstimate(message = "Choose two places to see the route and fare details.") {
  fareTotal.textContent = "—";
  fareTotal.setAttribute("aria-label", "Regular fare not calculated");
  fareDiscountTotal.textContent = "—";
  fareDiscountTotal.setAttribute("aria-label", "Eligible discounted fare not calculated");
  fareDiscountNote.textContent = "";
  fareRouteLabel.textContent = "Choose From and To, then calculate.";
  if (fareStats) fareStats.hidden = true;
  if (fareMeta) fareMeta.textContent = "";
  if (fareBreakdown) {
    if (fareBreakdownRoute) fareBreakdownRoute.textContent = "Route details will appear here.";
    fareBreakdown.replaceChildren();
    addTextElement(fareBreakdown, "p", "fare-empty", message);
  } else if (message && message !== "Choose two places to see the route and fare details.") {
    fareRouteLabel.textContent = message;
  }
}

function showNoRoute(suggestions) {
  fareTotal.textContent = "—";
  fareTotal.setAttribute("aria-label", "No fare estimate available");
  fareDiscountTotal.textContent = "—";
  fareDiscountTotal.setAttribute("aria-label", "No discounted fare estimate available");
  fareDiscountNote.textContent = "";
  fareRouteLabel.textContent = "No route found for this vehicle mode. Try another mode or nearby places.";
  if (fareStats) fareStats.hidden = true;
  if (fareMeta) fareMeta.textContent = "";
  if (!fareBreakdown) {
    if (suggestions.length) {
      fareRouteLabel.textContent += " Nearby: " + suggestions.slice(0, 3).join(", ") + ".";
    }
    return;
  }
  if (fareBreakdownRoute) fareBreakdownRoute.textContent = "Try another vehicle mode or nearby places.";
  fareBreakdown.replaceChildren();

  addTextElement(fareBreakdown, "p", "fare-empty", "No transit route found for this vehicle mode. Try the other mode or nearby places.");
  if (suggestions.length) {
    const list = document.createElement("ul");
    list.className = "fare-suggestion-list";
    suggestions.forEach((suggestion) => addTextElement(list, "li", "", suggestion));
    fareBreakdown.append(list);
  }
}

function renderDiscounts(discounts = {}) {
  const entries = ["student", "senior", "pwd"].map((kind) => ({
    label: kind === "pwd" ? "PWD" : kind[0].toUpperCase() + kind.slice(1),
    fare: discounts[kind],
  }));
  const amounts = entries.map(({ fare }) => fare?.total_php);
  const allKnown = amounts.every((amount) => amount != null && Number.isFinite(Number(amount)));
  const sameAmount = allKnown && amounts.every((amount) => Number(amount) === Number(amounts[0]));
  const complete = entries.every(({ fare }) => fare && !fare.partial);

  if (sameAmount && complete) {
    fareDiscountTotal.textContent = formatFare(amounts[0]);
    fareDiscountTotal.setAttribute("aria-label", `Eligible discounted fare ${formatFare(amounts[0])}`);
    fareDiscountNote.textContent = "With a valid discount ID.";
    return;
  }

  const summaries = entries.map(({ label, fare }) => {
    const value = fare?.total_php == null ? fare?.label || "Unavailable" : formatFare(fare.total_php);
    return `${label}: ${value}`;
  });
  fareDiscountTotal.textContent = allKnown ? "Varies" : "Partial";
  fareDiscountTotal.setAttribute("aria-label", `Eligible fares. ${summaries.join(". ")}`);
  fareDiscountNote.textContent = summaries.join(" · ");
}

function renderSegments(legs = []) {
  if (!fareBreakdown) return;
  fareBreakdown.replaceChildren();
  if (!legs.length) {
    addTextElement(fareBreakdown, "p", "fare-empty", "Segment details are not available for this route.");
    return;
  }

  legs
    .filter((leg) => leg.type !== "walk" || Number(leg.distance_m) > 0)
    .forEach((leg) => {
      const segment = document.createElement("article");
      segment.className = "fare-segment";
      const main = document.createElement("div");
      main.className = "fare-segment__main";

      let modeLabel = leg.line_code || leg.line_name || "Traditional Jeep";
      if (leg.mode === "modern_jeepney") modeLabel = leg.line_code || "Modern Jeep";
      if (leg.mode === "bus") modeLabel = leg.line_code || "Bus";
      if (leg.type === "walk") modeLabel = "Walk";
      addTextElement(main, "span", "fare-segment__mode", modeLabel);

      const from = leg.from_name || "Starting point";
      const to = leg.to_name || "Next stop";
      addTextElement(main, "strong", "fare-segment__route", `${from} → ${to}`);
      if (leg.type !== "walk") {
        addTextElement(main, "span", "fare-segment__fare", leg.fare?.label || "Fare unavailable");
      }

      addTextElement(segment, "div", "fare-segment__distance", formatDistance(leg.distance_m));
      segment.prepend(main);
      fareBreakdown.append(segment);
    });
}

function renderEstimate(data, from, to) {
  const route = data.route;
  const routeNames = `${from.name} → ${to.name}`;
  const regularFare = route.fare_summary?.partial
    ? route.fare_summary.label
    : route.fare_php == null
      ? route.fare_label || "Fare unavailable"
      : formatFare(route.fare_php);

  fareTotal.textContent = regularFare;
  fareTotal.setAttribute("aria-label", route.fare_summary?.aria_label || `Estimated fare ${regularFare}`);
  renderDiscounts(route.discounted_fares);
  fareRouteLabel.textContent = `${routeNames} · About ${route.duration_min} min`;
  if (fareStats) {
    fareStats.hidden = false;
    const distanceEl = document.querySelector("#fare-distance");
    const transfersEl = document.querySelector("#fare-transfers");
    if (distanceEl) distanceEl.textContent = formatDistance(route.distance_meters);
    if (transfersEl) {
      transfersEl.textContent =
        `${route.transfers} ${route.transfers === 1 ? "transfer" : "transfers"}`;
    }
  }
  if (fareBreakdown) {
    if (fareBreakdownRoute) fareBreakdownRoute.textContent = routeNames;
    renderSegments(route.legs);
  }

  const meta = data.meta || {};
  const sourceNote = route.fare_summary?.source_note || "Fares are estimates and may change.";
  const updated = meta.fare_updated_at || route.fare_summary?.last_updated;
  if (fareMeta) fareMeta.textContent = updated ? `${sourceNote} Updated ${updated}.` : sourceNote;
}

async function estimate() {
  setError("");
  const fromPicker = window.LocationPickers?.["fare-from-picker"];
  const toPicker = window.LocationPickers?.["fare-to-picker"];
  const from = fromPicker?.getSelected();
  const to = toPicker?.getSelected();

  if (!from || !to || !Number.isFinite(Number(from.lat)) || !Number.isFinite(Number(to.lat))) {
    setError("Choose both places from the search list.");
    return;
  }
  if (from.name === to.name) {
    setError("Choose two different places.");
    return;
  }

  fareSubmit.disabled = true;
  fareSubmitLabel.textContent = "Calculating…";
  clearEstimate("Finding a route and fare…");

  try {
    const response = await fetch("/api/fares/estimate", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from, to, preferred_modes: preferredModes }),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) {
      clearEstimate();
      setError(data.error || "Could not estimate the fare. Try again.");
      return;
    }
    if (!data.found) {
      showNoRoute(data.suggestions || []);
      return;
    }

    renderEstimate(data, from, to);
  } catch (error) {
    clearEstimate();
    setError(error.message || "Could not reach the server. Try again.");
  } finally {
    fareSubmit.disabled = false;
    fareSubmitLabel.textContent = "Calculate Fare";
  }
}

async function findLocation(name) {
  if (!window.LocationSearch?.searchLocations) {
    throw new Error("Place search is not ready. Please try again.");
  }
  const result = await window.LocationSearch.searchLocations(name);
  if (!Array.isArray(result) && result?.ok === false) {
    throw new Error(result.error || "Could not search places right now. Try again.");
  }
  const locations = Array.isArray(result) ? result : result?.results || [];
  const match = locations.find((location) => location.name?.toLowerCase() === name.toLowerCase());
  if (!match) throw new Error(`Could not find ${name}. Search for it by name.`);
  return match;
}

fareForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  estimate();
});

const fareModeChoices = {
  traditional: ["jeepney"],
  modern: ["modern_jeepney", "bus"],
  "modern-jeep": ["modern_jeepney"],
  bus: ["bus"],
};
const selectedFareMode = fareForm?.querySelector('[data-fare-mode][aria-pressed="true"]');
if (selectedFareMode) preferredModes = fareModeChoices[selectedFareMode.dataset.fareMode];

document.querySelectorAll("[data-fare-mode]").forEach((button) => {
  button.addEventListener("click", () => {
    if (fareSubmit.disabled) return;
    preferredModes = fareModeChoices[button.dataset.fareMode];
    document.querySelectorAll("[data-fare-mode]").forEach((option) => {
      const selected = option === button;
      option.classList.toggle("is-selected", selected);
      option.setAttribute("aria-pressed", String(selected));
    });
    clearEstimate();
    setError("");
  });
});

document.querySelector("#fare-swap")?.addEventListener("click", () => {
  const fromPicker = window.LocationPickers?.["fare-from-picker"];
  const toPicker = window.LocationPickers?.["fare-to-picker"];
  if (!fromPicker || !toPicker) return;
  const from = fromPicker.getSelected();
  const to = toPicker.getSelected();
  if (to) fromPicker.setValue(to);
  else fromPicker.clear();
  if (from) toPicker.setValue(from);
  else toPicker.clear();
  clearEstimate();
  setError("");
});

document.querySelector("#fare-clear")?.addEventListener("click", () => {
  window.LocationPickers?.["fare-from-picker"]?.clear();
  window.LocationPickers?.["fare-to-picker"]?.clear();
  clearEstimate();
  setError("");
});

document.querySelectorAll("[data-origin][data-destination]").forEach((button) => {
  button.addEventListener("click", async () => {
    setError("");
    try {
      const [from, to] = await Promise.all([
        findLocation(button.dataset.origin),
        findLocation(button.dataset.destination),
      ]);
      window.LocationPickers?.["fare-from-picker"]?.setValue(from);
      window.LocationPickers?.["fare-to-picker"]?.setValue(to);
      clearEstimate("Places selected. Choose Calculate Fare to see an estimate.");
    } catch (error) {
      setError(error.message || "Could not load this quick corridor.");
    }
  });
});

const activeFareSources = document.querySelector("#active-fare-sources");
if (activeFareSources) {
  fetch("/api/fares/active").then((response) => {
    if (!response.ok) throw new Error();
    return response.json();
  }).then(({ fares }) => {
    const references = [];
    for (const fare of fares) {
      const row = [...document.querySelectorAll("[data-fare-reference]")].find(
        (record) => record.dataset.fareReference === fare.mode,
      );
      if (!row) continue;
      row.cells[1].textContent = fare.model === "fixed"
        ? `${formatFare(fare.fixed_fare)} flat`
        : `${formatFare(fare.base_fare)} for the first ${fare.base_distance_km} km`;
      row.cells[2].textContent = fare.model === "fixed" ? "—" : `+${formatFare(fare.per_km_rate)} / km`;
      if (fare.ac_surcharge) row.cells[2].textContent += ` + ${formatFare(fare.ac_surcharge)} AC`;
      const lastUpdated = new Date(fare.verified_at);
      const date = lastUpdated.toLocaleDateString("en-PH", { timeZone: "Asia/Manila" });
      references.push(`${row.cells[0].textContent} · ${fare.source} · Updated ${date}`);
    }
    activeFareSources.textContent = references.join(" | ");
  }).catch(() => { activeFareSources.textContent = "Could not load the latest fare references."; });
}
