// Hebrow — browser shell UI.
//
// Renders the chrome (tab strip, omnibox, bookmarks bar, menus) and drives the
// Rust multi-webview engine over Tauri IPC. The native tab webviews are
// positioned by the backend below this chrome, so we report the chrome bounds
// on load and on every resize.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { getLocale, initLocale, setLocale, t, LANGS } from "./i18n";
import {
  CATEGORIES,
  findSetting,
  getSetting,
  getSettingsByCategory,
  resetSettings,
  setSetting,
  settingLabel,
  type SettingDefinition,
} from "./settings-registry";
import {
  DEFAULT_GATEWAY_URL,
  DEFAULT_POCKETBASE_URL,
  downloadBlobs,
  getSyncSession,
  newestItem,
  signIn,
  signOut,
  signUp,
  uploadBlob,
  type SyncSession,
} from "./sync";
import { qrToSvg, matrixToPngDataUrl, generateQr } from "./qr";
import { CommandPalette, type Command } from "./command-palette";
import { icon } from "./icon-set";
import {
  MobileShell,
  isAndroid,
  isMobileViewport,
  type MobileShellOptions,
  type MobileShellSuggestion,
} from "./mobile-shell";
import { isOnboardingActive, needsOnboarding, startOnboarding } from "./onboarding";
import type {
  AdblockStats,
  AutostartStatus,
  Bookmark,
  ContentBounds,
  DownloadInfo,
  EncryptedBlob,
  HistoryEntry,
  ScreenshotResult,
  TabInfo,
} from "./types";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

// Empty/new-tab navigation resolves to the bundled New Tab surface.
// (Rust task N1 maps "about:newtab" to public/newtab.html on each platform.)
const NEW_TAB_URL = "about:newtab";

const SEARCH_ENGINES: Record<string, { url: string; labelKey: string }> = {
  duckduckgo: { url: "https://duckduckgo.com/?q=", labelKey: "search.ddg" },
  google: { url: "https://www.google.com/search?q=", labelKey: "search.google" },
  brave: { url: "https://search.brave.com/search?q=", labelKey: "search.brave" },
  startpage: { url: "https://www.startpage.com/sp/search?query=", labelKey: "search.startpage" },
};

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const state = {
  tabs: [] as TabInfo[],
  active: null as string | null,
  engine: (localStorage.getItem("hebrow.engine") || "duckduckgo") as string,
  closedStack: [] as TabInfo[],
  adblock: { enabled: true, blocked_total: 0, blocked_session: 0 } as AdblockStats,
};

let palette: CommandPalette;
let modalOpen = false;
let syncBusy = false;
let syncMasterPassword = "";
let syncStatusText = "";
// Native tab webviews render above the shell HTML, so any full-window overlay
// must temporarily move the page webview off-screen (otherwise it would be
// hidden behind the native view). Overlays are reference-counted.
let overlayDepth = 0;

// Shell mode is resolved once, before the first paint. Android is mobile at
// any width; other platforms use the 768px breakpoint.
type ShellMode = "desktop" | "mobile";
let shellMode: ShellMode = "desktop";
let mobile: MobileShell | null = null;
let shortcutsBound = false;
let boundsFrame = 0;
let lastBoundsKey = "";
let systemThemeBound = false;
let mobileDesktopSite = (() => {
  try {
    return sessionStorage.getItem("hebrow.desktopSite") === "1";
  } catch {
    return false;
  }
})();

// ---------------------------------------------------------------------------
// DOM references (populated by buildDesktopShell / buildMobileShell)
// ---------------------------------------------------------------------------

let els: {
  chrome: HTMLElement;
  settingsPanel: HTMLElement;
  settingsBody: HTMLElement;
  modal: HTMLElement;
  modalBody: HTMLElement;
  toast: HTMLElement;
  // Desktop-only chrome. Mobile leaves these absent.
  sidebar?: HTMLElement;
  toolbar?: HTMLElement;
  tabs?: HTMLElement;
  newTabBtn?: HTMLElement;
  back?: HTMLElement;
  forward?: HTMLElement;
  reload?: HTMLElement;
  home?: HTMLElement;
  sslBadge?: HTMLElement;
  engineSelect?: HTMLSelectElement;
  address?: HTMLInputElement;
  blockedCounter?: HTMLElement;
  qrBtn?: HTMLElement;
  screenshotBtn?: HTMLElement;
  menuBtn?: HTMLElement;
  bookmarksBar?: HTMLElement;
  statusBar?: HTMLElement;
};

const DESKTOP_ONLY_SETTINGS = new Set([
  "tabLayout",
  "tabPreviewThumbnails",
  "tabPreviewOnHover",
  "compactMode",
  "showBookmarksBar",
  "showHomeButton",
  "showStatusBar",
  "splitView",
  "splitViewRatio",
  "ramHud",
  "cpuHud",
  "screenshotTool",
  "regionCapture",
  "autostart",
  "mouseGestures",
  "gestureSensitivity",
  "customWallpaper",
  "wallpaperOpacity",
]);

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

export async function startApp(): Promise<void> {
  initLocale();
  shellMode = detectShellMode();
  document.documentElement.dataset.shell = shellMode;

  buildShell();
  applyTheme();
  applyCssVars();
  applyLayout();
  initPalette();
  if (shellMode === "desktop") initShortcuts();
  initEvents();
  initPolling();

  // Restore the engine + locale from storage.
  if (els.engineSelect) els.engineSelect.value = state.engine;

  await refreshTabs();
  measureAndReportBounds();
  installResizeHandlers();
  initShellModeWatcher();

  if (needsOnboarding()) {
    startOnboarding({
      getInitialTheme: () => getSetting<string>("theme"),
      getInitialEngine: () => state.engine,
      getInitialBlocker: () => getSetting<boolean>("adblock") !== false,
      setTheme: (theme) => {
        setSetting("theme", theme);
        applyTheme();
      },
      setEngine: (engine) => {
        state.engine = engine;
        localStorage.setItem("hebrow.engine", engine);
        if (els.engineSelect) els.engineSelect.value = engine;
      },
      setBlocker: (enabled) => {
        setSetting("adblock", enabled);
        setSetting("trackerShield", enabled);
        setSetting("cosmeticFiltering", enabled);
        invoke("set_adblock_enabled", { enabled }).catch(() => undefined);
      },
      applyTheme,
      setMasterPassword: (password) => {
        syncMasterPassword = password;
      },
      onOverlayChange: (open) => {
        if (open) pushOverlay();
        else popOverlay();
      },
      onDone: () => {
        syncShellMode();
        toast("You're all set");
        scheduleMeasure();
      },
    });
  }
}

function detectShellMode(): ShellMode {
  return isMobileViewport() ? "mobile" : "desktop";
}

function buildShell(): void {
  if (shellMode === "mobile") buildMobileShell();
  else buildDesktopShell();
}

/** Shared settings/modal/toast markup used by both shells (one DOM at a time). */
function shellOverlaysMarkup(): string {
  return `
    <div class="settings-panel" id="settings-panel" hidden>
      <div class="settings-panel__head">
        <span class="settings-panel__title">${t("settings.title")}</span>
        <button class="icon-btn" id="settings-close" aria-label="${t("settings.close")}">${icon("close")}</button>
      </div>
      <div class="settings-panel__tools">
        <input class="settings-search" id="settings-search" type="text" placeholder="${t("settings.search")}" />
        <select class="settings-lang" id="settings-lang"></select>
        <button class="settings-reset" id="settings-reset">${t("settings.reset")}</button>
      </div>
      <div class="settings-body" id="settings-body"></div>
    </div>

    <div class="modal" id="modal" hidden>
      <div class="modal__card">
        <div class="modal__head">
          <span class="modal__title" id="modal-title"></span>
          <button class="icon-btn" id="modal-close" aria-label="${t("common.cancel")}">${icon("close")}</button>
        </div>
        <div class="modal__body" id="modal-body"></div>
      </div>
    </div>

    <div class="toast" id="toast" hidden></div>
  `;
}

