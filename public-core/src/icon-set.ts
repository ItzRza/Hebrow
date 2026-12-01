// Hebrow v1.0.2 - dependency-free inline SVG icon registry.
//
// Contract:
//   - Every icon is a complete "<svg ...>...</svg>" string, ready to inline
//     into HTML templates. Use icon(name, className) to attach a CSS class.
//   - Every icon is a 24x24 viewBox with fill="none", stroke="currentColor",
//     stroke-width="1.5", stroke-linecap="round", stroke-linejoin="round",
//     aria-hidden="true", focusable="false". Lucide-style stroke geometry.
//   - brandMark is the only exception: the colored Hebrow mark (royal blue
//     rounded square + white H) with its own 512 viewBox and literal colors.
//   - ZERO Unicode emoji anywhere in this file or in the SVG assets. All
//     glyphs are path geometry only. No CSS colors except brandMark.

export type IconName =
  | "brandMark"
  | "shield"
  | "lock"
  | "globe"
  | "alertTriangle"
  | "incognito"
  | "settings"
  | "sliders"
  | "trash"
  | "moon"
  | "plus"
  | "close"
  | "back"
  | "forward"
  | "reload"
  | "tabs"
  | "menu"
  | "bookmark"
  | "history"
  | "download"
  | "desktop"
  | "inspect"
  | "chevronDown"
  | "chevronRight"
  | "check"
  | "circle"
  | "dot"
  | "search"
  | "home"
  | "qr"
  | "camera"
  | "star"
  | "sun"
  | "moonStar"
  | "refreshSmall"
  | "external";

const STROKE_ATTRS =
  'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.5" stroke-linecap="round" ' +
  'stroke-linejoin="round" aria-hidden="true" focusable="false"';

/** Wrap 24x24 stroke geometry in the standard icon svg tag. */
function glyph(body: string): string {
  return `<svg ${STROKE_ATTRS}>${body}</svg>`;
}

