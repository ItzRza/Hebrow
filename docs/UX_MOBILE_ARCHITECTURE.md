# Hebrow — Mobile Shell & Onboarding Architecture

**Owner:** design-ux-architect · **Audience:** frontend developer (`public-core`) · **Status:** implementation blueprint
**Scope:** `public-core` shell UI only. No backend behaviour changes are specified here except the contracts in §1.2, which remain backend work.
**Implementation note:** The shipped frontend consolidates the omnibox into the single 56px bottom navigation bar (Back, Forward, URL/search, tab counter, menu) and uses the `MobileShell` presentation component instead of the two-bar blueprint below. Android's native page surface still requires backend work (B1).

---

## 0. Ground truth from the current code

| Element | Current reality |
|---|---|
| Shell build | `src/app.ts` → `buildShell()` replaces `#app.innerHTML` with one `.hebrow` tree; `els` is a flat object of desktop nodes. |
| Chrome bounds | `measureAndReportBounds()` (app.ts:469) sends `set_content_bounds` on load + every `resize`. Desktop only: it reads `#sidebar`, `#toolbar`, `#bookmarks-bar`. |
| Overlays | `pushOverlay()` / `popOverlay()` (app.ts:499-511) refcount `overlayDepth` and park the page webview at `HIDDEN_BOUNDS = {x:-10000,y:-10000,width:1,height:1}`. `measureAndReportBounds()` early-returns while `overlayDepth > 0`. |
| Z-index | settings 60 · modal 80 · command palette 90 · toast 120. Native tab webviews always paint **above** all HTML. |
| Theme | `applyTheme()` toggles `html.light` + `documentElement.dataset.theme`; all colour comes from `--hebrow-*` in `styles.css`. |
| Persistence | settings JSON at `hebrow.settings.v1` (`settings-registry.ts`); search engine at `hebrow.engine`; locale via `i18n.ts`. |
| Viewport | `index.html` already has `viewport-fit=cover`; `color-scheme` meta present. |
| Window | `tauri.conf.json`: 1280×800, `minWidth 640`, `minHeight 480`, `decorations: true`. CSP allows `'unsafe-inline'` styles, `data:`/`blob:` images, no external fonts → **all icons must be inline SVG or text glyphs**. |

### 1.1 The blocking platform fact

`src-tauri/src/webview_manager.rs` (lines 12-15, 277-292, 512-528):

- **Desktop** creates one child `Webview` per tab, positioned by `set_content_bounds`.
- **Mobile/Android** reuses the **main** webview as the tab surface (`main.as_ref().clone()` + `navigate`), and `set_content_bounds` is `#[cfg(desktop)]` only.

Consequence: on Android today, opening a tab navigates the *shell* webview to the page, destroying the chrome. A mobile shell cannot work until the page has its own surface and honours bounds. This is not optional and not a frontend workaround.

### 1.2 Required backend contracts (agree before implementing §4-§5)

**B1 — dedicated page surface on Android (hard blocker).**
The page must be a surface separate from the shell (`#main` webview), so the shell HTML survives navigation.

- Prefer `Window::add_child(WebviewBuilder, x, y, w, h)` if the Android backend supports child webviews.
- Otherwise use a second `WebviewWindow`; its geometry must be driven by `set_content_bounds`.
- `set_content_bounds` must apply on mobile: `set_position` + `set_size` from the reported rect. `HIDDEN_BOUNDS` must hide it (move off-screen, or `hide()` where available).
- Tab switching on mobile = `navigate` on that page surface (already implemented for the shared webview, just retarget it).

**B2 — `set_desktop_mode` (required by the "Desktop Site" menu action).**

```ts
invoke("set_desktop_mode", { label: string, enabled: boolean }): Promise<void>
```

Backend: `wv.set_user_agent(desktop_ua | default_ua)` on the tab and `reload`. The shipped UI exposes the Desktop Site switch as a session preference (`sessionStorage["hebrow.desktopSite"]`); actual user-agent switching remains this backend contract. Do not claim UA switching until B2 lands.

**B3 — optional, not required for v1.** `get_nav_state({label}) -> {can_back, can_forward}` to disable Back/Forward. Until it exists, both buttons stay enabled (matching current desktop behaviour) and must **not** be rendered in a "disabled" style.

**QA gate M0:** on an Android build, load a page, then confirm the shell chrome is still visible and `set_content_bounds` moved the page. If it fails, the mobile shell is not shippable.

---

## 2. Breakpoints and shell selection

| Condition | Shell |
|---|---|
| `window.matchMedia("(min-width: 768px)").matches` **and not Android** | Desktop shell (`data-shell="desktop"`) |
| `width < 768px` **or** Android (any width, incl. tablets) | Mobile shell (`data-shell="mobile"`) |

Rules:

1. One media query constant, used by both TS and CSS: `768px`. No other breakpoint may switch shells.
2. Android is detected without a new dependency: `/Android/i.test(navigator.userAgent) || navigator.userAgentData?.platform === "Android"`.
3. Mode is resolved **once, before the first paint**, in `startApp()`. Do not render desktop chrome then swap — that flashes two different DOM trees and fires duplicate `set_content_bounds`.
4. Live switching is supported for desktop windows only: a `matchMedia` `change` listener tears down the current shell (`shell.destroy()`, clear `#app`, reset `els`) and rebuilds the other one, then calls `measureAndReportBounds()`. Android never rebuilds (mode is forced).
5. `minWidth: 640` in `tauri.conf.json` means a narrow desktop window (640–767) correctly gets the mobile shell. Verify that path at 640×480 (QA `D-6`). If product later wants desktop chrome to be unconditional on desktop OSes, the fix is `minWidth: 768`, not a second breakpoint.
6. CSS must be scoped: every mobile rule lives under `.hebrow[data-shell="mobile"]` or `[data-shell="mobile"] .m-*`. Nothing mobile may leak into desktop.

`index.html` viewport becomes:

```html
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content" />
```

`interactive-widget=resizes-content` is required so the soft keyboard shrinks the **layout** viewport; this makes `window.innerHeight` and `getBoundingClientRect().bottom` valid inputs for the bounds math in §5.2.

---

## 3. Design tokens (add once, in `styles.css`)

```css
:root {
  /* shell-independent, already present: --hebrow-bg/surface/surface2/border/text/muted/radius */
  --m-chrome-h: 48px;      /* compact URL row, excl. safe area */
  --m-nav-h: 56px;         /* bottom navigation, excl. safe area */
  --m-tap: 44px;           /* minimum hit target */
  --m-input-font: 16px;    /* hard minimum, prevents zoom + zoom-on-focus */
  --m-sheet-radius: 16px;
  --m-safe-top: env(safe-area-inset-top, 0px);
  --m-safe-bottom: env(safe-area-inset-bottom, 0px);
}
```

Rules:

- **No new colour tokens.** All mobile surfaces use `--hebrow-bg/surface/surface2/border/text/muted/accent` so the wizard's live theme preview and the OS theme switch work with zero extra wiring.
- `--hebrow-font-scale` must not push the address input below 16px: `font-size: max(16px, calc(1rem * var(--hebrow-font-scale)))`.
- Radius: no pill radii; controls use 6px, cards/sheets use 8px, and edge-to-edge sheets use 0px.
- Icons: inline SVG, 20×20 viewBox, `stroke="currentColor"`. No emoji in the mobile nav (emoji metrics vary per Android font); emoji are acceptable only in the tab-switcher favicon slot, which already uses `faviconGlyph()`.
- Touch: `touch-action: manipulation` on all interactive elements; `-webkit-tap-highlight-color: transparent`.
- `@media (prefers-reduced-motion: reduce)` → all transitions `0.01ms`.

---

## 4. Mobile shell — DOM and behaviour

### 4.1 Hierarchy (exact)

```
#app
└─ div.hebrow[data-shell="mobile"][data-sheet="none"]
   ├─ header.m-chrome                         z-index 10 · height calc(var(--m-chrome-h) + var(--m-safe-top))
   │  │                                        padding-top var(--m-safe-top) · display flex · gap 8px · padding-inline 8px
   │  ├─ button#m-urlpill.m-urlpill           flex 1 1 auto · height 40px · min-height var(--m-tap) · radius 6px
   │  │  ├─ span#ssl-badge.m-urlpill__lock     reuse renderOmnibox() to write 🔒 / ⚠ / •
   │  │  ├─ span.m-urlpill__text              host+path, 14px, ellipsis, flex 1 1 auto, min-width 0
   │  │  └─ span#blocked-counter.m-badge      "🛡 12" · hidden when disabled or 0 · max-width 64px
   │  └─ button#nav-reload.m-icon             44×44 · aria-label t("nav.reload")
   │
   ├─ form#m-addressbar.m-addressbar[hidden]  position absolute · top 0 · left 0 · right 0 · z-index 20
   │  │                                        height calc(var(--m-chrome-h) + var(--m-safe-top)) · padding-top var(--m-safe-top)
   │  ├─ input#address-input.m-input          type text · inputmode url · enterkeyhint go · spellcheck false
   │  │                                        font-size var(--m-input-font) · autocomplete off · flex 1 1 auto
   │  └─ button#m-address-cancel.m-textbtn    44×44 · t("common.cancel")
   │
   ├─ main.m-content                          aria-hidden="true" · empty · flex 1 1 auto · min-height 0
   │                                          NOT the page: the page is the native surface at measureContentBounds()
   │
   ├─ nav.m-bottomnav                          z-index 11 · height calc(var(--m-nav-h) + var(--m-safe-bottom))
   │  │                                        padding-bottom var(--m-safe-bottom) · display flex · border-top 1px
   │  ├─ button#nav-back.m-navbtn             flex 1 1 0 · min-width var(--m-tap)
   │  ├─ button#nav-forward.m-navbtn          flex 1 1 0 · min-width var(--m-tap)
   │  ├─ button#m-tabs.m-navbtn               flex 1 1 0 · aria-label "Tabs, {n} open"
   │  │  └─ span#m-tabcount.m-count           min-width 20px · height 18px · radius 6px · tabular-nums · 11px/700
   │  └─ button#menu-btn.m-navbtn             flex 1 1 0 · aria-label t("nav.menu") · aria-haspopup dialog
   │
   ├─ div#m-sheetwrap.m-sheetwrap[hidden]     z-index 70 · position fixed inset 0
   │  ├─ div.m-backdrop                       rgba(0,0,0,.45) · click closes
   │  └─ section#m-sheet.m-sheet              role dialog · aria-modal true · aria-labelledby #m-sheet-title
   │     ├─ div.m-sheet__grabber              36×4 · radius 6px · centred (visual affordance)
   │     ├─ h2#m-sheet-title.m-sheet__title
   │     └─ ul.m-sheet__list
   │        └─ li > button.m-sheet__item       min-height var(--m-tap) · 15px label
   │
   ├─ div#m-switcher.m-switcher[hidden]       z-index 72 · position fixed inset 0 · flex column
   │  ├─ header.m-switcher__head              52px + var(--m-safe-top)
   │  │  ├─ span.m-switcher__title            "Tabs" + count
   │  │  ├─ button#m-newtab.m-textbtn          t("tabs.newTab")
   │  │  └─ button#m-switcher-done.m-textbtn   t("common.ok")
   │  ├─ div.m-grid                           padding 12px · gap 10px · overflow-y auto · overscroll-behavior contain
   │  │  └─ article.m-card[aria-current]      role button · tabindex 0 · aspect-ratio 4/3
   │  │     ├─ span.m-card__glyph             28px
   │  │     ├─ span.m-card__title             2-line clamp · 13px
   │  │     ├─ span.m-card__host              11px muted · 1 line
   │  │     └─ button.m-card__close            44×44 · aria-label t("tabs.closeTab")
   │  └─ div.m-switcher__safe                 height var(--m-safe-bottom)
   │
   ├─ div#settings-panel (reused desktop node, same ids)   z-index 60
   ├─ div#modal (reused desktop node, same ids)            z-index 80
   └─ div#toast (reused)                                   z-index 120
```