function buildDesktopShell(): void {
  const app = document.getElementById("app")!;
  app.innerHTML = `
    <div class="hebrow ${getSetting("tabLayout") === "left" ? "is-left" : ""}">
      <aside class="sidebar" id="sidebar">
        <div class="tabs" id="tabs"></div>
        <button class="new-tab-btn" id="new-tab-btn" title="${t("tabs.newTab")}">${icon("plus")}</button>
      </aside>
      <div class="main">
        <div class="toolbar" id="toolbar">
          <span class="toolbar__brand" title="Hebrow" aria-hidden="true">${icon("brandMark")}</span>
          <div class="nav">
            <button class="icon-btn" id="nav-back" title="${t("nav.back")}">${icon("back")}</button>
            <button class="icon-btn" id="nav-forward" title="${t("nav.forward")}">${icon("forward")}</button>
            <button class="icon-btn" id="nav-reload" title="${t("nav.reload")}">${icon("reload")}</button>
            <button class="icon-btn" id="nav-home" title="${t("nav.home")}">${icon("home")}</button>
          </div>
          <div class="omnibox">
            <span class="ssl-badge" id="ssl-badge">${icon("dot")}</span>
            <select class="engine-select" id="engine-select" title="${t("common.search")}"></select>
            <input class="address" id="address-input" type="text" placeholder="${t("omnibox.placeholder")}" spellcheck="false" autocomplete="off" />
            <span class="blocked-counter" id="blocked-counter" title="${t("adblock.on")}">${icon("shield")}<span>0</span></span>
            <button class="icon-btn" id="qr-btn" title="${t("qr.title")}">${icon("qr")}</button>
          </div>
          <div class="actions">
            <button class="icon-btn" id="screenshot-btn" title="${t("menu.screenshot")}">${icon("camera")}</button>
            <button class="icon-btn" id="menu-btn" title="${t("nav.menu")}">${icon("menu")}</button>
          </div>
        </div>
        <div class="bookmarks-bar" id="bookmarks-bar"></div>
        <div class="status-bar" id="status-bar" hidden></div>
      </div>
      ${shellOverlaysMarkup()}
    </div>
  `;

  els = {
    chrome: app.querySelector(".hebrow") as HTMLElement,
    sidebar: app.querySelector("#sidebar") as HTMLElement,
    toolbar: app.querySelector("#toolbar") as HTMLElement,
    tabs: app.querySelector("#tabs") as HTMLElement,
    newTabBtn: app.querySelector("#new-tab-btn") as HTMLElement,
    back: app.querySelector("#nav-back") as HTMLElement,
    forward: app.querySelector("#nav-forward") as HTMLElement,
    reload: app.querySelector("#nav-reload") as HTMLElement,
    home: app.querySelector("#nav-home") as HTMLElement,
    sslBadge: app.querySelector("#ssl-badge") as HTMLElement,
    engineSelect: app.querySelector("#engine-select") as HTMLSelectElement,
    address: app.querySelector("#address-input") as HTMLInputElement,
    blockedCounter: app.querySelector("#blocked-counter") as HTMLElement,
    qrBtn: app.querySelector("#qr-btn") as HTMLElement,
    screenshotBtn: app.querySelector("#screenshot-btn") as HTMLElement,
    menuBtn: app.querySelector("#menu-btn") as HTMLElement,
    bookmarksBar: app.querySelector("#bookmarks-bar") as HTMLElement,
    settingsPanel: app.querySelector("#settings-panel") as HTMLElement,
    settingsBody: app.querySelector("#settings-body") as HTMLElement,
    modal: app.querySelector("#modal") as HTMLElement,
    modalBody: app.querySelector("#modal-body") as HTMLElement,
    toast: app.querySelector("#toast") as HTMLElement,
    statusBar: app.querySelector("#status-bar") as HTMLElement,
  };

  populateEngineSelect(app);
  populateLangSelect(app);
  wireDesktopHandlers();
  wireOverlayHandlers(app);
  document.documentElement.dataset.shell = "desktop";
}

function buildMobileShell(): void {
  const app = document.getElementById("app")!;
  app.innerHTML = `
    <div class="hebrow" data-shell="mobile">
      ${shellOverlaysMarkup()}
    </div>
  `;

  els = {
    chrome: app.querySelector(".hebrow") as HTMLElement,
    settingsPanel: app.querySelector("#settings-panel") as HTMLElement,
    settingsBody: app.querySelector("#settings-body") as HTMLElement,
    modal: app.querySelector("#modal") as HTMLElement,
    modalBody: app.querySelector("#modal-body") as HTMLElement,
    toast: app.querySelector("#toast") as HTMLElement,
  };

  populateLangSelect(app);
  wireOverlayHandlers(app);
  mobile = new MobileShell(els.chrome, mobileHandlers());
  mobile.setDesktopSite(mobileDesktopSite);
  mobile.setTabs(state.tabs, state.active);
  mobile.setUrl(state.tabs.find((tab) => tab.active)?.url ?? "");
  mobile.setBlocked(
    state.adblock.blocked_total,
    state.adblock.enabled,
    getSetting<boolean>("showBlockedCounter") === true
  );
  document.documentElement.dataset.shell = "mobile";
}

function populateEngineSelect(app: ParentNode): void {
  const select = app.querySelector<HTMLSelectElement>("#engine-select");
  if (!select) return;
  for (const [id, eng] of Object.entries(SEARCH_ENGINES)) {
    const opt = document.createElement("option");
    opt.value = id;
    opt.textContent = t(eng.labelKey);
    select.appendChild(opt);
  }
  select.value = state.engine;
  select.addEventListener("change", () => {
    state.engine = select.value;
    localStorage.setItem("hebrow.engine", state.engine);
  });
}

function populateLangSelect(app: ParentNode): void {
  const select = app.querySelector<HTMLSelectElement>("#settings-lang");
  if (!select) return;
  for (const l of LANGS) {
    const opt = document.createElement("option");
    opt.value = l.code;
    // Locale code replaces the old flag emoji (zero-emoji policy).
    opt.textContent = `${l.label} (${l.code.toUpperCase()})`;
    select.appendChild(opt);
  }
  select.value = getLocale();
  select.addEventListener("change", () => {
    setLocale(select.value as Parameters<typeof setLocale>[0]);
    location.reload();
  });
}

function wireOverlayHandlers(app: ParentNode): void {
  app.querySelector("#settings-close")?.addEventListener("click", closeSettings);
  app.querySelector("#settings-reset")?.addEventListener("click", () => {
    resetSettings();
    applyTheme();
    applyCssVars();
    applyLayout();
    renderSettings("");
    toast(t("settings.resetDone"));
  });
  const search = app.querySelector<HTMLInputElement>("#settings-search");
  search?.addEventListener("input", () => renderSettings(search.value));
  app.querySelector("#modal-close")?.addEventListener("click", closeModal);
  els.modal.addEventListener("click", (e) => {
    if (e.target === els.modal) closeModal();
  });
}

function wireDesktopHandlers(): void {
  els.newTabBtn?.addEventListener("click", () => void newTab());
  els.back?.addEventListener("click", () => void navAction("go_back"));
  els.forward?.addEventListener("click", () => void navAction("go_forward"));
  els.reload?.addEventListener("click", () => void navAction("reload_tab"));
  els.home?.addEventListener("click", () => void goHome());
  els.qrBtn?.addEventListener("click", () => openQr());
  els.screenshotBtn?.addEventListener("click", () => void openScreenshotMenu());
  els.menuBtn?.addEventListener("click", () => openMainMenu());
  els.address?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") submitOmnibox();
  });
}

function mobileHandlers(): MobileShellOptions {
  return {
    onNewTab: () => void newTab(),
    onActivateTab: (label) => void activateTab(label),
    onCloseTab: (label) => void closeTab(label),
    onBack: () => void navAction("go_back"),
    onForward: () => void navAction("go_forward"),
    onReload: () => void navAction("reload_tab"),
    onNavigate: (raw) => void navigateTo(resolveOmniboxInput(raw)),
    onOpenBookmarks: () => void openBookmarks(),
    onOpenHistory: () => void openHistory(),
    onOpenDownloads: () => void openDownloads(),
    onToggleDesktopSite: toggleDesktopSite,
    onOpenSettings: openSettings,
    onInspect: () => void toggleInspect(),
    onAbout: () => void openAbout(),
    onSuggestions: provideSuggestions,
    onOverlayChange: (open) => {
      if (open) pushOverlay();
      else popOverlay();
    },
  };
}

/**
 * Omnibox suggestion provider: local history + bookmarks (case-insensitive
 * substring on title and url, history first, deduped by URL), plus a
 * "Search for ..." row and a URL completion row. Capped at 8 data rows.
 */