export const ICONS: Record<IconName, string> = {
  // Canonical Hebrow mark: 512 grid, rounded square rx=112 (#2563EB),
  // white H stems at x=144/x=368 (y 128-384), crossbar y=256, stroke 48.
  brandMark:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" ' +
    'aria-hidden="true" focusable="false">' +
    '<rect width="512" height="512" rx="112" fill="#2563EB"/>' +
    '<path d="M144 128V384M368 128V384M144 256H368" fill="none" ' +
    'stroke="#FFFFFF" stroke-width="48" stroke-linecap="round"/></svg>',

  shield: glyph(
    '<path d="M12 3l8 3v5.5c0 4.4-3.1 8.3-8 9.5-4.9-1.2-8-5.1-8-9.5V6l8-3z"/>'
  ),

  lock: glyph(
    '<rect x="4.5" y="10.5" width="15" height="10" rx="2"/>' +
      '<path d="M8 10.5V7a4 4 0 0 1 8 0v3.5"/>' +
      '<path d="M12 14.5v2"/>'
  ),

  globe: glyph(
    '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/>' +
      '<path d="M12 3a13 13 0 0 0 0 18 13 13 0 0 0 0-18"/>'
  ),

  alertTriangle: glyph(
    '<path d="M10.3 4.6 2.6 18.7A1.9 1.9 0 0 0 4.3 21.5h15.4a1.9 1.9 0 0 0 1.7-2.8L13.7 4.6a1.9 1.9 0 0 0-3.4 0z"/>' +
      '<path d="M12 9.5v4.5"/><path d="M12 17.2h.01"/>'
  ),

  incognito: glyph(
    '<path d="M7 14.5l1.2-4.7a1.6 1.6 0 0 1 1.6-1.1h4.4a1.6 1.6 0 0 1 1.6 1.1l1.2 4.7"/>' +
      '<path d="M3.5 14.5h17"/>' +
      '<circle cx="7.6" cy="17" r="2.6"/><circle cx="16.4" cy="17" r="2.6"/>' +
      '<path d="M10.2 17h3.6"/>'
  ),

  settings: glyph(
    '<circle cx="12" cy="12" r="3"/>' +
      '<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'
  ),

  sliders: glyph(
    '<path d="M4 6h8"/><path d="M16 6h4"/><circle cx="14" cy="6" r="2"/>' +
      '<path d="M4 12h3"/><path d="M11 12h9"/><circle cx="9" cy="12" r="2"/>' +
      '<path d="M4 18h8"/><path d="M16 18h4"/><circle cx="14" cy="18" r="2"/>'
  ),

  trash: glyph(
    '<path d="M4 7h16"/>' +
      '<path d="M9.5 7V5.5A1.5 1.5 0 0 1 11 4h2a1.5 1.5 0 0 1 1.5 1.5V7"/>' +
      '<path d="M6.5 7l.8 12a2 2 0 0 0 2 1.9h5.4a2 2 0 0 0 2-1.9L17.5 7"/>' +
      '<path d="M10 11v6"/><path d="M14 11v6"/>'
  ),

  moon: glyph('<path d="M20.5 14.3A8.5 8.5 0 0 1 9.7 3.5 8.5 8.5 0 1 0 20.5 14.3z"/>'),

  plus: glyph('<path d="M12 5v14"/><path d="M5 12h14"/>'),

  close: glyph('<path d="M6 6l12 12"/><path d="M18 6 6 18"/>'),

  back: glyph('<path d="M19 12H5"/><path d="M11 18l-6-6 6-6"/>'),

  forward: glyph('<path d="M5 12h14"/><path d="M13 6l6 6-6 6"/>'),

  reload: glyph('<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/>'),

  tabs: glyph(
    '<rect x="8" y="8" width="13" height="13" rx="2"/>' +
      '<path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>'
  ),

  menu: glyph('<path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h16"/>'),

  bookmark: glyph('<path d="M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1z"/>'),

  history: glyph(
    '<path d="M4 12a8 8 0 1 0 2.3-5.7"/><path d="M4 4v5h5"/>' +
      '<path d="M12 8v4l3 2"/>'
  ),

  download: glyph('<path d="M12 4v10"/><path d="M8 10l4 4 4-4"/><path d="M5 19h14"/>'),

  desktop: glyph(
    '<rect x="3" y="4" width="18" height="12" rx="2"/>' +
      '<path d="M8 20h8"/><path d="M12 16v4"/>'
  ),

  inspect: glyph(
    '<path d="M14 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5"/>' +
      '<path d="M14 4l5 5"/><path d="M14 4v3.5A1.5 1.5 0 0 0 15.5 9H19"/>' +
      '<circle cx="16.5" cy="15.5" r="3"/><path d="M18.7 17.7 21 20"/>'
  ),

  chevronDown: glyph('<path d="m6 9 6 6 6-6"/>'),

  chevronRight: glyph('<path d="m9 6 6 6-6 6"/>'),

  check: glyph('<path d="M20 6 9 17l-5-5"/>'),

  circle: glyph('<circle cx="12" cy="12" r="6"/>'),

  // Status dot: intentional filled primitive (see file header exception).
  dot: glyph('<circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/>'),

  search: glyph('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.8-3.8"/>'),

  home: glyph(
    '<path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.5V20h13V9.5"/>' +
      '<path d="M9.5 20v-6h5v6"/>'
  ),

  qr: glyph(
    '<rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1"/>' +
      '<rect x="14" y="3.5" width="6.5" height="6.5" rx="1"/>' +
      '<rect x="3.5" y="14" width="6.5" height="6.5" rx="1"/>' +
      '<path d="M14 14h3v3h-3z"/><path d="M20.5 14v3"/>' +
      '<path d="M14 20.5h3"/><path d="M20.5 20.5h.01"/>'
  ),

  camera: glyph(
    '<rect x="3" y="7" width="18" height="13" rx="2"/>' +
      '<path d="M8.2 7 9.4 4.8a1.2 1.2 0 0 1 1.1-.8h3a1.2 1.2 0 0 1 1.1.8L15.8 7"/>' +
      '<circle cx="12" cy="13.5" r="3.5"/>'
  ),

  star: glyph(
    '<path d="M12 2.5l2.9 5.9 6.5 1-4.7 4.6 1.1 6.5L12 17.4l-5.8 3.1 1.1-6.5L2.6 9.4l6.5-1z"/>'
  ),

  sun: glyph(
    '<circle cx="12" cy="12" r="4"/>' +
      '<path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4"/>'
  ),

  moonStar: glyph(
    '<path d="M19.5 14.2A8.2 8.2 0 0 1 8.8 3.6a8.2 8.2 0 1 0 10.7 10.6z"/>' +
      '<path d="M18.6 2.2l.7 1.9 1.9.7-1.9.7-.7 1.9-.7-1.9-1.9-.7 1.9-.7z"/>'
  ),

  refreshSmall: glyph(
    '<path d="M17 12a5 5 0 1 1-1.44-3.06"/><path d="M17 7v3.1h-3.1"/>'
  ),

  external: glyph(
    '<path d="M14 4h6v6"/><path d="M20 4l-8.5 8.5"/>' +
      '<path d="M18 13.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4.5"/>'
  ),
};

/**
 * Return the inline SVG string for `name`, optionally attaching `className`
 * to the svg element. Class names are sanitized to attribute-safe tokens.
 */
export function icon(name: IconName, className = ""): string {
  const markup = ICONS[name];
  if (!className) return markup;
  const safe = className.replace(/[^A-Za-z0-9_\-\s]/g, "");
  return markup.replace("<svg ", `<svg class="${safe}" `);
}
