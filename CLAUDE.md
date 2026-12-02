# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Progressive Web App for **Fire Hydrant Station (FHS) inspection**, used by field inspectors and
security/compliance staff (client: BevChain, Thailand). UI is primarily **Thai**, with an EN toggle.
The backend is Firebase Firestore (client SDK loaded from CDN); there is no server-side code here.

**There is no build step.** The files committed *are* the files served — GitHub Pages publishes
`main` at the repo root. What exists instead of a build is a small verification suite (below); run it
before every commit.

## Running & verifying

```bash
npm run serve     # static dev server on :8080 (ES modules, SW, camera, geolocation need HTTP)
npm run check     # scripts/check.mjs — static gate
npm run test      # scripts/smoke.mjs  — loads every page script in Node
npm run verify    # both
```

`scripts/check.mjs` validates: inline-script syntax, that every named import resolves to a real
export, that no imported binding is reassigned (a silent `TypeError` on load), that every `data-i18n`
key exists in `COMMON` or the page dictionary, JSON validity, the service-worker cache version, the
`sw.js` `CORE` list, and that no secrets leaked into `src/config.js`.

`scripts/smoke.mjs` is the important one. It extracts each page's inline module, stubs its CDN
imports, installs a Proxy-based DOM, imports it for real, then calls the `render*` functions via
direct `eval`. This catches `ReferenceError` from a typo'd function name, TDZ mistakes, and template
literals with a lost backtick — none of which `node --check` can see, and all of which white-screen
the page. When adding a page, make sure it is picked up by both scripts (they glob `*.html`).

CI (`.github/workflows/ci.yml`) runs both on every push and PR. Keep it green.

**Service worker = app shell, cache-first.** The app pages register `sw.js` (`registerServiceWorker()`
in `src/shared.js` for dashboard/report/admin; `index.html` has its own). HTML and our own files in `CORE` are served from the
versioned cache (`const CACHE = "fhs-vN"`) so page switches don't wait for the network. Every same-origin
navigation is cache-first once that page is cached; non-navigation same-origin files outside `CORE` stay
network-first; HTML and `src/`
always come from the same cache, so a new page never imports an old module. Third-party CDN files
(versioned URLs) live in a separate `CDN_CACHE` that survives app updates. Firestore/Cloudinary are
never cached by the SW.

After editing **any file listed in `CORE`, run `npm run bump-sw`** — it bumps `CACHE` and rewrites the
`// core-hash:` line. `check.mjs` fails when the hash doesn't match the CORE files, because a forgotten
bump would leave users on the old version. Safety net: on each navigation the SW fetches the HTML in
the background; if it differs from the cached copy it downloads every CORE file and writes them only if
all downloads succeeded (the Cache API has no transactions, so a failed write can still leave a mix).

## Shared modules (`src/`)

Every page imports from these — **do not copy config or helpers back into the HTML files**.

- **`src/config.js`** — the single source of truth: `FIREBASE_CONFIG`, `CLOUDINARY_CONFIG`,
  `EMAILJS`, `SITE_RECIPIENTS`, `RULES` (all tunable domain values), `PAGES` / `pageUrl()`, plus
  `isPlaceholder()` and `parseRecipients()`. This file is served publicly, so it must never contain
  a service-account key, `api_secret`, password, or private token (`check.mjs` enforces this).
- **`src/shared.js`** — `esc`, `escUrl`, `cld`/`thumb` (Cloudinary transforms), `sha256`, date
  helpers (`tsDate`, `fmt`, `fmtD`, `fmtTime`, `fmtStamp`, `daysAgo`, `isoDay`), `haversine`,
  `store`, `ADMIN_ROLES`, admin-session read/write/verify, `verifyInspector`, `toast`, `$`,
  `debounce`, `prefersReducedMotion`, `isOnline`, `thaiYear`, `openModal`/`closeModal` (focus trap, Esc,
  backdrop click unless `data-backdrop="off"`, `[data-close]`, focus restore), `markRevoked`/`takeRevoked`.
  Pages import `$` from here — don't redeclare it.
- **`src/i18n.js`** — `createI18n()` (returns `{ lang, t, TL, pick, applyLang, setLang, toggleLang,
  bind }`), `mergeDict()`, and `COMMON` (nav + shared strings). `data-i18n` attributes are applied by
  `applyLang()`; the EN/ไทย button is bound by `bind()`.