**ID reuse is deliberate.** The mobile shell reuses `#address-input`, `#nav-back`, `#nav-forward`, `#nav-reload`, `#blocked-counter`, `#menu-btn`, `#settings-panel`, `#settings-body`, `#settings-search`, `#settings-lang`, `#settings-reset`, `#settings-close`, `#modal`, `#modal-title`, `#modal-body`, `#modal-close`, `#toast`. That way `wireStaticHandlers()`, `renderOmnibox()`, `updateBlockedCounter()`, settings and modal code work unchanged. Only the *layout* differs. New mobile-only ids are prefixed `m-`.

### 4.2 Behaviour

**Compact URL bar.** `#m-urlpill` is a `<button>`, not an input: tapping it opens `#m-addressbar` (expanded state) and focuses `#address-input` with `select()`. The expanded bar is absolutely positioned over the chrome row, so it never changes the measured content top. Collapsing (`Enter`, `Escape`, Cancel, or a successful navigation) hides the form and refocuses the page: `invoke("set_focus_page"?)` does not exist, so simply blur the input and let the native surface take focus on next tap (documented limitation, no dead API).

Display text = `new URL(url)` → `host + pathname`, truncated to one line; fall back to the raw string on parse failure. Always show the lock glyph from `renderOmnibox()`'s existing secure check.

**Bottom nav.** Four equal cells, 56px, `env(safe-area-inset-bottom)` padding on the container. Back/Forward call `navAction("go_back"|"go_forward")`; `#m-tabs` opens the switcher; `#menu-btn` opens the overflow sheet. No Home button (home is a menu row). Reload lives in the top bar.

**Tab counter.** `state.tabs.length`, updated inside `renderTabs()`. Show `99+` above 99. Painted only when count ≥ 1. `aria-label` = `Tabs, ${n} open`.

**Overflow sheet rows, in order:** New Tab · Bookmarks · History · Downloads · Desktop Site (switch row) · Settings. Each row: 44px min height, label left, chevron/switch right. Tapping a row closes the sheet *before* running the action (so `popOverlay` fires exactly once).

**Desktop Site row.** A real `<input type="checkbox" role="switch">`. On change: persist to `sessionStorage["hebrow.desktopSite"]`, call `invoke("set_desktop_mode", { label: state.active, enabled })`, then `invoke("reload_tab", { label: state.active })`. Only render this row when B2 is available (feature flag `DESKTOP_MODE_IPC = true` set in the same PR that adds the command). Session-scoped, not a setting.

**Tab switcher.** Full-screen, not a sheet. `grid-template-columns: repeat(2, minmax(0,1fr))` at ≥360px, single column below 360px. No thumbnails (native webviews cannot be captured per-tab cheaply; `tabPreviewThumbnails` stays false and is hidden on mobile). Active card gets `aria-current="true"` + `border-color: var(--hebrow-accent)`. Activating a card calls `onActivateTab(label)` then closes the switcher. Close button stops propagation.

