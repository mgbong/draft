# BIYAHERO — Guest Commuter Website Design Guidelines

## Mission
Create a minimalist, implementation-ready, token-driven guest commuter experience for **BIYAHERO — Cebu Smart Public Transport and Assistant System**. Guests must be able to find, compare, and understand public transportation routes without creating an account. The interface must remain consistent across the entire BIYAHERO public web application rather than introducing a fragmented guest-mode brand.

## Context and Brand
- **Product:** BIYAHERO — Cebu Smart Public Transport and Assistant System.
- **Audience:** Commuters, students, workers, tourists, and other passengers across Metro Cebu who prefer not to sign in.
- **Product Surface:** Responsive public-facing web application (not an operator or administrative dashboard).
- **Requirements Source:** `Team Byahero(1).pdf`, Capstone Project Evaluation and Revision Guide, sections 2–7 and 9.
- **Visual Direction:** Deep Midnight Navy Blue (`#0B1120`) canvas paired with frosted dark slate surfaces (`#1E293B`), crisp white typography (`#F8FAFC`), and vibrant transit orange (`#F97316`) accents. Do not introduce third-party logistics themes (e.g., SwiftMove green `#0B5D3B` or light-gray `#F3F4F6`).
- **Design Intent:** Make route planning immediate and effortless—either directly from the centered hero search bar or via the dedicated **Plan a trip** GIS route planner—with clear navigation, concise instructions, and minimal visual clutter.

---

## Style Foundations

### 1. Approved Color Tokens (Midnight Navy Theme)
Components must consume semantic tokens defined in one shared theme layer (`:root` CSS custom properties or Tailwind theme config). All foreground/background pairs must meet WCAG 2.2 AA contrast thresholds.

| Semantic Token | Approved Value | Intended Usage |
|---|---|---|
| `color.page` | `#0B1120` | Primary Midnight Navy page canvas with subtle ambient orange (`rgba(249, 115, 22, 0.14)`) and cool sky-blue (`rgba(59, 130, 246, 0.08)`) radial glows + faint dot-grid texture |
| `color.surface.base` | `#0F172A` | Deep slate inputs, dropdowns, and inset containers |
| `color.surface.card` | `rgba(30, 41, 59, 0.75)` (`#1E293B`) | Frosted glass cards, search bars, route cards, and dialogs (`backdrop-filter: blur(16px)`) |
| `color.surface.header` | `rgba(11, 17, 32, 0.85)` | Sticky frosted top navigation bar |
| `color.surface.raised` | `#334155` | Hover states, active pills, and elevated chips |
| `color.text.primary` | `#F8FAFC` | Primary headings, logo wordmark, and key metrics |
| `color.text.secondary` | `#94A3B8` | Subtitles, route vias, metadata, and supporting text |
| `color.text.muted` | `#64748B` | Input placeholders and disabled labels |
| `color.accent` | `#F97316` | Primary CTAs (`Plan a Trip`, `Find Route →`), logo badge, hero accent (`laag.`), and active nav indicator |
| `color.accent.hover` | `#EA580C` | Primary CTA hover state |
| `color.accent.soft` | `rgba(249, 115, 22, 0.15)` | Accent-tinted badges, active mobile nav pills, and icon containers |
| `color.onAccent` | `#FFFFFF` | High-contrast text/icons on primary accent buttons (use bold/semibold weight ≥ 14px or dark `#0B1120` text for small text to ensure ≥ 4.5:1 contrast) |
| `color.border.subtle` | `rgba(255, 255, 255, 0.08)` | Hairline dividers, sticky header border, and card outlines |
| `color.border.control` | `rgba(255, 255, 255, 0.15)` | Visible form input and button boundaries |
| `color.focus` | `#FB923C` | Visible 2px keyboard focus ring (`outline-offset: 2px`) |
| `color.state.success` | `#34D399` (bg `rgba(16, 185, 129, 0.15)`) | Live status dot, direct-route badges, and verified advisories |
| `color.state.warning` | `#FBBF24` (bg `rgba(245, 158, 11, 0.15)`) | Reroute notices and estimate disclaimers |
| `color.state.error` | `#F87171` (bg `rgba(239, 68, 68, 0.15)`) | Validation errors, network failures, and road closures |
| `color.state.info` | `#38BDF8` (bg `rgba(56, 189, 248, 0.15)`) | Origin markers, weather advisories, and informational banners |
| `color.route.selected` | `#F97316` | Primary selected transit route polyline on GIS map (solid 5px stroke) |
| `color.route.alternative` | `#38BDF8` | Alternative route polyline on GIS map (solid/dashed 4px stroke + label) |
| `color.route.walking` | `#94A3B8` | Pedestrian walking leg polyline on GIS map (dotted 3px stroke + walking step label) |

