/**
 * location-search.js — Location autocomplete (data layer + UI)
 * ============================================================
 * Layers:
 *   Data  → searchLocations(), reverseGeocode(), saveRecent(), getRecents()
 *   UI    → initLocationPicker() for each [data-location-picker]
 *
 * Public API on each picker:
 *   getSelected(), setValue(loc), clear(), setError(msg), clearError()
 *
 * Events (bubble): location-selected, location-cleared
 */

const TYPE_ICONS = {
  landmark: "ri-map-pin-2-line",
  terminal: "ri-bus-line",
  barangay: "ri-community-line",
  current: "ri-crosshair-2-line",
  map: "ri-map-pin-add-line",
};

// Must match services/trip_coverage.TRIP_CITIES (Naga → Mandaue corridor).
const LOCATION_CITIES = [
  "City of Naga",
  "San Fernando",
  "Minglanilla",
  "Talisay City",
  "Cebu City",
  "Mandaue City",
];

const DEBOUNCE_MS = 350;
const RECENT_KEY = "biyahero_recent_places";
const RECENT_MAX = 5;

const _cache = new Map();

/** Data: search local catalog (Plan Trip + Fare Guide). API already covers the corridor. */
async function searchLocations(q) {
  const key = (q || "").trim().toLowerCase();
  if (_cache.has(key)) return { ok: true, results: _cache.get(key), error: null };

  try {
    const res = await fetch(`/api/locations?q=${encodeURIComponent(key)}&limit=30`, {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) {
      return { ok: false, results: [], error: "Could not search right now. Try again." };
    }
    const data = await res.json();
    // Trust the server list — do not drop City of Naga / San Fernando / new Active stops.
    const results = data.ok ? (data.results || []) : [];
    if (results.length) {
      if (_cache.size >= 50) _cache.delete(_cache.keys().next().value);
      _cache.set(key, results);
    }
    return { ok: true, results, error: null };
  } catch (_) {
    return { ok: false, results: [], error: "No internet. Check your connection and try again." };
  }
}

function clearLocationCache() {
  _cache.clear();
}

/** Data: look up a coordinate in the local trip catalog. */
async function reverseGeocode(lat, lng) {
  try {
    const res = await fetch(
      `/api/geocode/reverse?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`,
      { credentials: "same-origin" }
    );
    const data = await res.json();
    if (!data.ok) return null;
    return data.place;
  } catch (_) {
    return null;
  }
}

function getRecents() {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
  } catch (_) {
    return [];
  }
}

function saveRecent(loc) {
  if (!loc?.name || loc.type === "current" || loc.type === "map") return;
  const list = getRecents().filter((r) => r.name !== loc.name);
  list.unshift({
    name: loc.name,
    type: loc.type || "landmark",
    city: loc.city || "",
    barangay: loc.barangay || "",
    lat: loc.lat,
    lng: loc.lng,
  });
  localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX)));
}

function buildDropdown(results, onSelect, highlightText, emptyMsg) {
  const ul = document.createElement("ul");
  ul.className = "loc-dropdown";
  ul.setAttribute("role", "listbox");

  if (!results.length) {
    const li = document.createElement("li");
    li.className = "loc-dropdown__empty";
    li.innerHTML = '<i class="ri-search-line" aria-hidden="true"></i> ';
    li.append(emptyMsg || `No places found for "${highlightText}".`);
    ul.appendChild(li);
    return ul;
  }

  const grouped = new Map();
  results.forEach((loc) => {
    const city = loc.city || "Saved";
    if (!grouped.has(city)) grouped.set(city, []);
    grouped.get(city).push(loc);
  });

  const cityOrder = [
    ...LOCATION_CITIES,
    ...[...grouped.keys()].filter((city) => !LOCATION_CITIES.includes(city)),
  ];
  for (const city of cityOrder) {
    const locs = grouped.get(city);
    if (!locs?.length) continue;
    const group = document.createElement("li");
    group.className = "loc-dropdown__group";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", city);

    const cityLabel = document.createElement("span");
    cityLabel.className = "loc-dropdown__city";
    cityLabel.innerHTML = '<i class="ri-building-2-line" aria-hidden="true"></i> ';
    cityLabel.append(city);
    group.appendChild(cityLabel);

    locs.forEach((loc) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "loc-dropdown__item";
      item.setAttribute("role", "option");

      item.innerHTML = `
        <span class="loc-dropdown__icon"><i aria-hidden="true"></i></span>
        <span class="loc-dropdown__text">
          <span class="loc-dropdown__name"></span>
          <span class="loc-dropdown__meta"></span>
        </span>
      `;
      item.querySelector("i").className = Object.hasOwn(TYPE_ICONS, loc.type)
        ? TYPE_ICONS[loc.type] : "ri-map-pin-line";
      item.querySelector(".loc-dropdown__name").textContent = loc.name;
      const type = loc.type === "terminal" ? "terminal" : "stop";
      item.querySelector(".loc-dropdown__meta").textContent = [loc.barangay || loc.address, type]
        .filter(Boolean).join(" • ");

      item.addEventListener("mousedown", event => event.preventDefault());
      item.addEventListener("click", () => onSelect(loc));

      group.appendChild(item);
    });

    ul.appendChild(group);
  }

  return ul;
}