async function provideSuggestions(raw: string): Promise<MobileShellSuggestion[]> {
  const q = raw.trim();
  if (!q) return [];

  const rows: MobileShellSuggestion[] = [
    {
      title: t("omnibox.suggest.searchFor", { q }),
      subtitle: t(SEARCH_ENGINES[state.engine]?.labelKey ?? "search.ddg"),
      url: q,
    },
  ];

  try {
    const [history, bookmarks] = await Promise.all([
      invoke<HistoryEntry[]>("history_list", { limit: 200 }).catch(() => [] as HistoryEntry[]),
      invoke<Bookmark[]>("bookmark_list").catch(() => [] as Bookmark[]),
    ]);

    const needle = q.toLowerCase();
    const seen = new Set<string>();
    const matches: MobileShellSuggestion[] = [];

    const push = (title: string, url: string, subtitle: string): void => {
      if (matches.length >= 8) return;
      if (seen.has(url)) return;
      if (!(title.toLowerCase().includes(needle) || url.toLowerCase().includes(needle))) return;
      seen.add(url);
      matches.push({ title: title || url, subtitle, url });
    };

    for (const h of history) push(h.title, h.url, h.url);
    for (const b of bookmarks) push(b.title, b.url, b.url);
    rows.push(...matches);
  } catch (e) {
    console.error("[suggest]", e);
  }

  // URL completion: scheme-less address that resolves to https.
  if (isLikelyUrl(q) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(q)) {
    const url = "https://" + q;
    if (!rows.some((row) => row.url === url)) {
      rows.push({ title: url, url });
    }
  }

  return rows;
}

function toggleDesktopSite(): void {
  mobileDesktopSite = !mobileDesktopSite;
  try {
    sessionStorage.setItem("hebrow.desktopSite", mobileDesktopSite ? "1" : "0");
  } catch {
    /* session storage may be unavailable */
  }
  mobile?.setDesktopSite(mobileDesktopSite);
  toast(mobileDesktopSite ? "Desktop site on" : "Desktop site off");
}

function initShellModeWatcher(): void {
  if (isAndroid()) return;
  const query = window.matchMedia("(max-width: 767px)");
  query.addEventListener("change", () => syncShellMode());
}

/** Swap shells only when no overlay is up (an overlay owns the page surface). */
function syncShellMode(): void {
  if (isOnboardingActive() || overlayDepth > 0) return;
  const next = detectShellMode();
  if (next !== shellMode) rebuildShell(next);
}

function rebuildShell(next: ShellMode): void {
  mobile?.destroy();
  mobile = null;
  shellMode = next;
  lastBoundsKey = "";
  document.documentElement.dataset.shell = next;
  buildShell();
  applyTheme();
  applyCssVars();
  applyLayout();
  if (els.engineSelect) els.engineSelect.value = state.engine;
  if (next === "desktop") initShortcuts();
  void refreshTabs();
  measureAndReportBounds();
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

async function refreshTabs(): Promise<void> {
  try {
    state.tabs = await invoke<TabInfo[]>("list_tabs");
    state.active = state.tabs.find((t) => t.active)?.label ?? state.tabs[0]?.label ?? null;
    renderTabs();
    renderOmnibox();
  } catch (e) {
    console.error("[tabs] list_tabs failed:", e);
  }
}

function renderTabs(): void {
  if (shellMode === "mobile") {
    mobile?.setTabs(state.tabs, state.active);
    return;
  }
  const tabsEl = els.tabs;
  if (!tabsEl) return;
  tabsEl.innerHTML = "";
  for (const tab of state.tabs) {
    const el = document.createElement("div");
    el.className = "tab" + (tab.active ? " is-active" : "") + (tab.sleeping ? " is-sleeping" : "") + (tab.pinned ? " is-pinned" : "");
    el.title = tab.title || tab.url;

    const favicon = document.createElement("span");
    favicon.className = "tab__favicon";
    favicon.innerHTML = faviconIcon(tab.url);

    const label = document.createElement("span");
    label.className = "tab__label";
    label.textContent = tab.title || tab.url || t("tabs.newTab");

    const close = document.createElement("span");
    close.className = "tab__close";
    close.innerHTML = icon("close");
    close.title = t("tabs.closeTab");

    el.appendChild(favicon);
    el.appendChild(label);
    el.appendChild(close);

    el.addEventListener("click", () => {
      if (!tab.active) void activateTab(tab.label);
    });
    close.addEventListener("click", (e) => {
      e.stopPropagation();
      void closeTab(tab.label);
    });
    el.addEventListener("auxclick", (e) => {
      if (e.button === 1) void closeTab(tab.label);
    });

    tabsEl.appendChild(el);
  }
}

/** 14px status icon for the favicon slot: lock on https, globe otherwise. */
function faviconIcon(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol === "https:") return icon("lock");
    if (u.protocol === "http:") return icon("globe");
  } catch {
    /* ignore */
  }
  return icon("globe");
}

async function newTab(url?: string): Promise<void> {
  try {
    await invoke<TabInfo>("create_tab", { url: url || NEW_TAB_URL, activate: true });
    await refreshTabs();
    els.address?.focus();
    els.address?.select();
  } catch (e) {
    console.error("[tabs] create_tab failed:", e);
  }
}

async function activateTab(label: string): Promise<void> {
  try {
    await invoke("set_active_tab", { label });
    await refreshTabs();
  } catch (e) {
    console.error("[tabs] set_active_tab failed:", e);
  }
}

async function closeTab(label: string): Promise<void> {
  const tab = state.tabs.find((t) => t.label === label);
  if (tab) state.closedStack.push(tab);
  try {
    await invoke("close_tab", { label });
    await refreshTabs();
  } catch (e) {
    console.error("[tabs] close_tab failed:", e);
  }
}

async function reopenClosed(): Promise<void> {
  const last = state.closedStack.pop();
  if (!last) return;
  await newTab(last.url);
}

function cycleTab(delta: number): void {
  if (state.tabs.length < 2) return;
  const idx = state.tabs.findIndex((t) => t.active);
  const next = (idx + delta + state.tabs.length) % state.tabs.length;
  void activateTab(state.tabs[next].label);
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

async function navAction(cmd: "go_back" | "go_forward" | "reload_tab"): Promise<void> {
  if (!state.active) return;
  try {
    await invoke(cmd, { label: state.active });
  } catch (e) {
    console.error("[nav]", cmd, "failed:", e);
  }
}

async function goHome(): Promise<void> {
  if (state.active) {
    await navigateTo(NEW_TAB_URL);
  } else {
    await newTab(NEW_TAB_URL);
  }
}

async function navigateTo(url: string): Promise<void> {
  if (state.active) {
    try {
      await invoke("navigate_tab", { label: state.active, url });
      await refreshTabs();
    } catch (e) {
      console.error("[nav] navigate failed:", e);
    }
  } else {
    await newTab(url);
  }
}

function isLikelyUrl(input: string): boolean {
  const s = input.trim();
  if (!s) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return true;
  if (/^localhost(:\d+)?(\/|$)/i.test(s)) return true;
  if (/\s/.test(s)) return false;
  return /^[^\s]+\.[^\s]{2,}(\/\S*)?$/.test(s);
}

function resolveOmniboxInput(input: string): string {
  const s = input.trim();
  if (!s) return NEW_TAB_URL;
  if (isLikelyUrl(s)) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
    return "https://" + s;
  }
  const engine = SEARCH_ENGINES[state.engine] ?? SEARCH_ENGINES.duckduckgo;
  return engine.url + encodeURIComponent(s);
}

function submitOmnibox(): void {
  const input = els.address?.value ?? "";
  void navigateTo(resolveOmniboxInput(input));
}

function renderOmnibox(): void {
  const active = state.tabs.find((t) => t.active);
  mobile?.setUrl(active?.url ?? "");

  const address = els.address;
  const sslBadge = els.sslBadge;
  if (address) address.value = active?.url ?? "";
  if (!sslBadge) return;
  if (active) {
    const secure = /^https:/i.test(active.url);
    sslBadge.innerHTML = secure ? icon("lock") : icon("alertTriangle");
    sslBadge.className = "ssl-badge" + (secure ? " is-secure" : "");
  } else {
    sslBadge.innerHTML = icon("dot");
    sslBadge.className = "ssl-badge";
  }
}

// ---------------------------------------------------------------------------
// Bounds reporting (positions the native webviews below/right of the chrome)
// ---------------------------------------------------------------------------

