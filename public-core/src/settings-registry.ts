// Hebrow — Feature Flag & Settings Registry.
//
// A single source of truth for every browser setting. Essential performance and
// privacy tools are ENABLED BY DEFAULT (`defaultOn: true`); 100+ deep
// customizations are DISABLED BY DEFAULT and toggleable in Settings.
//
// Persistence: localStorage JSON, keyed by version so a schema change can
// migrate cleanly. Values are typed; the UI renders the right control per type.

import { t } from "./i18n";

export type SettingsCategory =
  | "appearance"
  | "privacy"
  | "performance"
  | "tabs"
  | "tools"
  | "network"
  | "shortcuts";

export type SettingType = "boolean" | "number" | "string" | "select" | "color";

export interface SettingOption {
  value: string;
  labelKey: string;
}

/** Accent preset for the `color` setting type (value id + hex + label key). */
export interface AccentPreset {
  value: string;
  hex: string;
  labelKey: string;
}

export interface SettingDefinition {
  id: string;
  category: SettingsCategory;
  type: SettingType;
  /** Default value. */
  default: boolean | number | string;
  /** True when this is part of the "enabled by default" set. */
  defaultOn?: boolean;
  /** English label (source of truth). */
  label: string;
  /** English description. */
  desc?: string;
  options?: SettingOption[];
  presets?: AccentPreset[];
  min?: number;
  max?: number;
  step?: number;
  /** Hidden from the UI unless experimental mode is on. */
  hidden?: boolean;
}

export const CATEGORIES: { id: SettingsCategory; labelKey: string }[] = [
  { id: "appearance", labelKey: "cat.appearance" },
  { id: "privacy", labelKey: "cat.privacy" },
  { id: "performance", labelKey: "cat.performance" },
  { id: "tabs", labelKey: "cat.tabs" },
  { id: "tools", labelKey: "cat.tools" },
  { id: "network", labelKey: "cat.network" },
  { id: "shortcuts", labelKey: "cat.shortcuts" },
];

