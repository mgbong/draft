/**
 * landing-motion.js — Smooth 60fps GPU-composited hero choreography for index.html
 * Uses transform & opacity only (no filter: blur or backdrop repaints).
 * Zero CSS @keyframes / @media; honors prefers-reduced-motion via matchMedia.
 */
(function () {
  const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const isReducedMotion = () => reducedMotionQuery.matches;

  function syncReducedMotionClass() {
    document.body.classList.toggle("landing-reduced-motion", isReducedMotion());
  }
  syncReducedMotionClass();
  reducedMotionQuery.addEventListener?.("change", syncReducedMotionClass);

  const EASE_OUT_EXPO = "cubic-bezier(0.16, 1, 0.3, 1)";
  const EASE_OVERSHOOT = "cubic-bezier(0.34, 1.45, 0.64, 1)";
  const EASE_SNAPPY = "cubic-bezier(0.22, 1, 0.36, 1)";

  // 1. Focal moment: Crisp GPU-only arrival choreography (transform + opacity only).
  function runHeroArrival() {
    if (
      isReducedMotion() ||
      document.visibilityState !== "visible" ||
      typeof Element.prototype.animate !== "function"
    ) {
      return;
    }

    const header = document.querySelector(".landing-header");
    const title = document.getElementById("hero-title");
    const accentWord = title?.querySelector("span");
    const desc = document.querySelector(".hero-description");
    const searchBar = document.getElementById("landing-route-search");
    const popularLabel = document.querySelector(".landing-popular-label");
    const chips = document.querySelectorAll(".landing-chip");
    const guestCta = document.querySelector(".landing-guest");

    requestAnimationFrame(() => {
      if (header) {
        header.animate(
          [
            { opacity: 0.4, transform: "translate3d(0, -12px, 0)" },
            { opacity: 1, transform: "translate3d(0, 0, 0)" },
          ],
          { duration: 420, easing: EASE_OUT_EXPO }
        );
      }

      if (title) {
        title.animate(
          [
            { opacity: 0.05, transform: "translate3d(0, 26px, 0) scale(0.97)" },
            { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
          ],
          { duration: 560, easing: EASE_OUT_EXPO }
        );
      }

      if (accentWord) {
        accentWord.style.display = "inline-block";
        accentWord.animate(
          [
            { transform: "translate3d(0, 8px, 0) scale(0.86)" },
            { transform: "translate3d(0, -2px, 0) scale(1.05)", offset: 0.65 },
            { transform: "translate3d(0, 0, 0) scale(1)" },
          ],
          { duration: 540, delay: 140, easing: EASE_OUT_EXPO }
        );
      }

      if (desc) {
        desc.animate(
          [
            { opacity: 0.05, transform: "translate3d(0, 16px, 0)" },
            { opacity: 1, transform: "translate3d(0, 0, 0)" },
          ],
          { duration: 480, delay: 100, easing: EASE_OUT_EXPO }
        );
      }

      if (searchBar) {
        searchBar.animate(
          [
            { opacity: 0.1, transform: "translate3d(0, 28px, 0) scale(0.96)" },
            { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
          ],
          { duration: 580, delay: 150, easing: EASE_OUT_EXPO }
        );

        // One-shot GPU-composited light sweep across the search card.
        const sheen = document.createElement("span");
        sheen.className = "landing-search__sheen";
        sheen.setAttribute("aria-hidden", "true");
        searchBar.appendChild(sheen);
        const sweep = sheen.animate(
          [
            { transform: "translate3d(-120%, 0, 0) skewX(-20deg)", opacity: 0 },
            { transform: "translate3d(30%, 0, 0) skewX(-20deg)", opacity: 0.45, offset: 0.45 },
            { transform: "translate3d(260%, 0, 0) skewX(-20deg)", opacity: 0 },
          ],
          { duration: 760, delay: 320, easing: EASE_OUT_EXPO }
        );
        sweep.onfinish = () => sheen.remove();
      }

      if (popularLabel) {
        popularLabel.animate(
          [
            { opacity: 0.05, transform: "translate3d(0, 10px, 0)" },
            { opacity: 1, transform: "translate3d(0, 0, 0)" },
          ],
          { duration: 380, delay: 250, easing: EASE_OUT_EXPO }
        );
      }

      chips.forEach((chip, idx) => {
        chip.animate(
          [
            { opacity: 0.05, transform: "translate3d(0, 14px, 0) scale(0.92)" },
            { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
          ],
          {
            duration: 420,
            delay: 260 + Math.min(idx * 45, 180),
            easing: EASE_OVERSHOOT,
          }
        );
      });

      if (guestCta) {
        guestCta.animate(
          [
            { opacity: 0.05, transform: "translate3d(0, 14px, 0) scale(0.94)" },
            { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
          ],
          { duration: 440, delay: 380, easing: EASE_OUT_EXPO }
        );
      }
    });
  }

  // 2. Swap button 180-degree spin + paired field cross-glide.
  function wireSwapMotion() {
    const swapBtn = document.getElementById("landing-swap");
    const swapIcon = swapBtn?.querySelector("i");
    const originCopy = document.querySelector(".landing-origin .landing-field-copy");
    const destCopy = document.querySelector(".landing-destination .landing-field-copy");
    if (!swapBtn) return;

    swapBtn.addEventListener("click", () => {
      if (isReducedMotion() || typeof Element.prototype.animate !== "function") return;

      swapBtn.animate(
        [
          { transform: "scale(0.9)" },
          { transform: "scale(1.08)", offset: 0.55 },
          { transform: "scale(1)" },
        ],
        { duration: 280, easing: EASE_OVERSHOOT }
      );

      swapIcon?.animate(
        [
          { transform: "rotate(0deg)" },
          { transform: "rotate(180deg)" },
        ],
        { duration: 280, easing: EASE_SNAPPY }
      );

      originCopy?.animate(
        [
          { transform: "translate3d(10px, 0, 0)", opacity: 0.5 },
          { transform: "translate3d(0, 0, 0)", opacity: 1 },
        ],
        { duration: 220, easing: EASE_OUT_EXPO }
      );

      destCopy?.animate(
        [
          { transform: "translate3d(-10px, 0, 0)", opacity: 0.5 },
          { transform: "translate3d(0, 0, 0)", opacity: 1 },
        ],
        { duration: 220, easing: EASE_OUT_EXPO }
      );
    });
  }

  // 3. Popular route chip click: tactile bounce + search-bar scale pulse.
  function wireChipFeedback() {
    const searchBar = document.getElementById("landing-route-search");
    const chips = document.querySelectorAll(".landing-chip");
    if (!searchBar || !chips.length) return;

    chips.forEach((chip) => {
      chip.addEventListener("click", () => {
        if (isReducedMotion() || typeof searchBar.animate !== "function") return;

        chip.animate(
          [
            { transform: "scale(0.94)" },
            { transform: "scale(1.04)", offset: 0.55 },
            { transform: "scale(1)" },
          ],
          { duration: 240, easing: EASE_OVERSHOOT }
        );

        searchBar.animate(
          [
            { transform: "scale(1.01)" },
            { transform: "scale(1)" },
          ],
          { duration: 280, easing: EASE_OUT_EXPO }
        );
      });
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      runHeroArrival();
      wireSwapMotion();
      wireChipFeedback();
    });
  } else {
    runHeroArrival();
    wireSwapMotion();
    wireChipFeedback();
  }
})();
