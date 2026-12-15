// Opale — shared building blocks of the interface: DOM helpers, icons, the
// server API, a small event bus, toasts, dialogs and menus.
export const Meta = window.OpaleMeta;
export const Markdown = window.OpaleMarkdown;

// Modules register themselves here (app.workspace, app.explorer…) so they can
// call each other without importing each other.
export const app = { settings: {}, vault: null, bookmarks: [], agent: {} };

// ------------------------------------------------------------------- icons
const ICONS = {
  play: '<path d="m8 4 12 8-12 8Z"/>',
  phone: '<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M10.5 18.5h3"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5"/>',
  layers: '<path d="m12 3 10 5-10 5L2 8Zm-10 9 10 5 10-5M2 16l10 5 10-5"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  expand: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M3 3l6 6m12-6-6 6M3 21l6-6m12 6-6-6"/>',
  rotate: '<path d="M3 9a9 9 0 1 1 2 9M3 3v6h6"/>',
  swap: '<path d="M3 7h18m-4-4 4 4-4 4M21 17H3m4-4-4 4 4 4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/>',
  sparkles: '<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5ZM4 2v4M2 4h4"/>',

  design: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/><path d="M10 6h5a3 3 0 0 1 3 3v5M6 10v8h8"/>',

  camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3Z"/><circle cx="12" cy="13" r="4"/>',
  'board-select': '<path d="m5 3 14 10-7 1-3 7Z"/>',
  'board-hand': '<path d="M8 12V6a1.5 1.5 0 0 1 3 0v5V4a1.5 1.5 0 0 1 3 0v7V6a1.5 1.5 0 0 1 3 0v6V9a1.5 1.5 0 0 1 3 0v6c0 4-2.5 6-6 6h-1c-2 0-3.5-1-4.5-2.5L5 14a1.6 1.6 0 0 1 2.5-2Z"/>',
  'board-text': '<path d="M5 7V4h14v3M12 4v16M8 20h8"/>',
  'board-sticky': '<path d="M14 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9Z"/><path d="M14 21v-5a2 2 0 0 1 2-2h5M7 8h10M7 12h5"/>',
  'board-shape': '<rect x="3" y="3" width="9" height="9" rx="2"/><circle cx="16" cy="16" r="5"/>',
  'board-connector': '<circle cx="5" cy="18" r="2"/><path d="M7 18h3a3 3 0 0 0 3-3V9a3 3 0 0 1 3-3h5m-4-3 4 3-4 3"/>',
  'board-pen': '<path d="m12 3 7 7-4 9-7 2-5-5 2-7Z"/><path d="m12 3 3-2 7 7-3 2M4 20l6-6"/><circle cx="12" cy="12" r="2"/>',
  'board-highlighter': '<path d="M8 3h8v8l-2 3h-4l-2-3Z"/><path d="M8 8h8M10 14v4l4-2v-2"/><path d="M5 21h14" stroke-width="3"/>',
  'board-eraser': '<path d="m4 12 8-8a2 2 0 0 1 3 0l6 6a2 2 0 0 1 0 3l-7 7H9l-5-5a2 2 0 0 1 0-3ZM8 8l10 10M14 20h7"/>',
  'board-frame': '<path d="M7 3v18M17 3v18M3 7h18M3 17h18"/>',
  'board-comment': '<path d="M21 11a8 8 0 0 1-8 8H8l-5 3V11a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8Z"/><path d="M7 9h10M7 13h7"/>',
  files: '<path d="M4 5a2 2 0 0 1 2-2h4l2 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/>',
  'file-plus': '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M12 12v6M9 15h6"/>',
  'folder-plus': '<path d="M4 5a2 2 0 0 1 2-2h4l2 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"/><path d="M12 10v6M9 13h6"/>',
  folder: '<path d="M4 5a2 2 0 0 1 2-2h4l2 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  bookmark: '<path d="M6 4h12v17l-6-4-6 4Z"/>',
  tag: '<path d="M3 12V4h8l10 10-8 8Z"/><circle cx="7.5" cy="8.5" r="1.2"/>',
  pinterest: '<path fill="currentColor" stroke="none" d="M12 2a10 10 0 0 0-3.65 19.3c-.05-.8-.04-1.75.17-2.62l1.28-5.42s-.32-.65-.32-1.6c0-1.49.86-2.6 1.94-2.6.92 0 1.36.69 1.36 1.51 0 .92-.58 2.29-.88 3.56-.25 1.06.53 1.92 1.57 1.92 1.89 0 3.35-2 3.35-4.89 0-2.56-1.84-4.34-4.47-4.34-3.04 0-4.83 2.28-4.83 4.64 0 .92.35 1.9.79 2.44.09.1.1.19.07.29l-.29 1.15c-.05.18-.15.22-.35.13-1.32-.62-2.15-2.55-2.15-4.09 0-3.33 2.42-6.38 6.98-6.38 3.66 0 6.51 2.61 6.51 6.09 0 3.63-2.29 6.56-5.47 6.56-1.07 0-2.08-.56-2.43-1.22l-.66 2.49c-.23.9-.85 2.03-1.26 2.72A10 10 0 1 0 12 2Z"/>',
  graph: '<circle cx="6" cy="7" r="2.4"/><circle cx="18" cy="6" r="2.4"/><circle cx="12" cy="17" r="2.8"/><path d="m7.6 8.8 3 5.8M16.6 8 13.6 14.5M8.4 6.8l7.2-.6"/>',
  calendar: '<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
  template: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9h16M9 9v11"/>',
  command: '<path d="m6 8 4 4-4 4M13 16h5"/><rect x="3" y="4" width="18" height="16" rx="2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.3l2-1.5-2-3.4-2.3.9a7 7 0 0 0-2.2-1.3L14 3h-4l-.4 2.4a7 7 0 0 0-2.2 1.3l-2.3-.9-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .9.1 1.3l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 2.2 1.3L10 21h4l.4-2.4a7 7 0 0 0 2.2-1.3l2.3.9 2-3.4-2-1.5c.1-.4.1-.9.1-1.3Z"/>',
  vault: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="12" cy="12" r="3.5"/><path d="M12 8.5V7M12 17v-1.5M15.5 12H17M7 12h1.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  'chevron-right': '<path d="m9 6 6 6-6 6"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  forward: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  book: '<path d="M4 5a2 2 0 0 1 2-2h6v16H6a2 2 0 0 0-2 2Z"/><path d="M20 5a2 2 0 0 0-2-2h-6v16h6a2 2 0 0 1 2 2Z"/>',
  pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  code: '<path d="m8 8-5 4 5 4M16 8l5 4-5 4M14 5l-4 14"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1"/>',
  'link-in': '<path d="M9 7H6a5 5 0 0 0 0 10h3M15 7h3a5 5 0 0 1 0 10h-3M8 12h8"/>',
  'link-out': '<path d="M14 5h5v5M19 5l-8 8"/><path d="M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4"/>',
  outline: '<path d="M4 6h16M8 12h12M12 18h8"/>',
  'sidebar-left': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  'sidebar-right': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  sort: '<path d="M4 7h10M4 12h7M4 17h4M17 6v12M14 15l3 3 3-3"/>',
  collapse: '<path d="m7 9 5-5 5 5M7 15l5 5 5-5"/>',
  locate: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="1.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  dice: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 9h.01M15 15h.01M15 9h.01M9 15h.01M12 12h.01"/>',
  sparkle: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8Z"/><path d="M19 16l.7 1.8L21.5 18.5l-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7Z"/>',
  external: '<path d="M14 5h5v5M19 5l-9 9"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>',
  'img-inline': '<rect x="9" y="8" width="6" height="7" rx="1"/><path d="M3 11.5h3.5M17.5 11.5H21M3 4.5h18M3 19h18"/>',
  'img-left': '<rect x="3" y="5" width="8" height="8" rx="1"/><path d="M14 5h7M14 9h7M14 13h7M3 17.5h18"/>',
  'img-center': '<rect x="7" y="7.5" width="10" height="8" rx="1"/><path d="M3 4h18M3 19.5h18"/>',
  'img-right': '<rect x="13" y="5" width="8" height="8" rx="1"/><path d="M3 5h7M3 9h7M3 13h7M3 17.5h18"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m5 18 5-5 3 3 3-3 3 3"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  pin: '<path d="M9 4h6l-1 6 3 3H7l3-3ZM12 13v7"/>',
  'arrow-left': '<path d="M20 12H4m7-7-7 7 7 7"/>',
  home: '<path d="m3 11 9-8 9 8M5 10v10h5v-5h4v5h5V10"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="2.8"/>',
  cloud: '<path d="M7 18a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.4 1.6A3.8 3.8 0 0 1 17.5 18Z"/>',
  'cloud-check': '<path d="M7 18a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.4 1.6A3.8 3.8 0 0 1 17.5 18Z"/><path d="m9.5 13.5 2 2 3.5-3.5"/>',
  'cloud-off': '<path d="M9 6.3A6 6 0 0 1 17.8 10.6 3.8 3.8 0 0 1 19.6 17M15 18H7a4.5 4.5 0 0 1-1.8-8.6M3 3l18 18"/>',
  users: '<circle cx="9" cy="8" r="3.2"/><path d="M3 19a6 6 0 0 1 12 0"/><path d="M16 5.2a3.2 3.2 0 0 1 0 5.6M18 19a6 6 0 0 0-2.5-4.9"/>',
  share: '<circle cx="18" cy="5.5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="18.5" r="2.5"/><path d="m8.2 10.8 7.6-4.1M8.2 13.2l7.6 4.1"/>',
  login: '<path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4"/><path d="m10 16 4-4-4-4M14 12H4"/>',
  alert: '<path d="M10.3 4 2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>',
  sticky: '<path d="M15 3H6a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h8l7-7V6a3 3 0 0 0-3-3Z"/><path d="M14 21v-5a2 2 0 0 1 2-2h5"/>',
  float: '<rect x="3" y="4" width="18" height="16" rx="2"/><rect x="11" y="7" width="7" height="6" rx="1"/>',
  detach: '<rect x="4" y="7" width="13" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2"/>',
  'split-h': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  'split-v': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 12h18"/>',
  'split-right': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  'split-down': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 12h18"/>',
  dashboard: '<rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="5" rx="1.5"/><rect x="13" y="10" width="8" height="11" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/>',
  workspace: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M10 10v10"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
  clipboard: '<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4V3h6v1M9 10h6M9 14h4"/>',
  eyedropper: '<path d="m19 5-4 4m2-6 4 4-2 2-4-4Z"/><path d="M14 6 5 15l-2 6 6-2 9-9"/>',
  pipette: '<path d="m19 5-4 4m2-6 4 4-2 2-4-4Z"/><path d="M14 6 5 15l-2 6 6-2 9-9"/>',
  inbox: '<path d="M4 4h16l2 10v6H2v-6Z"/><path d="M2 14h6l2 3h4l2-3h6"/>',
  zap: '<path d="M13 2 4 14h7l-1 8 10-12h-7Z"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 0 1 4.9.8c0 1.7-2.4 2.2-2.4 3.7M12 17.5h.01"/>',
  palette: '<path d="M12 3a9 9 0 0 0 0 18c1.1 0 2-.9 2-2 0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1.1.9-2 2-2h2.4A4.6 4.6 0 0 0 21 10.8C21 6.4 17 3 12 3Z"/><circle cx="7.5" cy="10.5" r="1"/><circle cx="11" cy="7.5" r="1"/><circle cx="15.5" cy="8.5" r="1"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  unlock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 7.6-1.5"/>',
  sliders: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="10" cy="18" r="2"/>',
  'plus-square': '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M12 8v8M8 12h8"/>',
  bot: '<rect x="4" y="7" width="16" height="13" rx="3"/><path d="M12 3v4M9 13h.01M15 13h.01M9 17h6"/>',
  tasks: '<rect x="3" y="5" width="6" height="6" rx="1"/><path d="m4.5 8 1.2 1.2L8 6.8M13 8h8M3 16h6M13 16h8"/>',
  drag: '<circle cx="9" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.2" fill="currentColor" stroke="none"/>',
  'arrow-up': '<path d="M12 19V5M6 11l6-6 6 6"/>',
  'arrow-down': '<path d="M12 5v14M6 13l6 6 6-6"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor"/>',
  compose: '<path d="M11 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/><path d="M18.4 3.6a2 2 0 0 1 2.8 2.8L12.5 15l-3.8 1 1-3.8Z"/>',
  replace: '<path d="M4 8h15l-3.5-3.5M20 16H5l3.5 3.5"/>',
  diff: '<path d="M12 4v10M7 9h10M7 20h10"/>',
};
export function icon(name, size = 18) {
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

// --------------------------------------------------------------------- DOM
// h('button.btn.primary', { title: 'x', onClick: fn }, 'Label')
export function h(spec, attrs, ...children) {
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { children.unshift(attrs); attrs = null; }
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null) continue;
    // `false` must be applied, not skipped: spellcheck and draggable default to on.
    if (value === false) { if (key in el && typeof el[key] === 'boolean') el[key] = false; continue; }
    if (key === 'html') el.innerHTML = value;
    else if (key === 'class') el.className = `${el.className} ${value}`.trim();
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key in el && key !== 'list') { try { el[key] = value; } catch { el.setAttribute(key, value); } }
    else el.setAttribute(key, value === true ? '' : value);
  }
  append(el, children);
  return el;
}
function append(parent, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(parent, child);
    else parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}
