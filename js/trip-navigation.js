/* Road directions for the chosen itinerary. Live fixes stay in this browser. */
(() => {
  const EARTH_METERS = 6371000;
  const ROAD_SERVER = "https://routing.openstreetmap.de";
  const routeCache = new Map();
  let queue = Promise.resolve();
  let lastRequest = -Infinity;

  const radians = angle => angle * Math.PI / 180;
  const point = coords => ({ lat: coords.latitude, lng: coords.longitude });
  const fromGeoJSON = ([lng, lat]) => ({ lat, lng });

  function offset(origin, target) {
    return [
      radians(target.lng - origin.lng) * Math.cos(radians((target.lat + origin.lat) / 2)) * EARTH_METERS,
      radians(target.lat - origin.lat) * EARTH_METERS,
    ];
  }

  const distance = (a, b) => Math.hypot(...offset(a, b));
  const bearing = (a, b) => {
    const [east, north] = offset(a, b);
    return (Math.atan2(east, north) * 180 / Math.PI + 360) % 360;
  };

  function formatTime(minutes) {
    const rounded = Math.max(0, Math.round(minutes));
    const hours = Math.floor(rounded / 60);
    const remainder = rounded % 60;
    if (!hours) return rounded + (rounded === 1 ? " min" : " mins");
    return hours + (hours === 1 ? " hr" : " hrs") + (remainder ? " " + remainder + " mins" : "");
  }

  const formatDistance = meters => (meters / 1000).toFixed(1) + " km";
  const measure = (minutes, meters) => formatTime(minutes) + " · " + formatDistance(meters);
  const turnDistance = meters => meters < 1000 ? Math.round(meters) + " m" : formatDistance(meters);
  const arrivalTime = minutes => new Intl.DateTimeFormat("en-PH", {
    hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila",
  }).format(Date.now() + minutes * 60000);

  function instruction(step, destination) {
    const { type, modifier, exit } = step.maneuver;
    const street = step.name || step.ref;
    const onto = street ? " onto " + street : "";
    switch (type) {
      case "depart": return street ? "Head toward " + street : "Head along the route";
      case "arrive": return "Arrive at " + destination;
      case "roundabout":
      case "rotary":
      case "roundabout turn":
        return exit ? "Take exit " + exit + " at the roundabout" + onto : "Enter the roundabout" + onto;
      case "exit roundabout":
      case "exit rotary": return "Exit the roundabout" + onto;
      case "merge": return "Merge" + (modifier && modifier !== "straight" ? " " + modifier : "") + onto;
      case "fork": return "Keep " + (modifier?.includes("left") ? "left" : "right") + onto;
      case "on ramp":
      case "off ramp": return "Take the ramp" + onto;
      case "end of road":
      case "turn":
        if (modifier === "uturn") return "Make a U-turn" + onto;
        if (modifier && modifier !== "straight") return "Turn " + modifier + onto;
        break;
    }
    return street ? "Continue on " + street : "Continue along the route";
  }

  function loadRoad(points, walking, signal) {
    const profile = walking ? "foot" : "car";
    const coordinates = points.map(({lat, lng}) => lng.toFixed(6) + "," + lat.toFixed(6)).join(";");
    const key = profile + "/" + coordinates;
    if (routeCache.has(key)) return Promise.resolve(routeCache.get(key));
    const work = queue.then(async () => {
      signal.throwIfAborted();
      if (routeCache.has(key)) return routeCache.get(key);
      const delay = 1050 - (performance.now() - lastRequest);
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
      signal.throwIfAborted();
      lastRequest = performance.now();
      const params = new URLSearchParams({
        steps: "true", geometries: "geojson", overview: "full",
        radiuses: points.map(() => "125").join(";"),
      });
      const response = await fetch(ROAD_SERVER + "/routed-" + profile + "/route/v1/driving/" + coordinates + "?" + params, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(9000)]),
      });
      if (!response.ok) throw Error("Street routing unavailable");
      const {routes} = await response.json();
      const route = routes?.[0];
      if (!route?.geometry?.coordinates?.length || !route.legs?.some(leg => leg.steps?.length) ||
          !Number.isFinite(route.distance) || !Number.isFinite(route.duration)) {
        throw Error("No street path found");
      }
      if (routeCache.size >= 30) routeCache.delete(routeCache.keys().next().value);
      routeCache.set(key, route);
      return route;
    });
    queue = work.catch(() => {});
    return work;
  }

  async function loadLeg(leg, signal) {
    const walking = leg.type === "walk";
    const origin = walking ? leg.from : leg.boarding;
    const destination = walking ? leg.to : leg.dropoff;
    const stops = walking ? [origin, destination] : (leg.stops || [origin, destination]);
    const chunks = [];
    // Each request includes the same boundary stop as the next request.
    for (let first = 0; first < stops.length - 1; first += 19) {
      chunks.push(await loadRoad(stops.slice(first, first + 20), walking, signal));
    }
    if (!chunks.length) throw Error("Missing itinerary stops");
    const steps = [];
    const coordinates = [];
    chunks.forEach((chunk, index) => {
      coordinates.push(...chunk.geometry.coordinates.slice(index ? 1 : 0));
      chunk.legs.forEach((segment, segmentIndex) => {
        const first = index === 0 && segmentIndex === 0;
        const last = index === chunks.length - 1 && segmentIndex === chunk.legs.length - 1;
        for (const step of segment.steps) {
          const type = step.maneuver.type;
          if (type === "arrive" && !last) continue;
          if (type === "depart" && !first && !step.distance) continue;
          steps.push({
            title: !walking && steps.length === 0
              ? "Board " + leg.line_code + " at " + origin.name + " · " + instruction(step, destination.name)
              : instruction(step, destination.name),
            point: fromGeoJSON(step.maneuver.location),
            coordinates: step.geometry.coordinates,
            meters: step.distance,
            seconds: step.duration,
            arrow: type !== "depart" && step.maneuver.modifier?.includes("left") ? "←"
              : type !== "depart" && step.maneuver.modifier?.includes("right") ? "→" : "↑",
          });
        }
      });
    });
    return {
      coordinates, steps,
      meters: chunks.reduce((sum, chunk) => sum + chunk.distance, 0),
      minutes: chunks.reduce((sum, chunk) => sum + chunk.duration / 60, 0),
    };
  }

  function buildTrack(steps) {
    const segments = [];
    let traveled = 0;
    steps.forEach((step, index) => {
      step.start = traveled;
      const points = step.coordinates.map(fromGeoJSON);
      const lengths = points.slice(1).map((p, i) => distance(points[i], p));
      const total = lengths.reduce((sum, meters) => sum + meters, 0);
      if (total > 0) {
        lengths.forEach((length, i) => {
          if (!length) return;
          const meters = (length / total) * step.meters;
          segments.push({ a: points[i], b: points[i + 1], start: traveled, meters, index });
          traveled += meters;
        });
      }
      step.end = traveled;
    });
    return { steps, segments, meters: traveled };
  }

  function matchTrack(track, position, progress, forward, accuracy) {
    let best = null;
    for (const segment of track.segments) {
      if (segment.start + segment.meters < progress - 12 || segment.start > progress + forward) continue;
      const [east, north] = offset(segment.a, segment.b);
      const [x, y] = offset(segment.a, position);
      const part = Math.max(0, Math.min(1, (x * east + y * north) / (east ** 2 + north ** 2)));
      const side = Math.hypot(x - part * east, y - part * north);
      const meters = segment.start + part * segment.meters;
      if (meters < progress - 12 || meters > progress + forward || side > Math.max(24, accuracy * 1.4)) continue;
      if (!best || side < best.side - 2 || (Math.abs(side - best.side) < 2 && meters < best.meters)) {
        best = { meters, side, index: segment.index };
      }
    }
    return best;
  }

  function currentStep(track, progress) {
    return track.steps.findIndex(step => step.end > progress + 1);
  }

  function remainingMinutes(track, progress) {
    return track.steps.reduce((seconds, step) => {
      const length = step.end - step.start;
      if (length <= 0 || progress >= step.end) return seconds;
      const fraction = (step.end - Math.max(progress, step.start)) / length;
      return seconds + step.seconds * fraction + (progress <= step.start + 6 ? step.waitSeconds || 0 : 0);
    }, 0) / 60;
  }

  function create({ onGeometry, onPosition, onPreview, onClearPosition, onStateChange, describeRoute }) {
    const status = document.querySelector("#trip-navigation-status");
    const turn = document.querySelector("#trip-turn");
    const banner = document.querySelector("#trip-turn-banner");
    const turnLabel = document.querySelector("#trip-turn-distance");
    const following = document.querySelector("#trip-turn-following");
    const arrow = document.querySelector("#trip-turn-arrow");
    const footer = document.querySelector("#trip-live-bar");
    const liveTime = document.querySelector("#trip-live-time");
    const liveDistance = document.querySelector("#trip-live-distance");
    const overview = document.querySelector("#trip-step-summary");
    const credit = document.querySelector("#trip-routing-credit");
    const live = document.querySelector("#trip-live");
    const retry = document.querySelector("#trip-retry-directions");
    const previews = document.querySelector("#trip-preview");
    const previous = document.querySelector("#trip-turn-prev");
    const next = document.querySelector("#trip-turn-next");
    let selection;
    let request;
    let watch = null;
    let track = null;
    let shownSteps = [];
    let previewIndex = 0;
    let anchor = null;
    let progress = 0;
    let lastTimestamp = -Infinity;
    let active = false;
    let watchGeneration = 0;

    function setText(element, value) {
      if (element.textContent !== value) element.textContent = value;
    }

    function showTurn(step, label, nextStep) {
      banner.hidden = !step;
      if (!step) return;
      setText(turn, step.title);
      setText(turnLabel, label);
      setText(following, nextStep ? "Then: " + nextStep.title : "");
      following.hidden = !nextStep;
      setText(arrow, step.arrow || "↑");
    }

    function showPreview(pan = false) {
      const current = shownSteps[previewIndex];
      previews.hidden = !current;
      showTurn(current, current ? "Step " + (previewIndex + 1) + " of " + shownSteps.length : "",
        shownSteps[previewIndex + 1]);
      onPreview(current?.point, current ? previewIndex : -1, pan);
      if (!current) return;
      previous.disabled = previewIndex <= 0;
      next.disabled = previewIndex >= shownSteps.length - 1;
    }

    function syncButtons() {
      live.disabled = !track || active;
      onStateChange(!live.disabled, active, !retry.hidden);
    }

    function stopLive() {
      watchGeneration += 1;
      if (watch !== null) navigator.geolocation.clearWatch(watch);
      watch = null;
      anchor = null;
      active = false;
      footer.hidden = true;
      onClearPosition();
      showPreview();
      syncButtons();
    }

    function setLiveStatus(message, state) {
      status.dataset.state = state;
      setText(status, message);
    }

    function updateRemaining(minutes, meters) {
      setText(liveTime, formatTime(minutes));
      setText(liveDistance, formatDistance(meters) + " remaining · Arrival ~" + arrivalTime(minutes));
    }

    function updateOverview(route, minutes, meters) {
      const details = describeRoute(route);
      const estimate = [Number.isFinite(minutes) ? formatTime(minutes) : "Time unavailable",
        Number.isFinite(meters) ? formatDistance(meters) : ""].filter(Boolean).join(" · ");
      setText(overview, [details.codes, estimate, details.fare].join(" · "));
    }

    function acceptFix({ coords, timestamp }) {
      if (!active || !track || timestamp <= lastTimestamp) return;
      lastTimestamp = timestamp;
      if (![coords.latitude, coords.longitude, coords.accuracy].every(Number.isFinite) || coords.accuracy > 40) {
        setLiveStatus("Waiting for a more accurate GPS signal", "waiting");
        return;
      }
      const position = point(coords);
      if (!anchor) {
        anchor = { position, accuracy: coords.accuracy };
        onPosition(position, null);
        setLiveStatus("GPS ready · Waiting for movement", "waiting");
        return;
      }

      const moved = distance(anchor.position, position);
      const minimum = Math.max(8, (coords.accuracy + anchor.accuracy) * .7);
      if (moved < minimum || (coords.speed === 0 && moved < minimum * 2)) {
        setLiveStatus("Stationary · Waiting for movement", "waiting");
        return;
      }

      const heading = Number.isFinite(coords.heading) ? coords.heading : bearing(anchor.position, position);
      anchor = { position, accuracy: coords.accuracy };
      onPosition(position, heading);
      const match = matchTrack(track, position, progress, moved * 1.8 + Math.max(16, coords.accuracy), coords.accuracy);
      if (!match || match.meters < progress) {
        setLiveStatus("Off the planned path · Paused", "paused");
        return;
      }
      if (match.meters - progress < 2) {
        setLiveStatus("Waiting for forward movement", "waiting");
        return;
      }
      progress = match.meters;
      const left = track.meters - progress;
      if (left <= 10) {
        stopLive();
        showTurn({ title: "Arrived at " + selection.to.name }, "Destination reached");
        return;
      }
      const stepIndex = currentStep(track, progress);
      const step = track.steps[stepIndex];
      const upcoming = track.steps[stepIndex + 1] || step;
      const metersToTurn = Math.max(0, Math.round((step.end - progress) / 5) * 5);
      previews.hidden = true;
      showTurn(upcoming, "In " + turnDistance(metersToTurn), track.steps[stepIndex + 2]);
      onPreview(upcoming.point, -1, false);
      updateRemaining(remainingMinutes(track, progress), left);
      setLiveStatus("Following your movement", "moving");
    }

    function startLive() {
      if (!track || active) return;
      active = true;
      const generation = ++watchGeneration;
      progress = 0;
      lastTimestamp = -Infinity;
      anchor = null;
      previews.hidden = true;
      footer.hidden = false;
      showTurn(track.steps[0], "Start of route", track.steps[1]);
      onPreview(track.steps[0].point, -1, false);
      updateRemaining(remainingMinutes(track, 0), track.meters);
      setLiveStatus("Finding GPS · Waiting for movement", "waiting");
      syncButtons();
      document.querySelector("#trip-end-live").focus({ preventScroll: true });
      const pause = () => {
        if (generation !== watchGeneration) return;
        setLiveStatus("GPS unavailable · Paused", "paused");
        showPreview();
      };
      try {
        watch = navigator.geolocation.watchPosition(fix => {
          if (generation === watchGeneration) acceptFix(fix);
        }, pause, { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 });
      } catch (_) {
        pause();
      }
    }

    async function select(route, force = false) {
      if (selection === route && !force) return;
      request?.abort();
      stopLive();
      selection = route;
      track = null;
      shownSteps = [];
      previewIndex = 0;
      retry.hidden = true;
      credit.hidden = !route;
      syncButtons();
      showPreview();
      if (!route) return;
      updateOverview(route, route.summary.duration_min, route.summary.distance_m);
      const job = new AbortController();
      request = job;

      const parts = [];
      const steps = [];
      let failed = false;
      for (const leg of route.legs) {
        if (job.signal.aborted) return;
        if (!leg.distance_m) {
          parts.push(null);
          continue;
        }
        try {
          const part = await loadLeg(leg, job.signal);
          if (part.steps.length) part.steps[0].waitSeconds = (leg.expected_wait_min || 0) * 60;
          parts.push(part);
          steps.push(...part.steps);
        } catch (_) {
          if (job.signal.aborted) return;
          failed = true;
          parts.push(null);
          const from = leg.from || leg.boarding;
          const to = leg.to || leg.dropoff;
          const title = leg.type === "walk" ? "Walk from " + from.name : "Board " + leg.line_code + " at " + from.name;
          steps.push({ title: title + " toward " + to.name, point: from });
        }
      }
      if (job.signal.aborted) return;
      onGeometry(route, parts, steps);
      shownSteps = steps;
      showPreview();
      if (!failed && steps.length) {
        track = buildTrack(steps);
        if (!track.meters) track = null;
      }
      if (track) {
        updateOverview(route, remainingMinutes(track, 0), track.meters);
      } else {
        updateOverview(route, route.summary.duration_min, route.summary.distance_m);
        retry.hidden = false;
      }
      syncButtons();
    }

    live.addEventListener("click", startLive);
    document.querySelector("#trip-end-live").addEventListener("click", () => {
      stopLive();
      live.focus({ preventScroll: true });
    });
    previous.addEventListener("click", () => { if (previewIndex > 0) { previewIndex -= 1; showPreview(true); } });
    next.addEventListener("click", () => { if (previewIndex < shownSteps.length - 1) { previewIndex += 1; showPreview(true); } });
    retry.addEventListener("click", () => select(selection, true));
    window.addEventListener("pagehide", stopLive);
    return {
      select,
      getPreviewIndex: () => previewIndex,
      previewStep(index) {
        if (active || !shownSteps[index]) return;
        previewIndex = index;
        showPreview(true);
      },
    };
  }

  globalThis.TripNavigation = { create, measure, formatTime, formatDistance, turnDistance };
})();
