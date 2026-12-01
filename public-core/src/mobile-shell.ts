// Hebrow — mobile browser shell (<768px or Android at any width).
//
// Dependency-free presentation layer. The whole mobile chrome is ONE bottom
// navigation bar (56px + safe-area) holding the compact URL/search input,
// Back, Forward, the tab counter and the ⋮ overflow menu. Tab switching and
// the overflow menu live in edge-to-edge sheets. Every action is delegated to
// the host through MobileShellOptions; no Tauri IPC, settings, i18n writes or
// sync calls happen here.
//
// NOTE: the native page surface is a backend contract. This module reports the
// content rectangle the backend must honour; on Android the current backend
// still reuses the shell webview, so a dedicated page surface is required
// before the bottom bar can stay visible over a loaded page. No backend
// behaviour is changed by this file.

import type { ContentBounds, TabInfo } from "./types";

export interface MobileShellOptions {
  onNewTab(): void;
  onActivateTab(label: string): void;
  onCloseTab(label: string): void;
  onBack(): void;
  onForward(): void;
  onReload(): void;
  onNavigate(raw: string): void;
  onOpenBookmarks(): void;
  onOpenHistory(): void;
  onOpenDownloads(): void;
  onToggleDesktopSite(): void;
  onOpenSettings(): void;
  /** Mirrors every overlay transition exactly once (open/close). */
  onOverlayChange(open: boolean): void;
}

interface MobileShellView {
  url: string;
  tabs: TabInfo[];
  activeLabel: string | null;
  blockedCount: number;
  adblockEnabled: boolean;
  showBlocked: boolean;
  desktopSite: boolean;
}

export function isAndroid(): boolean {
  const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } })
    .userAgentData;
  return /Android/i.test(navigator.userAgent) || uaData?.platform === "Android";
}

export function isMobileViewport(): boolean {
  return isAndroid() || window.matchMedia("(max-width: 767px)").matches;
}

const ICONS = {
  back: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M15 19l-7-7 7-7"/></svg>',
  forward: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7"/></svg>',
  reload:
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/></svg>',
  tabs:
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="3" y="8" width="12" height="12" rx="2"/><path d="M8 4h11a2 2 0 0 1 2 2v11"/></svg>',
  menu:
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 6h.01M12 12h.01M12 18h.01" class="mobile-shell__dots"/></svg>',
  close:
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12"/><path d="M18 6L6 18"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 5v14"/><path d="M5 12h14"/></svg>',
  shield:
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/></svg>',
  bookmark:
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1z"/></svg>',
  history:
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 12a8 8 0 1 0 2.3-5.7"/><path d="M4 4v5h5"/><path d="M12 8v4l3 2"/></svg>',
  download:
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 4v10"/><path d="M8 10l4 4 4-4"/><path d="M5 19h14"/></svg>',
  desktop:
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8"/><path d="M12 16v4"/></svg>',
  settings:
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 7h9"/><path d="M17 7h3"/><circle cx="15" cy="7" r="2"/><path d="M4 17h3"/><path d="M11 17h9"/><circle cx="9" cy="17" r="2"/></svg>',
} as const;

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function requireEl<T extends Element>(root: ParentNode, selector: string): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`[mobile-shell] missing element: ${selector}`);
  return el;
}

export class MobileShell {
  private readonly options: MobileShellOptions;
  private readonly mediaQuery: MediaQueryList;
  private readonly forced: boolean;
  private readonly root: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly addressInput: HTMLInputElement;
  private readonly shieldEl: HTMLElement;
  private readonly blockedEl: HTMLElement;
  private readonly backBtn: HTMLButtonElement;
  private readonly forwardBtn: HTMLButtonElement;
  private readonly tabsBtn: HTMLButtonElement;
  private readonly menuBtn: HTMLButtonElement;
  private readonly tabCountEl: HTMLElement;
  private readonly tabSheet: HTMLElement;
  private readonly tabList: HTMLElement;
  private readonly tabSheetCount: HTMLElement;
  private readonly menuSheet: HTMLElement;
  private readonly desktopToggle: HTMLButtonElement;
  private readonly desktopState: HTMLElement;
  private view: MobileShellView = {
    url: "",
    tabs: [],
    activeLabel: null,
    blockedCount: 0,
    adblockEnabled: true,
    showBlocked: true,
    desktopSite: false,
  };
  private openSheetEl: HTMLElement | null = null;
  private overlayOpen = false;
  private previousFocus: HTMLElement | null = null;
  private destroyed = false;

