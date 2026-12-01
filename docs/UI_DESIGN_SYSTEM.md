# Hebrow UI Design System

Implementation guide for the Hebrow browser shell in `public-core`. The look is
**native browser chrome** (Firefox / Arc / modern Chromium), not a themed app:
flat opaque surfaces, 1px borders, neutral elevation, one blue accent used for
focus and active state, and compact 6-8px geometry.

Files:

- `public-core/src/design-tokens.css` - the token contract (`:root` dark,
  `html.light` light).
- `docs/UI_DESIGN_SYSTEM.md` - this guide.

Retired from the old shell: its mint and periwinkle accents, the AMOLED base,
colored glows, accent-tinted panels, translucent/glass chrome, and oversized
pill shapes. Do not reintroduce off-palette high-chroma accents, gradient
fills, backdrop blur, or fully rounded controls.

---

## 1. Palette (exact values)

| Role | Light | Dark |
| --- | --- | --- |
| Primary surface | `#FFFFFF` | `#121214` |
| Secondary toolbar / tab surface | `#F4F4F6` | `#1C1C1F` |
| Window canvas / recessed well | `#F4F4F6` | `#121214` |
| Primary text | `#18181B` | `#F4F4F5` |
| Muted text | `#52525B` | `#A1A1AA` |
| Crisp 1px border | `#E4E4E7` | `#27272A` |
| Focus / active accent | `#2563EB` | `#3B82F6` |
| Accent soft tint | `rgba(37, 99, 235, 0.10)` | `rgba(59, 130, 246, 0.16)` |
| Primary CTA fill | `#2563EB` | `#2563EB` |
| On accent (text/icon) | `#FFFFFF` | `#FFFFFF` |
| Hover fill | `#EDEDF0` | `#26262A` |
| Pressed fill | `#E4E4E7` | `#2E2E33` |

Accent usage is deliberately narrow: focus rings, a 2px active-tab indicator,
link text, selected-row tint (`--hebrow-accent-soft`), and the primary CTA fill
(`--hebrow-accent-fill`, always with white text). Never use accent for large
backgrounds, headers, or decorative fills.

---

## 2. Token contract

```css
:root { color-scheme: dark; }      /* default */
html.light { color-scheme: light; } /* app.ts toggles .light */
```