export function iconButton(name, title, onClick, extra = '') {
  return h(`button.icon-btn${extra}`, { type: 'button', title, 'aria-label': title, html: icon(name), onClick });
}
export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
export function debounce(fn, delay) {
  let timer = null;
  const wrapped = (...args) => { clearTimeout(timer); timer = setTimeout(() => { timer = null; fn(...args); }, delay); };
  wrapped.cancel = () => { clearTimeout(timer); timer = null; };
  wrapped.flush = (...args) => { if (timer) { clearTimeout(timer); timer = null; fn(...args); } };
  return wrapped;
}

// --------------------------------------------------------------------- bus
const listeners = new Map();
export const bus = {
  on(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); return () => listeners.get(name).delete(fn); },
  emit(name, payload) { for (const fn of [...(listeners.get(name) || [])]) { try { fn(payload); } catch (error) { console.error(error); } } },
};

// --------------------------------------------------------------------- API
export async function api(route, options = {}) {
  const { method = 'GET', body, raw, keepalive } = options;
  const headers = { 'X-Opale': '1' };
  if (body !== undefined && !raw) headers['Content-Type'] = 'application/json';
  const noteBody = !raw && String(method).toUpperCase() === 'PUT' && route.split('?', 1)[0] === '/api/note' && body && typeof body === 'object' && !Array.isArray(body)
    ? { ...body, vaultSessionId: app.vaultSessionId }
    : body;
  const response = await fetch(route, { method, headers, keepalive: !!keepalive, body: raw ? body : noteBody !== undefined ? JSON.stringify(noteBody) : undefined });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `Erreur ${response.status}`);
    error.status = response.status; error.code = data.code; error.data = data;
    throw error;
  }
  return data;
}
export const fileUrl = (path) => `/api/file?path=${encodeURIComponent(path)}`;
export function downloadFile(path) {
  const link = h('a', { href: `${fileUrl(path)}&download=1`, download: Meta.baseName(path) });
  document.body.append(link); link.click(); setTimeout(() => link.remove(), 1000);
}

