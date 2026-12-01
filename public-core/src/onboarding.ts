// Hebrow — first-run onboarding wizard.
//
// Three steps: theme (live preview), privacy/search defaults, and an optional
// cloud-sync account. The overlay is a sibling of .hebrow inside #app with
// z-index 100 (above settings/modal/palette, below the toast). The host owns
// the overlay refcount and all setting persistence through OnboardingDeps.

import { t } from "./i18n";
import { icon } from "./icon-set";
import { getSyncSession, signIn, signUp } from "./sync";

export interface OnboardingDeps {
  getInitialTheme(): string;
  getInitialEngine(): string;
  getInitialBlocker(): boolean;
  setTheme(theme: "light" | "dark" | "system"): void;
  setEngine(engine: string): void;
  setBlocker(enabled: boolean): void;
  applyTheme(): void;
  setMasterPassword(password: string): void;
  onOverlayChange(open: boolean): void;
  onDone(): void;
}

type Step = 1 | 2 | 3;
type ThemeChoice = "light" | "dark" | "system";
type EngineChoice = "duckduckgo" | "google" | "brave";

interface OnboardingState {
  step: Step;
  theme: ThemeChoice;
  engine: EngineChoice;
  blocker: boolean;
  sync: "idle" | "busy" | "connected" | "error";
  email: string;
  password: string;
  passphrase: string;
  connectedEmail: string | null;
  error: string | null;
}

const STORAGE_KEY = "hebrow_onboarding_done";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

let active = false;

export function needsOnboarding(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== "1";
  } catch {
    return true;
  }
}

/** True while the wizard is mounted (used to defer shell rebuilds). */
export function isOnboardingActive(): boolean {
  return active;
}

function normalizeTheme(value: string): ThemeChoice {
  return value === "light" || value === "system" ? value : "dark";
}