- Status colors (`success`, `warning`, `error`, `info`) must only be used for semantic feedback, never as arbitrary decorative themes.

### 2. Typography
- **Font Stack:** `'Plus Jakarta Sans', 'Mona Sans', system-ui, -apple-system, sans-serif` (retain existing BIYAHERO font tokens where configured).
- **Type Scale:**
  - `font.size.xs = 12px` (metadata, uppercase field labels, badges)
  - `font.size.sm = 14px` (navigation links, body copy, button labels)
  - `font.size.md = 16px` (route card titles, form inputs)
  - `font.size.lg = 18px` (hero subtitle, section leads)
  - `font.size.xl = 20px` (brand wordmark, modal titles)
  - `font.size.2xl = 24px` (page section headings)
  - `font.size.3xl = 32px` (directory/calculator headings)
  - `font.size.4xl = clamp(44px, 7vw, 76px)` (landing hero display headline)
- **Weights & Line-Heights:** `400` (regular), `500` (medium), `600` (semibold), `700` (bold), `800` (extrabold). Body line-height `1.5`; heading line-height `1.05–1.25`.
- **Tabular Numerals:** Apply `font-variant-numeric: tabular-nums` to all fare amounts (`₱`), travel durations, distances, and transfer counts.

### 3. Spacing, Radius, Shadow, and Motion
- **Spacing Scale:** `space.1 = 4px`, `space.2 = 8px`, `space.3 = 12px`, `space.4 = 16px`, `space.5 = 24px`, `space.6 = 32px`, `space.7 = 48px`, `space.8 = 64px`.
- **Border Radii:** `radius.xs = 6px`, `radius.sm = 8px`, `radius.md = 12px` (inputs, secondary buttons), `radius.lg = 16px` (cards, modals), `radius.xl = 24px` (hero search container), `radius.pill = 9999px` (status badges, route chips, guest action pill).
- **Elevation & Shadows:** Rely primarily on `1px solid rgba(255, 255, 255, 0.10)` borders and frosted backdrop blur; reserve deep shadows (`0 24px 60px -15px rgba(0, 0, 0, 0.65)`) for primary floating search cards and modals, and subtle orange glow (`0 8px 20px rgba(249, 115, 22, 0.25)`) for primary CTAs.
- **Motion:** `motion.instant = 50ms`, `motion.fast = 150ms`, `motion.normal = 250ms` (`ease-out`). Always honor `@media (prefers-reduced-motion: reduce)`.
- **Iconography:** Use clean inline SVGs or the project's approved icon library. Hide decorative icons with `aria-hidden="true"` and provide `aria-label` on all icon-only controls (such as the origin/destination swap button).

---

## Guest Access and Information Architecture

| Page / View | Purpose | Guest Access |
|---|---|---|
| **Home (Landing)** | Introduce BIYAHERO with centered hero, quick route search bar, popular Cebu route chips, and **Start as Guest →** CTA | Yes (Default) |
| **Plan a trip** | Full route planner with stacked origin/destination inputs, vertical swap button, GPS location, map pin selection, mode filters, route comparison cards, and interactive GIS map | Yes |
| **Route results** | Compare and rank valid alternative journeys (`Cheapest`, `Fastest`, `Fewest transfers`, `Shortest walk`) | Yes |
| **Trip itinerary** | Detailed step-by-step boarding, drop-off, transfers, walking legs, GIS route geometry, and fare breakdown | Yes |
| **Routes & Fares** | Browse validated Cebu jeepney/bus codes and estimate fares via the LTFRB Region VII matrix | Yes |
| **Route updates** | View published, verified route changes, reroutes, road closures, and service advisories | Yes |
| **Report an issue** | Submit a route/fare/stop concern for administrator review (confirm backend policy before enabling) | Proposed (confirm policy) |
| **Sign in / Register** | Optional transition to account features | Optional — never required for core planning |

