(() => {
  const form = document.querySelector("#landing-route-search");
  const origin = document.querySelector("#landing-origin");
  const destination = document.querySelector("#landing-destination");
  const options = document.querySelector("#landing-place-options");
  const message = document.querySelector("#landing-search-message");
  const swap = document.querySelector("#landing-swap");
  if (!form || !origin || !destination || !options || !window.LocationSearch) return;

  let lookupTimer;
  let lookupVersion = 0;

  function announce(text) {
    message.textContent = text;
  }

  async function suggest(input) {
    const query = input.value.trim();
    const version = ++lookupVersion;
    if (query.length < 2) return;

    const { ok, results } = await window.LocationSearch.searchLocations(query);
    if (!ok || version !== lookupVersion || input.value.trim() !== query) return;
    options.replaceChildren(...results.map(place => {
      const option = document.createElement("option");
      option.value = place.name;
      return option;
    }));
  }

  for (const input of [origin, destination]) {
    input.addEventListener("input", () => {
      announce("");
      clearTimeout(lookupTimer);
      lookupTimer = setTimeout(() => suggest(input), 220);
    });
  }

  swap?.addEventListener("click", () => {
    const oldOrigin = origin.value;
    origin.value = destination.value;
    destination.value = oldOrigin;
    origin.focus();
    announce("Origin and destination swapped.");
  });

  document.querySelectorAll(".landing-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      origin.value = chip.dataset.origin || "";
      destination.value = chip.dataset.destination || "";
      announce("Route added. Choose Find Route to see the trip.");
    });
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    announce("");
    const fromQuery = origin.value.trim();
    const toQuery = destination.value.trim();
    if (!fromQuery || !toQuery) {
      announce("Add both a starting point and destination.");
      (!fromQuery ? origin : destination).focus();
      return;
    }

    const submit = form.querySelector(".landing-find");
    submit.disabled = true;
    submit.setAttribute("aria-busy", "true");
    const originalLabel = submit.innerHTML;
    submit.innerHTML = '<i class="ri-loader-4-line" aria-hidden="true"></i> Finding places…';
    try {
      const [from, to] = await Promise.all([
        window.LocationSearch.searchLocations(fromQuery),
        window.LocationSearch.searchLocations(toQuery),
      ]);
      if (!from.ok || !to.ok) {
        announce("We could not look up places right now. Try again.");
        return;
      }

      const fromPlace = from.results.find(place => place.name.trim().toLowerCase() === fromQuery.toLowerCase());
      const toPlace = to.results.find(place => place.name.trim().toLowerCase() === toQuery.toLowerCase());
      if (!fromPlace || !toPlace) {
        announce("Choose a place from the suggestions, or try a nearby landmark.");
        (!fromPlace ? origin : destination).focus();
        return;
      }
      if (fromPlace.name === toPlace.name) {
        announce("Choose two different places for your trip.");
        destination.focus();
        return;
      }

      const params = new URLSearchParams({ from: fromPlace.name, to: toPlace.name, search: "1" });
      window.location.href = `${form.action}?${params.toString()}`;
    } catch (_) {
      announce("We could not look up places right now. Try again.");
    } finally {
      submit.disabled = false;
      submit.removeAttribute("aria-busy");
      submit.innerHTML = originalLabel;
    }
  });
})();