function measureAndReportBounds(): void {
  if (overlayDepth > 0) return; // keep the page hidden while an overlay is open

  let bounds: ContentBounds;
  if (shellMode === "mobile") {
    if (!mobile) return;
    // The native page surface (and honouring this rect on Android) is a
    // backend contract; see the note at the top of mobile-shell.ts.
    bounds = mobile.measureContentBounds();
  } else {
    const toolbar = els.toolbar;
    const bookmarks = els.bookmarksBar;
    const sidebar = els.sidebar;
    if (!toolbar || !bookmarks || !sidebar) return;

    const leftLayout = getSetting("tabLayout") === "left";
    const toolbarH = toolbar.offsetHeight;
    const bookmarksH = bookmarks.offsetHeight; // 0 when hidden
    const sidebarW = leftLayout ? sidebar.offsetWidth : 0;

    bounds = leftLayout
      ? {
          x: sidebarW,
          y: toolbarH + bookmarksH,
          width: Math.max(window.innerWidth - sidebarW, 0),
          height: Math.max(window.innerHeight - toolbarH - bookmarksH, 0),
        }
      : {
          // In top layout the sidebar is the horizontal tab strip above the toolbar.
          x: 0,
          y: sidebar.offsetHeight + toolbarH + bookmarksH,
          width: window.innerWidth,
          height: Math.max(window.innerHeight - sidebar.offsetHeight - toolbarH - bookmarksH, 0),
        };
  }

  const key = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
  if (key === lastBoundsKey) return;
  lastBoundsKey = key;

  invoke("set_content_bounds", { bounds }).catch((e) =>
    console.error("[layout] set_content_bounds failed:", e)
  );
}

/** Coalesce resize bursts (Android keyboard open/close) into one IPC per frame. */
function scheduleMeasure(): void {
  if (boundsFrame) return;
  boundsFrame = requestAnimationFrame(() => {
    boundsFrame = 0;
    measureAndReportBounds();
  });
}

function installResizeHandlers(): void {
  window.addEventListener("resize", scheduleMeasure);
  window.visualViewport?.addEventListener("resize", scheduleMeasure);
}

/** Off-screen 1×1: child webviews are clipped to the parent, so effectively hidden. */
const HIDDEN_BOUNDS: ContentBounds = { x: -10000, y: -10000, width: 1, height: 1 };

function pushOverlay(): void {
  if (overlayDepth === 0) {
    lastBoundsKey = "";
    invoke("set_content_bounds", { bounds: HIDDEN_BOUNDS }).catch((e) =>
      console.error("[layout] hide content failed:", e)
    );
  }
  overlayDepth++;
}

function popOverlay(): void {
  overlayDepth = Math.max(0, overlayDepth - 1);
  if (overlayDepth === 0) measureAndReportBounds();
}

// ---------------------------------------------------------------------------
// Adblock counter
// ---------------------------------------------------------------------------

function updateBlockedCounter(stats: AdblockStats): void {
  state.adblock = stats;
  const show = getSetting<boolean>("showBlockedCounter") === true;
  const counter = els.blockedCounter;
  if (counter) {
    if (show) {
      counter.hidden = false;
      counter.innerHTML = `${icon("shield")}<span>${stats.blocked_total}</span>`;
      counter.title = stats.enabled ? t("adblock.on") : t("adblock.off");
      counter.classList.toggle("is-off", !stats.enabled);
    } else {
      counter.hidden = true;
    }
  }
  mobile?.setBlocked(stats.blocked_total, stats.enabled, show);
}

function initPolling(): void {
  const poll = () =>
    invoke<AdblockStats>("get_adblock_stats")
      .then(updateBlockedCounter)
      .catch(() => undefined);
  poll();
  setInterval(poll, 2000);
}

// ---------------------------------------------------------------------------
// Events + shortcuts
// ---------------------------------------------------------------------------

function initEvents(): void {
  listen<{ label: string; title: string }>("tab://title", (e) => {
    const tab = state.tabs.find((t) => t.label === e.payload.label);
    if (tab) tab.title = e.payload.title;
    renderTabs();
  }).catch(() => undefined);

  listen<{ label: string; url: string }>("tab://url", (e) => {
    const tab = state.tabs.find((t) => t.label === e.payload.label);
    if (tab) tab.url = e.payload.url;
    if (state.active === e.payload.label) renderOmnibox();
  }).catch(() => undefined);

  listen("tabs://changed", () => void refreshTabs()).catch(() => undefined);
}

function initShortcuts(): void {
  if (shortcutsBound) return;
  shortcutsBound = true;
  window.addEventListener("keydown", (e) => {
    if (shellMode !== "desktop" || isOnboardingActive()) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (!ctrl) {
      if (e.key === "F5") {
        e.preventDefault();
        void navAction("reload_tab");
      } else if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        void navAction("go_back");
      } else if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        void navAction("go_forward");
      }
      return;
    }
    const k = e.key.toLowerCase();
    if (k === "t") {
      e.preventDefault();
      // Ctrl+Shift+T reopens the last closed tab; Ctrl+T opens a new tab.
      if (e.shiftKey) void reopenClosed();
      else void newTab();
    } else if (k === "w") {
      e.preventDefault();
      if (state.active) void closeTab(state.active);
    } else if (k === "l") {
      e.preventDefault();
      els.address?.focus();
      els.address?.select();
    } else if (k === "k") {
      e.preventDefault();
      palette.toggle();
    } else if (k === "r") {
      e.preventDefault();
      void navAction("reload_tab");
    } else if (e.key === "Tab") {
      e.preventDefault();
      cycleTab(e.shiftKey ? -1 : 1);
    }
  });
}

// ---------------------------------------------------------------------------
// Theme + layout + CSS variables
// ---------------------------------------------------------------------------

const ACCENT_DEFAULT_HEX = "#2563EB";
const ACCENT_HEX_RE = /^#[0-9A-Fa-f]{6}$/;

function applyTheme(): void {
  if (!systemThemeBound) {
    systemThemeBound = true;
    window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
      if (getSetting<string>("theme") === "system") applyTheme();
    });
  }
  const theme = getSetting<string>("theme");
  const isLight =
    theme === "light" ||
    (theme === "system" && window.matchMedia("(prefers-color-scheme: light)").matches);
  document.documentElement.classList.toggle("light", isLight);
  document.documentElement.dataset.theme = isLight ? "light" : "dark";
  // The color-mix() fallback derives per-theme values inline; refresh on switch.
  if (!supportsColorMix()) applyCssVars();
}

/** Stable accent hex from a preset id or a validated custom #RRGGBB value. */
function resolveAccent(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  const preset = findSetting("accentColor")?.presets?.find((p) => p.value === raw);
  if (preset) return preset.hex.toUpperCase();
  if (ACCENT_HEX_RE.test(raw)) return raw.toUpperCase();
  return ACCENT_DEFAULT_HEX; // invalid values are ignored
}