// ------------------------------------------------------------------- toasts
export function toast(message, options = {}) {
  let stack = $('#toasts');
  if (!stack) { stack = h('div', { id: 'toasts' }); document.body.append(stack); }
  const el = h(`div.toast${options.kind ? '.' + options.kind : ''}`, { role: 'status' }, h('span.toast-text', message));
  let timer = null;
  const close = () => { clearTimeout(timer); el.classList.remove('show'); setTimeout(() => el.remove(), 180); };
  if (options.action) el.append(h('button.toast-action', { type: 'button', onClick: () => { close(); options.action.run(); } }, options.action.label));
  stack.append(el);
  requestAnimationFrame(() => el.classList.add('show'));
  timer = setTimeout(close, options.duration || (options.action ? 9000 : 4200));
  return close;
}
export function reportError(error) {
  console.error(error);
  toast(error && error.message ? error.message : String(error), { kind: 'error' });
}

// ------------------------------------------------------------------- modals
const modalStack = [];
export function openModal({ title, body, className = '', onClose, footer }) {
  const previous = document.activeElement;
  const dialog = h(`div.modal ${className}`, { role: 'dialog', 'aria-modal': 'true', 'aria-label': title || 'Fenêtre' });
  const backdrop = h('div.modal-backdrop', { onMousedown: (event) => { if (event.target === backdrop) handle.close(); } }, dialog);
  const handle = {
    el: dialog,
    close(result) {
      const at = modalStack.indexOf(handle);
      if (at < 0) return;
      modalStack.splice(at, 1);
      backdrop.classList.remove('is-visible');
      setTimeout(() => backdrop.remove(), 230);
      if (previous && document.contains(previous)) { try { previous.focus({ preventScroll: true }); } catch {} }
      if (onClose) onClose(result);
    },
  };
  if (title) dialog.append(h('div.modal-header', h('h2', title), iconButton('x', 'Fermer', () => handle.close())));
  dialog.append(h('div.modal-body', body));
  if (footer) dialog.append(h('div.modal-footer', footer));
  document.body.append(backdrop);
  requestAnimationFrame(() => backdrop.classList.add('is-visible'));
  modalStack.push(handle);
  return handle;
}
export function topModal() { return modalStack[modalStack.length - 1] || null; }