  constructor(host: HTMLElement, options: MobileShellOptions) {
    this.options = options;
    this.mediaQuery = window.matchMedia("(max-width: 767px)");
    this.forced = isAndroid();

    this.root = document.createElement("div");
    this.root.className = "mobile-shell" + (this.forced ? " is-forced" : "");
    this.root.innerHTML = `
      <nav class="mobile-shell__bar" aria-label="Browser controls">
        <div class="mobile-shell__omnibox">
          <span class="mobile-shell__shield" data-role="shield" aria-hidden="true">${ICONS.shield}</span>
          <input class="mobile-shell__address" data-role="address" type="text" inputmode="url"
            enterkeyhint="go" autocomplete="off" autocapitalize="off" spellcheck="false"
            aria-label="Address and search" placeholder="Search or enter address" />
          <span class="mobile-shell__blocked" data-role="blocked" hidden></span>
        </div>
        <button class="mobile-shell__btn" type="button" data-role="back" aria-label="Back" title="Back">${ICONS.back}</button>
        <button class="mobile-shell__btn" type="button" data-role="forward" aria-label="Forward" title="Forward">${ICONS.forward}</button>
        <button class="mobile-shell__btn" type="button" data-role="tabs" aria-label="Tabs" title="Tabs"
          aria-haspopup="dialog" aria-expanded="false">${ICONS.tabs}<span class="mobile-shell__badge" data-role="tab-count" aria-hidden="true">0</span></button>
        <button class="mobile-shell__btn" type="button" data-role="menu" aria-label="Menu" title="Menu"
          aria-haspopup="dialog" aria-expanded="false">${ICONS.menu}</button>
      </nav>

      <div class="mobile-sheet" data-role="tabs-sheet" hidden>
        <div class="mobile-sheet__backdrop" data-role="tabs-backdrop"></div>
        <section class="mobile-sheet__panel mobile-sheet__panel--tabs" role="dialog" aria-modal="true"
          aria-label="Tabs" tabindex="-1">
          <header class="mobile-sheet__head">
            <h2 class="mobile-sheet__title">Tabs <span class="mobile-sheet__count" data-role="sheet-tab-count">0</span></h2>
            <button class="mobile-shell__icon" type="button" data-role="tabs-close" aria-label="Close tabs"
              title="Close" data-autofocus>${ICONS.close}</button>
          </header>
          <div class="mobile-shell__newtab">
            <button class="mobile-shell__action" type="button" data-role="tab-new">${ICONS.plus}<span>New tab</span></button>
          </div>
          <ul class="mobile-sheet__tabs" data-role="tab-list"></ul>
        </section>
      </div>

      <div class="mobile-sheet" data-role="menu-sheet" hidden>
        <div class="mobile-sheet__backdrop" data-role="menu-backdrop"></div>
        <section class="mobile-sheet__panel mobile-sheet__panel--menu" role="dialog" aria-modal="true"
          aria-label="Browser menu" tabindex="-1">
          <header class="mobile-sheet__head">
            <h2 class="mobile-sheet__title">Menu</h2>
            <button class="mobile-shell__icon" type="button" data-role="menu-close" aria-label="Close menu"
              title="Close" data-autofocus>${ICONS.close}</button>
          </header>
          <div class="mobile-shell__menu">
            <button class="mobile-shell__menu-item" type="button" data-role="menu-new-tab">
              <span class="mobile-shell__menu-icon">${ICONS.plus}</span>
              <span class="mobile-shell__menu-label">New tab</span>
            </button>
            <button class="mobile-shell__menu-item" type="button" data-role="menu-bookmarks">
              <span class="mobile-shell__menu-icon">${ICONS.bookmark}</span>
              <span class="mobile-shell__menu-label">Bookmarks</span>
            </button>
            <button class="mobile-shell__menu-item" type="button" data-role="menu-history">
              <span class="mobile-shell__menu-icon">${ICONS.history}</span>
              <span class="mobile-shell__menu-label">History</span>
            </button>
            <button class="mobile-shell__menu-item" type="button" data-role="menu-downloads">
              <span class="mobile-shell__menu-icon">${ICONS.download}</span>
              <span class="mobile-shell__menu-label">Downloads</span>
            </button>
            <button class="mobile-shell__menu-item" type="button" data-role="menu-reload">
              <span class="mobile-shell__menu-icon">${ICONS.reload}</span>
              <span class="mobile-shell__menu-label">Reload</span>
            </button>
            <button class="mobile-shell__menu-item" type="button" data-role="menu-desktop" role="switch" aria-checked="false">
              <span class="mobile-shell__menu-icon">${ICONS.desktop}</span>
              <span class="mobile-shell__menu-label">Desktop site</span>
              <span class="mobile-shell__switch" data-role="desktop-state" aria-hidden="true">Off</span>
            </button>
            <button class="mobile-shell__menu-item" type="button" data-role="menu-settings">
              <span class="mobile-shell__menu-icon">${ICONS.settings}</span>
              <span class="mobile-shell__menu-label">Settings</span>
            </button>
          </div>
        </section>
      </div>
    `;

    host.appendChild(this.root);

    this.bar = requireEl<HTMLElement>(this.root, ".mobile-shell__bar");
    this.addressInput = requireEl<HTMLInputElement>(this.root, '[data-role="address"]');
    this.shieldEl = requireEl<HTMLElement>(this.root, '[data-role="shield"]');
    this.blockedEl = requireEl<HTMLElement>(this.root, '[data-role="blocked"]');
    this.backBtn = requireEl<HTMLButtonElement>(this.root, '[data-role="back"]');
    this.forwardBtn = requireEl<HTMLButtonElement>(this.root, '[data-role="forward"]');
    this.tabsBtn = requireEl<HTMLButtonElement>(this.root, '[data-role="tabs"]');
    this.menuBtn = requireEl<HTMLButtonElement>(this.root, '[data-role="menu"]');
    this.tabCountEl = requireEl<HTMLElement>(this.root, '[data-role="tab-count"]');
    this.tabSheet = requireEl<HTMLElement>(this.root, '[data-role="tabs-sheet"]');
    this.tabList = requireEl<HTMLElement>(this.root, '[data-role="tab-list"]');
    this.tabSheetCount = requireEl<HTMLElement>(this.root, '[data-role="sheet-tab-count"]');
    this.menuSheet = requireEl<HTMLElement>(this.root, '[data-role="menu-sheet"]');
    this.desktopToggle = requireEl<HTMLButtonElement>(this.root, '[data-role="menu-desktop"]');
    this.desktopState = requireEl<HTMLElement>(this.root, '[data-role="desktop-state"]');

    this.bindEvents();

    this.root.hidden = !this.isMobile;
    this.mediaQuery.addEventListener("change", this.handleViewportChange);
    this.renderOmnibox();
    this.renderControls();
    this.renderMenuState();
  }