function accentRgb(hex: string): { r: number; g: number; b: number } {
  const n = parseInt(hex.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** WCAG relative luminance. */
function accentLuminance(hex: string): number {
  const { r, g, b } = accentRgb(hex);
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** White or black text, whichever has more contrast against the accent. */
function accentContrast(hex: string): string {
  const y = accentLuminance(hex);
  return 1.05 / (y + 0.05) >= (y + 0.05) / 0.05 ? "#FFFFFF" : "#000000";
}

function supportsColorMix(): boolean {
  return typeof CSS !== "undefined" && typeof CSS.supports === "function"
    ? CSS.supports("color", "color-mix(in srgb, red 50%, blue)")
    : false;
}

function mixHex(a: string, b: string, weightA: number): string {
  const x = accentRgb(a);
  const y = accentRgb(b);
  const mix = (p: number, q: number): number => Math.round(p * weightA + q * (1 - weightA));
  return `rgb(${mix(x.r, y.r)}, ${mix(x.g, y.g)}, ${mix(x.b, y.b)})`;
}

/** JS hex-to-rgba fallback for engines without color-mix(). */
function applyAccentFallbackVars(root: CSSStyleDeclaration, accent: string): void {
  const light = document.documentElement.classList.contains("light");
  const alpha = light ? { soft: 0.1, border: 0.28, selection: 0.22 } : { soft: 0.16, border: 0.38, selection: 0.32 };
  const { r, g, b } = accentRgb(accent);
  root.setProperty("--hebrow-accent", light ? accent : mixHex(accent, "#FFFFFF", 0.78));
  root.setProperty("--hebrow-accent-2", light ? mixHex(accent, "#000000", 0.82) : mixHex(accent, "#FFFFFF", 0.55));
  root.setProperty("--hebrow-accent-fill", accent);
  root.setProperty("--hebrow-accent-fill-hover", mixHex(accent, "#000000", 0.82));
  root.setProperty("--hebrow-accent-soft", `rgba(${r}, ${g}, ${b}, ${alpha.soft})`);
  root.setProperty("--hebrow-accent-border", `rgba(${r}, ${g}, ${b}, ${alpha.border})`);
  root.setProperty("--hebrow-selection", `rgba(${r}, ${g}, ${b}, ${alpha.selection})`);
}

function applyAccentVars(accent: string): void {
  const root = document.documentElement.style;
  root.setProperty("--accent-color", accent);
  root.setProperty("--accent-contrast", accentContrast(accent));
  if (!supportsColorMix()) applyAccentFallbackVars(root, accent);
}

function applyCssVars(): void {
  const root = document.documentElement.style;
  const radius = Math.max(0, Math.min(8, Number(getSetting<number>("borderRadius")) || 8));
  root.setProperty("--hebrow-radius", `${radius}px`);
  root.setProperty("--hebrow-font-scale", `${(getSetting<number>("fontScale") || 100) / 100}`);

  // Accent: one base variable; every derived token is recomputed from it.
  applyAccentVars(resolveAccent(getSetting<string>("accentColor")));
  root.setProperty("--hebrow-info", "var(--hebrow-accent)");
}

function applyLayout(): void {
  if (shellMode === "mobile") {
    renderTabs();
    measureAndReportBounds();
    return;
  }
  const left = getSetting("tabLayout") === "left";
  els.chrome.classList.toggle("is-left", left);
  const showBar = getSetting<boolean>("showBookmarksBar");
  if (els.bookmarksBar) els.bookmarksBar.hidden = !showBar;
  const showHome = getSetting<boolean>("showHomeButton");
  if (els.home) els.home.hidden = !showHome;
  void renderBookmarks();
  measureAndReportBounds();
}

async function renderBookmarks(): Promise<void> {
  const bar = els.bookmarksBar;
  if (!bar) return;
  if (!getSetting<boolean>("showBookmarksBar")) {
    bar.innerHTML = "";
    return;
  }
  try {
    const bookmarks = await invoke<Bookmark[]>("bookmark_list");
    bar.innerHTML = "";
    for (const b of bookmarks.slice(0, 12)) {
      const el = document.createElement("span");
      el.className = "bookmark-chip";
      el.textContent = b.title || b.url;
      el.title = b.url;
      el.addEventListener("click", () => void navigateTo(b.url));
      bar.appendChild(el);
    }
  } catch (e) {
    console.error("[bookmarks] list failed:", e);
  }
}

// ---------------------------------------------------------------------------
// Command palette
// ---------------------------------------------------------------------------

function initPalette(): void {
  palette = new CommandPalette(document.body, (open) => {
    if (open) {
      pushOverlay();
    } else {
      popOverlay();
      syncShellMode();
    }
  });

  palette.register((): Command[] => [
    { id: "new-tab", title: t("cmd.newTab"), group: "cmd.actions", icon: icon("plus"), run: () => void newTab() },
    { id: "incognito", title: t("cmd.incognito"), group: "cmd.actions", icon: icon("incognito"), run: () => void newTab() },
    { id: "screenshot", title: t("cmd.screenshot"), group: "cmd.actions", icon: icon("camera"), run: openScreenshotMenu },
    { id: "qr", title: t("cmd.qr"), group: "cmd.actions", icon: icon("qr"), run: openQr },
    { id: "settings", title: t("cmd.openSettings"), group: "cmd.actions", icon: icon("settings"), run: openSettings },
    { id: "clear-history", title: t("cmd.clearHistory"), group: "cmd.actions", icon: icon("trash"), run: () => void clearHistory() },
    { id: "inspect", title: t("menu.inspect"), group: "cmd.actions", icon: icon("inspect"), run: () => void toggleInspect() },
    { id: "about", title: t("menu.about"), group: "cmd.actions", icon: icon("brandMark"), run: () => void openAbout() },
  ]);

  palette.register((): Command[] =>
    state.tabs.map((tab) => ({
      id: `tab-${tab.label}`,
      title: tab.title || tab.url,
      subtitle: tab.url,
      group: "cmd.tabs",
      icon: tab.sleeping ? icon("moon") : faviconIcon(tab.url),
      keywords: tab.url,
      run: () => void activateTab(tab.label),
    }))
  );

  palette.register((): Command[] =>
    getSettingsByCategorySafe().map((s) => ({
      id: `set-${s.id}`,
      title: settingLabel(s),
      subtitle: getSetting(s.id) === true ? t("common.enabled") : getSetting(s.id) === false ? t("common.disabled") : String(getSetting(s.id)),
      group: "cmd.settings",
      icon: getSetting(s.id) ? icon("check") : icon("circle"),
      keywords: s.category,
      run: () => toggleSetting(s),
    }))
  );
}

function getSettingsByCategorySafe(): SettingDefinition[] {
  // return every setting (flattened) for the palette
  const out: SettingDefinition[] = [];
  for (const c of CATEGORIES) out.push(...getSettingsByCategory(c.id));
  return out;
}

// ---------------------------------------------------------------------------
// Settings panel
// ---------------------------------------------------------------------------

function openSettings(): void {
  if (!els.settingsPanel.hidden) return;
  els.settingsPanel.hidden = false;
  pushOverlay();
  renderSettings("");
}

function closeSettings(): void {
  if (els.settingsPanel.hidden) return;
  els.settingsPanel.hidden = true;
  popOverlay();
  syncShellMode();
}

function renderSettings(filter: string): void {
  els.settingsBody.innerHTML = "";
  const q = filter.trim().toLowerCase();

  if (
    !q ||
    ["sync", "cloud", "account", "sign", "login", "register", "pocketbase", "gateway"].some(
      (keyword) => keyword.includes(q) || q.includes(keyword)
    )
  ) {
    els.settingsBody.appendChild(renderSyncSection());
  }

  for (const cat of CATEGORIES) {
    let settings = getSettingsByCategory(cat.id);
    if (shellMode === "mobile") {
      settings = settings.filter((s) => !DESKTOP_ONLY_SETTINGS.has(s.id));
    }
    if (q) {
      settings = settings.filter(
        (s) =>
          s.label.toLowerCase().includes(q) ||
          s.desc?.toLowerCase().includes(q) ||
          s.id.toLowerCase().includes(q)
      );
    }
    if (settings.length === 0) continue;

    const section = document.createElement("section");
    section.className = "settings-section";
    const heading = document.createElement("h3");
    heading.textContent = t(cat.labelKey);
    section.appendChild(heading);

    for (const s of settings) {
      section.appendChild(renderSettingRow(s));
    }
    els.settingsBody.appendChild(section);
  }
}

function syncInput(
  id: string,
  type: string,
  placeholder: string,
  autocomplete: HTMLInputElement["autocomplete"]
): HTMLInputElement {
  const input = document.createElement("input");
  input.id = id;
  input.className = "sync-input";
  input.type = type;
  input.placeholder = placeholder;
  input.autocomplete = autocomplete;
  return input;
}

function setSyncStatus(card: HTMLElement, message: string, tone: "info" | "error" | "success" = "info"): void {
  syncStatusText = message;
  const status = card.querySelector("#sync-status") as HTMLElement | null;
  if (status) {
    status.textContent = message;
    status.dataset.tone = tone;
  }
}

function setSyncBusy(card: HTMLElement, busy: boolean): void {
  card.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button").forEach((control) => {
    control.disabled = busy;
  });
}

function settingsSnapshot(): Record<string, boolean | number | string> {
  const snapshot: Record<string, boolean | number | string> = {};
  for (const cat of CATEGORIES) {
    for (const setting of getSettingsByCategory(cat.id)) {
      snapshot[setting.id] = getSetting(setting.id);
    }
  }
  return snapshot;
}

function applySettingsSnapshot(value: unknown): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    if (!findSetting(key)) continue;
    if (typeof entry === "boolean" || typeof entry === "number" || typeof entry === "string") {
      setSetting(key, entry);
    }
  }
  applyTheme();
  applyCssVars();
  applyLayout();
  if (els.blockedCounter) {
    els.blockedCounter.hidden = getSetting("showBlockedCounter") !== true;
  }
}

async function applyBookmarkSnapshot(value: unknown): Promise<void> {
  if (!Array.isArray(value)) return;
  const current = await invoke<Bookmark[]>("bookmark_list");
  const seen = new Set(current.map((bookmark) => bookmark.url));
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const url = record.url;
    if (typeof url !== "string" || !url || seen.has(url)) continue;
    const title = typeof record.title === "string" && record.title ? record.title : url;
    const folder = typeof record.folder === "string" && record.folder ? record.folder : null;
    await invoke("bookmark_add", { url, title, folder });
    seen.add(url);
  }
  await renderBookmarks();
}