- **Navigation Rules:** Expose `Home`, `Plan a trip`, `Routes`, `Fares`, `Updates`, `Report an issue` (if enabled), and `Log in` / `Plan a Trip` CTA. Indicate the active page with both bold white text and an orange bottom bar/pill indicator—never color alone.
- **Strict Guest Boundaries:** Guest mode must never display an authenticated greeting, personal dashboard, profile menu, logout button, persistent trip history, operator tools, or administrator controls.
- **Optional Scope Transparency:** Do not advertise unimplemented features (such as saved routes or offline packs) as active. If approved as account-only features, clearly state that sign-in is required only to save items.

---

## Page-Level Design Rules

### 1. Public Landing Page (`Home`)
- **Centered & Uncluttered Hero:**
  - Top status pill (`rgba(30, 41, 59, 0.8)`) with pulsing green dot: `Metro Cebu Jeepney & Modern Bus Guide`.
  - Two-line display headline: `Less guesswork.` / `More laag.` (`laag.` highlighted in `#F97316`).
  - Concise subtitle: `Find jeepney and bus routes in Cebu, see where to transfer, and get an estimate of your fare.`
- **Elevated Inline Route Search Card:**
  - Frosted dark slate rounded container (`#1E293B` / `75%` opacity) with `ORIGIN` input (blue dot indicator), circular swap button (`⇅`), `DESTINATION` input (orange pin indicator), and solid orange `Find Route →` CTA.
  - Below the card: `Popular routes:` quick-fill pill chips (e.g., `IT Park → Ayala`, `Colon → SM City`, `Fuente → SM Seaside`, `Talamban → Colon`) and a subtle secondary pill CTA `Start as Guest →` that opens the public planner without sign-in.

### 2. Guest Route Planner (`Plan a trip`)
- **Planner Anatomy:** Shared frosted navy header, unboxed display heading (`Plan a trip`), two-column layout with the frosted dark slate search card on the left and the interactive GIS map card on the right.
- **Stacked Endpoint Boxes & Vertical Swap Control:** Two stacked rounded dark input containers (`Origin` and `Destination`) paired with a standalone vertical up-and-down swap arrows (`↑↓`) button positioned cleanly to the right of the stacked inputs.
- **Location Disambiguation:** Support manual entry and landmark/barangay/municipality suggestions. Never auto-select an ambiguous location.
- **Current Location Handling:** Request browser geolocation only after explicit user interaction. If denied, timed out, or unavailable, display `"Location access is unavailable. Enter your starting point manually."` while keeping manual search and map selection active.
- **Map Selection:** Clearly indicate whether the user is picking the origin or destination, display the confirmed stop/coordinates, and provide cancel/undo actions without requiring drag gestures.
- **Validation & Coverage:** Validate both endpoints, reject identical endpoints with clear feedback, preserve inputs during loading, and offer retry on network failure.

### 3. Route Results and Comparison
- Display count of valid alternatives (`2 ROUTES FOUND`), `Estimated fare & time` disclaimer, and an accessible 4-option sort selector: **Fastest**, **Cheapest**, **Fewest transfers**, and **Shortest walk**.
- Sort using validated metrics with deterministic tie-breaking; missing metrics must display `"Unavailable"` and never rank as `0`.
- Each route card must display: route code(s) in an orange badge (`01K`, `12G`), transport mode pill (`Modern Bus`, `Jeepney`), dynamic top-ranked criterion badge (`Fastest`, `Cheapest`, etc.), estimated total fare (`₱15.00`) + discounted fare (`Student/PWD: ₱12.00`), estimated travel time (`~16 mins`), transfer count (`Direct (0 transfers)`), walking distance (`190 m walk`), and expandable `STEP-BY-STEP BOARDING & DROP-OFF GUIDE`.
- Dynamically apply the highlighted border and ranking badge to the top-ranked card matching the user's selected sort criterion—never hardcode it. Distinguish valid empty results from network errors.

