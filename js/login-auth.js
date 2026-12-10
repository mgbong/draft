/**
 * login-auth.js
 * Authenticates the user against the Flask backend (/api/login)
 * and redirects to the role-appropriate dashboard on success.
 */

const loginForm     = document.querySelector("#login-form");
const loginEmail    = document.querySelector("#login-email");
const loginPassword = document.querySelector("#login-password");
const loginError    = document.querySelector("#login-error");
const submitBtn     = loginForm?.querySelector('[type="submit"]');

const defaultSubmitHtml = submitBtn ? submitBtn.innerHTML : 'Log in <i class="ri-arrow-right-line" aria-hidden="true"></i>';

function setError(msg) {
  if (!loginError) return;
  loginError.textContent = msg;
  loginError.classList.add("visible");
  window.BiyaheroAuthMotion?.shakeError(loginError, document.querySelector(".auth-panel"));
}

function clearError() {
  if (!loginError) return;
  loginError.textContent = "";
  loginError.classList.remove("visible");
}

loginEmail?.addEventListener("input", () => {
  loginEmail.classList.remove("input-error");
  clearError();
});

loginPassword?.addEventListener("input", () => {
  loginPassword.classList.remove("input-error");
  clearError();
});

loginForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearError();

  const email    = loginEmail.value.trim().toLowerCase();
  const password = loginPassword.value;

  if (!email || !password) {
    setError("Enter your email or username and password.");
    return;
  }

  // Disable the button while the request is in flight
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.classList.add("is-loading");
    submitBtn.textContent = "Logging in…";
  }

  try {
    const res  = await fetch("/api/login", {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ email, password }),
    });

    const data = await res.json();

    if (data.ok) {
      // Honor ?next= (reports / save-route) and Plan Trip from/to/save query
      const params = new URLSearchParams(window.location.search);
      const next = params.get("next");
      const returnTo = next?.startsWith("/") ? new URL(next, window.location.origin) : null;
      const staffHome = (url) => {
        // Always open staff desks on Overview (never leftover Settings).
        try {
          const target = new URL(url, window.location.origin);
          if (/AdminDashboard\.html|RouteAdminDashboard\.html|staff-route-desk\.html$/i.test(target.pathname)) {
            target.hash = "overview";
          }
          return target.pathname + target.search + target.hash;
        } catch {
          return url;
        }
      };
      if (data.role !== "passenger") {
        window.location.href = staffHome(data.redirect);
      } else if (returnTo?.origin === window.location.origin) {
        window.location.href = returnTo.href;
      } else if (params.get("from") || params.get("to") || params.get("save")) {
        const q = new URLSearchParams();
        ["from", "to", "save"].forEach((k) => {
          if (params.get(k)) q.set(k, params.get(k));
        });
        window.location.href = `/html/plan-trip.html?${q.toString()}`;
      } else {
        window.location.href = data.redirect;
      }
    } else {
      loginEmail.classList.add("input-error");
      loginPassword.classList.add("input-error");
      setError(data.error || "Email address or password is incorrect.");
    }
  } catch (err) {
    setError("Could not connect to the server. Please try again.");
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.classList.remove("is-loading");
      submitBtn.innerHTML = defaultSubmitHtml;
    }
  }
});