export function promptText({ title, label, value = '', placeholder = '', confirm = 'Valider', validate }) {
  return new Promise((resolve) => {
    let done = false;
    const error = h('p.field-error', { hidden: true });
    const input = h('input.text-input', { type: 'text', value, placeholder, spellcheck: false, 'aria-label': label || title });
    const submit = () => {
      const text = input.value.trim();
      const problem = validate ? validate(text) : (text ? '' : 'Ce champ est requis.');
      if (problem) { error.textContent = problem; error.hidden = false; return; }
      done = true; modal.close(); resolve(text);
    };
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); submit(); } });
    const modal = openModal({
      title, className: 'modal-small',
      body: h('div.form', label ? h('label.field-label', label) : null, input, error),
      footer: [h('button.btn', { type: 'button', onClick: () => modal.close() }, 'Annuler'), h('button.btn.primary', { type: 'button', onClick: submit }, confirm)],
      onClose: () => { if (!done) resolve(null); },
    });
    input.focus();
    const dot = value.lastIndexOf('.');
    input.setSelectionRange(0, dot > 0 ? dot : value.length);
  });
}

export function confirmDialog({ title, message, confirm = 'Confirmer', danger = false }) {
  return new Promise((resolve) => {
    let answer = false;
    const ok = h(`button.btn${danger ? '.danger' : '.primary'}`, { type: 'button', onClick: () => { answer = true; modal.close(); } }, confirm);
    const modal = openModal({
      title, className: 'modal-small', body: h('p.modal-text', message),
      footer: [h('button.btn', { type: 'button', onClick: () => modal.close() }, 'Annuler'), ok],
      onClose: () => resolve(answer),
    });
    ok.focus();
  });
}