function renderSyncSection(): HTMLElement {
  const section = document.createElement("section");
  section.className = "settings-section sync-section";

  const heading = document.createElement("h3");
  heading.textContent = "Cloud Sync";
  section.appendChild(heading);

  const card = document.createElement("div");
  card.className = "sync-card";
  const session = getSyncSession();

  if (session) {
    card.innerHTML = `
      <div class="sync-head">
        <div>
          <div class="sync-title">Cloud Sync</div>
          <div class="sync-sub">Encrypted settings and bookmarks, synced through your Hebrow account.</div>
        </div>
        <span class="sync-pill sync-pill--on">Connected</span>
      </div>
      <div class="sync-account">Signed in as <strong id="sync-account-email"></strong></div>
      <input class="sync-input" id="sync-passphrase" type="password" placeholder="Encryption passphrase (leave blank to reuse the account password)" autocomplete="current-password" />
      <div class="sync-actions">
        <button class="btn btn--primary" id="sync-now" type="button">Sync Now</button>
        <button class="btn" id="sync-signout" type="button">Sign Out</button>
      </div>
      <div class="sync-status" id="sync-status"></div>
      <div class="sync-endpoints">PocketBase: ${DEFAULT_POCKETBASE_URL}<br />Gateway: ${DEFAULT_GATEWAY_URL}</div>
    `;

    const email = card.querySelector("#sync-account-email") as HTMLElement | null;
    if (email) email.textContent = session.email;

    card.querySelector("#sync-now")?.addEventListener("click", () => {
      void handleSyncNow(card, session);
    });
    card.querySelector("#sync-signout")?.addEventListener("click", () => {
      signOut();
      syncMasterPassword = "";
      syncStatusText = "";
      toast("Signed out of cloud sync");
      renderSettings("");
    });
  } else {
    card.innerHTML = `
      <div class="sync-head">
        <div>
          <div class="sync-title">Cloud Sync</div>
          <div class="sync-sub">Create a free account or sign in. Your settings and bookmarks are encrypted on this device before upload.</div>
        </div>
        <span class="sync-pill sync-pill--off">Not signed in</span>
      </div>
      <div class="sync-actions">
        <button class="btn btn--primary" id="sync-signin" type="button">Sign In</button>
        <button class="btn" id="sync-signup" type="button">Create Account</button>
      </div>
      <div class="sync-status" id="sync-status"></div>
      <div class="sync-endpoints">PocketBase: ${DEFAULT_POCKETBASE_URL}<br />Gateway: ${DEFAULT_GATEWAY_URL}</div>
    `;

    // Build fields programmatically so values are never interpolated into HTML.
    const fields = document.createElement("div");
    fields.className = "sync-fields";
    fields.appendChild(syncInput("sync-email", "email", "Email", "username"));
    fields.appendChild(syncInput("sync-password", "password", "Password", "current-password"));
    fields.appendChild(
      syncInput(
        "sync-passphrase",
        "password",
        "Encryption passphrase (optional; defaults to account password)",
        "new-password"
      )
    );
    card.insertBefore(fields, card.querySelector(".sync-actions"));

    card.querySelector("#sync-signin")?.addEventListener("click", () => {
      void handleSyncAuth(card, "signin");
    });
    card.querySelector("#sync-signup")?.addEventListener("click", () => {
      void handleSyncAuth(card, "signup");
    });
  }

  const status = card.querySelector("#sync-status") as HTMLElement | null;
  if (status) status.textContent = syncStatusText;

  section.appendChild(card);
  return section;
}

async function handleSyncAuth(card: HTMLElement, mode: "signin" | "signup"): Promise<void> {
  if (syncBusy) return;
  const email = (card.querySelector("#sync-email") as HTMLInputElement | null)?.value.trim() ?? "";
  const password = (card.querySelector("#sync-password") as HTMLInputElement | null)?.value ?? "";
  const passphrase = (card.querySelector("#sync-passphrase") as HTMLInputElement | null)?.value.trim() ?? "";

  if (!email || !password) {
    setSyncStatus(card, "Enter your email and password.", "error");
    return;
  }

  syncBusy = true;
  setSyncBusy(card, true);
  setSyncStatus(card, mode === "signup" ? "Creating your account…" : "Signing in…");

  try {
    syncMasterPassword = passphrase || password;
    const session = mode === "signup" ? await signUp(email, password) : await signIn(email, password);
    syncStatusText = `Signed in as ${session.email}`;
    toast(mode === "signup" ? "Account created — cloud sync is ready" : "Signed in to cloud sync");
    renderSettings("");
  } catch (error) {
    setSyncStatus(card, error instanceof Error ? error.message : String(error), "error");
  } finally {
    syncBusy = false;
    setSyncBusy(card, false);
  }
}

async function handleSyncNow(card: HTMLElement, session: SyncSession): Promise<void> {
  if (syncBusy) return;
  const passphrase = (card.querySelector("#sync-passphrase") as HTMLInputElement | null)?.value.trim() ?? "";
  const masterPassword = passphrase || syncMasterPassword;
  if (!masterPassword) {
    setSyncStatus(card, "Enter your encryption passphrase to sync.", "error");
    return;
  }
  syncMasterPassword = masterPassword;

  syncBusy = true;
  setSyncBusy(card, true);
  setSyncStatus(card, "Syncing encrypted settings and bookmarks…");

  try {
    const remoteSettings = newestItem(await downloadBlobs(session, "settings"));
    if (remoteSettings) {
      const text = await invoke<string>("decrypt_text", {
        blob: remoteSettings.blob,
        masterPassword,
      });
      applySettingsSnapshot(JSON.parse(text) as unknown);
    }

    const remoteBookmarks = newestItem(await downloadBlobs(session, "bookmarks"));
    if (remoteBookmarks) {
      const text = await invoke<string>("decrypt_text", {
        blob: remoteBookmarks.blob,
        masterPassword,
      });
      await applyBookmarkSnapshot(JSON.parse(text) as unknown);
    }

    const settingsBlob = await invoke<EncryptedBlob>("encrypt_text", {
      text: JSON.stringify(settingsSnapshot()),
      masterPassword,
    });
    await uploadBlob(session, "settings", settingsBlob);

    const bookmarks = await invoke<Bookmark[]>("bookmark_list");
    const bookmarksBlob = await invoke<EncryptedBlob>("encrypt_text", {
      text: JSON.stringify(
        bookmarks.map((bookmark) => ({
          url: bookmark.url,
          title: bookmark.title,
          folder: bookmark.folder,
        }))
      ),
      masterPassword,
    });
    await uploadBlob(session, "bookmarks", bookmarksBlob);

    syncStatusText = `Synced ${new Date().toLocaleTimeString()}`;
    toast("Cloud sync complete");
    renderSettings("");
  } catch (error) {
    setSyncStatus(card, error instanceof Error ? error.message : String(error), "error");
  } finally {
    syncBusy = false;
    setSyncBusy(card, false);
  }
}

function renderSettingRow(s: SettingDefinition): HTMLElement {
  const row = document.createElement("div");
  row.className = "setting-row" + (s.defaultOn ? " is-default" : "");

  const info = document.createElement("div");
  info.className = "setting-info";
  const name = document.createElement("div");
  name.className = "setting-name";
  name.textContent = settingLabel(s);
  if (s.defaultOn) {
    const badge = document.createElement("span");
    badge.className = "setting-default-badge";
    badge.textContent = t("common.enabled");
    name.appendChild(badge);
  }
  info.appendChild(name);
  if (s.desc) {
    const desc = document.createElement("div");
    desc.className = "setting-desc";
    desc.textContent = s.desc;
    info.appendChild(desc);
  }

  row.appendChild(info);
  row.appendChild(renderSettingControl(s));
  return row;
}

function renderSettingControl(s: SettingDefinition): HTMLElement {
  const value = getSetting(s.id);

  if (s.type === "boolean") {
    const wrap = document.createElement("label");
    wrap.className = "toggle";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = value === true;
    input.addEventListener("change", () => {
      setSetting(s.id, input.checked);
      applySettingSideEffect(s.id, input.checked);
    });
    const slider = document.createElement("span");
    slider.className = "toggle__slider";
    wrap.appendChild(input);
    wrap.appendChild(slider);
    return wrap;
  }

  if (s.type === "select" && s.options) {
    const select = document.createElement("select");
    select.className = "setting-select";
    for (const opt of s.options) {
      const o = document.createElement("option");
      o.value = opt.value;
      o.textContent = t(opt.labelKey) === opt.labelKey ? opt.value : t(opt.labelKey);
      select.appendChild(o);
    }
    select.value = String(value);
    select.addEventListener("change", () => {
      setSetting(s.id, select.value);
      applySettingSideEffect(s.id, select.value);
    });
    return select;
  }

  if (s.type === "number") {
    const input = document.createElement("input");
    input.type = "number";
    input.className = "setting-number";
    input.value = String(value);
    if (s.min !== undefined) input.min = String(s.min);
    if (s.max !== undefined) input.max = String(s.max);
    if (s.step !== undefined) input.step = String(s.step);
    input.addEventListener("change", () => {
      const n = Number(input.value);
      if (!Number.isNaN(n)) {
        setSetting(s.id, n);
        applySettingSideEffect(s.id, n);
      }
    });
    return input;
  }

  if (s.type === "color") {
    return renderAccentControl(s);
  }

  // string
  const input = document.createElement("input");
  input.type = "text";
  input.className = "setting-text";
  input.value = String(value);
  input.addEventListener("change", () => {
    setSetting(s.id, input.value);
    applySettingSideEffect(s.id, input.value);
  });
  return input;
}