Keep these public names stable. `app.ts` writes `--hebrow-radius` and
`--hebrow-font-scale`; accent colours are fixed by the design system. See
[Integration notes](#8-integration-notes).

### 2.1 Color and surface tokens

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `--hebrow-bg` | `#121214` | `#F4F4F6` | Window canvas, recessed wells, settings page |
| `--hebrow-surface` | `#121214` | `#FFFFFF` | Cards, modals, inputs, active tab, panels |
| `--hebrow-surface2` | `#1C1C1F` | `#F4F4F6` | Secondary fill, grouped rows, inactive chrome |
| `--hebrow-toolbar` | `#1C1C1F` | `#F4F4F6` | Tab strip, toolbar, bookmark bar, sidebar |
| `--hebrow-hover` | `#26262A` | `#EDEDF0` | Hover fill for tabs, rows, icon buttons |
| `--hebrow-active` | `#2E2E33` | `#E4E4E7` | Pressed / selected fill |
| `--hebrow-border` | `#27272A` | `#E4E4E7` | All 1px dividers and default control borders |
| `--hebrow-border-strong` | `#71717A` | `#85858C` | Boundary needing 3:1 non-text contrast |
| `--hebrow-scrim` | `rgba(0, 0, 0, 0.62)` | `rgba(24, 24, 27, 0.42)` | Modal / palette backdrop |
| `--hebrow-text` | `#F4F4F5` | `#18181B` | Primary text and icons |
| `--hebrow-muted` | `#A1A1AA` | `#52525B` | Secondary text, placeholders, inactive tabs |
| `--hebrow-faint` | `#71717A` | `#6B6B74` | Decorative icons and disabled text only |
| `--hebrow-on-accent` | `#FFFFFF` | `#FFFFFF` | Text/icons on accent fill |
| `--hebrow-accent` | `#3B82F6` | `#2563EB` | Focus, active, links, selected |
| `--hebrow-accent-2` | `#60A5FA` | `#1D4ED8` | Secondary emphasis and link hover |
| `--hebrow-accent-fill` | `#2563EB` | `#2563EB` | Primary button background |
| `--hebrow-accent-fill-hover` | `#1D4ED8` | `#1D4ED8` | Primary button hover/pressed |
| `--hebrow-accent-soft` | `rgba(59, 130, 246, 0.16)` | `rgba(37, 99, 235, 0.10)` | Selected rows, active option tint |
| `--hebrow-accent-border` | `rgba(59, 130, 246, 0.38)` | `rgba(37, 99, 235, 0.28)` | Accent outline on selected cards |
| `--hebrow-focus-ring` | `#3B82F6` | `#2563EB` | `outline-color` for `:focus-visible` |
| `--hebrow-selection` | `rgba(59, 130, 246, 0.32)` | `rgba(37, 99, 235, 0.22)` | `::selection` |
| `--hebrow-success` | `#3FB950` | `#1A7F37` | Success text/icons |
| `--hebrow-warning` | `#D29922` | `#9A6700` | Warning text/icons |
| `--hebrow-danger` | `#F85149` | `#CF222E` | Errors, destructive actions |
| `--hebrow-info` | `#3B82F6` | `#2563EB` | Informational text/icons |

### 2.2 Radii and layout tokens

| Token | Value | Use |
| --- | --- | --- |
| `--hebrow-radius` | `8px` | Public default radius; cards and modals |
| `--hebrow-radius-sm` | `4px` | Keycaps, scrollbar thumb, switch knob, tiny badges |
| `--hebrow-radius-control` | `6px` | Buttons, inputs, selects, tabs, omnibox, chips |
| `--hebrow-radius-card` | `8px` | Cards, modals, command palette, toast, onboarding card |
| `--hebrow-radius-bar` | `0px` | Edge-to-edge mobile bars and full-screen sheets |
| `--hebrow-chrome-h` | `84px` | Desktop top chrome (36px tab strip + 48px toolbar) |
| `--hebrow-tabstrip-h` | `36px` | Desktop tab strip |
| `--hebrow-toolbar-h` | `48px` | Desktop toolbar |
| `--hebrow-mobile-bar-h` | `56px` | Mobile bottom navigation bar (including compact omnibox) |
| `--hebrow-control-h` | `32px` | Desktop control height |
| `--hebrow-control-h-sm` | `28px` | Dense control height (tab close, badge) |
| `--hebrow-touch-target` | `44px` | Minimum mobile/coarse-pointer target |
| `--hebrow-sidebar-w` | `224px` | Arc-style left tab sidebar |
| `--hebrow-omnibox-max` | `820px` | Desktop omnibox max width |
| `--hebrow-safe-top` | `env(safe-area-inset-top, 0px)` | Mobile notch inset |
| `--hebrow-safe-right` | `env(safe-area-inset-right, 0px)` | Mobile side inset |
| `--hebrow-safe-bottom` | `env(safe-area-inset-bottom, 0px)` | Mobile home-indicator inset |
| `--hebrow-safe-left` | `env(safe-area-inset-left, 0px)` | Mobile side inset |
| `--hebrow-font-scale` | `1` | User text scale multiplier (0.75-1.5) |

### 2.3 Typography

| Token | Value |
| --- | --- |
| `--hebrow-font-sans` | `"Segoe UI", "Inter", "Noto Sans Hebrew", system-ui, -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif` |
| `--hebrow-font-mono` | `"Cascadia Code", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` |
| `--hebrow-font-size-xs` | `11px` |
| `--hebrow-font-size-sm` | `12px` |
| `--hebrow-font-size-md` | `13px` |
| `--hebrow-font-size-base` | `14px` |
| `--hebrow-font-size-lg` | `16px` |
| `--hebrow-font-size-xl` | `20px` |
| `--hebrow-font-size-2xl` | `24px` |
| `--hebrow-font-size-3xl` | `30px` |
| `--hebrow-line-tight` | `1.25` |
| `--hebrow-line-normal` | `1.5` |
| `--hebrow-line-relaxed` | `1.65` |
| `--hebrow-weight-regular` | `400` |
| `--hebrow-weight-medium` | `500` |
| `--hebrow-weight-semibold` | `600` |
| `--hebrow-weight-bold` | `700` |
| `--hebrow-tracking-caps` | `0.06em` |

Shell text is 14px multiplied by `--hebrow-font-scale`. Inputs on mobile are
16px to avoid WebView zoom.

### 2.4 Spacing, motion, elevation

| Token | Value |
| --- | --- |
| `--hebrow-space-05` | `2px` |
| `--hebrow-space-1` | `4px` |
| `--hebrow-space-2` | `8px` |
| `--hebrow-space-3` | `12px` |
| `--hebrow-space-4` | `16px` |
| `--hebrow-space-5` | `20px` |
| `--hebrow-space-6` | `24px` |
| `--hebrow-space-8` | `32px` |
| `--hebrow-space-10` | `40px` |
| `--hebrow-space-12` | `48px` |
| `--hebrow-space-16` | `64px` |
| `--hebrow-ease` | `cubic-bezier(0.2, 0, 0, 1)` |
| `--hebrow-duration-fast` / `--hebrow-duration` / `--hebrow-duration-slow` | `120ms` / `160ms` / `240ms` |
| `--hebrow-transition-control` | color, background, border, box-shadow at `fast` |
| `--hebrow-transition-panel` | opacity and transform at `normal` |

Elevation is neutral and soft. Only overlays lift; chrome stays flat.

| Token | Dark | Light |
| --- | --- | --- |
| `--shadow-xs` | `0 1px 2px rgba(0,0,0,.40)` | `0 1px 2px rgba(24,24,27,.05)` |
| `--shadow-sm` | `0 1px 3px rgba(0,0,0,.45)` | `0 1px 3px rgba(24,24,27,.08)` |
| `--shadow` | `0 1px 2px rgba(0,0,0,.40), 0 8px 24px rgba(0,0,0,.35)` | `0 1px 2px rgba(24,24,27,.06), 0 8px 24px rgba(24,24,27,.10)` |
| `--shadow-lg` | `0 16px 40px rgba(0,0,0,.45)` | `0 16px 40px rgba(24,24,27,.14)` |

`prefers-reduced-motion: reduce` collapses all durations to `1ms` in the token
file. Do not add per-component motion overrides that ignore it.

---

## 3. Component mapping

| Selector / component | Tokens | Rules |
| --- | --- | --- |
| `.hebrow` | `--hebrow-bg`, `--hebrow-text`, `--hebrow-font-sans` | Full-height column; shell font `calc(14px * --hebrow-font-scale)` |
| `.sidebar`, `.toolbar`, `.bookmarks-bar`, `.status-bar` | `--hebrow-toolbar`, `--hebrow-border` | Opaque surface, 1px border on the content-facing edge, no shadow |
| `.tab` | `--hebrow-radius-control`, `--hebrow-muted`, `--hebrow-hover` | 32px high, 140-220px wide, 6px radius, 120ms hover |
| `.tab.is-active` | `--hebrow-surface`, `--hebrow-accent` | Surface fill plus 2px accent indicator (bottom in top layout, inline-start in sidebar) |
| `.tab__close` | `--hebrow-radius-sm`, `--hebrow-surface2` | 16px glyph inside a 24-28px desktop hit area; 44px mobile |
| `.icon-btn`, `.new-tab-btn` | `--hebrow-radius-control`, `--hebrow-control-h` | 32x32 desktop, muted to text on hover; 44x44 mobile |
| `.omnibox` | `--hebrow-surface`, `--hebrow-border`, `--hebrow-radius-control` | 32px high desktop / 44px mobile, 6px radius, 1px border; accent border + 3px accent-soft halo on focus |
| `.ssl-badge` | `--hebrow-muted` / `--hebrow-text` | Neutral lock icon, never green |
| `.blocked-counter` | `--hebrow-accent-soft`, `--hebrow-accent`, `--hebrow-radius-sm` | 20-22px high badge, no pill geometry |
| `.bookmark-chip` | `--hebrow-radius-control`, `--hebrow-muted` | 24-28px high, hover `--hebrow-hover`, text to primary |
| `.settings-panel` | `--hebrow-bg`, `--hebrow-toolbar` | Opaque page; sticky header/tools use toolbar surface |
| `.settings-search`, `.setting-*`, `.sync-input` | `--hebrow-surface`, `--hebrow-border`, `--hebrow-radius-control` | 1px border, 6px radius, accent focus ring; 32px desktop / 44px mobile |
| `.sync-card` | `--hebrow-surface`, `--hebrow-border`, `--hebrow-radius-card` | Plain surface + 1px border; remove the accent-tinted fill |
| `.toggle__slider` | `--hebrow-radius-control`, `--hebrow-border-strong` | 36x20 track with 6px radius, 14px knob with 4px radius; off = `--hebrow-surface2` + strong border, on = `--hebrow-accent`; no full-round track |
| `.modal` / `.modal__card` | `--hebrow-scrim`, `--hebrow-surface`, `--hebrow-radius-card`, `--shadow-lg` | 480px max width, 8px radius, 1px border; scrim only, no blur |
| `.cmdp__panel` | `--hebrow-surface`, `--hebrow-radius-card`, `--shadow-lg` | 620px max width; rows 6px radius; overlay scrim |
| `.toast` | `--hebrow-surface2`, `--hebrow-border`, `--hebrow-radius-card`, `--shadow` | 8px radius, one line, top-right desktop; above bottom bar + safe area on mobile |
| `.btn` | `--hebrow-radius-control`, `--hebrow-surface2`, `--hebrow-border` | 32px desktop / 44px mobile, semibold 13-14px; primary uses `--hebrow-accent-fill` + `--hebrow-on-accent`; hover `--hebrow-accent-fill-hover` |
| `.list-item`, `.cmdp__item` | `--hebrow-radius-control`, `--hebrow-hover` | 36px minimum desktop, 44px mobile; selected uses `--hebrow-accent-soft` |
| `.qr-svg svg` | `--hebrow-radius-control` | White quiet zone, 6px radius |
| Scrollbars | `--hebrow-radius-sm`, `--hebrow-border-strong` | 10px track, 4px thumb; no full-round thumb |
| `.boot__mark` | `--hebrow-surface`, `--hebrow-border`, `--hebrow-radius-card` | 8px radius, no glow |

### Component radii summary

- Controls (button, input, select, tab, chip, switch track): **6px**.
- Cards, modals, command palette, toast, onboarding card: **8px**.
- Keycaps, scrollbar, switch knob, tiny badge: **4px**.
- Edge-to-edge mobile bars and full-screen mobile sheets: **0px**.
- Nothing is fully rounded. No oversized pill geometry.

Hover and pressed states use `--hebrow-hover` and `--hebrow-active`.
`--hebrow-surface2` is a static secondary fill, not a hover state.

---

## 4. First-run onboarding wizard

A three-step modal shown only when onboarding has not been completed. It uses
the existing overlay contract: call `pushOverlay()` when it opens and
`popOverlay()` when it closes so the native tab webview is moved out of the way.

### Trigger and persistence

- Storage key: **`hebrow_onboarding_done`**.
- Show only while `localStorage.getItem("hebrow_onboarding_done") !== "1"`.
- Set to `"1"` on **Finish**, **Skip for now**, or close/Escape (dismiss counts
  as opting out; do not nag again).
- If the app quits mid-wizard without closing, the key stays unset and the
  wizard starts again at step 1 on the next launch.
- For development, `localStorage.removeItem("hebrow_onboarding_done")` replays it.

```ts
const ONBOARDING_KEY = "hebrow_onboarding_done";
const needsOnboarding = () => localStorage.getItem(ONBOARDING_KEY) !== "1";
const finishOnboarding = () => localStorage.setItem(ONBOARDING_KEY, "1");
```

### Shell

- Overlay `position: fixed; inset: 0; background: var(--hebrow-scrim)`, no blur.
- Card: `width: min(440px, calc(100vw - 32px))`, surface, 1px border, 8px
  radius, `--shadow-lg`, padding 24px; `z-index: 100` (above modal 80 and
  command palette 90, below toast 120).
- Header: "Step 1 of 3" in 12px muted, title 20px semibold, subtitle 13px muted.
- Footer: Back (secondary), primary Continue/Finish, and a quiet Skip action.
  Buttons are 32px desktop / 44px mobile, 6px radius.
- Focus trap, `role="dialog"`, `aria-modal="true"`, labelled by the step title;
  return focus to the trigger on close. Arrow keys move within radio groups.

### Step 1 - Theme with live preview

Three selectable cards: **Light**, **Dark**, **System**. Each card contains a
live miniature window preview: tab strip and toolbar using `--hebrow-toolbar`,
an omnibox, and a content block using `--hebrow-surface` with an `#18181B` /
`#F4F4F5` headline and two muted text lines. Cards use 6px radius, 1px border;
the selected card uses `--hebrow-accent-border` + `--hebrow-accent-soft` and a
small check mark (not color alone).

Selecting a card applies the theme immediately by toggling `html.light` and
`dataset.theme`. `System` follows `prefers-color-scheme` live. Capture the
saved theme on open; restore it if the wizard is dismissed before Continue.

```ts
function previewTheme(theme: "light" | "dark" | "system") {
  const light = theme === "light" ||
    (theme === "system" && matchMedia("(prefers-color-scheme: light)").matches);
  document.documentElement.classList.toggle("light", light);
  document.documentElement.dataset.theme = light ? "light" : "dark";
}
```

Persist with `setSetting("theme", theme)` on Continue.

### Step 2 - Privacy and search

- A single switch row, **"Block ads & trackers"**, checked **ON by default**.
  It controls `adblock`, `trackerShield`, and `cosmeticFiltering` together and
  triggers the same backend side effect as Settings (`set_adblock_enabled`).
  Copy: "EasyList, tracker shield, and cosmetic filtering. On by default."
- Search engine radio cards: **DuckDuckGo** (default), **Google**, **Brave
  Search**. Persist to `localStorage.setItem("hebrow.engine", engine)` using
  the existing ids `duckduckgo`, `google`, `brave`. Do not add Startpage here;
  it remains an advanced option elsewhere.
- Explain that both choices can be changed later in Settings.

### Step 3 - Optional Cloud Sync

- Heading "Cloud Sync (optional)" and one sentence: end-to-end encrypted
  settings/bookmarks; an account is not required to use Hebrow.
- If a session exists (`getSyncSession()`), show "Connected as {email}" and a
  neutral Connected badge; primary action is **Finish**.
- Otherwise show **Sign in** and **Create account** buttons plus inline fields
  (email, password, optional encryption passphrase). Reuse `signIn` / `signUp`
  from `sync.ts`. Errors render inline in `--hebrow-danger`; busy controls are
  disabled at 50% opacity. Auth failure never blocks the wizard.
- Primary completion is **Finish**. **Skip for now** completes immediately
  without creating an account. Both paths call `finishOnboarding()`.

### Completion

On Finish/Skip/close: close the overlay, `popOverlay()`, set the persistence
key, and show the existing neutral toast ("You're all set") for 1.8s. Do not
persist the key when merely advancing from step 1 to step 2.

---

## 5. Responsive rules

Breakpoint: **768px**. `>= 768px` is Desktop Chrome; `< 768px` is the Mobile
Browser Shell. Do not introduce a second breakpoint for chrome layout.

### Desktop Chrome (`>= 768px`)

- Top chrome is 84px: 36px tab strip + 48px toolbar, separated by 1px borders.
- Optional 32px bookmarks bar and 22px status bar, both on `--hebrow-toolbar`.
- Left layout uses a 224px sidebar; the sidebar is toolbar surface with a 1px
  inline-end border and 6px tab radii.
- Tabs: 32px high, 140-220px wide, pinned 36px wide, 6px radius; active tab uses
  surface + 2px accent indicator; close button appears on hover/active.
- Toolbar: 32x32 icon buttons with 4px gaps; omnibox max 820px, 32px high, 6px
  radius; engine select and security glyph stay muted.
- Hover is available but never required. Focus rings and selected states carry
  the same information.
- Modals are centered cards (480px); command palette is 620px; both 8px radius
  with `--shadow-lg`.
- Chrome is opaque. Use the solid surface; never apply backdrop blur.

### Mobile Browser Shell (`< 768px`)

- Single column, no sidebar, no bookmark bar, no status bar.
- One edge-to-edge bottom navigation bar, `--hebrow-mobile-bar-h` (56px) with
  `border-radius: var(--hebrow-radius-bar)` (0) and no side borders.
  - The bar contains Back, Forward, a compact URL/search omnibox, the tab
    counter, and the overflow menu.
  - Reload, bookmarks, history, downloads, Desktop Site, and Settings live in
    the overflow menu.
- Add safe-area padding to the bottom bar; its measured height includes
  `--hebrow-safe-bottom`.
- Omnibox fills the bar: 44px high, 6px radius, 16px text; the engine selector
  and screenshot/QR actions stay in Settings/menu.
- Tabs open as a full-screen sheet (0 radius) with 44px rows; dialogs become
  full-screen sheets (0 radius) or centered 8px cards. Never use pill sheets.
- All controls are at least 44x44 with at least 8px separation; pressed states
  use `--hebrow-accent-soft` or `--hebrow-hover`.
- Hide hover-only affordances; no function depends on a gesture.
- Content offset must include the bottom bar and safe inset:

```css
padding-bottom: calc(var(--hebrow-mobile-bar-h) + var(--hebrow-safe-bottom));
padding-inline: var(--hebrow-safe-left) var(--hebrow-safe-right);
```

---

## 6. Accessibility and interaction

### Focus

- Every interactive element gets `outline: 2px solid var(--hebrow-focus-ring);`
  `outline-offset: 2px;` via `:focus-visible`. If the ring would be clipped, use
  `outline-offset: -2px`.
- Inputs also set `border-color: var(--hebrow-accent)` and a 3px
  `--hebrow-accent-soft` halo while focused.
- Never ship `outline: none` without an equivalent visible indicator.
- Tab order follows visual order; Escape closes overlays; focus returns to the
  trigger.

### Touch targets

- Minimum 44x44 CSS px on mobile and all coarse pointers.
- Desktop icon buttons may be 32x32 visually, with at least 4px between targets.
- Tab close, badge actions, and switch rows need an expanded hit area (padding
  or `::after`) so the target is 44px on touch even when the glyph is small.

### Contrast

- Body text is about 17:1 in both themes.
- Muted text is about 7:1 on white and 6.6:1 on the dark toolbar surface.
- Accent is about 5.1:1 on both primary surfaces; white on `--hebrow-accent-fill`
  is about 5.2:1.
- `--hebrow-border` (`#E4E4E7` / `#27272A`) is the mandated crisp divider but
  is below 3:1. Use `--hebrow-border-strong` (about 3.3-3.9:1) or the focus ring
  wherever a control boundary must independently meet WCAG 1.4.11.
- Status color is never the only signal; pair it with an icon or text.

### Text and motion

- Support `--hebrow-font-scale` 0.75-1.5 and browser zoom to 200% without
  clipping; avoid fixed heights on text containers.
- Transitions are 120-240ms with `--hebrow-ease`; reduced motion is honored by
  the token file.
- Use logical properties (`padding-inline`, `border-inline-end`, `inset-inline`)
  for RTL; mirror directional icons, not text.

---

## 7. Audit checklist

- [ ] Palette values match the table in section 1; no off-palette high-chroma
      accents (including the old mint and periwinkle).
- [ ] No gradient fills, colored glows, glass blur, or `backdrop-filter` on chrome.
- [ ] Radii are only 4 / 6 / 8 / 0; no fully rounded or oversized pill controls.
- [ ] Omnibox, chips, badges, toasts, switches, and scrollbars are not pills.
- [ ] Light and dark both pass at 1px borders and flat opaque surfaces.
- [ ] `color-scheme` is dark on `:root` and light on `html.light`.
- [ ] Focus-visible ring is present on every control in both themes.
- [ ] Mobile controls are 44x44 and bars are edge-to-edge with 0 radius.
- [ ] Safe-area insets are applied to top/bottom bars and content offset.
- [ ] Text contrast is at least 4.5:1; large text and UI boundaries at least 3:1.
- [ ] No hover-only function; selected/active states are visible without hover.
- [ ] Motion respects `prefers-reduced-motion`.
- [ ] Shadows are neutral black/white alpha only; no colored elevation.
- [ ] Onboarding defaults: ad/tracker blocker ON, DuckDuckGo selected.
- [ ] Onboarding key is `hebrow_onboarding_done` and set only on finish/skip/close.
- [ ] RTL layout uses logical properties and mirrored directional icons.
- [ ] Chrome remains usable at 200% text scaling and 320px width.

---

## 8. Integration notes

These notes were applied in the UI overhaul and must stay true:

1. **Import order.** Load tokens before the shell styles:
   `import "./design-tokens.css"; import "./styles.css";` (or an `@import` at
   the top of `styles.css`). Later legacy rules must not redefine token names.
2. **Inline variables win.** `app.ts#applyCssVars()` writes `--hebrow-radius` and
   `--hebrow-font-scale` inline. Accent colours stay fixed in the token file:
   do not reintroduce a per-user accent setting or inline accent variables.
3. **Replace legacy geometry.** Remove the old full-round radii on `.omnibox`,
   `.blocked-counter`, `.bookmark-chip`, `.sync-pill`, `.setting-default-badge`,
   `.toggle__slider`, `.toast`, and scrollbar thumbs; use the tokens above.
   Remove the 14px command-palette radius and the 1.25rem boot mark radius.
4. **Remove tinted/glow effects.** Drop `color-mix(... accent ...)` panel fills
   and colored/dark glow shadows; use `--hebrow-surface` + 1px border and the
   neutral `--shadow` scale.
5. **Theme contract.** Keep `:root` as dark and `html.light` as light. Do not add
   a later `html.dark` rule; `index.html` carries no dark class and `app.ts`
   toggles `.light`, so a competing dark selector would break light mode.
6. **Copy.** Update Settings text that still says "Deep AMOLED dark"; the default
   is now native neutral dark `#121214`.
7. **Verification.** Search the shell for retired colors, `backdrop-filter`,
   gradient functions, and full-round radii before merging.