// -------------------------------------------------------------------- menus
let openMenu = null, menuAnchor = null;
export function closeMenu() { if (openMenu) { openMenu.remove(); openMenu = null; } menuAnchor?.setAttribute("aria-expanded", "false"); menuAnchor = null; }
// items: { label, icon, run, danger, checked, disabled, hint }, { heading } or 'separator'
export function showMenu(x, y, items, anchor = null) {
  if (openMenu && anchor && menuAnchor === anchor) { closeMenu(); return null; }
  closeMenu();
  menuAnchor = anchor;
  anchor?.setAttribute("aria-expanded", "true");
  const menu = h('div.menu', { role: 'menu' });
  for (const item of items.filter(Boolean)) {
    if (item === 'separator') { menu.append(h('div.menu-separator')); continue; }
    if (item.heading) { menu.append(h('div.menu-heading', item.heading)); continue; }
    menu.append(h(`button.menu-item${item.danger ? '.danger' : ''}`, {
      type: 'button', role: 'menuitem', disabled: !!item.disabled,
      onClick: () => { closeMenu(); item.run(); },
    }, h('span.menu-icon', { html: item.checked ? icon('check', 15) : item.icon ? icon(item.icon, 15) : '' }), h('span.menu-label', item.label), item.hint ? h('span.menu-hint', item.hint) : null));
  }
  document.body.append(menu);
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(6, Math.min(x, window.innerWidth - rect.width - 6))}px`;
  menu.style.top = `${Math.max(6, Math.min(y, window.innerHeight - rect.height - 6))}px`;
  openMenu = menu;
  const first = menu.querySelector('.menu-item:not(:disabled)');
  if (first) first.focus({ preventScroll: true });
  return menu;
}
// Board interactions cancel pointerdown, which can suppress the later mousedown.
document.addEventListener('pointerdown', (event) => { if (openMenu && !openMenu.contains(event.target) && !menuAnchor?.contains(event.target)) closeMenu(); }, true);
document.addEventListener('keydown', (event) => {
  if (!openMenu) return;
  if (event.key === 'Escape') { event.stopPropagation(); const anchor = menuAnchor; closeMenu(); anchor?.focus({ preventScroll: true }); return; }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const items = $$('.menu-item:not(:disabled)', openMenu);
    if (!items.length) return;
    const at = items.indexOf(document.activeElement);
    items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
  }
}, true);
window.addEventListener('blur', closeMenu);
window.addEventListener('resize', closeMenu);

// -------------------------------------------------------------------- fuzzy
// Subsequence match that favours runs and word starts. Returns null when the
// query letters do not all appear in order.
export function fuzzy(query, text) {
  const needle = query.toLowerCase(); const hay = text.toLowerCase();
  if (!needle) return { score: 0, ranges: [] };
  const direct = hay.indexOf(needle);
  if (direct >= 0) {
    const boundary = direct === 0 || /[\s/\-_.]/.test(hay[direct - 1]);
    return { score: 1000 - direct + (boundary ? 200 : 0) - (hay.length - needle.length) * 0.1, ranges: [[direct, direct + needle.length]] };
  }
  let score = 0; let at = 0; let run = 0; const ranges = [];
  for (const ch of needle) {
    if (ch === ' ') continue;
    const found = hay.indexOf(ch, at);
    if (found < 0) return null;
    const boundary = found === 0 || /[\s/\-_.]/.test(hay[found - 1]);
    run = found === at && ranges.length ? run + 1 : 0;
    score += 10 + run * 8 + (boundary ? 12 : 0) - Math.min(found - at, 20) * 0.5;
    if (ranges.length && ranges[ranges.length - 1][1] === found) ranges[ranges.length - 1][1] = found + 1; else ranges.push([found, found + 1]);
    at = found + 1;
  }
  return { score: score - hay.length * 0.05, ranges };
}
export function highlighted(text, ranges) {
  const fragment = document.createDocumentFragment();
  let at = 0;
  for (const [from, to] of ranges || []) {
    if (from > at) fragment.append(text.slice(at, from));
    fragment.append(h('mark.match', text.slice(from, to)));
    at = to;
  }
  if (at < text.length) fragment.append(text.slice(at));
  return fragment;
}

export function noteTitle(path) { return Meta.kindOf(path) === 'note' ? Meta.stem(path) : Meta.baseName(path); }
export function isTextInput(element) {
  return !!element && (element.tagName === 'TEXTAREA' || (element.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'range', 'color'].includes(element.type)) || element.isContentEditable);
}