### 4. Detailed Trip Itinerary and GIS Map
- **Ordered Steps:** Clearly separate (1) walking to boarding stop, (2) boarding route code + vehicle type + boarding stop name, (3) drop-off stop name, (4) transfer walking leg + next boarding stop (if applicable), and (5) final walk to destination.
- **Transfer Accuracy:** Count only connected changes between transit vehicles as transfers; never count pedestrian walking legs as vehicle transfers.
- **GIS Map & Accessible Fallback:** Use keyless, reliable dark map tiles (OpenStreetMap styled for Midnight Navy) with distinct origin (`#38BDF8` dot), destination (`#F97316` dot), solid transit route polyline (`#F97316`), dotted walking segments (`#94A3B8`), an interactive legend, `Fit trip to map` pill control, zoom buttons, and required attribution. Textual directions must remain complete and readable even if the map fails to load.
- **No Fake Live Telemetry:** Do not render simulated moving vehicle icons, fake live GPS trackers, or guaranteed arrival countdowns.

### 5. Route Information and Verified Updates (`Route updates`)
- Dedicated navigable page—never force users to open a feedback form to read advisories.
- Each advisory card displays category (`Verified Route Change`, `Temporary Rerouting`, `Road Closure`, `Service Advisory`), verification status badge, title, description, affected route codes/areas, source, and `Last updated: [date, time]` timestamp.

### 6. Report an Issue and Feedback (`Report an issue`)
- If anonymous guest reporting is approved, provide fields for **Category**, **Affected route or stop**, **Description**, and **Optional contact**.
- Show confirmation only after server acknowledgment:
  `"Report submitted for review. Route information will not change until it has been verified and approved."`
- Enforce the review pipeline: `Passenger Report → Administrator Review → Verification → Approval → Route Information Update`.

---

## Component-Level Rules

### Shared Anatomy & Variants
| Component | Anatomy / Variants | Behavior & Edge Cases |
|---|---|---|
| **Header / Nav** | Brand icon + wordmark, page links, `Log in`, `Plan a Trip` CTA, mobile menu | Active link has orange underline/pill; keyboard accessible; collapses cleanly below `768px` |
| **Button** | Label, optional icon (`Primary Orange`, `Secondary Slate`, `Ghost`, `Icon-only`) | Enter/Space activation; loading spinner disables duplicate clicks; disabled state explains reason |
| **Location Input** | Persistent label, dark slate field, inline action (`⌖` / `✕`), autocomplete list, inline error | Arrow keys navigate options; Enter selects; Escape closes; long Cebu place names wrap cleanly |
| **Sort Selector** | 4 options (`Fastest`, `Cheapest`, `Fewest transfers`, `Shortest walk`) | Radio-group semantics; keyboard arrow navigation; updates list and map immediately |
| **Route Card** | Orange route code badge, mode pill, ranking tag, fare, duration, transfers, walk distance, itinerary drawer | Stacked vertical layout; no nested clickable buttons; missing values explicitly labeled |
| **Itinerary Step** | Step number, instruction text, stop names, segment fare/distance | Semantic `<ol>` with orange vertical rail; clear transfer vs. walking visual separation |
| **GIS Map Panel** | Dark-styled OSM map canvas, labeled markers, legend, `Fit trip to map` pill, zoom controls, attribution | Non-dragging endpoint selection; responsive height; full textual itinerary fallback |

### State Contract (All Interactive Components)
1. **Default:** Uses Midnight Navy / frosted slate tokens with clear visible borders (`rgba(255, 255, 255, 0.15)`).
2. **Hover:** Subtle surface lift (`#334155`) or border highlight (`rgba(249, 115, 22, 0.4)`); never hide essential text behind hover.
3. **Focus-visible:** High-contrast `#FB923C` 2px outline (`outline-offset: 2px`), unobscured by sticky headers.
4. **Active / Selected:** Distinct press scale (`0.98`) and persistent orange border/indicator for selected filters, tabs, or route cards.
5. **Disabled:** Reduced opacity (`0.5`), `not-allowed` cursor, and clear helper text; never disable recovery controls (`Reset`, `Retry`, `Clear`).
6. **Loading:** Descriptive status text (`"Finding validated routes..."`); blocks duplicate form submissions.
7. **Error:** Inline alert banner with `#F87171` text, descriptive message, preserved form inputs, and recovery option.
8. **Empty / Unavailable:** Clear distinction between `"No validated route found. Try another location."` and network/service errors.
9. **Success:** Confirmed status banner announced via `aria-live="polite"` without stealing focus unexpectedly.

