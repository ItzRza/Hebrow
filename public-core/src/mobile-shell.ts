// Hebrow — mobile browser shell (<768px or Android at any width).
//
// Dependency-free presentation layer. The whole mobile chrome is ONE bottom
// navigation bar (56px + safe-area) holding Back, Reload, the compact
// URL/search omnibox (maximum horizontal width), the tab counter and the
// menu button. Tab switching and the overflow menu live in edge-to-edge
// sheets. Tapping the omnibox expands it to full width above the on-screen
// keyboard with instant suggestions. Every action is delegated to the host
// through MobileShellOptions; no Tauri IPC, settings, i18n writes or sync
// calls happen here.
//
// NOTE: the native page surface is a backend contract. This module reports the
// content rectangle the backend must honour; on Android the current backend
// still reuses the shell webview, so a dedicated page surface is required
// before the bottom bar can stay visible over a loaded page. No backend
// behaviour is changed by this file.

import { ICONS } from "./icon-set";
import type { ContentBounds, TabInfo } from "./types";

/** One row of the omnibox suggestion list (local history / bookmarks / search). */
export interface MobileShellSuggestion {
  title: string;
  subtitle?: string;
  url: string;
}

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
  onInspect(): void;
  onAbout(): void;
  /** Resolves suggestion rows for the expanded omnibox (debounced by the shell). */
  onSuggestions(raw: string): Promise<MobileShellSuggestion[]>;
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

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const SUGGEST_DEBOUNCE_MS = 120;
const SHEET_CLOSE_MS = 150;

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
  private readonly omniboxEl: HTMLElement;
  private readonly omniPanel: HTMLElement;
  private readonly omniRow: HTMLElement;
  private readonly suggestList: HTMLElement;
  private readonly addressInput: HTMLInputElement;
  private readonly shieldEl: HTMLElement;
  private readonly blockedEl: HTMLElement;
  private readonly clearBtn: HTMLButtonElement;
  private readonly backBtn: HTMLButtonElement;
  private readonly reloadBtn: HTMLButtonElement;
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

  // Expanded omnibox state machine (data-omnibox="idle" | "expanded").
  private omniExpanded = false;
  private omniHideTimer = 0;
  private suggestTimer = 0;
  private suggestToken = 0;
  private suggestions: MobileShellSuggestion[] = [];
  private activeSuggest = -1;

  constructor(host: HTMLElement, options: MobileShellOptions) {
    this.options = options;
    this.mediaQuery = window.matchMedia("(max-width: 767px)");
    this.forced = isAndroid();

    this.root = document.createElement("div");
    this.root.className = "mobile-shell" + (this.forced ? " is-forced" : "");
    this.root.dataset.omnibox = "idle";
    this.root.innerHTML = `
      <nav class="mobile-shell__bar" data-omnibox="idle" aria-label="Browser controls">
        <button class="mobile-shell__btn" type="button" data-role="back" aria-label="Back" title="Back">${ICONS.back}</button>
        <button class="mobile-shell__btn" type="button" data-role="reload" aria-label="Reload" title="Reload">${ICONS.reload}</button>
        <div class="mobile-shell__omnibox" data-role="omnibox">
          <span class="mobile-shell__shield" data-role="shield" aria-hidden="true">${ICONS.shield}</span>
          <input class="mobile-shell__address" data-role="address" type="text" inputmode="url"
            enterkeyhint="go" autocomplete="off" autocapitalize="off" spellcheck="false"
            aria-label="Address and search" placeholder="Search or enter address"
            aria-expanded="false" aria-controls="mobile-shell-suggest" aria-autocomplete="list" />
          <span class="mobile-shell__blocked" data-role="blocked" hidden></span>
          <button class="mobile-shell__icon mobile-shell__clear" type="button" data-role="clear"
            aria-label="Clear" title="Clear" hidden>${ICONS.close}</button>
        </div>
        <button class="mobile-shell__btn" type="button" data-role="tabs" aria-label="Tabs" title="Tabs"
          aria-haspopup="dialog" aria-expanded="false">${ICONS.tabs}<span class="mobile-shell__badge" data-role="tab-count" aria-hidden="true">0</span></button>
        <button class="mobile-shell__btn" type="button" data-role="menu" aria-label="Menu" title="Menu"
          aria-haspopup="dialog" aria-expanded="false">${ICONS.menu}</button>
      </nav>

      <div class="mobile-shell__omni-panel" data-role="omni-panel" hidden>
        <div class="mobile-shell__omni-row" data-role="omni-row"></div>
        <ul class="mobile-shell__suggest" data-role="suggest" id="mobile-shell-suggest"
          role="listbox" aria-label="Suggestions"></ul>
      </div>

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
            <button class="mobile-shell__menu-item" type="button" data-role="menu-forward">
              <span class="mobile-shell__menu-icon">${ICONS.forward}</span>
              <span class="mobile-shell__menu-label">Forward</span>
            </button>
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
            <button class="mobile-shell__menu-item" type="button" data-role="menu-desktop" role="switch" aria-checked="false">
              <span class="mobile-shell__menu-icon">${ICONS.desktop}</span>
              <span class="mobile-shell__menu-label">Desktop site</span>
              <span class="mobile-shell__switch" data-role="desktop-state" aria-hidden="true">Off</span>
            </button>
            <button class="mobile-shell__menu-item" type="button" data-role="menu-inspect">
              <span class="mobile-shell__menu-icon">${ICONS.inspect}</span>
              <span class="mobile-shell__menu-label">Inspect</span>
            </button>
            <button class="mobile-shell__menu-item" type="button" data-role="menu-about">
              <span class="mobile-shell__menu-icon">${ICONS.brandMark}</span>
              <span class="mobile-shell__menu-label">About Hebrow</span>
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
    this.omniboxEl = requireEl<HTMLElement>(this.root, '[data-role="omnibox"]');
    this.omniPanel = requireEl<HTMLElement>(this.root, '[data-role="omni-panel"]');
    this.omniRow = requireEl<HTMLElement>(this.root, '[data-role="omni-row"]');
    this.suggestList = requireEl<HTMLElement>(this.root, '[data-role="suggest"]');
    this.addressInput = requireEl<HTMLInputElement>(this.root, '[data-role="address"]');
    this.shieldEl = requireEl<HTMLElement>(this.root, '[data-role="shield"]');
    this.blockedEl = requireEl<HTMLElement>(this.root, '[data-role="blocked"]');
    this.clearBtn = requireEl<HTMLButtonElement>(this.root, '[data-role="clear"]');
    this.backBtn = requireEl<HTMLButtonElement>(this.root, '[data-role="back"]');
    this.reloadBtn = requireEl<HTMLButtonElement>(this.root, '[data-role="reload"]');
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
    this.syncKeyboardHeight();
    window.addEventListener("resize", this.syncKeyboardHeight);
    window.visualViewport?.addEventListener("resize", this.syncKeyboardHeight);
    window.visualViewport?.addEventListener("scroll", this.syncKeyboardHeight);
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
    window.clearTimeout(this.omniHideTimer);
    window.clearTimeout(this.suggestTimer);
    this.mediaQuery.removeEventListener("change", this.handleViewportChange);
    window.removeEventListener("resize", this.syncKeyboardHeight);
    window.visualViewport?.removeEventListener("resize", this.syncKeyboardHeight);
    window.visualViewport?.removeEventListener("scroll", this.syncKeyboardHeight);
    document.documentElement.style.removeProperty("--hebrow-keyboard-height");
    this.root.removeEventListener("keydown", this.handleRootKeydown);
    this.openSheetEl = null;
    this.previousFocus = null;
    this.root.remove();
  }

  private bindEvents(): void {
    this.addressInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        const index = this.activeSuggest;
        if (index >= 0 && index < this.suggestions.length) {
          this.activateSuggestion(index);
          return;
        }
        const value = this.addressInput.value.trim();
        this.collapseOmnibox();
        this.options.onNavigate(value);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        this.collapseOmnibox();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        this.moveSuggestion(event.key === "ArrowDown" ? 1 : -1);
      }
    });

    this.addressInput.addEventListener("input", () => this.queueSuggestions());

    // The whole omnibox is tappable: pointerdown or focus expands it.
    this.omniboxEl.addEventListener("pointerdown", (event) => {
      if (this.clearBtn.contains(event.target as Node)) return;
      this.expandOmnibox();
    });
    this.addressInput.addEventListener("focus", () => this.expandOmnibox());

    this.clearBtn.addEventListener("pointerdown", (event) => {
      // Keep focus on the input so the blur guard never collapses first.
      event.preventDefault();
    });
    this.clearBtn.addEventListener("click", () => {
      this.addressInput.value = "";
      this.collapseOmnibox();
    });

    // Blur guard: collapse only when focus leaves both the panel and the bar.
    this.omniPanel.addEventListener("focusout", (event) => {
      if (!this.omniExpanded) return;
      const related = event.relatedTarget;
      if (related instanceof Node && (this.omniPanel.contains(related) || this.bar.contains(related))) {
        return;
      }
      this.collapseOmnibox();
    });

    // Suggestion rows: preventDefault on pointerdown keeps the input focused
    // so blur never fires before the click.
    this.suggestList.addEventListener("pointerdown", (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-suggest-index]")) {
        event.preventDefault();
      }
    });
    this.suggestList.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const row = target.closest<HTMLElement>("[data-suggest-index]");
      if (!row) return;
      const index = Number(row.dataset.suggestIndex);
      if (Number.isInteger(index)) this.activateSuggestion(index);
    });

    this.backBtn.addEventListener("click", () => this.options.onBack());
    this.reloadBtn.addEventListener("click", () => this.options.onReload());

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

    this.bindMenuAction("menu-forward", () => this.options.onForward());
    this.bindMenuAction("menu-new-tab", () => this.options.onNewTab());
    this.bindMenuAction("menu-bookmarks", () => this.options.onOpenBookmarks());
    this.bindMenuAction("menu-history", () => this.options.onOpenHistory());
    this.bindMenuAction("menu-downloads", () => this.options.onOpenDownloads());
    this.bindMenuAction("menu-inspect", () => this.options.onInspect());
    this.bindMenuAction("menu-about", () => this.options.onAbout());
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

  // ------------------------------------------------------------------
  // Expanded omnibox state machine
  // ------------------------------------------------------------------

  private setOmniboxState(state: "idle" | "expanded"): void {
    this.root.dataset.omnibox = state;
    this.bar.dataset.omnibox = state;
  }

  private expandOmnibox(): void {
    if (this.destroyed || !this.isMobile || this.omniExpanded) return;
    window.clearTimeout(this.omniHideTimer);
    this.closeSheets(); // single-overlay invariant
    this.omniExpanded = true;
    this.omniRow.appendChild(this.omniboxEl);
    this.omniPanel.hidden = false;
    this.clearBtn.hidden = false;
    this.addressInput.setAttribute("aria-expanded", "true");
    // Second frame: flip the state so the open transition runs.
    requestAnimationFrame(() => {
      if (!this.destroyed && this.omniExpanded) this.setOmniboxState("expanded");
    });
    this.addressInput.focus();
    this.addressInput.select();
    this.queueSuggestions();
  }

  private collapseOmnibox(): void {
    if (!this.omniExpanded) return;
    this.omniExpanded = false;
    this.setOmniboxState("idle");
    this.clearBtn.hidden = true;
    this.addressInput.setAttribute("aria-expanded", "false");
    this.suggestToken++;
    window.clearTimeout(this.suggestTimer);
    this.suggestions = [];
    this.activeSuggest = -1;
    this.renderSuggestList();
    // The omnibox returns to the bar between Reload and Tabs. This is a plain
    // DOM move: the bar keeps its 56px height, so no bounds IPC is emitted.
    this.bar.insertBefore(this.omniboxEl, this.tabsBtn);
    window.clearTimeout(this.omniHideTimer);
    this.omniHideTimer = window.setTimeout(
      () => {
        if (!this.omniExpanded) this.omniPanel.hidden = true;
      },
      prefersReducedMotion() ? 0 : SHEET_CLOSE_MS
    );
    if (document.activeElement === this.addressInput) this.addressInput.blur();
    this.renderOmnibox(); // restores the current URL text
  }

  private queueSuggestions(): void {
    const raw = this.addressInput.value;
    const token = ++this.suggestToken;
    window.clearTimeout(this.suggestTimer);
    this.suggestTimer = window.setTimeout(() => {
      void this.loadSuggestions(raw, token);
    }, SUGGEST_DEBOUNCE_MS);
  }

  private async loadSuggestions(raw: string, token: number): Promise<void> {
    try {
      const rows = await this.options.onSuggestions(raw);
      if (this.destroyed || token !== this.suggestToken) return; // drop stale
      this.suggestions = rows;
      this.activeSuggest = -1;
      this.renderSuggestList();
    } catch {
      /* suggestion failures are non-fatal */
    }
  }

  private renderSuggestList(): void {
    const list = this.suggestList;
    list.innerHTML = "";
    this.suggestions.forEach((row, index) => {
      const li = document.createElement("li");
      li.setAttribute("role", "option");
      li.id = `mobile-shell-suggest-${index}`;
      li.setAttribute("aria-selected", String(index === this.activeSuggest));

      const btn = document.createElement("button");
      btn.type = "button";
      btn.tabIndex = -1;
      btn.className =
        "mobile-shell__suggest-row" + (index === this.activeSuggest ? " is-active" : "");
      btn.dataset.suggestIndex = String(index);

      const title = document.createElement("span");
      title.className = "mobile-shell__suggest-title";
      title.textContent = row.title;
      btn.appendChild(title);
      if (row.subtitle) {
        const sub = document.createElement("span");
        sub.className = "mobile-shell__suggest-sub";
        sub.textContent = row.subtitle;
        btn.appendChild(sub);
      }

      li.appendChild(btn);
      list.appendChild(li);
    });
    this.updateActiveDescendant();
  }

  private moveSuggestion(delta: number): void {
    if (this.suggestions.length === 0) return;
    const next = this.activeSuggest + delta;
    this.activeSuggest = Math.max(-1, Math.min(this.suggestions.length - 1, next));
    const rows = this.suggestList.querySelectorAll<HTMLElement>("[data-suggest-index]");
    rows.forEach((row, index) => {
      const active = index === this.activeSuggest;
      row.classList.toggle("is-active", active);
      row.parentElement?.setAttribute("aria-selected", String(active));
    });
    const active = this.suggestList.querySelector<HTMLElement>(".mobile-shell__suggest-row.is-active");
    active?.scrollIntoView({ block: "nearest" });
    this.updateActiveDescendant();
  }

  private updateActiveDescendant(): void {
    if (this.activeSuggest >= 0) {
      this.addressInput.setAttribute("aria-activedescendant", `mobile-shell-suggest-${this.activeSuggest}`);
    } else {
      this.addressInput.removeAttribute("aria-activedescendant");
    }
  }

  private activateSuggestion(index: number): void {
    const row = this.suggestions[index];
    if (!row) return;
    // Collapse first: navigation must not wait for the IPC to resolve.
    this.collapseOmnibox();
    this.options.onNavigate(row.url);
  }

  // ------------------------------------------------------------------
  // Sheets (tabs + overflow menu)
  // ------------------------------------------------------------------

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

    this.collapseOmnibox(); // single-overlay invariant

    if (this.openSheetEl) {
      this.openSheetEl.classList.remove("is-open");
      this.openSheetEl.hidden = true;
    } else {
      const active = document.activeElement;
      this.previousFocus = active instanceof HTMLElement ? active : null;
    }

    this.openSheetEl = sheet;
    sheet.hidden = false;
    requestAnimationFrame(() => sheet.classList.add("is-open"));
    this.syncSheetAria();
    this.setOverlay(true);
    this.focusSheet(sheet);
  }

  private closeSheets(): void {
    const sheet = this.openSheetEl;
    if (!sheet) return;

    this.openSheetEl = null;
    this.syncSheetAria();
    this.setOverlay(false);

    sheet.classList.remove("is-open");
    const hide = (): void => {
      if (this.openSheetEl !== sheet) sheet.hidden = true;
    };
    if (prefersReducedMotion()) hide();
    else window.setTimeout(hide, SHEET_CLOSE_MS);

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

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------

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

  // ------------------------------------------------------------------
  // Global handlers
  // ------------------------------------------------------------------

  private readonly syncKeyboardHeight = (): void => {
    const vv = window.visualViewport;
    const kb = vv ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0;
    document.documentElement.style.setProperty("--hebrow-keyboard-height", `${kb}px`);
  };

  private readonly handleRootKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && this.omniExpanded && !this.openSheetEl) {
      event.preventDefault();
      this.collapseOmnibox();
      return;
    }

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
    if (!mobile) {
      this.closeSheets();
      this.collapseOmnibox();
    }
    this.root.hidden = !mobile;
  };
}