function normalizeEngine(value: string): EngineChoice {
  return value === "google" || value === "brave" ? value : "duckduckgo";
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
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

function themeCard(theme: ThemeChoice, label: string, selected: boolean): string {
  return `
    <label class="onb-card onb-theme${selected ? " is-selected" : ""}">
      <input type="radio" name="onb-theme" value="${theme}"${selected ? " checked" : ""} />
      <span class="onb-preview onb-preview--${theme}" aria-hidden="true">
        <span class="onb-preview__tabs"></span>
        <span class="onb-preview__bar"><span class="onb-preview__pill"></span></span>
        <span class="onb-preview__page">
          <span class="onb-preview__line onb-preview__line--title"></span>
          <span class="onb-preview__line"></span>
          <span class="onb-preview__line onb-preview__line--short"></span>
        </span>
      </span>
      <span class="onb-card__foot">
        <span class="onb-card__label">${label}</span>
        <span class="onb-card__check" aria-hidden="true">${icon("check")}</span>
      </span>
    </label>
  `;
}

function engineCard(engine: EngineChoice, label: string, selected: boolean): string {
  return `
    <label class="onb-engine${selected ? " is-selected" : ""}">
      <input type="radio" name="onb-engine" value="${engine}"${selected ? " checked" : ""} />
      <span class="onb-engine__check" aria-hidden="true">${icon("check")}</span>
      <span class="onb-engine__label">${label}</span>
    </label>
  `;
}

export function startOnboarding(deps: OnboardingDeps): void {
  if (active || !needsOnboarding()) return;
  active = true;

  const session = getSyncSession();
  const state: OnboardingState = {
    step: 1,
    theme: normalizeTheme(deps.getInitialTheme()),
    engine: normalizeEngine(deps.getInitialEngine()),
    blocker: deps.getInitialBlocker(),
    sync: session ? "connected" : "idle",
    email: session?.email ?? "",
    password: "",
    passphrase: "",
    connectedEmail: session?.email ?? null,
    error: null,
  };

  const overlay = document.createElement("div");
  overlay.className = "onb";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-labelledby", "onb-title");
  overlay.setAttribute("aria-describedby", "onb-sub");
  overlay.innerHTML = `
    <div class="onb__card">
      <div class="onb__head">
        <span class="onb__mark" aria-hidden="true">${icon("brandMark")}</span>
        <p class="onb__status" id="onb-step-status" aria-live="polite"></p>
        <h2 class="onb__title" id="onb-title" tabindex="-1">Set up Hebrow</h2>
        <p class="onb__sub" id="onb-sub">Three quick choices. You can change everything later in Settings.</p>
      </div>
      <div class="onb__body" data-role="body"></div>
      <div class="onb__foot">
        <button class="btn onb__back" type="button" data-role="back">Back</button>
        <div class="onb__foot-end">
          <button class="onb__skip" type="button" data-role="skip">Skip setup</button>
          <button class="btn btn--primary" type="button" data-role="next">Continue</button>
        </div>
      </div>
    </div>
  `;

  const app = document.getElementById("app");
  (app ?? document.body).appendChild(overlay);

  const chrome = document.querySelector<HTMLElement>(".hebrow");
  chrome?.setAttribute("inert", "");

  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const body = overlay.querySelector<HTMLElement>('[data-role="body"]') as HTMLElement;
  const title = overlay.querySelector<HTMLElement>("#onb-title") as HTMLElement;
  const status = overlay.querySelector<HTMLElement>("#onb-step-status") as HTMLElement;
  const backBtn = overlay.querySelector<HTMLButtonElement>('[data-role="back"]') as HTMLButtonElement;
  const skipBtn = overlay.querySelector<HTMLButtonElement>('[data-role="skip"]') as HTMLButtonElement;
  const nextBtn = overlay.querySelector<HTMLButtonElement>('[data-role="next"]') as HTMLButtonElement;

  const scheme = window.matchMedia("(prefers-color-scheme: light)");
  const onSchemeChange = (): void => {
    if (state.theme === "system") deps.applyTheme();
  };
  scheme.addEventListener("change", onSchemeChange);

  let done = false;

  deps.onOverlayChange(true);

  function stepMarkup(): string {
    if (state.step === 1) {
      return `
        <fieldset class="onb__fieldset">
          <legend class="onb__legend" tabindex="-1" data-onb-focus>Choose a theme</legend>
          <div class="onb__theme-grid">
            ${themeCard("light", t("settings.theme.light"), state.theme === "light")}
            ${themeCard("dark", t("settings.theme.dark"), state.theme === "dark")}
            ${themeCard("system", t("settings.theme.system"), state.theme === "system")}
          </div>
        </fieldset>
        <p class="onb__hint">Switch any time. System follows your device.</p>
      `;
    }

    if (state.step === 2) {
      return `
        <fieldset class="onb__fieldset">
          <legend class="onb__legend" tabindex="-1" data-onb-focus>Privacy defaults</legend>
          <label class="onb-toggle-row">
            <span class="onb-toggle-copy">
              <span class="onb-toggle-title">Ad &amp; Tracker Blocker</span>
              <span class="onb-toggle-desc">EasyList, tracker shield, and cosmetic filtering. On by default.</span>
            </span>
            <span class="toggle">
              <input type="checkbox" data-role="blocker" aria-label="Ad &amp; Tracker Blocker"${state.blocker ? " checked" : ""} />
              <span class="toggle__slider" aria-hidden="true"></span>
            </span>
          </label>
        </fieldset>
        <fieldset class="onb__fieldset">
          <legend class="onb__legend">Search engine</legend>
          <div class="onb__engine-grid">
            ${engineCard("duckduckgo", t("search.ddg"), state.engine === "duckduckgo")}
            ${engineCard("google", t("search.google"), state.engine === "google")}
            ${engineCard("brave", t("search.brave"), state.engine === "brave")}
          </div>
        </fieldset>
        <p class="onb__hint">Both choices can be changed later in Settings.</p>
      `;
    }

    const busy = state.sync === "busy";
    const connected = state.sync === "connected" && state.connectedEmail;

    return `
      <fieldset class="onb__fieldset">
        <legend class="onb__legend" tabindex="-1" data-onb-focus>Cloud Sync (optional)</legend>
        <p class="onb__hint">Settings and bookmarks are encrypted on this device before upload. An account is not required to use Hebrow.</p>
      </fieldset>
      ${
        connected
          ? `<div class="onb__connected">
              <span class="onb__connected-badge">Connected</span>
              <span>Connected as <strong>${escapeHtml(state.connectedEmail ?? "")}</strong></span>
            </div>`
          : `<div class="onb__fields">
              <label class="onb__label">Email
                <input class="onb__input" type="email" data-field="email" autocomplete="username"
                  value="${escapeHtml(state.email)}"${busy ? " disabled" : ""} />
              </label>
              <label class="onb__label">Password
                <input class="onb__input" type="password" data-field="password" autocomplete="current-password"
                  value="${escapeHtml(state.password)}"${busy ? " disabled" : ""} />
              </label>
              <label class="onb__label">Encryption passphrase (optional)
                <input class="onb__input" type="password" data-field="passphrase" autocomplete="new-password"
                  value="${escapeHtml(state.passphrase)}"${busy ? " disabled" : ""} />
              </label>
            </div>
            <div class="onb__actions">
              <button class="btn btn--primary" type="button" data-role="signup"${busy ? " disabled" : ""}>Create account</button>
              <button class="btn" type="button" data-role="signin"${busy ? " disabled" : ""}>Sign in</button>
            </div>
            <p class="onb__error" role="alert">${escapeHtml(state.error ?? "")}</p>`
      }
    `;
  }

  function renderStep(focusStep: boolean): void {
    status.textContent = `Step ${state.step} of 3`;
    body.innerHTML = stepMarkup();

    backBtn.classList.toggle("is-hidden", state.step === 1);
    backBtn.disabled = state.step === 1;
    skipBtn.textContent = state.step === 3 ? "Skip for now" : "Skip setup";
    nextBtn.textContent = state.step === 3 ? "Finish" : "Continue";

    if (focusStep) {
      const target =
        body.querySelector<HTMLElement>("[data-onb-focus]") ??
        body.querySelector<HTMLElement>("input, button") ??
        title;
      target.focus({ preventScroll: true });
    } else {
      title.focus({ preventScroll: true });
    }
  }

  function updateThemeSelection(): void {
    body.querySelectorAll<HTMLElement>(".onb-theme").forEach((card) => {
      const input = card.querySelector<HTMLInputElement>("input");
      card.classList.toggle("is-selected", input?.checked === true);
    });
  }

  function updateEngineSelection(): void {
    body.querySelectorAll<HTMLElement>(".onb-engine").forEach((card) => {
      const input = card.querySelector<HTMLInputElement>("input");
      card.classList.toggle("is-selected", input?.checked === true);
    });
  }

  async function authenticate(mode: "signin" | "signup"): Promise<void> {
    if (state.sync === "busy" || done) return;

    if (!state.email.trim() || !state.password) {
      state.sync = "error";
      state.error = "Enter your email and password.";
      renderStep(false);
      return;
    }

    state.sync = "busy";
    state.error = null;
    deps.setMasterPassword(state.passphrase || state.password);
    renderStep(false);

    try {
      const next =
        mode === "signup"
          ? await signUp(state.email.trim(), state.password)
          : await signIn(state.email.trim(), state.password);
      state.sync = "connected";
      state.connectedEmail = next.email;
      state.error = null;
    } catch (error) {
      state.sync = "error";
      state.error = error instanceof Error ? error.message : String(error);
    }

    if (!done) renderStep(false);
  }

  function finish(): void {
    if (done) return;
    done = true;
    active = false;

    try {
      localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      /* storage may be unavailable; the wizard stays dismissed this session */
    }

    scheme.removeEventListener("change", onSchemeChange);
    document.removeEventListener("keydown", onKeydown, true);
    deps.onOverlayChange(false);
    chrome?.removeAttribute("inert");
    overlay.remove();

    const target =
      previousFocus && previousFocus.isConnected && previousFocus !== document.body
        ? previousFocus
        : document.querySelector<HTMLElement>(".mobile-shell__address, #address-input");
    target?.focus({ preventScroll: true });
    deps.onDone();
  }

  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== "Tab" || !overlay.isConnected) return;

    const focusables = Array.from(
      overlay.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
    ).filter((el) => el.getClientRects().length > 0);
    if (focusables.length === 0) return;

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const current = document.activeElement;

    if (!overlay.contains(current)) {
      event.preventDefault();
      first.focus({ preventScroll: true });
      return;
    }
    if (event.shiftKey && current === first) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!event.shiftKey && current === last) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  };

  body.addEventListener("change", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;

    if (target.name === "onb-theme") {
      state.theme = normalizeTheme(target.value);
      deps.setTheme(state.theme);
      deps.applyTheme();
      updateThemeSelection();
    } else if (target.name === "onb-engine") {
      state.engine = normalizeEngine(target.value);
      updateEngineSelection();
    } else if (target.dataset.role === "blocker") {
      state.blocker = target.checked;
    }
  });

  body.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    switch (target.dataset.field) {
      case "email":
        state.email = target.value;
        break;
      case "password":
        state.password = target.value;
        break;
      case "passphrase":
        state.passphrase = target.value;
        break;
      default:
        break;
    }
  });

  body.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const trigger = target.closest<HTMLElement>("[data-role]");
    if (trigger?.dataset.role === "signup") void authenticate("signup");
    else if (trigger?.dataset.role === "signin") void authenticate("signin");
  });

  backBtn.addEventListener("click", () => {
    if (state.step === 1) return;
    state.step = (state.step - 1) as Step;
    renderStep(true);
  });

  skipBtn.addEventListener("click", finish);

  nextBtn.addEventListener("click", () => {
    if (state.step === 1) {
      state.step = 2;
      renderStep(true);
      return;
    }
    if (state.step === 2) {
      deps.setBlocker(state.blocker);
      deps.setEngine(state.engine);
      state.step = 3;
      renderStep(true);
      return;
    }
    finish();
  });

  document.addEventListener("keydown", onKeydown, true);
  renderStep(false);
}