**Single-overlay invariant.** At most one of `#m-sheetwrap`, `#m-switcher`, `#m-addressbar` is open at a time. Every open/close transition is mirrored to app.ts through `handlers.onOverlayChange(open)` **exactly once**, so `overlayDepth` stays in `{0,1}` and the page is hidden only while an overlay is visible. Opening the address bar closes an open sheet first.

**Android/WebView constraints**

- `viewport-fit=cover` is already set; keep `env(safe-area-inset-*)` on chrome (top) and nav (bottom) only — never on the scroll containers.
- Address input font ≥ 16px, always. `user-scalable` is **not** disabled (accessibility).
- Every tappable element ≥ 44×44 CSS px, including the switcher close button and sheet rows.
- No desktop window controls anywhere in the mobile tree: window is `decorations: true`, Android draws its own. Do not render minimize/maximize/close.
- No desktop tab strip, no 140px-min-width `.tab` elements, no bookmarks bar, no `.toolbar` row, no `#engine-select` dropdown (engine is a wizard/settings choice).
- Sheets use `max-height: min(72vh, 72dvh)` and `padding-bottom: calc(8px + var(--m-safe-bottom))`; the switcher uses `height: 100dvh`.
- `overscroll-behavior: contain` on `.m-grid` and `.m-sheet__list`; `position: fixed` roots only, no nested `position: fixed`.
- While any overlay is open the page surface is parked at `HIDDEN_BOUNDS` (existing mechanism), because native webviews paint above HTML.

### 4.3 Desktop-only settings hidden on mobile

These registry rows have no mobile surface; hide them with `data-desktop-only` in `renderSettingRow()` when mode is mobile: `tabLayout`, `tabPreviewThumbnails`, `tabPreviewOnHover`, `compactMode`, `showBookmarksBar`, `showHomeButton`, `showStatusBar`, `splitView`, `splitViewRatio`, `ramHud`, `cpuHud`, `screenshotTool`, `regionCapture`, `autostart`, `mouseGestures`, `gestureSensitivity`, `customWallpaper`, `wallpaperOpacity`.

Everything else stays visible and functional (the sync card, privacy toggles, search engine, theme, accent, radius, font scale).

---

## 5. Geometry

### 5.1 Desktop ≥ 768px (unchanged structure, stable at 1440×900)

| Region | Spec height | 1440×900 result |
|---|---|---|
| Tab strip (`#sidebar`, top layout) | 6+32+2 + 1px border = **41** | y 0–41 |
| Toolbar (`#toolbar`) | 7+32+7 + 1px border = **47** | y 41–88 |
| Bookmarks bar (visible) | 4+14+4 + 1px = **23** | y 88–111 |
| Content | — | `{x:0, y:111, width:1440, height:789}` |
| Content, bookmarks hidden | — | `{x:0, y:88, width:1440, height:812}` |
| Left layout (`tabLayout=left`) | sidebar **224** wide; toolbar+bookmarks **70** | `{x:224, y:70, width:1216, height:830}` |

Rules: never hardcode these numbers in JS — `measureAndReportBounds()` keeps using `offsetHeight`/`offsetWidth` (CSS px == Tauri logical px; do not multiply by `devicePixelRatio`). Tab strip keeps `min-width: 140px` per tab; overflow scrolls horizontally. Toolbar keeps omnibox `max-width: 820px`. Desktop chrome must look identical to today at 1440×900 and at 1280×800.

### 5.2 Mobile 390×844 (reference device)

```
chrome  = 48 + safe-top        bottomNav = 56 + safe-bottom
content.y      = chrome
content.height = innerHeight - chrome - bottomNav
content.width  = innerWidth
```

| Case | Safe insets | Chrome bottom | Nav height | Content rect |
|---|---|---|---|---|
| Standard Android (insets 0) | 0 / 0 | 48 | 56 | `{x:0, y:48, w:390, h:740}` |
| Edge-to-edge / cutout | 24 / 24 | 72 | 80 | `{x:0, y:72, w:390, h:692}` |
| Keyboard open (300px, `resizes-content`) | 0 / 0 | 48 | 56 | `{x:0, y:48, w:390, h:440}` |
| Address bar expanded | 0 / 0 | 48 | 56 | unchanged (bar is absolute) |
| Overflow sheet open | 0 / 0 | — | — | `HIDDEN_BOUNDS` |

`measureContentBounds()` lives in `mobile-shell.ts` so selectors stay private:

```ts
const chromeBottom = this.chrome.getBoundingClientRect().bottom;   // includes safe-top
const navH = this.nav.getBoundingClientRect().height;              // includes safe-bottom
const vw = Math.round(window.innerWidth);
const vh = Math.round(window.innerHeight);                         // shrinks with keyboard
return {
  x: 0,
  y: Math.round(chromeBottom),
  width: vw,
  height: Math.max(0, vh - Math.round(chromeBottom) - Math.round(navH)),
};
```

Emit rules (apply to both shells): coalesce resize with `requestAnimationFrame`, and skip the IPC when the rect is byte-identical to the last emitted one. This matters on Android — keyboard open/close fires a burst of `resize` events.