- **`src/liquid-nav.css` / `src/liquid-nav.js`** — shared, prefixed app-switcher styling and
  scroll-aware mobile floating bar. Keep real links, `aria-current`, the 44px target size, and the
  reduced-motion behavior; these assets are in the Service Worker `CORE` list.

**Sign-in:** every authenticated app page (inspector, dashboard, report, admin — not the static handbook/404/approval doc) logs in through `signIn(udb, id, pw, roles, TL)` in `src/shared.js` — it
checks `active`, the `lockedUntil` lockout, the password (counting `failedAttempts`, locking for
`RULES.lockMinutes` after `RULES.maxLoginFails`), then the page's role allow-list. Never write a
page-local login again. Roles: inspector app `['inspector','admin']`, dashboard/report `ADMIN_ROLES`
(admin + viewer, viewer read-only — dashboard writes reject non-admins), admin page `['admin']`.
`report.html?autosend=1` requires a verified signed-in session (the CI bot logs in first with
`FHS_BOT_ID`/`FHS_BOT_PASSWORD`); `notify=` only goes to domains used in `SITE_RECIPIENTS`. The
first-admin bootstrap (`seedAdmin`) only works while `users` is empty (checked with
`getCountFromServer`, so no user docs are read) and commits through a transaction on the
`settings/bootstrap` sentinel, so two tabs can't both create one. Failed-password counting runs in a
transaction and fails closed (if the attempt can't be recorded, login is refused). Saved inspector
sessions are re-checked against `users/{id}` on every app open (`verifySavedUser`, `SESSION_OK`).

`verifyAdminSession(db)` re-reads `users/{id}` on every page load and clears the session if the
account was deactivated or demoted — don't reintroduce a bare `JSON.parse(sessionStorage…)` restore.

## Pages (each is a standalone app)

- **`index.html`** — the inspector PWA. Flow: login → QR-scan or pick a station → GPS geofence check
  → checklist (B1–B13) + equipment present/missing → photos (in-page camera with watermark, plus a
  gallery option) + signature → submit. Holds a draft in local storage so a half-finished inspection
  survives an accidental reload.
- **`dashboard.html`** — "Command Center": Leaflet map, stats, CCTV investigation cases, inspection
  history, plan, alerts. Excel export via `xlsx` (loaded lazily on first export).
- **`admin.html`** — manage `users`, `stations`, `cctvCameras`, and reference images; generates
  station QR codes (`qrcodejs`).
- **`report.html`** — weekly report, emailed via EmailJS. Also implements the `?autosend=1` mode the
  weekly CI job drives.
- **`manual-inspector.html`** — static inspector handbook (no backend).
- **`IT-HR-Approval-Document.html`** — standalone Thai approval document (Sarabun font). Not part of
  the app; unrelated to the others.

Pages link to each other through the `.fhs-liquid-nav` app switcher: in the header on desktop and
as a floating bottom bar on narrow screens. Never put `backdrop-filter`, `filter`, `transform` or
`will-change` on `.topbar` (or any ancestor of the nav): it makes that element the containing block for
the `position:fixed` bar, which then renders on top of the header instead of the bottom of the screen.
Put header glass effects on `.topbar::before`. The inspector handbook link lives in the footer of
`index.html` (the Inspection page), not in the app switcher.

**Design system (v2, Dec 2026)** — light, sky-blue, rounded. Tokens: bg `#EEF2F7`, ink `#142235`,
ink-2 `#3A4A5E`, muted `#7B8899`, sky `#3BA7E3`, sky-deep `#1F86C9`, sky-soft `#E4F3FC`, hero/primary
gradient `linear-gradient(140deg,#7CCBF4,#45AEE8,#2F97DA)`, red `#E0383E`, amber `#D9730D`, green
`#0E8A5F`. Radii 24 / 20 / 14 px, pill buttons, 44px+ tap targets. Font: **IBM Plex Sans Thai** only
(always with a `system-ui, sans-serif` fallback). `index.html` holds the full v2 CSS; the back-office
pages (`dashboard`, `admin`, `report`) layer a screen-only theme block over their original CSS, so
print/PDF output keeps its own styling. Keep the tokens in sync when restyling.

**Brand assets:** `bevchain-logo.png` (black on transparent, 600×258) is used in headers, the login
gate, print sheets, QR labels and the report email (on a white band — never on a dark background).
App icons (`icon-192/512`, `icon-maskable-512`, `apple-touch-icon`, `favicon-32`, `favicon.svg`) are
the BevChain bottle mark on a white tile. All are in the SW `CORE` list.

**Performance rules** (measured on a throttled low-end phone; don't regress them):
- `html5-qrcode` is loaded lazily (`loadQrLib()`), prefetched ~2.5 s after the home screen renders.
- Photos larger than ~500 KB are downscaled with `createImageBitmap` before watermarking/upload.
- Inspector history queries `inspections` with `where(inspectorId) + orderBy(createdAt desc) +
  limit(150)`. This needs a **Firestore composite index** (`inspectorId` ASC, `createdAt` DESC); the
  code falls back to the unbounded query if the index is missing, so a missing index is slow, not broken.
- After submit, `patchAfterSubmit()` updates local state and refreshes in the background — don't
  re-fetch everything synchronously.
- Firestore is opened with `openDb(app)` (persistent IndexedDB cache, multi-tab) on every page — never
  `getFirestore` + `enableIndexedDbPersistence` (single-tab; a second tab would fail). Page data loads
  through `cacheFirst(queries, apply, SESSION_OK)`: the last copy on the device renders at once, then
  `apply` runs again with server data. Back-office pages verify the admin session **in parallel**; server
  data is only rendered after `SESSION_OK` resolves true, and a failed check sets `fhs_revoked` and
  reloads to the login gate with a message. `cacheFirst`'s fourth parameter `needed` is a list of indexes into
  `queries` (default `[0]`) that must all have cached docs before a cached render, so a half-cached page
  isn't drawn. List the queries whose *missing* data would make the page misleading or let an edit drop
  data (admin: `[0,1]` stations + cameras, since a station save writes its camera list; dashboard/report:
  `[0,1]` stations + inspections). Firestore can't tell "cached but empty" from "not cached", so a
  collection that is legitimately empty just means the page waits for the server.
- **The `users` collection never touches the persistent cache**: every read/write of `users` goes through
  `privateDb(app)` (a second, memory-only Firestore), because user docs carry `passwordHash` + `salt`.
  Writes on back-office pages are wrapped so they wait for `SESSION_OK`. Logout calls
  `wipeLocalData(db)`, which clears the on-device cache unless offline writes are still pending.
- Admin loads `inspections`/`cases` only when the 🧹 Data tab needs them (`ensureInsCases()`), never on
  page open — those collections grow without bound.
- Leaflet (dashboard) is injected by `loadLeaflet()`; don't put it back as a `<script defer>` — a classic
  deferred script delays the page's module (and all data loading) until it downloads.
- `RULES.historyDays` is 42 to keep the dashboard inside the free Firestore read quota.
- Admin QR codes are generated lazily in ~12 ms chunks per animation frame and pause when the tab is
  hidden — don't build hundreds of QR codes synchronously.

Accessibility conventions already in place — keep them when adding markup: a skip link targeting
`#mainContent`, `.sr-only` labels, `:focus-visible` outlines, `@media (prefers-reduced-motion)`,
`type="button"` on every non-submit button, `alt` on every `<img>`, `aria-live` on alert regions, and
`role="tab"` + `aria-selected` + `aria-controls` on tab strips. Open modals through `openModal()` /
`closeModal()` from `src/shared.js` (every page, including the inspector camera and example-photo dialogs) so focus is trapped and restored; don't add inline `on*=` handlers (they block a
strict CSP).

## Backend & data model (Firestore)

Collections:
- **`users`** — one doc per employee ID. Auth is **custom, not Firebase Auth**:
  `passwordHash = SHA-256(salt + password)`, with brute-force lockout
  (`RULES.maxLoginFails`, `RULES.lockMinutes` via `failedAttempts`/`lockedUntil`). Fields: `role`
  (`admin` | `inspector` | `viewer`), `site`, `active` (set with the "account active" box in Admin;
  saving a user no longer forces it back to true). Back-office sessions live in `sessionStorage`; the
  inspector app keeps its session in `localStorage` for `RULES.loginTtlHours` (a camera-triggered reload
  must not log the inspector out) and re-verifies it with Firestore on every app open.
- **`stations`** — inspection sites. Hold `gps`, `equipment[]` (each item tracks `status` +
  `lastSeenAt`/`lastSeenBy`), `cctvCameras`, `lastInspectionAt`, `lastResult`.
- **`inspections`** — one doc per completed inspection. Carries `gpsOverride` (reason + distance)
  when the inspector recorded a result from outside the geofence.
- **Submit is one `writeBatch`**: the inspection, the station update and every auto-created case commit
  together. IDs are generated on the device (`SUBMIT_ID`, saved into the draft before committing; case id
  = `<inspectionId>_<equipmentId with "/" replaced by "-">`), so retrying after a failure or reload
  overwrites instead of duplicating. Offline (or no server ack within `SUBMIT_WAIT_MS`) the batch stays
  queued and the success screen says it was saved on the device; the **draft is kept until the server
  acknowledges** the batch (if the device fell back to a memory-only cache and reloads, the draft still
  holds the data and the same ID). Re-opening a station whose draft has a `submitId` that already exists
  clears the draft (`alreadySaved`).
- **`cases`** — CCTV investigation cases. **Auto-created** on submit for every equipment item marked
  missing, capturing the `lastSeenAt`→now window and the station's cameras (see the submit handler in
  `index.html`).
