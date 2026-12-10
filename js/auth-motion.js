/**
 * auth-motion.js — Purposeful motion for Biyahero auth pages
 * (html/login.html, html/signup.html, html/commuter-signup.html)
 * Uses Web Animations API + CSS transitions (zero CSS @keyframes / @media).
 * Honors prefers-reduced-motion via matchMedia with an intentional fallback.
 */
(function () {
  const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const isReducedMotion = () => reducedMotionQuery.matches;

  function syncReducedMotionClass() {
    document.body.classList.toggle("auth-reduced-motion", isReducedMotion());
  }
  syncReducedMotionClass();
  reducedMotionQuery.addEventListener?.("change", syncReducedMotionClass);

  const EASE_OUT_EXPO = "cubic-bezier(0.16, 1, 0.3, 1)";
  const EASE_SNAPPY = "cubic-bezier(0.22, 1, 0.36, 1)";

  // 1. Focal moment: Transit arrival sequence on page entry.
  // Content stays visible by default in CSS so failed scripts never hide the page.
  function runArrivalSequence() {
    if (isReducedMotion() || typeof Element.prototype.animate !== "function") return;

    const storyItems = document.querySelectorAll(
      ".auth-story__title, .auth-story__lead, .auth-benefits li, .auth-story__cta-row, .auth-left > *"
    );
    const panel = document.querySelector(".auth-panel, .auth-card");

    storyItems.forEach((el, idx) => {
      el.animate(
        [
          { opacity: 0.01, transform: "translateY(14px)" },
          { opacity: 1, transform: "translateY(0)" },
        ],
        {
          duration: 480,
          delay: Math.min(idx * 60, 260),
          easing: EASE_OUT_EXPO,
          fill: "backwards",
        }
      );
    });

    if (panel) {
      panel.animate(
        [
          { opacity: 0.01, transform: "translateY(18px) scale(0.985)" },
          { opacity: 1, transform: "translateY(0) scale(1)" },
        ],
        {
          duration: 540,
          delay: 75,
          easing: EASE_OUT_EXPO,
          fill: "backwards",
        }
      );
    }
  }

  // 2. Password visibility icon micro-motion (login + commuter-signup).
  function wirePasswordToggleMotion() {
    const pairs = [
      ["toggle-password", "eye-icon"],
      ["toggle-pw", "eye-icon"],
      ["toggle-confirm", "eye-icon-confirm"],
    ];

    pairs.forEach(([btnId, iconId]) => {
      const toggleBtn = document.getElementById(btnId);
      const eyeIcon = document.getElementById(iconId);
      if (!toggleBtn || !eyeIcon) return;

      toggleBtn.addEventListener("click", () => {
        if (isReducedMotion() || typeof eyeIcon.animate !== "function") return;
        eyeIcon.animate(
          [
            { transform: "scale(0.76) rotate(-12deg)", opacity: 0.5 },
            { transform: "scale(1) rotate(0deg)", opacity: 1 },
          ],
          { duration: 180, easing: EASE_SNAPPY }
        );
      });
    });
  }

  // 3. Signup page continuity: hovering the primary commuter CTA highlights
  //    the commuter account summary row so cause and action feel linked.
  function wireSignupActionLink() {
    const primaryCta = document.querySelector(".auth-actions-stack .auth-submit");
    const summaryRow = document.querySelector(".auth-account-row");
    if (!primaryCta || !summaryRow) return;

    const activate = () => summaryRow.classList.add("is-highlighted");
    const deactivate = () => summaryRow.classList.remove("is-highlighted");

    primaryCta.addEventListener("mouseenter", activate);
    primaryCta.addEventListener("mouseleave", deactivate);
    primaryCta.addEventListener("focus", activate);
    primaryCta.addEventListener("blur", deactivate);
  }

  // 4. Error feedback choreography (called by login-auth.js when an error appears).
  window.BiyaheroAuthMotion = {
    shakeError(errorEl, panelEl) {
      if (isReducedMotion() || typeof Element.prototype.animate !== "function") return;

      if (errorEl) {
        errorEl.animate(
          [
            { opacity: 0, transform: "translateY(-4px)" },
            { opacity: 1, transform: "translateY(0)" },
          ],
          { duration: 200, easing: EASE_OUT_EXPO }
        );
      }

      const target = panelEl || document.querySelector(".auth-panel, .auth-card");
      if (target) {
        target.animate(
          [
            { transform: "translateX(0)" },
            { transform: "translateX(-6px)" },
            { transform: "translateX(5px)" },
            { transform: "translateX(-3px)" },
            { transform: "translateX(0)" },
          ],
          { duration: 300, easing: "ease-out" }
        );
      }
    },
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      runArrivalSequence();
      wirePasswordToggleMotion();
      wireSignupActionLink();
    });
  } else {
    runArrivalSequence();
    wirePasswordToggleMotion();
    wireSignupActionLink();
  }
})();