/** Accent color picker: preset swatches + native color picker + hex field. */
function renderAccentControl(s: SettingDefinition): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "accent-picker";
  wrap.setAttribute("role", "radiogroup");
  wrap.setAttribute("aria-label", settingLabel(s));

  const presetBtns: HTMLButtonElement[] = [];
  for (const preset of s.presets ?? []) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "accent-swatch";
    btn.dataset.accent = preset.value;
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-checked", "false");
    btn.setAttribute("aria-label", t(preset.labelKey) === preset.labelKey ? preset.value : t(preset.labelKey));
    btn.style.setProperty("--swatch", preset.hex);
    btn.innerHTML = `<span class="accent-swatch__chip"></span><span class="accent-swatch__check">${icon("check")}</span>`;
    btn.addEventListener("click", () => {
      setSetting("accentColor", preset.value);
      applySettingSideEffect("accentColor", preset.value);
      refresh();
    });
    wrap.appendChild(btn);
    presetBtns.push(btn);
  }

  const custom = document.createElement("span");
  custom.className = "accent-custom";

  const picker = document.createElement("input");
  picker.type = "color";
  picker.className = "accent-custom__picker";
  picker.setAttribute("aria-label", t("settings.accent.custom"));
  // Live preview without persistence; committed on `change`.
  picker.addEventListener("input", () => applyAccentVars(resolveAccent(picker.value)));
  picker.addEventListener("change", () => {
    commitCustom(picker.value);
  });

  const hex = document.createElement("input");
  hex.type = "text";
  hex.className = "setting-text accent-custom__hex";
  hex.spellcheck = false;
  hex.maxLength = 7;
  hex.setAttribute("aria-label", `${t("settings.accent.custom")} (#RRGGBB)`);
  hex.addEventListener("change", () => {
    const v = hex.value.trim();
    if (ACCENT_HEX_RE.test(v)) {
      commitCustom(v);
    } else {
      // Invalid input never reaches setSetting; the field reverts.
      hex.value = resolveAccent(getSetting<string>("accentColor"));
      applyCssVars();
      toast(t("common.error"));
    }
  });

  function commitCustom(value: string): void {
    const v = value.trim().toUpperCase();
    if (!ACCENT_HEX_RE.test(v)) {
      refresh();
      toast(t("common.error"));
      return;
    }
    setSetting("accentColor", v);
    applySettingSideEffect("accentColor", v);
    refresh();
  }

  function refresh(): void {
    const current = resolveAccent(getSetting<string>("accentColor"));
    for (const btn of presetBtns) {
      btn.setAttribute("aria-checked", String(btn.dataset.accent === getSetting<string>("accentColor")));
    }
    picker.value = current;
    hex.value = current;
  }

  custom.append(picker, hex);
  wrap.appendChild(custom);
  refresh();
  return wrap;
}

function applySettingSideEffect(id: string, value: boolean | number | string): void {
  switch (id) {
    case "adblock":
      invoke("set_adblock_enabled", { enabled: value === true }).catch(() => undefined);
      break;
    case "ramSaver":
      invoke("set_tab_freeze", { enabled: value === true }).catch(() => undefined);
      break;
    case "ramSaverMinutes":
      invoke("set_tab_freeze", { enabled: getSetting<boolean>("ramSaver"), minutes: value as number }).catch(() => undefined);
      break;
    case "autostart":
      invoke<AutostartStatus>("set_autostart", { enabled: value === true }).catch(() => undefined);
      break;
    case "theme":
      applyTheme();
      break;
    case "accentColor":
      applyCssVars();
      break;
    case "borderRadius":
    case "fontScale":
      applyCssVars();
      break;
    case "tabLayout":
    case "showBookmarksBar":
    case "showHomeButton":
      applyLayout();
      break;
    case "showBlockedCounter":
      if (els.blockedCounter) els.blockedCounter.hidden = !(value === true);
      mobile?.setBlocked(
        state.adblock.blocked_total,
        state.adblock.enabled,
        value === true
      );
      break;
    default:
      break;
  }
}

function toggleSetting(s: SettingDefinition): void {
  if (s.type === "boolean") {
    const next = getSetting(s.id) !== true;
    setSetting(s.id, next);
    applySettingSideEffect(s.id, next);
  } else {
    // Non-boolean settings (select/number/string/color) are never toggled —
    // open the panel so the right control can edit the value.
    openSettings();
    renderSettings(s.id);
  }
}

// ---------------------------------------------------------------------------
// Modals (QR, history, bookmarks, downloads, screenshot menu)
// ---------------------------------------------------------------------------

function openModal(title: string): void {
  const wasOpen = modalOpen;
  (document.querySelector("#modal-title") as HTMLElement).textContent = title;
  els.modal.hidden = false;
  modalOpen = true;
  if (!wasOpen) pushOverlay();
}

function closeModal(): void {
  if (!modalOpen) return;
  els.modal.hidden = true;
  modalOpen = false;
  els.modalBody.innerHTML = "";
  popOverlay();
  syncShellMode();
}

function openQr(): void {
  const url = state.tabs.find((t) => t.active)?.url || els.address?.value || NEW_TAB_URL;
  openModal(t("qr.title"));
  try {
    const result = generateQr(url, "M");
    const svg = qrToSvg(url, "M", 4, 4);
    els.modalBody.innerHTML = `
      <div class="qr-wrap">
        <div class="qr-svg">${svg}</div>
        <div class="qr-url">${escapeHtml(url)}</div>
        <div class="qr-actions">
          <button class="btn" id="qr-download">${t("qr.download")}</button>
          <button class="btn" id="qr-copy">${t("qr.copy")}</button>
        </div>
      </div>
    `;
    (document.querySelector("#qr-download") as HTMLElement).addEventListener("click", () => {
      const dataUrl = matrixToPngDataUrl(result, 8, 4);
      downloadDataUrl(dataUrl, "hebrow-qr.png");
      toast(t("qr.downloaded"));
    });
    (document.querySelector("#qr-copy") as HTMLElement).addEventListener("click", () => {
      copyPngToClipboard(result, url);
    });
  } catch (e) {
    els.modalBody.innerHTML = `<div class="modal-empty">${t("common.error")}</div>`;
    console.error("[qr]", e);
  }
}

function copyPngToClipboard(result: ReturnType<typeof generateQr>, url: string): void {
  const dataUrl = matrixToPngDataUrl(result, 8, 4);
  fetch(dataUrl)
    .then((r) => r.blob())
    .then((blob) => navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]))
    .then(() => toast(t("qr.copied")))
    .catch(() => {
      // Image clipboard may be unavailable; fall back to copying the URL text.
      if (copyTextFallback(url)) toast(t("qr.copied"));
      else toast(t("common.error"));
    });
}