---

## 6. First-run onboarding

### 6.1 Trigger and storage

- Key: **`hebrow_onboarding_done`** in `localStorage`.
- Absent / `null` / `""` → run the wizard.
- Written value: ISO timestamp string (`new Date().toISOString()`). Any non-empty string counts as done, so a future migration can parse it without changing the check.
- `localStorage` may throw (quota, restricted context): wrap read/write in `try/catch`; on write failure keep a module-level `dismissed` flag so the wizard does not reappear during the session. Print one `console.warn`.
- Runs **after** `buildShell()`, `applyTheme()`, `applyCssVars()`, `applyLayout()`, `await refreshTabs()`, `measureAndReportBounds()`. That ordering guarantees: (a) the wizard reads real persisted settings, (b) the page surface already exists and can be hidden, (c) no flash of a half-built shell.
- The wizard is a sibling of `.hebrow` inside `#app`: `position: fixed; inset: 0; z-index: 100;`. Toast (120) stays above it on purpose.

### 6.2 State machine

```
CHECK ──(key absent)──▶ STEP1 ⇄ STEP2 ⇄ STEP3 ──(finish|skip)──▶ DONE
                              │
                              └──(global "Skip setup" from any step)──▶ DONE (keep applied values)
```

```ts
type OnbStep = 1 | 2 | 3;
interface OnbState {
  step: OnbStep;
  theme: "light" | "dark" | "system";
  blocker: boolean;                                   // default true
  engine: "duckduckgo" | "google" | "brave";          // default duckduckgo
  sync: "idle" | "busy" | "connected" | "error";
  error: string | null;
}
```

Initial values are read from live settings: `getSetting("theme")`, `getSetting("adblock")` (default `true`), `localStorage.getItem("hebrow.engine") ?? "duckduckgo"`.

| Event | Guard | Effect |
|---|---|---|
| mount | key absent | `pushOverlay()` once; focus `#onb-title`; render step 1 |
| select theme | step 1 | `setSetting("theme", v)` + `applyTheme()` → **immediate live preview** (persisted now; "Back" does not revert — documented) |
| Next | step 1 | persist nothing extra → step 2 |
| toggle blocker | step 2 | local state only until Next (no side effects mid-wizard) |
| Next | step 2 | `setSetting("adblock", b)`, `setSetting("trackerShield", b)`, `invoke("set_adblock_enabled", { enabled: b })`, `setSetting("onbEngine"?)` → **no**: write `localStorage["hebrow.engine"] = engine` and call `handlers.setEngine(engine)` → step 3 |
| select engine | step 2 | local state + `setEngine` preview (engine affects the very next search only) |
| Back | step 2 or 3 | step − 1, no revert |
| Back | step 1 | hidden (`visibility: hidden`, not `display: none` — no layout shift) |
| Escape | step > 1 | same as Back |
| Create account / Sign in | step 3 | validate email+password → `signUp` / `signIn` from `sync.ts`; success → `sync="connected"`, show "Connected as {email}", primary becomes Finish |
| Skip for now | step 3 | finish without account |
| Skip setup | any step | finish, keep whatever was applied |
| finish | — | write key, `popOverlay()`, remove DOM, restore focus to `#address-input` |
| auth error | step 3 | inline `role="alert"` text, `sync="error"`, controls re-enabled |

Never block finishing on an auth failure. Never revert settings on Back. Never write the done-key before Step 1 renders (so a crash mid-boot retries the wizard).

### 6.3 Bounds interaction

The wizard, all sheets, the switcher and the address bar use the **existing** refcounted overlay mechanism — call `handlers.onOverlayChange(true|false)` (mapped to `pushOverlay`/`popOverlay` in `app.ts`). Never call `invoke("set_content_bounds")` from a feature module: it desynchronises `overlayDepth` and leaves the page permanently parked or permanently visible.

Because onboarding starts with the page hidden, `measureAndReportBounds()`'s `overlayDepth > 0` early-return means no spurious bounds are sent while the wizard is up. On finish, `popOverlay()` recomputes correct bounds automatically — but the recompute must happen **after** any `applyLayout()` that changed chrome height.

### 6.4 Accessibility and focus

- Root: `role="dialog"`, `aria-modal="true"`, `aria-labelledby="onb-title"`, `aria-describedby="onb-sub"`.
- `#onb-title` has `tabindex="-1"` and receives focus on mount; the previously focused element is saved and restored on close.
- Step change: focus moves to the step `<legend>` (also `tabindex="-1"`), and `#onb-step-status` (`aria-live="polite"`) announces `Step N of 3`.
- Focus trap: a `keydown` handler on the root cycles `Tab`/`Shift+Tab` across `root.querySelectorAll('button, input, select, [tabindex]:not([tabindex="-1"])')`, filtering `disabled`, `hidden`, `visibility:hidden`.
- Theme selection uses native `<input type="radio" name="onb-theme">` inside `<label>` cards (arrow-key navigation for free, `:focus-visible` ring). Do not fake it with `aria-pressed` buttons.
- Blocker toggle: native checkbox inside the existing `.toggle` label markup, plus `aria-describedby` for the description.
- Progress: `<div role="progressbar" aria-valuemin="1" aria-valuemax="3" aria-valuenow="N" aria-label="Setup progress">`.
- All buttons ≥ 44px tall on mobile, ≥ 40px on desktop; contrast ≥ 4.5:1 using `--hebrow-text` on `--hebrow-surface`.
- `prefers-reduced-motion` → step transitions are instant.
- The page surface is hidden during the wizard, so the wizard must be the only focus scope: `#app > .hebrow` gets `inert` while the wizard is mounted (supported in Chromium/WebView2 and Android WebView). Remove `inert` on finish.

