/**
 * user-soft.js — Guest-first session helper
 * =========================================
 * Public pages work with NO account.
 * Login is only needed for realtime reports (and staff tools).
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
        accountLink.href = "RouteAdminDashboard.html";
        accountLink.textContent = "Route admin";
      } else if (user.role === "system_admin") {
        accountLink.href = "AdminDashboard.html";
        accountLink.textContent = "System admin";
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

  function paintAvatar(el, nextUser) {
    if (!el) return;
    if (nextUser && nextUser.avatar_url) {
      el.classList.add("has-photo");
      el.replaceChildren();
      const img = document.createElement("img");
      img.src = nextUser.avatar_url;
      img.alt = "";
      el.appendChild(img);
      return;
    }
    el.classList.remove("has-photo");
    el.textContent = (nextUser && nextUser.initials) || "??";
  }

  window.biyaheroPaintAvatar = paintAvatar;

  if (user) {
    avatarEls.forEach((el) => paintAvatar(el, user));
    nameEls.forEach((el) => {
      el.textContent = user.fullname || "";
    });
    window.biyaheroUser = user;
  } else {
    avatarEls.forEach((el) => {
      el.classList.remove("has-photo");
      el.textContent = "G";
    });
    nameEls.forEach((el) => {
      el.textContent = "Guest";
    });
    window.biyaheroUser = null;
  }

  // Guest: header button = Login (optional). Logged-in: Log out.
  document.querySelectorAll(".btn-logout").forEach((btn) => {
    const label = btn.querySelector("[data-session-action]") ||
      (btn.matches("[data-session-action]") ? btn : null);
    if (!signedIn) {
      btn.setAttribute("aria-label", "Login");
      btn.title = "Login to your account";
      if (label) label.textContent = "Login";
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
        window.location.href = data.redirect || "/";
      } catch (_) {
        sessionStorage.removeItem("biyahero_user");
        window.location.href = "/";
      }
    });
  });
  return verifiedUser;
})();