/** Legacy clipboard fallback that works without the async Clipboard API. */
function copyTextFallback(text: string): boolean {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

async function openHistory(): Promise<void> {
  openModal(t("history.title"));
  els.modalBody.innerHTML = `<div class="modal-empty">${t("common.loading")}</div>`;
  try {
    const items = await invoke<HistoryEntry[]>("history_list", { limit: 200 });
    if (items.length === 0) {
      els.modalBody.innerHTML = `<div class="modal-empty">${t("history.empty")}</div>`;
      return;
    }
    els.modalBody.innerHTML = `<button class="btn btn--danger" id="history-clear">${t("history.clear")}</button><ul class="list"></ul>`;
    const list = els.modalBody.querySelector(".list") as HTMLElement;
    for (const h of items) {
      const li = document.createElement("li");
      li.className = "list-item";
      li.innerHTML = `<span class="list-title">${escapeHtml(h.title || h.url)}</span><span class="list-sub">${escapeHtml(h.url)}</span>`;
      li.addEventListener("click", () => {
        closeModal();
        void navigateTo(h.url);
      });
      list.appendChild(li);
    }
    (document.querySelector("#history-clear") as HTMLElement).addEventListener("click", () => void clearHistory());
  } catch (e) {
    console.error("[history]", e);
  }
}

async function clearHistory(): Promise<void> {
  try {
    await invoke("history_clear");
    if (modalOpen) void openHistory();
    toast(t("common.ok"));
  } catch (e) {
    console.error("[history] clear failed:", e);
  }
}

async function openBookmarks(): Promise<void> {
  openModal(t("bookmark.bar"));
  els.modalBody.innerHTML = `<div class="modal-empty">${t("common.loading")}</div>`;
  try {
    const items = await invoke<Bookmark[]>("bookmark_list");
    if (items.length === 0) {
      els.modalBody.innerHTML = `<div class="modal-empty">${t("cmd.empty")}</div>`;
      return;
    }
    els.modalBody.innerHTML = `<ul class="list"></ul>`;
    const list = els.modalBody.querySelector(".list") as HTMLElement;
    for (const b of items) {
      const li = document.createElement("li");
      li.className = "list-item";
      li.innerHTML = `<span class="list-title">${escapeHtml(b.title || b.url)}</span><span class="list-sub">${escapeHtml(b.url)}</span>`;
      li.addEventListener("click", () => {
        closeModal();
        void navigateTo(b.url);
      });
      list.appendChild(li);
    }
  } catch (e) {
    console.error("[bookmarks]", e);
  }
}

async function openDownloads(): Promise<void> {
  openModal(t("downloads.title"));
  els.modalBody.innerHTML = `<div class="modal-empty">${t("common.loading")}</div>`;
  try {
    const items = await invoke<DownloadInfo[]>("download_list", { limit: 100 });
    if (items.length === 0) {
      els.modalBody.innerHTML = `<div class="modal-empty">${t("downloads.empty")}</div>`;
      return;
    }
    els.modalBody.innerHTML = `<ul class="list"></ul>`;
    const list = els.modalBody.querySelector(".list") as HTMLElement;
    for (const d of items) {
      const li = document.createElement("li");
      li.className = "list-item";
      li.innerHTML = `<span class="list-title">${escapeHtml(d.url)}</span><span class="list-sub">${escapeHtml(d.path)} · ${d.status}</span>`;
      list.appendChild(li);
    }
  } catch (e) {
    console.error("[downloads]", e);
  }
}

async function openScreenshotMenu(): Promise<void> {
  openModal(t("shot.title"));
  els.modalBody.innerHTML = `
    <div class="shot-actions">
      <button class="btn" data-mode="visible">${t("shot.visible")}</button>
      <button class="btn" data-mode="region">${t("shot.region")}</button>
      <button class="btn" data-mode="fullWindow">${t("shot.fullPage")}</button>
    </div>
  `;
  els.modalBody.querySelectorAll<HTMLElement>("[data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.mode!;
      closeModal();
      void takeScreenshot(mode);
    });
  });
}

async function takeScreenshot(mode: string): Promise<void> {
  try {
    const result = await invoke<ScreenshotResult>("capture_screenshot", {
      mode,
      region: mode === "region" ? { x: 0, y: 0, width: 800, height: 600 } : null,
      format: "png",
      copy: true,
    });
    toast(t("shot.saved"));
    void result;
  } catch (e) {
    toast(t("common.error"));
    console.error("[shot]", e);
  }
}

// ---------------------------------------------------------------------------
// Menu
// ---------------------------------------------------------------------------

function openMainMenu(): void {
  openModal(t("nav.menu"));
  const items: { label: string; run: () => void }[] = [
    { label: t("tabs.newTab"), run: () => void newTab() },
    { label: t("menu.incognito"), run: () => void newTab() },
    { label: t("menu.bookmarks"), run: () => void openBookmarks() },
    { label: t("menu.history"), run: () => void openHistory() },
    { label: t("menu.downloads"), run: () => void openDownloads() },
    { label: t("bookmark.add"), run: () => void bookmarkActive() },
    { label: t("menu.inspect"), run: () => void toggleInspect() },
    { label: t("menu.about"), run: () => void openAbout() },
    { label: t("menu.settings"), run: openSettings },
  ];
  els.modalBody.innerHTML = `<ul class="list"></ul>`;
  const list = els.modalBody.querySelector(".list") as HTMLElement;
  for (const item of items) {
    const li = document.createElement("li");
    li.className = "list-item";
    li.innerHTML = `<span class="list-title">${escapeHtml(item.label)}</span>`;
    li.addEventListener("click", () => {
      closeModal();
      item.run();
    });
    list.appendChild(li);
  }
}

async function bookmarkActive(): Promise<void> {
  const active = state.tabs.find((t) => t.active);
  if (!active) return;
  try {
    await invoke("bookmark_add", { url: active.url, title: active.title || active.url, folder: null });
    toast(t("bookmark.added"));
    void renderBookmarks();
  } catch (e) {
    console.error("[bookmark]", e);
  }
}

// ---------------------------------------------------------------------------
// About + Inspect
// ---------------------------------------------------------------------------

const APP_VERSION_FALLBACK = "v1.0.2";

/** About dialog: unified Hebrow mark, name, version, plain-text labels. */
async function openAbout(): Promise<void> {
  openModal(t("about.title"));
  els.modalBody.innerHTML = `
    <div class="about">
      <span class="about__mark" aria-hidden="true">${icon("brandMark")}</span>
      <p class="about__name">Hebrow</p>
      <p class="about__version" id="about-version">${t("about.version", { v: APP_VERSION_FALLBACK })}</p>
      <p class="about__tagline">${t("app.tagline")}</p>
      <dl class="about__rows">
        <div class="about__row">
          <dt class="about__row-label">License</dt>
          <dd class="about__row-value">MIT</dd>
        </div>
        <div class="about__row">
          <dt class="about__row-label">Privacy</dt>
          <dd class="about__row-value">Privacy-first by design</dd>
        </div>
      </dl>
    </div>
  `;
  try {
    const version = await invoke<string>("app_version");
    const versionEl = document.querySelector("#about-version");
    if (modalOpen && versionEl) {
      versionEl.textContent = t("about.version", { v: version || APP_VERSION_FALLBACK });
    }
  } catch (e) {
    console.error("[about] app_version failed:", e);
  }
}

// Eruda: bundled offline (dynamic import chunk), loaded once on demand.
let erudaInstance: ErudaApi | null = null;
let erudaReady = false;
let erudaOpen = false;
let inspectBusy = false;

async function loadEruda(): Promise<ErudaApi> {
  if (erudaInstance) return erudaInstance;
  const mod = (await import("eruda")) as unknown as { default?: ErudaApi };
  erudaInstance = mod.default ?? (mod as unknown as ErudaApi);
  return erudaInstance;
}

async function toggleInspect(): Promise<void> {
  if (inspectBusy) return;
  inspectBusy = true;
  try {
    if (isMobileViewport()) {
      // Android / mobile WebView: bundled Eruda inspector. Native DevTools are
      // never claimed here — Eruda is the inspector on this platform.
      const eruda = await loadEruda();
      if (!erudaReady) {
        eruda.init({ tool: ["console", "elements", "network", "resources", "info"] });
        erudaReady = true;
        erudaOpen = true;
        toast(t("inspect.on"));
      } else if (erudaOpen) {
        eruda.hide();
        erudaOpen = false;
        toast(t("inspect.off"));
      } else {
        eruda.show();
        erudaOpen = true;
        toast(t("inspect.on"));
      }
    } else {
      // Desktop: native WebView DevTools for the active tab (the window is the
      // feedback, so no success toast; errors surface as a toast).
      const label = state.active;
      if (!label) {
        toast(t("common.error"));
        return;
      }
      await invoke("toggle_devtools", { label });
    }
  } catch (e) {
    toast(t("common.error"));
    console.error("[inspect]", e);
  } finally {
    inspectBusy = false;
  }
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function toast(message: string): void {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout((toast as unknown as { _t?: number })._t);
  (toast as unknown as { _t?: number })._t = window.setTimeout(() => {
    els.toast.hidden = true;
  }, 1800);
}

function downloadDataUrl(dataUrl: string, filename: string): void {
  const a = document.createElement("a");
  a.href = dataUrl;
  a.download = filename;
  a.click();
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case '"': return "&quot;";
      case "'": return "&#39;";
      default: return ch;
    }
  });
}