### 6.5 Step content

**Step 1 — Theme.** Three radio cards: Light / Dark / System. Reuse `t("settings.theme.light")`, `t("settings.theme.dark")`, `t("settings.theme.system")` — do not add duplicate strings. Below them, a non-interactive preview strip (`aria-hidden="true"`) that renders a miniature chrome band + page block using real `--hebrow-*` tokens; it updates on selection, which is what makes the preview feel live. On `system`, also listen to `matchMedia("(prefers-color-scheme: dark)")` while the step is mounted so the preview flips live.

**Step 2 — Privacy + search.** Toggle "Ad & Tracker Blocker" (checked; maps to `adblock` **and** `trackerShield`) with a two-line description. Then a segmented radio group of three search engines: DuckDuckGo, Google, Brave Search, reusing `t("search.ddg")`, `t("search.google")`, `t("search.brave")`. Startpage remains available in Settings but is not offered here (3 options only, per spec).

**Step 3 — Sync (optional).** Short copy, then: email input, password input, primary "Create account", secondary "Sign in", tertiary "Skip for now". Passphrase is not asked; the sync layer already defaults the encryption password to the account password (`syncMasterPassword = passphrase || password` in `handleSyncAuth`). On success show a check + email. Keep the form height stable between idle/busy/error to avoid a jump on mobile.

---

## 7. Module boundaries and data flow

### 7.1 New modules

```
src/mobile-shell.ts     // DOM + local UI state for the mobile shell (no IPC, no settings, no i18n writes)
src/onboarding.ts       // 3-step wizard controller (uses ShellHandlers only)
src/sync-view.ts        // (extraction) shared auth field builder used by settings + onboarding
```

`app.ts` keeps ownership of: `state` (tabs, active, engine, closedStack, adblock), every `invoke(...)`, `overlayDepth`, settings mutation, and i18n. Mobile modules are **presentational**: they render what `app.ts` tells them and emit intents.

### 7.2 Contracts

```ts
// mobile-shell.ts
export type ShellMode = "desktop" | "mobile";
export function detectShellMode(): ShellMode;

export interface MobileShellHandlers {
  onBack(): void;
  onForward(): void;
  onReload(): void;
  onMenuAction(action: "newTab" | "bookmarks" | "history" | "downloads" | "settings"): void;
  onDesktopSite(enabled: boolean): void;
  onNewTab(): void;
  onActivateTab(label: string): void;
  onCloseTab(label: string): void;
  onSubmit(raw: string): void;          // app.ts resolves URL vs query (resolveOmniboxInput)
  onOverlayChange(open: boolean): void; // -> pushOverlay() / popOverlay()
  getDesktopSite(): boolean;
}

export interface MobileShellHandle {
  readonly mode: "mobile";
  readonly root: HTMLElement;
  setTabs(tabs: TabInfo[], activeLabel: string | null): void;
  setUrl(url: string): void;
  setBlocked(count: number, enabled: boolean): void;
  measureContentBounds(): ContentBounds;
  isOverlayOpen(): boolean;
  destroy(): void;
}

export function createMobileShell(host: HTMLElement, h: MobileShellHandlers): MobileShellHandle;
```

```ts
// onboarding.ts
export interface OnboardingDeps {
  setEngine(id: string): void;                 // app.ts: state.engine + els.engineSelect (if present) + localStorage
  setBlocker(enabled: boolean): void;          // app.ts: setSetting + invoke("set_adblock_enabled")
  applyTheme(): void;                          // app.ts: existing function
  onOverlayChange(open: boolean): void;        // -> pushOverlay/popOverlay (refcount-safe)
  getInitial(): { theme: string; blocker: boolean; engine: string };
}
export function needsOnboarding(): boolean;
export function startOnboarding(deps: OnboardingDeps): void;
```

### 7.3 Branch points in `app.ts` (exactly six — do not add more)