- **`cctvCameras`**, **`settings`** (doc `referenceImages` holds admin-managed example photos).

Offline: the persistent cache from `openDb(app)` (`src/shared.js`) is on. When `navigator.onLine` is false, writes are fired
without `await` so Firestore queues and syncs them later (and the submit button doesn't hang).

**Images → Cloudinary** (unsigned `uploadPreset`), not Firebase Storage. **Email → EmailJS**
(`report.html` only). When sending, pass the recipient under both `to_email` and `email` — templates
across accounts name the variable differently, and `EMAILJS.toEmailVar` picks the official name.

## Domain rules (all tunable values live in `RULES`, `src/config.js`)

- **Checklist** `CHECKLIST` = codes B1–B8, B11, B12, B13 (B9/B10 intentionally absent). B4 carries
  `brass:true`. B5/B6 can show an admin-managed example photo (the "📷 ดูตัวอย่าง" button).
- **Inspection result**: `pass` | `needs_repair` | `fail`.
- **Equipment status**: `present` | `missing` | `damaged`. **Case status**: `investigating` | `found`
  | `replaced` | `closed`.
- **GPS geofence**: `RULES.gpsWarnMeters` (120 m). Submit is blocked outside the radius *unless* the
  inspector types a reason (`RULES.allowGpsOverride`, minimum `gpsOverrideMinReasonChars`), which is
  stored on the inspection as `gpsOverride` so remote sign-offs stay auditable.
- **Schedule = 2 inspections a day, by shift** (business rule confirmed Dec 2026): day shift
  `RULES.shiftDayStart`–`shiftDayEnd` (07:00–19:00), night shift the rest; a night shift after midnight
  belongs to the previous date. All shift maths lives in `src/shared.js`: `shiftOf(t)` →
  `{shift, date, key:'YYYY-MM-DD:day|night', start, end}`, `prevShift`, `shiftKeyOf(inspection)`,
  `stationShiftStatus(station)` → `done | due | overdue | never` ("overdue" = missed the previous shift
  and not yet inspected this one). The inspection form has a shift picker (auto-selected by time; picking
  the other shift records the shift that just ended). Inspections store `shift`, `shiftDate`, `shiftKey`;
  stations store `lastShiftKey`. Dashboard compliance = station×shift slots covered in the last 14
  completed shifts; the weekly report shows day/night coverage and the stations that missed shifts.
  There is no per-station frequency any more (`inspectionFrequencyDays` / `overdueDays` were removed).
- **Staleness**: `RULES.staleCaseDays` (open case left too long), `RULES.historyDays` / `historyMaxRows`.

## i18n

Thai is the default; language is stored in `localStorage` under `fhs_lang` (shared across pages) and
toggled by `#langBtn`, which `i18n.bind()` wires up. On the inspector app (`index.html`) the toggle is on the login screen (`#langBtn`) and in Profile (`#pfLang`) only — never mid-inspection, so a half-filled form is never re-rendered. Values written to Firestore (results, statuses, checklist codes) never depend on the language; the photo watermark always uses the Thai date format. Two mechanisms coexist: `data-i18n` attributes
swapped by `applyLang()`, and an inline helper for JS-built strings.

**Naming gotcha:** the inline helper is **`TL(en, th)` — never `L`**, because pages that load Leaflet
(`dashboard.html`) would shadow the global `L` and break the map. This was a real regression (PR #18).

**Escaping:** always run user/DB strings through `esc()` when building HTML. The shared `esc()`
escapes `& < > " '` — including quotes, because values are frequently interpolated into attributes.
Never build an inline `onclick` from data; attach a listener instead.
