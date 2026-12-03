/**
 * user-soft.js — Guest-first session helper
 * =========================================
 * Public pages work with NO account.
 * Log in / Sign up is only needed for realtime reports (and staff tools).
 * Does NOT redirect guests to login.
 */

const commuterNavigation = document.querySelector(".commuter-navigation");
if (commuterNavigation) {
  const mobile = window.matchMedia("(max-width: 767px)");
  function sizeCommuterNavigation() {
    commuterNavigation.classList.toggle("is-collapsible", mobile.matches);
    commuterNavigation.open = !mobile.matches;
  }
  mobile.addEventListener("change", sizeCommuterNavigation);
  sizeCommuterNavigation();
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) location.reload();
  });
}

window.biyaheroSessionReady = (async function () {
  let user = null;
  let verifiedUser = null;

  try {
    const res = await fetch("/api/me", { credentials: "same-origin" });
    if (res.ok) {
      const data = await res.json();
      if (data.ok) {
        user = verifiedUser = data;
      }
    }
    try {
      if (user) sessionStorage.setItem("biyahero_user", JSON.stringify(user));
      else sessionStorage.removeItem("biyahero_user");
    } catch (_) {
      // The live session also works when browser storage is blocked.
    }
  } catch (_) {
    try {
      user = JSON.parse(sessionStorage.getItem("biyahero_user"));
    } catch (_) {
      // Keep public pages usable when the session check fails.
    }
  }

  const signedIn = Boolean(user && ["passenger", "route_admin", "system_admin"].includes(user.role));

  if (signedIn) {
    document.querySelectorAll(".sm-user[hidden]").forEach((chip) => {
      chip.hidden = false;
    });
    document.querySelectorAll("template[data-account-nav]").forEach((template) => {
      const links = template.content.cloneNode(true);
      const accountLink = links.querySelector("a");
      if (user.role === "route_admin") {
        accountLink.href = "staff-route-desk.html";
        accountLink.textContent = "Route desk";
      } else if (user.role === "system_admin") {
        accountLink.href = "system-admin.html";
        accountLink.textContent = "System admin";
        if (user.can_manage_routes) {
          const routeLink = accountLink.cloneNode(true);
          routeLink.href = "staff-route-desk.html";
          routeLink.textContent = "Route desk";
          links.append(routeLink);
        }
      } else {
        const dashboard = accountLink.cloneNode(false);
        dashboard.href = "CommuterDashboard.html";
        dashboard.textContent = "Dashboard";
        dashboard.classList.remove("is-active");
        dashboard.removeAttribute("aria-current");
        links.prepend(dashboard);
      }
      template.replaceWith(links);
    });
  }

  const avatarEls = document.querySelectorAll(".user-avatar");
  const nameEls = document.querySelectorAll(".user-name");

  if (user) {
    avatarEls.forEach((el) => {
      el.textContent = user.initials || "??";
    });
    nameEls.forEach((el) => {
      el.textContent = user.fullname || "";
    });
    window.biyaheroUser = user;
  } else {
    avatarEls.forEach((el) => {
      el.textContent = "G";
    });
    nameEls.forEach((el) => {
      el.textContent = "Guest";
    });
    window.biyaheroUser = null;
  }

  // Guest: header button = Log in (optional). Logged-in: Log out.
  document.querySelectorAll(".btn-logout").forEach((btn) => {
    const label = btn.querySelector("[data-session-action]") ||
      (btn.matches("[data-session-action]") ? btn : null);
    if (!signedIn) {
      btn.setAttribute("aria-label", "Log in");
      btn.title = "Log in to your account";
      const icon = btn.querySelector("i");
      if (icon) {
        icon.className = "ri-login-box-line";
      }
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        const next = encodeURIComponent(
          window.location.pathname + window.location.search
        );
        window.location.href = `/html/login.html?next=${next}`;
      });
      return;
    }

    btn.setAttribute("aria-label", "Log out");
    if (label) label.textContent = "Log out";
    const icon = btn.querySelector("i");
    if (icon) icon.className = "ri-logout-box-r-line";
    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      try {
        const res = await fetch("/api/logout", {
          method: "POST",
          credentials: "same-origin",
        });
        const data = await res.json();
        sessionStorage.removeItem("biyahero_user");
        window.location.href = data.redirect || "/html/dashboard.html";
      } catch (_) {
        sessionStorage.removeItem("biyahero_user");
        window.location.href = "/html/dashboard.html";
      }
    });
  });
  return verifiedUser;
})();