1. **`startApp()`** — `const mode = detectShellMode();` → `buildShell(mode)`; register the `matchMedia` listener only when `!isAndroid()`; register keyboard shortcuts only when `mode === "desktop"`; after `measureAndReportBounds()`, call `startOnboarding()` when `needsOnboarding()`.
2. **`buildShell(mode)`** — split into `buildDesktopShell()` (existing body verbatim) and `buildMobileShell()` (`createMobileShell(...)`). Both must populate the shared `els` keys; mobile leaves `engineSelect`/`screenshotBtn`/`qrBtn`/`bookmarksBar` absent → type them optional and guard the two reads (`state.engine` restore, `renderBookmarks`).
3. **`renderTabs()`** — `mode === "mobile"` → `mobile.setTabs(state.tabs, state.active); mobile.setBlocked(...)` and return; else existing strip rendering.
4. **`renderOmnibox()`** — after the existing badge/value writes, `mobile?.setUrl(active?.url ?? "")`.
5. **`measureAndReportBounds()`** — `mode === "mobile"` → `bounds = mobile.measureContentBounds()`; else existing math. Keep the `overlayDepth > 0` early-return and the rAF/identical-rect coalescing for both.
6. **`applyLayout()`** — desktop-only body (bookmarks bar, home button, `is-left`); on mobile just `renderTabs()` + `measureAndReportBounds()`.

`applySettingSideEffect` needs no new cases: `theme` → `applyTheme()` (works in the wizard preview), `adblock` → existing `set_adblock_enabled`, `tabLayout`/`showBookmarksBar`/`showHomeButton` → `applyLayout()` which is a no-op on mobile.

### 7.4 Event flow (one direction)

```
native  ──tab://url | tab://title | tabs://changed──▶ app.ts state
app.ts  ──mobile.setTabs()/setUrl()/setBlocked()────▶ mobile-shell (render only)
mobile-shell ──handlers.on*()──────────────────────▶ app.ts
app.ts  ──invoke(create_tab|set_active_tab|navigate_tab|go_back|reload_tab)──▶ Rust
app.ts  ──set_content_bounds──▶ Rust ──▶ page surface geometry
```

`mobile-shell.ts` must not import `@tauri-apps/api`, `settings-registry`, `i18n` (labels are passed in or read from the shared `t()` in `app.ts`), or `sync`.

---

## 8. New i18n keys (English is the source of truth; add to all six dictionaries)

```
onb.title            "Set up Hebrow"
onb.sub              "Three quick choices. You can change everything later in Settings."
onb.skip             "Skip setup"
onb.back             "Back"
onb.next             "Next"
onb.finish           "Finish"
onb.stepStatus       "Step {n} of 3"
onb.theme.title      "Choose a theme"
onb.theme.sub        "Switch any time. System follows your device."
onb.privacy.title    "Privacy defaults"
onb.privacy.sub      "Blocking is on by default. Turning it off weakens protection on every site."
onb.blocker          "Ad & Tracker Blocker"
onb.blocker.desc     "Blocks ads, trackers and cosmetic ad containers at the engine layer."
onb.engine           "Search engine"
onb.sync.title       "Cloud Sync (optional)"
onb.sync.sub         "Settings and bookmarks are encrypted on this device before upload."
onb.sync.create      "Create account"
onb.sync.signin      "Sign in"
onb.sync.skip        "Skip for now"
onb.sync.connected   "Connected as {email}"
onb.email            "Email"
onb.password         "Password"
onb.error.required   "Enter your email and password."
```

Reuse (do not duplicate): `settings.theme.*`, `search.ddg|google|brave`, `tabs.newTab`, `tabs.closeTab`, `common.ok|cancel|enabled|disabled`, `nav.*`, `menu.*`, `settings.title`.

Plurals: use `onb.stepStatus` with interpolation; `t()` already supports `{var}`.

---

## 9. File change map

| File | Change |
|---|---|
| `public-core/src/mobile-shell.ts` | **new** — DOM builder, sheets, switcher, measure |
| `public-core/src/onboarding.ts` | **new** — 3-step state machine + focus trap |
| `public-core/src/sync-view.ts` | **new (extraction)** — move the auth field/status builders out of `renderSyncSection()`; both call sites share it |
| `public-core/src/app.ts` | six branch points (§7.3), `els` optional keys, `applySettingSideEffect` routing for `setEngine`, onboarding mount, resize coalescing |
| `public-core/src/styles.css` | token block + one scoped mobile section `[data-shell="mobile"]` + `.onb*` block; no edits to existing desktop selectors |
| `public-core/src/i18n.ts` | §8 keys ×6 locales |
| `public-core/index.html` | add `interactive-widget=resizes-content` to the viewport meta |
| `public-core/src-tauri/src/webview_manager.rs` | B1 (mobile page surface + bounds) · B2 (`set_desktop_mode`) — backend owner, not frontend, but blocks `Desktop Site` |
| `public-core/src-tauri/tauri.conf.json` | optional: default window `1440×900` so QA screenshots match the spec size |

No changes to CSP are required (no external assets, inline styles already allowed). If an inline SVG icon font is introduced, it is blocked by `font-src 'self' data:` — stay with inline `<svg>`.

---

## 10. QA checklist

Run every item before the PR is reviewable. Desktop items are regressions — they must pass unchanged.

