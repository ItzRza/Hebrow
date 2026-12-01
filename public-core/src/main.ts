import "./design-tokens.css";
import "./styles.css";
import "./mobile-shell.css";
import { icon } from "./icon-set";
import { startApp } from "./app";

// Boot the browser shell. The Rust backend restores the session and drives the
// native webviews; this UI just renders the chrome and reports its bounds.
startApp().catch((e) => {
  console.error("[hebrow] failed to start:", e);
  document.getElementById("app")!.innerHTML = `
    <div class="boot">
      <div class="boot__mark">${icon("brandMark")}</div>
      <h1 class="boot__title">Hebrow</h1>
      <p class="boot__sub">failed to start</p>
      <pre class="boot__error">${String(e)}</pre>
    </div>
  `;
});
