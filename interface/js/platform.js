// Opale — the operating system this build is made for. It is the only file of
// the interface that differs between the macOS, Linux and Windows editions:
// which key is the "primary" modifier, how shortcuts are written, and what the
// file manager and the trash are called.
//
// Shortcuts are stored in one portable spelling — "Ctrl+Maj+F", "Alt+ArrowLeft" —
// where Ctrl means the primary modifier (⌘ on macOS, Ctrl elsewhere), and are
// only translated when shown to the user.
export const PLATFORM = 'mac'; // 'mac' | 'linux'
export const isMac = PLATFORM === 'mac';

// ⌘ on macOS, Ctrl everywhere else. Ctrl-click on a Mac is a right-click and
// Ctrl+letter belongs to the text system, so ⌃ is never the primary modifier there.
export const primary = (event) => (isMac ? event.metaKey : event.ctrlKey);

// Extra Ctrl key that is not the primary one (only meaningful on macOS).
export const secondaryCtrl = (event) => (isMac ? event.ctrlKey : false);

const SYMBOLS = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Enter: '↵', Tab: '⇥', Escape: isMac ? '⎋' : 'Échap', Backspace: '⌫', Delete: isMac ? '⌦' : 'Suppr', Space: 'Espace' };

// "Ctrl+Maj+F" -> "⇧⌘F" (macOS) or "Ctrl+Maj+F" (Linux).
export function keyLabel(combo) {
  if (!combo) return '';
  const parts = String(combo).split('+');
  let key = parts.pop();
  if (key === '' && parts.length) key = '+';
  key = SYMBOLS[key] || key;
  if (!isMac) return [...parts, key].join('+');
  const has = (name) => parts.includes(name);
  // The system-wide shortcuts are ⌃⌥N, ⌃⌥T, ⌃⌥C and ⌃⌥D.
  if (parts.length === 2 && has('Ctrl') && has('Alt') && /^[NTCD]$/.test(key)) return `⌃⌥${key}`;
  return `${has('Control') ? '⌃' : ''}${has('Alt') ? '⌥' : ''}${has('Maj') ? '⇧' : ''}${has('Ctrl') ? '⌘' : ''}${key}`;
}

// Rewrites every shortcut found in a sentence: "Nouvelle note (Ctrl+N)".
const IN_TEXT = /(?:(?:Ctrl|Control|Alt|Maj)\+)+(?:Arrow(?:Left|Right|Up|Down)|Enter|Tab|Backspace|Delete|Space|[A-Za-z0-9,.[\]←→↵])/g;
export const keys = (text) => (typeof text === 'string' && text.includes('+') ? text.replace(IN_TEXT, keyLabel) : text);

// Names of things that differ between systems.
export const TEXT = isMac
  ? { fileManager: 'le Finder', revealVault: 'Afficher le coffre dans le Finder', revealItem: 'Afficher dans le Finder', trash: 'la Corbeille', trashOption: 'Corbeille', pathExample: '/Users/vous/Documents/Mes notes' }
  : { fileManager: 'le gestionnaire de fichiers', revealVault: 'Afficher le coffre dans le gestionnaire de fichiers', revealItem: 'Afficher dans le gestionnaire de fichiers', trash: 'la corbeille', trashOption: 'Corbeille du système', pathExample: '/home/vous/Documents/Mes notes' };

// Shortcuts that are spelled differently on this system than in the portable form.
export const HOTKEY_OVERRIDES = isMac
  ? { 'tab:next': 'Control+Tab', 'tab:previous': 'Control+Maj+Tab', 'nav:back': 'Ctrl+Alt+ArrowLeft', 'nav:forward': 'Ctrl+Alt+ArrowRight' }
  : {};

// Deleting in the file tree: Delete on Windows and Linux keyboards, ⌘⌫ on a Mac (as in Finder).
export const isDeleteKey = (event) => (isMac ? event.key === 'Delete' || (event.key === 'Backspace' && event.metaKey) : event.key === 'Delete');
export const DELETE_HINT = isMac ? 'Ctrl+Backspace' : 'Delete';

// The modifiers of a key event, in the portable spelling used to register shortcuts.
export const modifierPrefix = (event) => (isMac ? `${event.metaKey ? 'Ctrl+' : ''}${event.ctrlKey ? 'Control+' : ''}` : event.ctrlKey ? 'Ctrl+' : '');

// The native macOS shell (WKWebView) is there: not when Opale is opened in a browser.
export const hasShell = () => !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.opale);

// Messages to the native shell, when there is one (window chrome follows the theme, board exports).
export function tellShell(message) {
  try {
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.opale) window.webkit.messageHandlers.opale.postMessage(message);
  } catch {}
}

// A folder chosen in the native macOS panel (a sheet on Opale's window). Resolves
// to '' when cancelled, or to null when there is no native shell to ask.
let nextPick = 0;
const picks = new Map();
window.opaleFolderPicked = (id, path) => { const done = picks.get(id); if (done) { picks.delete(id); done(path || ''); } };
export function pickFolderInShell() {
  if (!hasShell()) return Promise.resolve(null);
  const id = ++nextPick;
  return new Promise((resolve) => { picks.set(id, resolve); tellShell({ type: 'pickFolder', id }); });
}

document.documentElement.classList.add(`os-${PLATFORM}`);

// The labels of the interface (tooltips, menu and palette hints, toasts) are
// written "Ctrl+N": show them the Mac way, never inside notes or moodboards.
const LABELS = 'kbd, button, .menu-hint, .setting-hint, .panel-empty, .toast-text, .guide-card-text, .pureref-unlock-badge';
const CONTENT = '.markdown, [contenteditable="true"], textarea, .board-world';
export function localizeShortcuts(root) {
  const fix = (element) => {
    if (element.closest(CONTENT)) return;
    if (element.title) { const title = keys(element.title); if (title !== element.title) element.title = title; }
    if (!element.matches(LABELS)) return;
    for (const node of [element, ...element.querySelectorAll('*')]) {
      for (const text of node.childNodes) {
        if (text.nodeType !== 3) continue;
        const next = keys(text.data);
        if (next !== text.data) text.data = next;
      }
    }
  };
  if (root.nodeType !== 1) return;
  fix(root);
  for (const element of root.querySelectorAll(`[title], ${LABELS}`)) fix(element);
}

if (isMac && typeof MutationObserver === 'function' && document.body) {
  new MutationObserver((changes) => {
    for (const change of changes) {
      if (change.type === 'attributes') localizeShortcuts(change.target);
      else for (const node of change.addedNodes) localizeShortcuts(node.nodeType === 1 ? node : change.target);
    }
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });
  localizeShortcuts(document.body);
}