**Desktop 1440×900 (`D`)**
- `D-1` Chrome measures `{x:0,y:111,w:1440,h:789}` with bookmarks visible; `{y:88,h:812}` hidden. DevTools: log the emitted `set_content_bounds` payload.
- `D-2` Left layout: `{x:224,y:70,w:1216,h:830}`; sidebar resize does not clip tab labels.
- `D-3` No mobile node exists in the DOM (`document.querySelectorAll('[data-shell="mobile"]').length === 0`) and no `m-*` rule computes a non-`none` display.
- `D-4` No element has `id` duplicated (IDs are shared across modes, never simultaneous).
- `D-5` Resize 1440 → 1024 → 800: bounds update once per frame, no flicker, no duplicated IPC.
- `D-6` Resize to 640×767: shell swaps to mobile with no console error, no orphan listeners; swap back at 768.
- `D-7` Existing behaviours intact: Ctrl+T/W/L/K, tab strip scroll, bookmarks bar, QR, screenshot, command palette, settings search.

**Mobile shell 390×844 (`M`)**
- `M-0` **Gate:** on Android, the shell chrome remains visible after a page load, and `set_content_bounds` repositioned the page (B1 done).
- `M-1` Content rect `{x:0,y:48,w:390,h:740}` (insets 0) and `{y:72,h:692}` (insets 24/24).
- `M-2` Tap the URL pill → address bar expands, input focused, font-size computed ≥ 16px, content rect unchanged.
- `M-3` Bottom nav is 56px + safe area; every button hit-test is ≥ 44×44 (use DevTools element metrics).
- `M-4` Tab counter matches `list_tabs().length`; create/close a tab → badge updates within one `tabs://changed`.
- `M-5` Overflow sheet: opens over the page (page hidden), all six rows present, backdrop + swipe-down > 64px closes, `overlayDepth` returns to 0 (page visible again).
- `M-6` Sheet → tab switcher transition leaves exactly one open overlay (page stays hidden); closing both restores bounds once.
- `M-7` Switching tab: action + close buttons both work; active card has `aria-current="true"`; grid is 2 columns at 390, 1 column at 320.
- `M-8` Keyboard open/close: bounds shrink/grow once, no oscillation, no `resize` storm in the log.
- `M-9` Rotate 390×844 → 844×390: still mobile (Android forced), nav stays 56px, content height > 0.
- `M-10` No desktop window controls, no tab strip, no bookmarks bar, no horizontal scrollbar on `<body>`.

**Onboarding (`O`)**
- `O-1` Fresh profile (`localStorage.clear()`): wizard appears before any page content, step 1, focus on title, step status reads "Step 1 of 3".
- `O-2` Selecting Light/Dark/System repaints the whole wizard **and** the preview instantly; `document.documentElement.dataset.theme` + `.light` class match.
- `O-3` Step 2: blocker toggle is ON by default; toggle off → Next → `getSetting("adblock") === false` **and** `getSetting("trackerShield") === false` **and** `get_adblock_stats().enabled === false`.
- `O-4` Step 2: choosing Google then finishing → `localStorage["hebrow.engine"] === "google"` and the next omnibox query hits `google.com/search`.
- `O-5` Step 3: Skip → key written, wizard gone, page visible, focus on `#address-input`.
- `O-6` Step 3: valid sign-up → "Connected as …", Finish → key written; invalid input → inline `role="alert"`, no key written, wizard still usable.
- `O-7` Back from 2→1 and 3→2 does not revert theme/engine/blocker; Back is hidden on step 1; Escape behaves as Back on 2 and 3.
- `O-8` Focus trap: Tab from the last control wraps to the first; Shift+Tab from the first wraps to the last; nothing outside the wizard is reachable.
- `O-9` `localStorage` absent/throwing (DevTools override): wizard still completes and does not reappear in the same session.
- `O-10` Relaunch after completion: wizard does not appear; `hebrow_onboarding_done` value is an ISO string.
- `O-11` Start the wizard on mobile: content bounds are `HIDDEN_BOUNDS` while open, restored exactly once on finish.

**Both (`X`)**
- `X-1` `npm run build` → `tsc --noEmit` clean, no unused exports.
- `X-2` Zero dead code: `grep -rn "mobile-shell\|onboarding" src/` shows real call sites; every `export` in the new modules is imported somewhere; no `hidden` sheet is unreachable; no `data-shell` branch returns early into an empty function.
- `X-3` Grep the built CSS for `[data-shell="mobile"]` — every rule is inside a mobile-scoped selector.
- `X-4` Both shells reachable in one build (no compile-time flag that disables one).
- `X-5` `prefers-reduced-motion: reduce` → no transitions on sheets, wizard steps, or switcher.
- `X-6` Light and dark at both sizes: no hardcoded hex outside `:root`/`html.light`; contrast ≥ 4.5:1 on chrome text and sheet rows.
- `X-7` 200% OS font scale (`fontScale` 150) on mobile: nav labels do not clip, address input ≥ 16px, no horizontal scroll.
- `X-8` Locale az/tr/ru/de/es: no truncated primary buttons on mobile (German "Erstellen Sie ein Konto" must fit or wrap to 2 lines).
- `X-9` No new `console.error` in a clean session (bounds IPC failures included).