function initLocationPicker(wrapper) {
  const input = wrapper.querySelector("[data-location-input]");
  const hiddenInput = wrapper.querySelector("[data-location-value]");
  const errorEl =
    wrapper.querySelector("[data-location-error]") ||
    wrapper.parentElement?.querySelector("[data-location-error]");

  if (!input) return null;

  let selectedLoc = null;
  let dropdown = null;
  let debounceTimer = null;
  let requestId = 0;
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-haspopup", "listbox");
  input.setAttribute("role", "combobox");

  function setError(msg) {
    input.classList.add("loc-input--error");
    if (errorEl) {
      errorEl.textContent = msg;
      errorEl.hidden = false;
    }
  }

  function clearError() {
    input.classList.remove("loc-input--error");
    if (errorEl) {
      errorEl.textContent = "";
      errorEl.hidden = true;
    }
  }

  function closeDropdown() {
    dropdown?.remove();
    dropdown = null;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-controls");
  }

  function openDropdown(results, emptyMsg) {
    closeDropdown();
    dropdown = buildDropdown(results, selectLoc, input.value, emptyMsg);
    dropdown.id = `${input.id}-locations`;
    input.setAttribute("aria-controls", dropdown.id);
    input.setAttribute("aria-expanded", "true");
    wrapper.appendChild(dropdown);
  }

  function selectLoc(loc) {
    requestId += 1;
    selectedLoc = loc;
    input.value = loc.name;
    if (hiddenInput) hiddenInput.value = loc.name;
    wrapper.dataset.lat = loc.lat;
    wrapper.dataset.lng = loc.lng;
    wrapper.dataset.name = loc.name;
    clearError();
    closeDropdown();
    try { saveRecent(loc); } catch (_) { /* Storage may be disabled. */ }
    wrapper.dispatchEvent(new CustomEvent("location-selected", { bubbles: true, detail: loc }));
  }

  function clearPicker() {
    requestId += 1;
    selectedLoc = null;
    input.value = "";
    if (hiddenInput) hiddenInput.value = "";
    delete wrapper.dataset.lat;
    delete wrapper.dataset.lng;
    delete wrapper.dataset.name;
    clearError();
    closeDropdown();
    wrapper.dispatchEvent(new CustomEvent("location-cleared", { bubbles: true }));
  }

  async function showMatches() {
    const q = input.value.trim();
    const request = ++requestId;
    const { ok, results, error } = await searchLocations(q);
    if (request !== requestId || input.value.trim() !== q || selectedLoc || document.activeElement !== input) return;
    openDropdown(ok ? results : [], ok
      ? (results.length ? null : "No listed places found. Try a different name or pick on the map.")
      : error);
  }

  input.addEventListener("input", () => {
    clearTimeout(debounceTimer);
    requestId += 1;
    closeDropdown();

    if (selectedLoc && input.value !== selectedLoc.name) {
      selectedLoc = null;
      if (hiddenInput) hiddenInput.value = "";
      delete wrapper.dataset.lat;
      delete wrapper.dataset.lng;
      delete wrapper.dataset.name;
      wrapper.dispatchEvent(new CustomEvent("location-cleared", { bubbles: true }));
    }

    debounceTimer = setTimeout(showMatches, DEBOUNCE_MS);
  });

  function browseMatches() {
    clearTimeout(debounceTimer);
    if (!selectedLoc && !dropdown) showMatches();
  }
  input.addEventListener("focus", browseMatches);
  input.addEventListener("click", browseMatches);

  wrapper.addEventListener("focusout", event => {
    if (!wrapper.contains(event.relatedTarget)) closeDropdown();
  });

  wrapper.addEventListener("keydown", event => {
    if (event.key === "Escape" && dropdown) {
      event.preventDefault();
      input.focus();
      requestId += 1;
      closeDropdown();
      return;
    }
    if (!dropdown) {
      if (event.key === "ArrowDown" && event.target === input && !selectedLoc) {
        event.preventDefault();
        browseMatches();
      }
      return;
    }
    const items = [...dropdown.querySelectorAll(".loc-dropdown__item")];
    const index = items.indexOf(document.activeElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = event.key === "ArrowDown" ? index + 1 : index - 1;
      (items[next] || (event.key === "ArrowDown" ? items[0] : items.at(-1)))?.focus();
    }
    if (event.key === "Enter" && event.target === input) {
      const exact = items.filter(item => item.querySelector(".loc-dropdown__name").textContent.toLowerCase()
        === input.value.trim().toLowerCase());
      if (exact.length === 1) {
        event.preventDefault();
        exact[0].click();
      }
    }
  });

  const api = {
    getSelected: () => selectedLoc,
    setValue: (loc) => selectLoc(loc),
    clear: () => clearPicker(),
    setError,
    clearError,
  };

  wrapper._locationPicker = api;
  return api;
}

window.LocationSearch = {
  searchLocations,
  reverseGeocode,
  getRecents,
  saveRecent,
  clearLocationCache,
};

window.LocationPickers = {};
document.querySelectorAll("[data-location-picker]").forEach((wrapper) => {
  const id = wrapper.id || wrapper.dataset.locationPicker;
  const api = initLocationPicker(wrapper);
  if (id && api) window.LocationPickers[id] = api;
});