export const SETTINGS: SettingDefinition[] = [
  // ------------------------------------------------------------------
  // Appearance
  // ------------------------------------------------------------------
  { id: "theme", category: "appearance", type: "select", default: "dark", defaultOn: true, label: "Theme", desc: "Neutral native dark by default; crisp light theme also available.", options: [
    { value: "dark", labelKey: "settings.theme.dark" },
    { value: "light", labelKey: "settings.theme.light" },
    { value: "system", labelKey: "settings.theme.system" },
  ] },
  {
    id: "accentColor", category: "appearance", type: "color",
    default: "royal-blue", defaultOn: true,
    label: "Accent color",
    desc: "Highlight color for selection, links and active controls. Presets or any hex value.",
    presets: [
      { value: "slate", hex: "#475569", labelKey: "settings.accent.slate" },
      { value: "royal-blue", hex: "#2563EB", labelKey: "settings.accent.royalBlue" },
      { value: "emerald", hex: "#059669", labelKey: "settings.accent.emerald" },
      { value: "amber", hex: "#D97706", labelKey: "settings.accent.amber" },
      { value: "crimson", hex: "#DC2626", labelKey: "settings.accent.crimson" },
    ],
  },
  { id: "borderRadius", category: "appearance", type: "number", default: 8, min: 0, max: 8, label: "Border radius" },
  { id: "tabLayout", category: "appearance", type: "select", default: "top", label: "Tab layout", desc: "Top horizontal tabs, or Arc-style left vertical sidebar.", options: [
    { value: "top", labelKey: "settings.tabLayout.top" },
    { value: "left", labelKey: "settings.tabLayout.left" },
  ] },
  { id: "compactMode", category: "appearance", type: "boolean", default: false, label: "Compact mode" },
  { id: "customWallpaper", category: "appearance", type: "string", default: "", label: "Custom wallpaper", desc: "Path or URL of a new-tab background image." },
  { id: "wallpaperOpacity", category: "appearance", type: "number", default: 60, min: 0, max: 100, label: "Wallpaper opacity" },
  { id: "fontFamily", category: "appearance", type: "string", default: "", label: "Font family" },
  { id: "fontScale", category: "appearance", type: "number", default: 100, min: 75, max: 150, label: "Font scale (%)" },
  { id: "showBookmarksBar", category: "appearance", type: "boolean", default: true, defaultOn: true, label: "Show bookmarks bar" },
  { id: "showHomeButton", category: "appearance", type: "boolean", default: true, defaultOn: true, label: "Show home button" },
  { id: "showStatusBar", category: "appearance", type: "boolean", default: false, label: "Show status bar" },
  { id: "tabPreviewThumbnails", category: "appearance", type: "boolean", default: false, label: "Tab previews" },
  { id: "animateTabs", category: "appearance", type: "boolean", default: true, defaultOn: true, label: "Animate tabs" },
  { id: "showBlockedCounter", category: "appearance", type: "boolean", default: true, defaultOn: true, label: "Show blocked counter" },
  { id: "zoomDefault", category: "appearance", type: "number", default: 100, min: 50, max: 300, label: "Default zoom (%)" },

  // ------------------------------------------------------------------
  // Privacy & Shield
  // ------------------------------------------------------------------
  { id: "adblock", category: "privacy", type: "boolean", default: true, defaultOn: true, label: "Adblock", desc: "EasyList + Peter Lowe's + cosmetic filtering at the Rust/WebView layer." },
  { id: "trackerShield", category: "privacy", type: "boolean", default: true, defaultOn: true, label: "Tracker shield", desc: "Blocks known tracker hosts network-wide." },
  { id: "cosmeticFiltering", category: "privacy", type: "boolean", default: true, defaultOn: true, label: "Cosmetic filtering", desc: "Hides ad containers and sponsored elements." },
  { id: "videoAdSkipper", category: "privacy", type: "boolean", default: true, defaultOn: true, label: "Video ad skipper", desc: "Auto-skips YouTube and video ads." },
  { id: "antiFingerprinting", category: "privacy", type: "boolean", default: false, label: "Anti-fingerprinting" },
  { id: "canvasFingerprintProtection", category: "privacy", type: "boolean", default: false, label: "Canvas protection" },
  { id: "webglFingerprintProtection", category: "privacy", type: "boolean", default: false, label: "WebGL protection" },
  { id: "webrtcProtection", category: "privacy", type: "boolean", default: false, label: "WebRTC protection", desc: "Prevents IP leaks over WebRTC." },
  { id: "forceDarkMode", category: "privacy", type: "boolean", default: false, label: "Force dark mode", desc: "Apply a dark overlay to all websites." },
  { id: "doNotTrack", category: "privacy", type: "boolean", default: false, label: "Send Do Not Track" },
  { id: "thirdPartyCookies", category: "privacy", type: "boolean", default: true, defaultOn: true, label: "Block third-party cookies" },
  { id: "incognitoAlways", category: "privacy", type: "boolean", default: false, label: "Always incognito" },
  { id: "clearOnExit", category: "privacy", type: "boolean", default: false, label: "Clear data on exit" },
  { id: "javascriptEnabled", category: "privacy", type: "boolean", default: true, defaultOn: true, label: "JavaScript" },
  { id: "geolocationBlocked", category: "privacy", type: "boolean", default: false, label: "Block geolocation" },
  { id: "sslErrorStrict", category: "privacy", type: "boolean", default: true, defaultOn: true, label: "Strict SSL errors" },

  // ------------------------------------------------------------------
  // Performance & RAM
  // ------------------------------------------------------------------
  { id: "ramSaver", category: "performance", type: "boolean", default: true, defaultOn: true, label: "RAM saver", desc: "Freeze inactive tabs to keep RAM near 120–160 MB." },
  { id: "ramSaverMinutes", category: "performance", type: "number", default: 3, min: 1, max: 60, defaultOn: true, label: "Freeze after (minutes)" },
  { id: "freezeOnMinimize", category: "performance", type: "boolean", default: false, label: "Freeze on minimize" },
  { id: "discardSleepingOnExit", category: "performance", type: "boolean", default: true, defaultOn: true, label: "Discard sleeping on exit" },
  { id: "preloadLinks", category: "performance", type: "boolean", default: false, label: "Preload links" },
  { id: "hardwareAcceleration", category: "performance", type: "boolean", default: true, defaultOn: true, label: "Hardware acceleration" },
  { id: "backgroundTabThrottling", category: "performance", type: "boolean", default: true, defaultOn: true, label: "Throttle background tabs" },
  { id: "ramHud", category: "performance", type: "boolean", default: false, label: "RAM HUD", desc: "Floating live RAM usage pill." },
  { id: "cpuHud", category: "performance", type: "boolean", default: false, label: "CPU HUD", desc: "Floating live CPU usage pill." },
  { id: "processPerSite", category: "performance", type: "boolean", default: false, label: "Process per site" },
  { id: "imageLazyLoading", category: "performance", type: "boolean", default: true, defaultOn: true, label: "Lazy-load images" },
  { id: "blockLargeMedia", category: "performance", type: "boolean", default: false, label: "Block large media" },
  { id: "tabDiscardOnLowMemory", category: "performance", type: "boolean", default: true, defaultOn: true, label: "Discard on low memory" },

  // ------------------------------------------------------------------
  // Tabs & Split-View
  // ------------------------------------------------------------------
  { id: "splitView", category: "tabs", type: "boolean", default: false, label: "Split view", desc: "Two native webviews side-by-side in one workspace." },
  { id: "splitViewRatio", category: "tabs", type: "number", default: 50, min: 20, max: 80, label: "Split ratio (%)" },
  { id: "openLinksInNewTab", category: "tabs", type: "boolean", default: false, label: "Open links in new tab" },
  { id: "newTabOnHome", category: "tabs", type: "boolean", default: true, defaultOn: true, label: "New tab = home" },
  { id: "closeTabBehavior", category: "tabs", type: "select", default: "next", label: "Close tab behavior", options: [
    { value: "next", labelKey: "settings.close.next" },
    { value: "previous", labelKey: "settings.close.previous" },
  ] },
  { id: "tabCyclingWrap", category: "tabs", type: "boolean", default: true, defaultOn: true, label: "Wrap tab cycling" },
  { id: "tabPreviewOnHover", category: "tabs", type: "boolean", default: false, label: "Tab preview on hover" },
  { id: "pinnedTabsPersist", category: "tabs", type: "boolean", default: true, defaultOn: true, label: "Persist pinned tabs" },
  { id: "duplicateTabShortcut", category: "tabs", type: "boolean", default: true, defaultOn: true, label: "Duplicate tab shortcut" },
  { id: "mouseGestures", category: "tabs", type: "boolean", default: false, label: "Mouse gestures" },
  { id: "gestureSensitivity", category: "tabs", type: "number", default: 50, min: 10, max: 200, label: "Gesture sensitivity" },
  { id: "ctrlTabRecentlyUsed", category: "tabs", type: "boolean", default: false, label: "Ctrl+Tab MRU order" },
  { id: "restoreLastSession", category: "tabs", type: "boolean", default: true, defaultOn: true, label: "Restore last session", desc: "Continue where you left off." },

  // ------------------------------------------------------------------
  // Tools & Media
  // ------------------------------------------------------------------
  { id: "screenshotTool", category: "tools", type: "boolean", default: false, label: "Screenshot tool", desc: "Capture visible area, full page, or region." },
  { id: "regionCapture", category: "tools", type: "boolean", default: false, label: "Region capture" },
  { id: "qrGenerator", category: "tools", type: "boolean", default: false, label: "QR generator", desc: "Offline QR for the current URL or selection." },
  { id: "commandPalette", category: "tools", type: "boolean", default: false, label: "Command palette", desc: "Ctrl+K quick action launcher." },
  { id: "readerMode", category: "tools", type: "boolean", default: false, label: "Reader mode" },
  { id: "scratchpadNotes", category: "tools", type: "boolean", default: false, label: "Scratchpad notes", desc: "Floating notes synced via PocketBase." },
  { id: "pictureInPicture", category: "tools", type: "boolean", default: false, label: "Picture-in-picture" },
  { id: "autoplayPolicy", category: "tools", type: "select", default: "block", label: "Autoplay policy", options: [
    { value: "block", labelKey: "settings.autoplay.block" },
    { value: "allow", labelKey: "settings.autoplay.allow" },
  ] },
  { id: "downloadManager", category: "tools", type: "boolean", default: true, defaultOn: true, label: "Download manager" },
  { id: "downloadPrompt", category: "tools", type: "boolean", default: true, defaultOn: true, label: "Ask where to save" },
  { id: "defaultDownloadsFolder", category: "tools", type: "string", default: "", label: "Downloads folder" },
  { id: "printToPdf", category: "tools", type: "boolean", default: false, label: "Print to PDF" },
  { id: "translatePage", category: "tools", type: "boolean", default: false, label: "Translate page" },
  { id: "autostart", category: "tools", type: "boolean", default: false, label: "Launch at startup", desc: "Windows registry / Linux .desktop." },
  { id: "clipboardSync", category: "tools", type: "boolean", default: false, label: "Clipboard sync" },

  // ------------------------------------------------------------------
  // Network
  // ------------------------------------------------------------------
  { id: "customUserAgent", category: "network", type: "boolean", default: false, label: "Custom user agent" },
  { id: "userAgentString", category: "network", type: "string", default: "", label: "User agent string" },
  { id: "proxyEnabled", category: "network", type: "boolean", default: false, label: "Use proxy" },
  { id: "proxyServer", category: "network", type: "string", default: "", label: "Proxy server" },
  { id: "dohProvider", category: "network", type: "select", default: "off", label: "DNS over HTTPS", options: [
    { value: "off", labelKey: "settings.doh.off" },
    { value: "cloudflare", labelKey: "settings.doh.cloudflare" },
    { value: "google", labelKey: "settings.doh.google" },
    { value: "quad9", labelKey: "settings.doh.quad9" },
  ] },
  { id: "quicEnabled", category: "network", type: "boolean", default: true, defaultOn: true, label: "QUIC" },
  { id: "http3", category: "network", type: "boolean", default: false, label: "HTTP/3" },
  { id: "cacheSizeMb", category: "network", type: "number", default: 256, min: 0, max: 4096, label: "Cache size (MB)" },
  { id: "clearCacheOnExit", category: "network", type: "boolean", default: false, label: "Clear cache on exit" },
  { id: "prefetchDns", category: "network", type: "boolean", default: true, defaultOn: true, label: "Prefetch DNS" },

  // ------------------------------------------------------------------
  // Shortcuts & Experimental
  // ------------------------------------------------------------------
  { id: "shortcutNewTab", category: "shortcuts", type: "string", default: "Ctrl+T", label: "New tab shortcut" },
  { id: "shortcutCloseTab", category: "shortcuts", type: "string", default: "Ctrl+W", label: "Close tab shortcut" },
  { id: "shortcutReopen", category: "shortcuts", type: "string", default: "Ctrl+Shift+T", label: "Reopen closed tab" },
  { id: "shortcutNextTab", category: "shortcuts", type: "string", default: "Ctrl+Tab", label: "Next tab" },
  { id: "shortcutPrevTab", category: "shortcuts", type: "string", default: "Ctrl+Shift+Tab", label: "Previous tab" },
  { id: "shortcutFocusOmnibox", category: "shortcuts", type: "string", default: "Ctrl+L", label: "Focus omnibox" },
  { id: "shortcutCommandPalette", category: "shortcuts", type: "string", default: "Ctrl+K", label: "Command palette" },
  { id: "shortcutScreenshot", category: "shortcuts", type: "string", default: "Ctrl+Shift+S", label: "Screenshot" },
  { id: "shortcutSplitView", category: "shortcuts", type: "string", default: "Ctrl+Shift+D", label: "Split view" },
  { id: "experimentalWebGPU", category: "shortcuts", type: "boolean", default: false, label: "Experimental WebGPU", hidden: true },
  { id: "experimentalTabGroups", category: "shortcuts", type: "boolean", default: false, label: "Tab groups", hidden: true },
  { id: "experimentalVerticalTabs", category: "shortcuts", type: "boolean", default: false, label: "Vertical tabs", hidden: true },
  { id: "experimentalWorkspaces", category: "shortcuts", type: "boolean", default: false, label: "Workspaces", hidden: true },
  { id: "debugDevtools", category: "shortcuts", type: "boolean", default: false, label: "DevTools", hidden: true },
  { id: "crashReporting", category: "shortcuts", type: "boolean", default: false, label: "Crash reporting", hidden: true },
  { id: "telemetry", category: "shortcuts", type: "boolean", default: false, label: "Telemetry", hidden: true },
  { id: "benchmarkMode", category: "shortcuts", type: "boolean", default: false, label: "Benchmark mode", hidden: true },
];

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

