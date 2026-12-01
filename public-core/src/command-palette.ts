// Hebrow — Command Palette (Ctrl+K), Arc/VS Code-style quick action launcher.
//
// A searchable overlay over a registry of commands. Command providers supply
// entries dynamically (tabs, history, bookmarks, settings toggles, actions).

import { t } from "./i18n";
import { icon } from "./icon-set";

export interface Command {
  id: string;
  title: string;
  subtitle?: string;
  /** i18n key of the group heading. */
  group: string;
  /** Optional leading icon markup (inline SVG from icon-set.ts). */
  icon?: string;
  run: () => void;
  keywords?: string;
}

export type CommandProvider = () => Command[];

export class CommandPalette {
  private root: HTMLElement;
  private input: HTMLInputElement;
  private list: HTMLElement;
  private providers: CommandProvider[] = [];
  private results: Command[] = [];
  private selected = 0;
  private openFlag = false;

  constructor(host: HTMLElement, private onVisibilityChange?: (open: boolean) => void) {
    this.root = document.createElement("div");
    this.root.className = "cmdp";
    this.root.hidden = true;

    this.root.innerHTML = `
      <div class="cmdp__overlay"></div>
      <div class="cmdp__panel">
        <div class="cmdp__search">
          <span class="cmdp__search-icon">${icon("search")}</span>
          <input class="cmdp__input" type="text" placeholder="${t("cmd.placeholder")}" autocomplete="off" spellcheck="false" />
          <kbd class="cmdp__esc">ESC</kbd>
        </div>
        <div class="cmdp__list"></div>
      </div>
    `;

    this.input = this.root.querySelector(".cmdp__input") as HTMLInputElement;
    this.list = this.root.querySelector(".cmdp__list") as HTMLElement;

    this.input.addEventListener("input", () => {
      this.selected = 0;
      this.filter(this.input.value);
    });
    this.input.addEventListener("keydown", (e) => this.onKeydown(e));

    this.root.querySelector(".cmdp__overlay")?.addEventListener("click", () => this.close());
    this.root.querySelector(".cmdp__esc")?.addEventListener("click", () => this.close());

    host.appendChild(this.root);
  }

  register(provider: CommandProvider): void {
    this.providers.push(provider);
  }

  open(): void {
    if (!this.openFlag) this.onVisibilityChange?.(true);
    this.openFlag = true;
    this.root.hidden = false;
    this.input.value = "";
    this.selected = 0;
    this.filter("");
    this.input.focus();
  }

  close(): void {
    if (this.openFlag) this.onVisibilityChange?.(false);
    this.openFlag = false;
    this.root.hidden = true;
    this.input.blur();
  }

  toggle(): void {
    if (this.openFlag) this.close();
    else this.open();
  }

  get isOpen(): boolean {
    return this.openFlag;
  }

  private collect(): Command[] {
    const all: Command[] = [];
    for (const p of this.providers) {
      try {
        all.push(...p());
      } catch {
        /* ignore provider errors */
      }
    }
    return all;
  }

  private filter(query: string): void {
    const q = query.trim().toLowerCase();
    const all = this.collect();
    if (!q) {
      this.results = all;
    } else {
      const tokens = q.split(/\s+/);
      this.results = all.filter((c) => {
        const hay = `${c.title} ${c.subtitle ?? ""} ${c.keywords ?? ""}`.toLowerCase();
        return tokens.every((tok) => hay.includes(tok));
      });
    }
    this.render();
  }

  private render(): void {
    this.list.innerHTML = "";
    if (this.results.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cmdp__empty";
      empty.textContent = t("cmd.empty");
      this.list.appendChild(empty);
      return;
    }

    // Group by group key, preserving provider order.
    const order: string[] = [];
    const groups = new Map<string, Command[]>();
    for (const c of this.results) {
      if (!groups.has(c.group)) {
        groups.set(c.group, []);
        order.push(c.group);
      }
      groups.get(c.group)!.push(c);
    }

    let index = 0;
    for (const group of order) {
      const heading = document.createElement("div");
      heading.className = "cmdp__group";
      heading.textContent = t(group);
      this.list.appendChild(heading);

      for (const c of groups.get(group)!) {
        const item = document.createElement("div");
        item.className = "cmdp__item" + (index === this.selected ? " is-active" : "");
        item.dataset.index = String(index);
        item.innerHTML = `
          <span class="cmdp__icon">${c.icon ?? ""}</span>
          <span class="cmdp__body">
            <span class="cmdp__title">${escapeHtml(c.title)}</span>
            ${c.subtitle ? `<span class="cmdp__subtitle">${escapeHtml(c.subtitle)}</span>` : ""}
          </span>
        `;
        item.addEventListener("click", () => {
          this.selected = index;
          this.execute();
        });
        item.addEventListener("mousemove", () => {
          if (this.selected !== index) {
            this.selected = index;
            this.paintActive();
          }
        });
        this.list.appendChild(item);
        index++;
      }
    }
  }

  private paintActive(): void {
    const items = this.list.querySelectorAll<HTMLElement>(".cmdp__item");
    items.forEach((el, i) => el.classList.toggle("is-active", i === this.selected));
    const active = this.list.querySelector(".cmdp__item.is-active");
    active?.scrollIntoView({ block: "nearest" });
  }

  private onKeydown(e: KeyboardEvent): void {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      this.selected = Math.min(this.selected + 1, this.results.length - 1);
      this.paintActive();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      this.selected = Math.max(this.selected - 1, 0);
      this.paintActive();
    } else if (e.key === "Enter") {
      e.preventDefault();
      this.execute();
    } else if (e.key === "Escape") {
      e.preventDefault();
      this.close();
    }
  }

  private execute(): void {
    const cmd = this.results[this.selected];
    if (!cmd) return;
    this.close();
    try {
      cmd.run();
    } catch (err) {
      console.error("[cmd] command failed:", err);
    }
  }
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