---

## Accessibility — WCAG 2.2 AA Target
- **Contrast:** Body text `#F8FAFC` on `#0B1120` (18.4:1) and `#94A3B8` on `#0B1120` (7.5:1) exceed 4.5:1. Button labels on `#F97316` use bold/large text (`≥ 14px` bold) so all states meet AA contrast.
- **Keyboard & Skip Link:** Provide a visible-on-focus `Skip to route planner` link at the top of every page. All search inputs, swap buttons, sort pills, route cards, and map controls must be operable via keyboard without traps.
- **Touch Targets:** Minimum `44×44px` hit area for primary mobile buttons, swap controls, and navigation items; minimum `24×24px` with spacing for secondary chips.
- **Zoom & Reflow:** Support 200% browser text zoom and `320px` mobile viewport width without horizontal scrolling or clipped labels.
- **Screen Readers:** Associate `<label>` elements with all inputs, announce dynamic route counts and errors with `aria-live="polite"`.

---

## Content and Tone
Use concise, commuter-friendly English/Cebuano-aware phrasing with Philippine peso (`₱`), minutes (`mins`), meters (`m`), and kilometers (`km`).

| Context | Preferred Copy | Avoid |
|---|---|---|
| **Guest Entry** | `"Plan a trip without signing in."` / `"Start as Guest →"` | `"Login required to continue."` |
| **Search Inputs** | `"Choose starting point, or click on the map..."` / `"Choose destination..."` | `"Input origin node"` |
| **Ranking** | `"Fastest"` / `"Cheapest"` / `"Fewest transfers"` / `"Shortest walk"` | `"Best route"` (without criterion) |
| **Estimates** | `"Estimated fare & time"` | `"Guaranteed arrival"` |
| **Missing Data** | `"Fare estimate unavailable."` | `"₱0.00"` when unknown |
| **No Route** | `"No validated route found. Try another location."` | `"System error"` for empty results |
| **GPS Denied** | `"Location access is unavailable. Enter your starting point manually."` | `"Enable GPS to continue."` |

---

## Rules: Do and Don't

### Do
- Use the approved Midnight Navy (`#0B1120`), frosted slate (`#1E293B`), and vibrant orange (`#F97316`) semantic tokens consistently across all guest pages.
- Allow complete route searching, comparison, itinerary viewing, and advisory checking without requiring an account.
- Use validated Cebu route codes, stop geometries, and transparent fare/time estimates.
- Use keyless, watermark-free map tile providers so map rendering never shows `API KEY REQUIRED` overlays.

### Don't
- Do not revert to unapproved light-gray/green mockup themes or mix conflicting palettes across guest pages.
- Do not gate route search behind a login wall or display authenticated user dashboards/profiles in guest mode.
- Do not add fake live GPS vehicle markers, simulated real-time traffic, online ticket purchasing, or payment gateways.
- Do not allow unverified guest issue reports to alter public route data without server-side administrator approval.

---

## QA Checklist
- [ ] Midnight Navy (`#0B1120`), frosted slate (`#1E293B`), crisp white (`#F8FAFC`), and vibrant orange (`#F97316`) tokens applied consistently across header, hero, cards, and footer.
- [ ] Landing page hero remains centered and uncluttered with `Start as Guest →` and quick route search working without sign-in.
- [ ] Origin/destination autocomplete, standalone vertical swap (`↑↓`), clear, current location fallback, and map endpoint selection work reliably.
- [ ] All four sort options (`Fastest`, `Cheapest`, `Fewest transfers`, `Shortest walk`) rank routes accurately and update the top badge dynamically.
- [ ] Detailed itinerary separates walking legs from vehicle transfers and displays accurate segment fares and totals.
- [ ] GIS map renders clean watermark-free dark tiles, validated transit & walking polylines, distinct stop markers, legend, attribution, and full textual fallback.
- [ ] Keyboard navigation, focus rings, skip link, 200% zoom, `320px–1280px+` responsiveness, and WCAG 2.2 AA contrast pass.