const STORAGE_KEY = "hebrow.settings.v1";

let cache: Record<string, boolean | number | string> = load();

function load(): Record<string, boolean | number | string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as Record<string, boolean | number | string>;
  } catch {
    /* ignore corrupt storage */
  }
  const defaults: Record<string, boolean | number | string> = {};
  for (const s of SETTINGS) defaults[s.id] = s.default;
  return defaults;
}

function persist(): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
}

/** Get the current value of a setting (falls back to its default). */
export function getSetting<T = boolean | number | string>(id: string): T {
  if (id in cache) return cache[id] as T;
  const def = SETTINGS.find((s) => s.id === id);
  return (def ? def.default : undefined) as T;
}

/** Set a setting and persist. Returns the new value. */
export function setSetting(id: string, value: boolean | number | string): void {
  cache[id] = value;
  persist();
}

/** Whether the setting is in the "enabled by default" set. */
export function isDefaultOn(id: string): boolean {
  return SETTINGS.find((s) => s.id === id)?.defaultOn ?? false;
}

export function getSettingsByCategory(cat: SettingsCategory): SettingDefinition[] {
  return SETTINGS.filter((s) => s.category === cat);
}

export function findSetting(id: string): SettingDefinition | undefined {
  return SETTINGS.find((s) => s.id === id);
}

export function resetSettings(): void {
  const defaults: Record<string, boolean | number | string> = {};
  for (const s of SETTINGS) defaults[s.id] = s.default;
  cache = defaults;
  persist();
}

/** Resolve a localized label for a setting (English is the source of truth). */
export function settingLabel(s: SettingDefinition): string {
  const key = `set.${s.id}`;
  const translated = t(key);
  return translated === key ? s.label : translated;
}