  /** True for narrow desktop windows and for Android at any width. */
  get isMobile(): boolean {
    return this.forced || this.mediaQuery.matches;
  }

  setTabs(tabs: TabInfo[], activeLabel: string | null): void {
    if (this.destroyed) return;
    this.view.tabs = tabs;
    this.view.activeLabel = activeLabel;
    this.renderControls();
    if (this.openSheetEl === this.tabSheet) this.renderTabs();
  }

  setUrl(url: string): void {
    if (this.destroyed) return;
    this.view.url = url;
    this.renderOmnibox();
  }

  setBlocked(count: number, enabled: boolean, visible: boolean): void {
    if (this.destroyed) return;
    this.view.blockedCount = count;
    this.view.adblockEnabled = enabled;
    this.view.showBlocked = visible;
    this.renderOmnibox();
  }

  setDesktopSite(enabled: boolean): void {
    if (this.destroyed) return;
    this.view.desktopSite = enabled;
    this.renderMenuState();
  }

  measureContentBounds(): ContentBounds {
    const barHeight = Math.round(this.bar.getBoundingClientRect().height);
    const width = Math.round(window.innerWidth);
    const height = Math.round(window.innerHeight);
    return {
      x: 0,
      y: 0,
      width,
      height: Math.max(0, height - barHeight),
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    if (this.overlayOpen) {
      this.overlayOpen = false;
      this.options.onOverlayChange(false);
    }
    this.destroyed = true;
    this.mediaQuery.removeEventListener("change", this.handleViewportChange);
    this.root.removeEventListener("keydown", this.handleRootKeydown);
    this.openSheetEl = null;
    this.previousFocus = null;
    this.root.remove();
  }

  private bindEvents(): void {
    this.addressInput.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      const value = this.addressInput.value.trim();
      if (!value) return;
      this.options.onNavigate(value);
      this.addressInput.blur();
    });

    this.backBtn.addEventListener("click", () => this.options.onBack());
    this.forwardBtn.addEventListener("click", () => this.options.onForward());

    this.tabsBtn.addEventListener("click", () => {
      if (this.openSheetEl === this.tabSheet) this.closeSheets();
      else this.openTabs();
    });

    this.menuBtn.addEventListener("click", () => {
      if (this.openSheetEl === this.menuSheet) this.closeSheets();
      else this.openMenu();
    });

    for (const selector of ['[data-role="tabs-close"]', '[data-role="menu-close"]']) {
      requireEl<HTMLButtonElement>(this.root, selector).addEventListener("click", () => this.closeSheets());
    }
    for (const selector of ['[data-role="tabs-backdrop"]', '[data-role="menu-backdrop"]']) {
      requireEl<HTMLElement>(this.root, selector).addEventListener("click", () => this.closeSheets());
    }

    requireEl<HTMLButtonElement>(this.root, '[data-role="tab-new"]').addEventListener("click", () => {
      this.closeSheets();
      this.options.onNewTab();
    });

    this.bindMenuAction("menu-new-tab", () => this.options.onNewTab());
    this.bindMenuAction("menu-bookmarks", () => this.options.onOpenBookmarks());
    this.bindMenuAction("menu-history", () => this.options.onOpenHistory());
    this.bindMenuAction("menu-downloads", () => this.options.onOpenDownloads());
    this.bindMenuAction("menu-reload", () => this.options.onReload());
    this.bindMenuAction("menu-settings", () => this.options.onOpenSettings());

    this.desktopToggle.addEventListener("click", () => {
      this.closeSheets();
      this.options.onToggleDesktopSite();
    });

    this.tabList.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      const close = target.closest<HTMLButtonElement>("[data-tab-close]");
      if (close) {
        event.stopPropagation();
        const label = close.dataset.tabClose;
        if (label !== undefined) this.options.onCloseTab(label);
        return;
      }

      const main = target.closest<HTMLButtonElement>("[data-tab-main]");
      if (main) {
        const label = main.dataset.tabMain;
        if (label === undefined) return;
        this.closeSheets();
        this.options.onActivateTab(label);
      }
    });

    this.root.addEventListener("keydown", this.handleRootKeydown);
  }

  private bindMenuAction(role: string, action: () => void): void {
    requireEl<HTMLButtonElement>(this.root, `[data-role="${role}"]`).addEventListener("click", () => {
      this.closeSheets();
      action();
    });
  }

  private openTabs(): void {
    if (this.destroyed || !this.isMobile) return;
    this.renderTabs();
    this.openSheet(this.tabSheet);
  }

  private openMenu(): void {
    if (this.destroyed || !this.isMobile) return;
    this.renderMenuState();
    this.openSheet(this.menuSheet);
  }

  private openSheet(sheet: HTMLElement): void {
    if (this.destroyed || !this.isMobile) return;
    if (this.openSheetEl === sheet) return;

    if (this.openSheetEl) {
      this.openSheetEl.hidden = true;
    } else {
      const active = document.activeElement;
      this.previousFocus = active instanceof HTMLElement ? active : null;
    }

    this.openSheetEl = sheet;
    sheet.hidden = false;
    this.syncSheetAria();
    this.setOverlay(true);
    this.focusSheet(sheet);
  }

  private closeSheets(): void {
    const sheet = this.openSheetEl;
    if (!sheet) return;

    sheet.hidden = true;
    this.openSheetEl = null;
    this.syncSheetAria();
    this.setOverlay(false);

    const previous = this.previousFocus;
    this.previousFocus = null;
    if (previous && previous.isConnected) previous.focus({ preventScroll: true });
  }

  /** Emits every overlay transition exactly once. */
  private setOverlay(open: boolean): void {
    if (this.overlayOpen === open) return;
    this.overlayOpen = open;
    this.options.onOverlayChange(open);
  }

  private focusSheet(sheet: HTMLElement): void {
    const target =
      sheet.querySelector<HTMLElement>("[data-autofocus]") ??
      sheet.querySelector<HTMLElement>(".mobile-sheet__panel") ??
      sheet;
    target.focus({ preventScroll: true });
  }

  private syncSheetAria(): void {
    this.tabsBtn.setAttribute("aria-expanded", String(this.openSheetEl === this.tabSheet));
    this.menuBtn.setAttribute("aria-expanded", String(this.openSheetEl === this.menuSheet));
  }

  private renderOmnibox(): void {
    if (document.activeElement !== this.addressInput) {
      this.addressInput.value = this.view.url;
    }

    const enabled = this.view.adblockEnabled;
    this.shieldEl.classList.toggle("is-off", !enabled);
    this.shieldEl.title = enabled ? "Tracker shield on" : "Tracker shield off";

    const blocked = this.view.blockedCount;
    if (this.view.showBlocked && blocked > 0) {
      const label = `${blocked} tracker${blocked === 1 ? "" : "s"} blocked`;
      this.blockedEl.hidden = false;
      this.blockedEl.textContent = String(blocked);
      this.blockedEl.title = label;
      this.blockedEl.setAttribute("aria-label", label);
    } else {
      this.blockedEl.hidden = true;
      this.blockedEl.textContent = "";
      this.blockedEl.removeAttribute("title");
      this.blockedEl.removeAttribute("aria-label");
    }
  }

  private renderControls(): void {
    const count = this.view.tabs.length;
    this.tabCountEl.textContent = count > 99 ? "99+" : String(count);
    this.tabCountEl.hidden = count === 0;
    this.tabsBtn.setAttribute("aria-label", count === 0 ? "Tabs" : `Tabs, ${count} open`);
  }

  private renderTabs(): void {
    const tabs = this.view.tabs;
    const activeLabel =
      this.view.activeLabel ?? tabs.find((tab) => tab.active)?.label ?? null;

    this.tabSheetCount.textContent = String(tabs.length);
    this.tabList.innerHTML = "";

    if (tabs.length === 0) {
      const empty = document.createElement("li");
      empty.className = "mobile-sheet__empty";
      empty.textContent = "No open tabs";
      this.tabList.appendChild(empty);
      return;
    }

    for (const tab of tabs) {
      const isActive = tab.label === activeLabel;
      const titleText = tab.title || tab.url || "New tab";

      const item = document.createElement("li");
      item.className = "mobile-sheet__tab" + (isActive ? " is-active" : "");

      const main = document.createElement("button");
      main.type = "button";
      main.className = "mobile-sheet__tab-main";
      main.dataset.tabMain = tab.label;
      main.title = titleText;
      if (isActive) main.setAttribute("aria-current", "page");

      const dot = document.createElement("span");
      dot.className = "mobile-sheet__tab-dot";
      dot.setAttribute("aria-hidden", "true");

      const text = document.createElement("span");
      text.className = "mobile-sheet__tab-text";
      const title = document.createElement("span");
      title.className = "mobile-sheet__tab-title";
      title.textContent = titleText;
      const url = document.createElement("span");
      url.className = "mobile-sheet__tab-url";
      url.textContent = tab.url;
      text.append(title, url);
      main.append(dot, text);

      const close = document.createElement("button");
      close.type = "button";
      close.className = "mobile-sheet__tab-close";
      close.dataset.tabClose = tab.label;
      close.setAttribute("aria-label", `Close ${titleText}`);
      close.title = "Close tab";
      close.innerHTML = ICONS.close;

      item.append(main, close);
      this.tabList.appendChild(item);
    }
  }

  private renderMenuState(): void {
    const on = this.view.desktopSite;
    this.desktopToggle.setAttribute("aria-checked", String(on));
    this.desktopToggle.classList.toggle("is-on", on);
    this.desktopState.textContent = on ? "On" : "Off";
  }

  private readonly handleRootKeydown = (event: KeyboardEvent): void => {
    const sheet = this.openSheetEl;
    if (!sheet) return;

    if (event.key === "Escape") {
      event.preventDefault();
      this.closeSheets();
      return;
    }

    if (event.key !== "Tab") return;
    const focusables = sheet.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
    if (focusables.length === 0) return;

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;

    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  private readonly handleViewportChange = (): void => {
    if (this.destroyed) return;
    const mobile = this.isMobile;
    if (!mobile) this.closeSheets();
    this.root.hidden = !mobile;
  };
}
