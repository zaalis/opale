// Opale — commands, keyboard shortcuts, the universal command palette (⌘K)
// and quick pickers. Everything the interface can do is a command, so it can
// be run from a button, a shortcut or the palette alike.
import { api, app, fuzzy, h, highlighted, icon, isTextInput, Meta, openModal, reportError, toast, topModal } from './core.js';
import { TEXT } from './platform.js';
import { store } from './store.js';
import { FORMATS } from './editing.js';
import { isRemote } from './remote.js';

const list = [];
const byId = new Map();
const providers = [];

function mruKey() {
  return app.vault?.path ? `opale:palette-mru:${app.vault.path}` : 'opale:palette-mru';
}
const MRU_MAX = 20;

const MODES = [
  { id: 'all', prefix: '', label: 'Tout' },
  { id: 'commands', prefix: '>', label: '> Commandes' },
  { id: 'tags', prefix: '#', label: '# Tags' },
  { id: 'workspaces', prefix: '/', label: '/ Workspaces' },
  { id: 'quick', prefix: '!', label: '! Accès rapide' },
  { id: 'ai', prefix: ':', label: ': IA' },
];
const PREFIX_SET = new Set(['>', '#', '/', '!', ':']);

function register(id, name, runFn, options = {}) {
  const existing = byId.get(id);
  if (existing) {
    existing.name = name;
    existing.run = runFn;
    existing.hotkey = options.hotkey !== undefined ? options.hotkey : existing.hotkey;
    existing.when = options.when !== undefined ? options.when : existing.when;
    existing.hidden = options.hidden !== undefined ? !!options.hidden : existing.hidden;
    existing.icon = options.icon !== undefined ? options.icon : existing.icon;
    existing.category = options.category !== undefined ? options.category : existing.category;
    return existing;
  }
  const command = {
    id,
    name,
    run: runFn,
    hotkey: options.hotkey || '',
    when: options.when,
    hidden: !!options.hidden,
    icon: options.icon || '',
    category: options.category || '',
  };
  list.push(command);
  byId.set(id, command);
  return command;
}

function registerProvider(spec) {
  if (!spec || typeof spec.search !== 'function') throw new Error('Le fournisseur doit exposer une méthode search(query).');
  const entry = {
    id: String(spec.id || `provider-${providers.length + 1}`),
    prefix: String(spec.prefix || ''),
    label: String(spec.label || spec.id || ''),
    icon: String(spec.icon || 'sparkle'),
    priority: Number(spec.priority) || 0,
    search: spec.search,
  };
  const at = providers.findIndex((item) => item.id === entry.id);
  if (at >= 0) providers[at] = entry;
  else providers.push(entry);
  providers.sort((a, b) => b.priority - a.priority);
  return () => {
    const idx = providers.findIndex((item) => item.id === entry.id);
    if (idx >= 0) providers.splice(idx, 1);
  };
}

const note = () => app.workspace?.activeNote;
const hasNote = () => !!note();
const activeBoard = () => {
  const view = app.workspace?.activeView;
  return view && view.type === 'board' ? view : null;
};

// ----------------------------------------------------------------------- MRU
function loadMru() {
  try {
    const parsed = JSON.parse(localStorage.getItem(mruKey()) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveMru(items) {
  try { localStorage.setItem(mruKey(), JSON.stringify(items.slice(0, MRU_MAX))); } catch {}
}

function recordMru(item) {
  if (!item || !item.mruKey) return;
  const current = loadMru().filter((entry) => entry.mruKey !== item.mruKey);
  current.unshift({
    mruKey: item.mruKey,
    kind: item.kind || '',
    id: item.id || '',
    path: item.path || '',
    label: item.label || '',
    detail: item.detail || '',
    icon: item.icon || '',
    badge: item.badge || '',
    ts: Date.now(),
  });
  saveMru(current);
}

function mruScores() {
  const map = new Map();
  const items = loadMru();
  items.forEach((item, idx) => {
    if (item.mruKey) map.set(item.mruKey, Math.max(20, 180 - idx * 8));
  });
  return map;
}

// ---------------------------------------------------------- optional bridges
function splitCurrentPane(dir = 'row', entry = null) {
  if (typeof app.workspace?.splitActive === 'function') return app.workspace.splitActive(dir, entry);
  if (entry?.path) return app.workspace.openPath(entry.path, { split: dir, newTab: true });
  return toast('Le fractionnement des volets n’est pas encore disponible dans ce contexte.');
}

async function openPureRefFor(path) {
  if (!path) return toast('Ouvrez un moodboard pour lancer le mode PureRef.');
  try {
    if (typeof app.pureRef?.open === 'function') return app.pureRef.open(path);
    const mod = await import('./pureref-window.js');
    if (typeof mod.openPureRefWindow === 'function') return mod.openPureRefWindow(path);
  } catch {}
  return app.workspace.openPath(path, { newTab: true });
}

async function openFloatingNoteFor(path) {
  try {
    if (path && typeof app.floatingNotes?.open === 'function') return app.floatingNotes.open(path);
    if (!path && typeof app.floatingNotes?.create === 'function') return app.floatingNotes.create();
    const mod = await import('./floating-note.js');
    if (path && typeof mod.openFloatingNote === 'function') return mod.openFloatingNote(path);
    if (!path && typeof mod.createFloatingNote === 'function') return mod.createFloatingNote();
  } catch {}
  if (path) return app.workspace.openPath(path, { newTab: true });
  return run('note:new');
}

async function pickScreenColor() {
  try {
    if (typeof app.colorPicker?.pickFromScreen === 'function') return await app.colorPicker.pickFromScreen();
    if (typeof app.nativeBridge?.pickScreenColor === 'function') {
      const picked = await app.nativeBridge.pickScreenColor();
      if (picked?.hex) {
        try { await navigator.clipboard?.writeText?.(picked.hex); } catch {}
        toast(`Couleur copiée : ${picked.hex}`);
      }
      return picked;
    }
    if (typeof window.EyeDropper === 'function') {
      const result = await new window.EyeDropper().open();
      if (result?.sRGBHex) {
        try { await navigator.clipboard?.writeText?.(result.sRGBHex); } catch {}
        toast(`Couleur copiée : ${result.sRGBHex}`);
      }
      return result;
    }
    const mod = await import('./color-picker.js');
    if (typeof mod.colorPickerUi?.open === 'function') return mod.colorPickerUi.open();
  } catch (error) {
    if (error?.name !== 'AbortError') reportError(error);
    return null;
  }
  return toast('La pipette couleur nécessite un navigateur compatible ou l’application Opale.');
}

async function openClipboardHistory() {
  try {
    if (typeof app.clipboard?.openModal === 'function') return app.clipboard.openModal();
    const mod = await import('./clipboard.js');
    if (typeof mod.clipboardUi?.openModal === 'function') return mod.clipboardUi.openModal();
  } catch {}
  return toast('Le presse-papiers intelligent n’est pas disponible.');
}

// -------------------------------------------------------------------- picker
// A modal with a text field and a filtered list: palette, switcher, pickers.
export function openPicker({ placeholder, items, footer, onSubmitEmpty, className = '' }) {
  const input = h('input.text-input.picker-input', { type: 'text', placeholder, spellcheck: false, 'aria-label': placeholder, autocomplete: 'off' });
  const listEl = h('div.picker-list', { role: 'listbox' });
  let shown = []; let index = 0;
  const pick = (item, event) => { modal.close(); item.run(event || {}); };
  const draw = () => {
    shown = items(input.value.trim());
    index = Math.min(index, Math.max(0, shown.length - 1));
    listEl.replaceChildren(...(shown.length ? shown.map((item, at) => h(`div.picker-item${at === index ? '.active' : ''}`, { role: 'option', 'aria-selected': String(at === index), onMousemove: () => { if (index !== at) { index = at; mark(); } }, onClick: (event) => pick(item, event) },
      h('span.picker-label', item.ranges ? highlighted(item.label, item.ranges) : item.label), item.detail ? h('span.picker-detail', item.detail) : null, item.hint ? h('kbd', item.hint) : null))
      : [h('div.panel-empty', 'Aucun résultat.')]));
    const active = listEl.querySelector('.active');
    if (active) active.scrollIntoView({ block: 'nearest' });
  };
  const mark = () => { [...listEl.children].forEach((child, at) => child.classList.toggle('active', at === index)); };
  input.addEventListener('input', () => { index = 0; draw(); });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (shown.length) { index = (index + (event.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length; mark(); listEl.children[index].scrollIntoView({ block: 'nearest' }); }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (event.shiftKey && onSubmitEmpty && input.value.trim()) { modal.close(); onSubmitEmpty(input.value.trim(), event); }
      else if (shown[index]) pick(shown[index], event);
      else if (onSubmitEmpty && input.value.trim()) { modal.close(); onSubmitEmpty(input.value.trim(), event); }
    }
  });
  const modal = openModal({ className: `modal-picker ${className}`, body: h('div.picker', input, listEl, footer ? h('div.picker-footer', footer) : null) });
  draw();
  input.focus();
  return modal;
}

// --------------------------------------------------------- universal palette
function parseModeInput(raw) {
  const value = String(raw || '');
  const trimmedStart = value.trimStart();
  const first = trimmedStart[0];
  if (PREFIX_SET.has(first)) {
    return { prefix: first, query: trimmedStart.slice(1).trim() };
  }
  return { prefix: '', query: value.trim() };
}

function itemIconForEntry(entry) {
  if (entry.kind === 'board') return 'layers';
  if (entry.kind === 'image') return 'image';
  if (entry.kind === 'note') return 'file';
  return 'files';
}

function itemBadgeForEntry(entry) {
  if (entry.kind === 'board') return 'Moodboard';
  if (entry.kind === 'note') return 'Note';
  return Meta.extOf(entry.path).toUpperCase() || 'Fichier';
}

let cachedWorkspaces = { at: 0, items: [] };
let cachedQuickAccess = { at: 0, items: [] };

async function fetchWorkspacesCached() {
  if (app.workspaces?.available === false) return [];
  if (Date.now() - cachedWorkspaces.at < 4000) return cachedWorkspaces.items;
  try {
    const data = await api('/api/workspaces');
    const items = Array.isArray(data?.items) ? data.items : (Array.isArray(data) ? data : []);
    cachedWorkspaces = { at: Date.now(), items };
    return items;
  } catch {
    cachedWorkspaces = { at: Date.now(), items: cachedWorkspaces.items };
    return cachedWorkspaces.items;
  }
}

async function fetchQuickAccessCached() {
  if (isRemote) return [];
  if (Date.now() - cachedQuickAccess.at < 4000) return cachedQuickAccess.items;
  try {
    const data = await api('/api/quick-access');
    const items = Array.isArray(data?.items) ? data.items : (Array.isArray(data) ? data : []);
    cachedQuickAccess = { at: Date.now(), items };
    return items;
  } catch {
    cachedQuickAccess = { at: Date.now(), items: cachedQuickAccess.items };
    return cachedQuickAccess.items;
  }
}

function discoverableActions(switchMode) {
  const board = activeBoard();
  const actions = [
    {
      mruKey: 'cmd:note:new',
      kind: 'command',
      id: 'note:new',
      icon: 'file-plus',
      label: 'Nouvelle note',
      detail: 'Créer une note Markdown',
      badge: 'Action',
      hint: 'Ctrl+N',
      run: () => run('note:new'),
    },
    {
      mruKey: 'cmd:board:new',
      kind: 'command',
      id: 'board:new',
      icon: 'layers',
      label: 'Nouveau moodboard',
      detail: 'Créer un tableau visuel (.canvas)',
      badge: 'Action',
      run: () => run('board:new'),
    },
  ];
  if (!isRemote) {
    actions.push({
      mruKey: 'cmd:floating-note:new',
      kind: 'command',
      id: 'floating-note:new',
      icon: 'board-sticky',
      label: 'Note flottante',
      detail: 'Post-it bureau toujours au premier plan',
      badge: 'Fenêtre',
      run: () => openFloatingNoteFor(null),
    });
    if (board) {
      actions.push({
        mruKey: 'cmd:board:pureref',
        kind: 'command',
        id: 'board:pureref',
        icon: 'expand',
        label: 'Fenêtre de référence flottante',
        detail: `Ouvrir « ${Meta.stem(board.path)} » dans une fenêtre déplaçable`,
        badge: 'Fenêtre',
        run: () => openPureRefFor(board.path),
      });
    }
  }
  actions.push({
    mruKey: 'cmd:workspace:split-row',
    kind: 'command',
    id: 'workspace:split-row',
    icon: 'sidebar-right',
    label: 'Scinder le volet',
    detail: 'Ouvrir une vue côte à côte',
    badge: 'Espace',
    run: () => splitCurrentPane('row'),
  });
  if (!isRemote || app.workspaces?.available !== false) {
    actions.push({
      mruKey: 'cmd:workspace:switch',
      kind: 'command',
      id: 'workspace:switch',
      icon: 'swap',
      label: 'Changer de workspace',
      detail: 'Basculer d’agencement et de volets',
      badge: 'Workspace',
      keepOpen: true,
      run: () => {
        if (app.workspaces?.pillEl?.isConnected) return app.workspaces.openMenu(app.workspaces.pillEl);
        if (typeof app.workspaces?.openManagerModal === 'function') return app.workspaces.openManagerModal();
        return switchMode('/');
      },
    });
  }
  if (!isRemote) {
    actions.push(
      {
        mruKey: 'cmd:color:pick',
        kind: 'command',
        id: 'color:pick',
        icon: 'board-highlighter',
        label: 'Pipette couleur',
        detail: 'Capturer une couleur à l’écran',
        badge: 'Outil',
        run: () => pickScreenColor(),
      },
      {
        mruKey: 'cmd:clipboard:open',
        kind: 'command',
        id: 'clipboard:open',
        icon: 'copy',
        label: 'Presse-papiers',
        detail: 'Historique et extraits copiés',
        badge: 'Outil',
        run: () => openClipboardHistory(),
      }
    );
  }
  return actions;
}

async function runProvidersFor(prefix, query) {
  const matching = providers.filter((p) => p.prefix === prefix);
  if (!matching.length) return [];
  const all = [];
  for (const provider of matching) {
    try {
      const res = await provider.search(query);
      if (!Array.isArray(res)) continue;
      for (const item of res) {
        all.push({
          ...item,
          icon: item.icon || provider.icon,
          badge: item.badge || provider.label,
          mruKey: item.mruKey || `provider:${provider.id}:${item.id || item.path || item.label}`,
          score: Number.isFinite(item.score) ? item.score : 500 + provider.priority,
        });
      }
    } catch {}
  }
  return all;
}

function openUniversal(initialPrefix = '') {
  let modal = null;
  let ticket = 0;
  let shown = [];
  let index = 0;

  const input = h('input.text-input.picker-input.palette-input', {
    type: 'text',
    value: initialPrefix || '',
    placeholder: 'Rechercher une note, commande, #tag, /workspace, !outil, :ia…',
    spellcheck: false,
    'aria-label': 'Palette universelle',
    autocomplete: 'off',
  });

  const activeModes = isRemote ? MODES.filter((m) => m.prefix !== '!' && m.prefix !== ':') : MODES;
  const pills = new Map();
  const pillBar = h('div.palette-pills', { role: 'tablist', 'aria-label': 'Modes de la palette' },
    activeModes.map((mode) => {
      const btn = h('button.palette-pill', {
        type: 'button',
        role: 'tab',
        'aria-selected': 'false',
        onClick: () => applyMode(mode.prefix),
      }, mode.label);
      pills.set(mode.prefix, btn);
      return btn;
    }));

  const listEl = h('div.picker-list.palette-list', { role: 'listbox' });

  const footer = [
    h('span', h('kbd', '↵'), ' ouvrir'),
    h('span', h('kbd', 'Ctrl ↵'), ' nouvel onglet'),
    h('span', h('kbd', 'Alt ↵'), ' volet scindé'),
    h('span', h('kbd', 'Maj ↵'), ' détacher / PureRef'),
  ];

  function updatePills(activePrefix) {
    for (const [prefix, btn] of pills) {
      const active = prefix === activePrefix;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    }
  }

  function applyMode(nextPrefix) {
    const { query } = parseModeInput(input.value);
    input.value = nextPrefix ? `${nextPrefix}${query ? ' ' + query : ''}` : query;
    index = 0;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    draw();
  }

  function executeItem(item, event = {}) {
    if (!item || item.section) return;
    if (item.keepOpen) {
      item.run(event);
      return;
    }
    modal.close();
    recordMru(item);

    const split = !!event.altKey;
    const detach = !!event.shiftKey;
    const newTab = !!(event.ctrlKey || event.metaKey);

    if (item.path) {
      if (detach) {
        if (Meta.kindOf(item.path) === 'board') openPureRefFor(item.path);
        else openFloatingNoteFor(item.path);
        return;
      }
      if (split) {
        const kind = Meta.kindOf(item.path);
        const type = kind === 'board' ? 'board' : kind === 'note' ? 'note' : 'file';
        splitCurrentPane('row', { type, path: item.path });
        return;
      }
      app.workspace.openPath(item.path, { newTab, line: item.line, elementId: item.elementId });
      return;
    }

    if (typeof item.run === 'function') {
      item.run(event, { newTab, split, detach });
    }
  }

  function selectableItems() {
    return shown.filter((item) => !item.section);
  }

  function mark() {
    const rows = [...listEl.querySelectorAll('.palette-item')];
    rows.forEach((child, at) => {
      const isSelected = at === index;
      child.classList.toggle('active', isSelected);
      child.setAttribute('aria-selected', String(isSelected));
    });
  }

  function renderRows(itemsToShow) {
    shown = itemsToShow;
    const selectable = selectableItems();
    index = Math.min(index, Math.max(0, selectable.length - 1));

    if (!selectable.length) {
      listEl.replaceChildren(h('div.panel-empty', 'Aucun résultat.'));
      return;
    }

    let optionIdx = 0;
    const nodes = shown.map((item) => {
      if (item.section) {
        return h('div.palette-section-title', item.label);
      }
      const at = optionIdx++;
      return h(`div.picker-item.palette-item${at === index ? '.active' : ''}`, {
        role: 'option',
        'aria-selected': String(at === index),
        onMousemove: () => { if (index !== at) { index = at; mark(); } },
        onClick: (event) => executeItem(item, event),
      },
      item.icon ? h('span.palette-item-icon', { html: icon(item.icon, 15) }) : null,
      h('span.picker-label', item.ranges ? highlighted(item.label, item.ranges) : item.label),
      item.detail ? h('span.picker-detail', item.detail) : null,
      item.badge ? h('span.palette-badge', item.badge) : null,
      item.hint ? h('kbd', item.hint.replace('​', '')) : null);
    });
    listEl.replaceChildren(...nodes);
    const active = listEl.querySelector('.palette-item.active');
    if (active) active.scrollIntoView({ block: 'nearest' });
  }

  function buildEmptyState() {
    const rows = [];
    const mru = loadMru().filter((item) => {
      if (item.path) return store.has(item.path);
      if (item.kind === 'command' && item.id) {
        const cmd = byId.get(item.id);
        return !!cmd && (!cmd.when || cmd.when());
      }
      return false;
    });

    const recentItems = mru.slice(0, 6).map((item) => {
      if (item.path) {
        const entry = store.files.get(item.path);
        return {
          mruKey: item.mruKey,
          kind: entry ? entry.kind : item.kind,
          path: item.path,
          icon: item.icon || (entry ? itemIconForEntry(entry) : 'file'),
          label: item.label || (entry?.kind === 'note' ? Meta.stem(item.path) : Meta.baseName(item.path)),
          detail: Meta.dirName(item.path),
          badge: item.badge || (entry ? itemBadgeForEntry(entry) : ''),
        };
      }
      const cmd = byId.get(item.id);
      return {
        mruKey: item.mruKey,
        kind: 'command',
        id: cmd.id,
        icon: item.icon || cmd.icon || 'command',
        label: cmd.name,
        badge: 'Récent',
        hint: cmd.hotkey,
        run: () => run(cmd.id),
      };
    });

    if (recentItems.length < 4) {
      const seenPaths = new Set(recentItems.map((i) => i.path).filter(Boolean));
      const fallbacks = [...store.files.values()]
        .filter((e) => (e.kind === 'note' || e.kind === 'board') && !seenPaths.has(e.path))
        .sort((a, b) => (b.mtime || 0) - (a.mtime || 0))
        .slice(0, 5 - recentItems.length);
      for (const entry of fallbacks) {
        recentItems.push({
          mruKey: `file:${entry.path}`,
          kind: entry.kind,
          path: entry.path,
          icon: itemIconForEntry(entry),
          label: entry.kind === 'note' ? Meta.stem(entry.path) : Meta.baseName(entry.path),
          detail: Meta.dirName(entry.path),
          badge: itemBadgeForEntry(entry),
        });
      }
    }

    if (recentItems.length) {
      rows.push({ section: true, label: 'Récents' });
      rows.push(...recentItems);
    }

    rows.push({ section: true, label: 'Actions rapides' });
    rows.push(...discoverableActions(applyMode));
    return rows;
  }

  async function collectItems(prefix, query) {
    const bonuses = mruScores();
    const withBonus = (item) => ({ ...item, score: (item.score || 0) + (bonuses.get(item.mruKey) || 0) });

    if (prefix === '>') {
      const cmds = list
        .filter((cmd) => !cmd.hidden && (!cmd.when || cmd.when()))
        .map((cmd) => {
          const match = fuzzy(query, cmd.name) || (query ? fuzzy(query, cmd.id) : { score: 0, ranges: [] });
          if (!match) return null;
          return withBonus({
            mruKey: `cmd:${cmd.id}`,
            kind: 'command',
            id: cmd.id,
            icon: cmd.icon || 'command',
            label: cmd.name,
            ranges: fuzzy(query, cmd.name)?.ranges || null,
            badge: 'Commande',
            hint: cmd.hotkey,
            score: match.score,
            run: () => run(cmd.id),
          });
        })
        .filter(Boolean);
      const extra = (await runProvidersFor('>', query)).map(withBonus);
      return [...cmds, ...extra].sort((a, b) => b.score - a.score || a.label.localeCompare(b.label, 'fr')).slice(0, 80);
    }

    if (prefix === '#') {
      const tagItems = store.tags()
        .map(({ tag, count }) => {
          const match = fuzzy(query, tag);
          if (!match) return null;
          return withBonus({
            mruKey: `tag:${tag.toLowerCase()}`,
            kind: 'tag',
            icon: 'tag',
            label: `#${tag}`,
            ranges: match.ranges ? match.ranges.map(([a, b]) => [a + 1, b + 1]) : null,
            detail: `${count} note${count > 1 ? 's' : ''}`,
            badge: 'Étiquette',
            score: match.score + count * 0.5,
            run: () => {
              if (typeof app.universalSearch?.searchFor === 'function') app.universalSearch.searchFor(`tag:#${tag}`);
              else app.panels?.searchFor?.(`tag:#${tag}`);
            },
          });
        })
        .filter(Boolean);
      const extra = (await runProvidersFor('#', query)).map(withBonus);
      return [...tagItems, ...extra].sort((a, b) => b.score - a.score || a.label.localeCompare(b.label, 'fr')).slice(0, 80);
    }

    if (prefix === '/') {
      const results = [...(await runProvidersFor('/', query))];
      const workspaces = await fetchWorkspacesCached();
      for (const ws of workspaces) {
        const name = String(ws.name || ws.title || ws.id || 'Workspace');
        const match = fuzzy(query, name);
        if (!match) continue;
        results.push({
          mruKey: `ws:${ws.id}`,
          kind: 'workspace',
          icon: 'layers',
          label: name,
          ranges: match.ranges,
          detail: ws.active ? 'Workspace actif' : 'Basculer vers ce workspace',
          badge: 'Workspace',
          score: match.score + (ws.active ? 20 : 80),
          run: async () => {
            if (typeof app.workspaces?.switchTo === 'function') return app.workspaces.switchTo(ws.id);
            try { await api('/api/workspaces', { method: 'POST', body: { action: 'activate', id: ws.id } }); location.reload(); } catch (err) { reportError(err); }
          },
        });
      }
      for (const cmdId of ['workspace:split-row', 'workspace:split-col', 'workspace:switch']) {
        const cmd = byId.get(cmdId);
        if (!cmd || (cmd.when && !cmd.when())) continue;
        const match = fuzzy(query, cmd.name);
        if (match) {
          results.push({
            mruKey: `cmd:${cmd.id}`,
            kind: 'command',
            id: cmd.id,
            icon: 'sidebar-right',
            label: cmd.name,
            ranges: match.ranges,
            badge: 'Espace',
            score: match.score,
            run: () => run(cmd.id),
          });
        }
      }
      return results.map(withBonus).sort((a, b) => b.score - a.score).slice(0, 60);
    }

    if (prefix === '!') {
      const results = [...(await runProvidersFor('!', query))];
      const quickItems = await fetchQuickAccessCached();
      for (const qItem of quickItems) {
        const label = String(qItem.label || qItem.target || 'Accès rapide');
        const match = fuzzy(query, label) || fuzzy(query, String(qItem.target || ''));
        if (!match) continue;
        results.push({
          mruKey: `quick:${qItem.id}`,
          kind: 'quick',
          icon: qItem.kind === 'url' ? 'external' : qItem.kind === 'folder' ? 'folder' : 'file',
          label,
          ranges: fuzzy(query, label)?.ranges || null,
          detail: qItem.target || qItem.group || '',
          badge: 'Accès rapide',
          score: match.score + (qItem.pinned ? 40 : 0),
          run: () => app.quickAccess?.openItem?.(qItem) ?? api('/api/quick-access/open', { method: 'POST', body: { id: qItem.id } }).catch(reportError),
        });
      }
      if (!results.length && !query) {
        results.push({
          mruKey: 'quick:manage',
          kind: 'command',
          icon: 'plus',
          label: 'Configurer l’accès rapide…',
          detail: 'Aucun raccourci trouvé pour le moment',
          badge: 'Accès rapide',
          score: 10,
          run: () => app.quickAccess?.openAddDialog?.() || toast('Ouvrez le widget Accès rapide pour ajouter des raccourcis.'),
        });
      }
      return results.map(withBonus).sort((a, b) => b.score - a.score).slice(0, 60);
    }

    if (prefix === ':') {
      const results = [...(await runProvidersFor(':', query))];
      if (!results.length) {
        const aiPresets = [
          ['summarize', 'Résumer la note ou la sélection', 'sparkles'],
          ['organize', 'Réorganiser et structurer en Markdown', 'outline'],
          ['tasks', 'Extraire les tâches (- [ ])', 'check'],
          ['rewrite', 'Réécrire et améliorer le style', 'pencil'],
          ['custom', query ? `Demander à l’IA : « ${query} »` : 'Ouvrir l’assistant IA contextuel', 'sparkle'],
        ];
        for (const [preset, label, iconName] of aiPresets) {
          const match = query ? (fuzzy(query, label) || { score: 20, ranges: null }) : { score: 50, ranges: null };
          results.push({
            mruKey: `ai:${preset}`,
            kind: 'ai',
            icon: iconName,
            label,
            ranges: match.ranges,
            badge: 'IA',
            score: match.score,
            run: () => {
              if (typeof app.assistant?.open === 'function') return app.assistant.open(preset, preset === 'custom' ? query : '');
              return toast('Ouvrez le panneau Assistant IA pour utiliser cette action.');
            },
          });
        }
      }
      return results.map(withBonus).sort((a, b) => b.score - a.score).slice(0, 60);
    }

    // Mode "Tout" (empty prefix) with non-empty query
    const results = [];
    for (const entry of store.files.values()) {
      const name = entry.kind === 'note' ? Meta.stem(entry.path) : Meta.baseName(entry.path);
      const match = fuzzy(query, name);
      if (match) {
        results.push(withBonus({
          mruKey: `file:${entry.path}`,
          kind: entry.kind,
          path: entry.path,
          icon: itemIconForEntry(entry),
          label: name,
          ranges: match.ranges,
          detail: Meta.dirName(entry.path),
          badge: itemBadgeForEntry(entry),
          score: match.score + (entry.kind === 'note' ? 40 : entry.kind === 'board' ? 35 : 0),
        }));
      } else {
        const byPath = fuzzy(query, entry.path);
        if (byPath) {
          results.push(withBonus({
            mruKey: `file:${entry.path}`,
            kind: entry.kind,
            path: entry.path,
            icon: itemIconForEntry(entry),
            label: name,
            detail: entry.path,
            badge: itemBadgeForEntry(entry),
            score: byPath.score - 180,
          }));
        }
      }
      for (const alias of (entry.meta && entry.meta.aliases) || []) {
        const aliasMatch = fuzzy(query, alias);
        if (aliasMatch) {
          results.push(withBonus({
            mruKey: `file:${entry.path}`,
            kind: entry.kind,
            path: entry.path,
            icon: itemIconForEntry(entry),
            label: alias,
            ranges: aliasMatch.ranges,
            detail: `alias de ${name}`,
            badge: itemBadgeForEntry(entry),
            score: aliasMatch.score,
          }));
        }
      }
    }

    for (const cmd of list) {
      if (cmd.hidden || (cmd.when && !cmd.when())) continue;
      const match = fuzzy(query, cmd.name);
      if (!match) continue;
      results.push(withBonus({
        mruKey: `cmd:${cmd.id}`,
        kind: 'command',
        id: cmd.id,
        icon: cmd.icon || 'command',
        label: cmd.name,
        ranges: match.ranges,
        badge: 'Commande',
        hint: cmd.hotkey,
        score: match.score - 10,
        run: () => run(cmd.id),
      }));
    }

    const cleanTagQuery = query.replace(/^#/, '');
    if (cleanTagQuery) {
      for (const { tag, count } of store.tags()) {
        const match = fuzzy(cleanTagQuery, tag);
        if (!match) continue;
        results.push(withBonus({
          mruKey: `tag:${tag.toLowerCase()}`,
          kind: 'tag',
          icon: 'tag',
          label: `#${tag}`,
          detail: `${count} note${count > 1 ? 's' : ''}`,
          badge: 'Étiquette',
          score: match.score - 60,
          run: () => {
            if (typeof app.universalSearch?.searchFor === 'function') app.universalSearch.searchFor(`tag:#${tag}`);
            else app.panels?.searchFor?.(`tag:#${tag}`);
          },
        }));
      }
    }

    const globalProviders = await runProvidersFor('', query);
    for (const item of globalProviders) results.push(withBonus(item));

    return results.sort((a, b) => b.score - a.score).slice(0, 60);
  }

  async function draw() {
    const currentTicket = ++ticket;
    const { prefix, query } = parseModeInput(input.value);
    updatePills(prefix);

    if (!prefix && !query) {
      renderRows(buildEmptyState());
      return;
    }

    const items = await collectItems(prefix, query);
    if (currentTicket !== ticket) return;
    renderRows(items);
  }

  input.addEventListener('input', () => { index = 0; draw(); });
  input.addEventListener('keydown', (event) => {
    const selectable = selectableItems();
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (selectable.length) {
        index = (index + (event.key === 'ArrowDown' ? 1 : selectable.length - 1)) % selectable.length;
        mark();
        const active = listEl.querySelector('.palette-item.active');
        if (active) active.scrollIntoView({ block: 'nearest' });
      }
    } else if (event.key === 'Tab') {
      event.preventDefault();
      const { prefix } = parseModeInput(input.value);
      const currentIdx = activeModes.findIndex((m) => m.prefix === prefix);
      const step = event.shiftKey ? -1 : 1;
      const next = activeModes[(currentIdx + step + activeModes.length) % activeModes.length];
      applyMode(next.prefix);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (selectable[index]) executeItem(selectable[index], event);
    }
  });

  modal = openModal({
    className: 'modal-picker modal-universal-palette',
    body: h('div.picker.palette-picker', pillBar, input, listEl, h('div.picker-footer.palette-footer', footer)),
  });
  draw();
  input.focus();
  if (initialPrefix) input.setSelectionRange(input.value.length, input.value.length);
  return modal;
}

function openPalette() {
  return openUniversal('>');
}

// ------------------------------------------------------------ quick switcher
async function createNamed(name, newTab) {
  try {
    const clean = name.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\.md$/i, '');
    const body = clean.includes('/') ? { folder: Meta.dirName(clean), name: Meta.baseName(clean), exact: true } : { name: clean, exact: true, source: note() ? note().path : '' };
    const created = await api('/api/note', { method: 'POST', body });
    await app.workspace.waitFor(created.path);
    app.workspace.openPath(created.path, { newTab });
  } catch (error) { reportError(error); }
}

function openSwitcher() {
  openPicker({
    placeholder: 'Ouvrir ou créer une note…',
    footer: [h('span', h('kbd', '↵'), ' ouvrir'), h('span', h('kbd', 'Ctrl ↵'), ' nouvel onglet'), h('span', h('kbd', 'Maj ↵'), ' créer')],
    onSubmitEmpty: (name, event) => createNamed(name, event.ctrlKey),
    items: (query) => {
      const entries = [...store.files.values()];
      if (!query) {
        return entries.filter((entry) => entry.kind === 'note').sort((a, b) => b.mtime - a.mtime).slice(0, 40)
          .map((entry) => ({ label: Meta.stem(entry.path), detail: Meta.dirName(entry.path), run: (event) => app.workspace.openPath(entry.path, { newTab: event.ctrlKey }) }));
      }
      const results = [];
      for (const entry of entries) {
        const name = entry.kind === 'note' ? Meta.stem(entry.path) : Meta.baseName(entry.path);
        const match = fuzzy(query, name);
        if (match) results.push({ score: match.score + (entry.kind === 'note' ? 40 : 0), label: name, ranges: match.ranges, detail: Meta.dirName(entry.path), path: entry.path });
        else {
          const byPath = fuzzy(query, entry.path);
          if (byPath) results.push({ score: byPath.score - 200, label: name, detail: entry.path, path: entry.path });
        }
        for (const alias of (entry.meta && entry.meta.aliases) || []) {
          const aliasMatch = fuzzy(query, alias);
          if (aliasMatch) results.push({ score: aliasMatch.score, label: alias, ranges: aliasMatch.ranges, detail: `alias de ${name}`, path: entry.path });
        }
      }
      return results.sort((a, b) => b.score - a.score).slice(0, 50).map((item) => ({ ...item, run: (event) => app.workspace.openPath(item.path, { newTab: event.ctrlKey }) }));
    },
  });
}

async function openDaily() {
  try {
    const daily = await api('/api/daily', { method: 'POST', body: {} });
    await app.workspace.waitFor(daily.path);
    app.workspace.openPath(daily.path);
  } catch (error) { reportError(error); }
}

async function insertTemplate() {
  const view = note();
  if (!view) return toast('Ouvrez une note pour y insérer un modèle.');
  let templates;
  try { templates = (await api('/api/templates')).templates; } catch (error) { return reportError(error); }
  if (!templates.length) return toast(`Aucun modèle. Créez des notes dans le dossier « ${app.settings.templateFolder || 'Modèles'} ».`, { duration: 7000 });
  return openPicker({
    placeholder: 'Insérer un modèle…',
    items: (query) => templates.map((path) => ({ path, match: fuzzy(query, Meta.stem(path)) })).filter((item) => item.match).sort((a, b) => b.match.score - a.match.score)
      .map((item) => ({ label: Meta.stem(item.path), ranges: item.match.ranges, run: async () => {
        try {
          const { content } = await api('/api/template', { method: 'POST', body: { path: item.path, title: Meta.stem(view.path) } });
          const textarea = view.activeTextarea();
          if (textarea) { textarea.focus(); textarea.setRangeText(content, textarea.selectionStart, textarea.selectionEnd, 'end'); textarea.dispatchEvent(new Event('input', { bubbles: true })); }
          else { view.setContent(view.content ? `${view.content.replace(/\n*$/, '')}\n\n${content}` : content); view.render(); }
        } catch (error) { reportError(error); }
      } })),
  });
}

function format(kind) {
  const view = note();
  if (view?.mode === 'rich' && view.rich) {
    const commands = { bold: 'bold', italic: 'italic', strike: 'strikeThrough', bullet: 'insertUnorderedList', numbered: 'insertOrderedList', underline: 'underline' };
    if (commands[kind]) return view.rich.command(commands[kind]);
    if (kind === 'highlight') return view.rich.apply({ highlight: '#facc15' });
    if (/^h[1-6]$/.test(kind)) return view.rich.command('formatBlock', kind);
    if (kind === 'paragraph' || kind === 'quote') return view.rich.command('formatBlock', kind === 'quote' ? 'blockquote' : 'p');
  }
  const textarea = view && view.activeTextarea();
  if (!textarea) return toast('Placez le curseur dans le texte (mode édition) pour mettre en forme.');
  textarea.focus();
  return FORMATS[kind](textarea);
}

export function run(id) {
  const command = byId.get(id);
  if (!command || (command.when && !command.when())) return undefined;
  try { return command.run(); } catch (error) { return reportError(error); }
}

function combo(event) {
  let key = event.key;
  if (key === ' ') key = 'Space';
  if (key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey) return '?';
  if (key.length === 1) key = key.toUpperCase();
  return `${event.ctrlKey || event.metaKey ? 'Ctrl+' : ''}${event.altKey ? 'Alt+' : ''}${event.shiftKey ? 'Maj+' : ''}${key}`;
}

function onKeydown(event) {
  if (event.defaultPrevented || event.isComposing) return;
  if (event.key === 'Escape') { const modal = topModal(); if (modal) { event.preventDefault(); modal.close(); } return; }
  // AltGr shows up as Ctrl+Alt on Windows keyboards: never a shortcut.
  if (event.ctrlKey && event.altKey) return;
  // Undo and redo reach the open note wherever the focus is, except in a
  // field that has its own (search box, title, dialog).
  const key = event.key.toLowerCase();
  const board = app.workspace.activeView;
  if (board && board.type === 'board' && board.input.ownsKeys() && (event.ctrlKey || event.metaKey) && (['g', 'l', 'd', 'z', 'y', '[', ']', '0', '1'].includes(key) || ['Digit0', 'Digit1'].includes(event.code))) return;
  if ((event.ctrlKey || event.metaKey) && (key === 'z' || key === 'y') && !isTextInput(document.activeElement) && !topModal()) {
    const open = note();
    if (open && open.mode !== 'reading' && open.undoKeys(event, false)) return;
  }
  const pressed = combo(event);
  const command = list.find((item) => item.hotkey === pressed);
  if (!command) return;
  const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
  if ((plain || pressed === 'Ctrl+Maj+V') && isTextInput(document.activeElement)) return;
  if (topModal() && !['palette:open', 'palette:open-p', 'switcher:open'].includes(command.id)) return;
  if (command.when && !command.when()) return;
  event.preventDefault();
  if (topModal()) topModal().close();
  run(command.id);
}

export const commands = {
  list,
  run,
  register,
  registerProvider,
  openUniversal,
  openPalette,
  init() {
    const ws = app.workspace;
    register('note:new', 'Nouvelle note', () => app.explorer.newNote(undefined), { hotkey: 'Ctrl+N' });
    register('board:new', 'Nouveau moodboard', () => app.explorer.newBoard());
    register('switcher:open', 'Ouvrir une note (sélecteur rapide)', openSwitcher, { hotkey: 'Ctrl+O' });
    register('palette:open', 'Palette universelle', () => openUniversal(''), { hotkey: 'Ctrl+K' });
    register('palette:open-p', 'Palette universelle (alias)', () => openUniversal(''), { hotkey: 'Ctrl+P', hidden: true });
    register('search:open', 'Rechercher dans toutes les notes', () => app.panels.searchFor(''), { hotkey: 'Ctrl+Maj+F' });
    register('search:universal', 'Recherche universelle', () => {
      if (typeof app.universalSearch?.searchFor === 'function') return app.universalSearch.searchFor('');
      return app.panels.searchFor('');
    });
    register('graph:open', 'Ouvrir le graphe', () => ws.openGraph(), { hotkey: 'Ctrl+G' });
    register('daily:open', 'Ouvrir la note du jour', openDaily);
    register('template:insert', 'Insérer un modèle', insertTemplate);
    register('note:insert-image', 'Insérer une image…', () => note().chooseImages(), { when: hasNote });
    register('note:random', 'Ouvrir une note au hasard', () => {
      const current = note() && note().path;
      const pool = store.notes().filter((entry) => entry.path !== current);
      if (pool.length) ws.openPath(pool[Math.floor(Math.random() * pool.length)].path);
    });

    register('tab:new', 'Nouvel onglet', () => ws.newTab(), { hotkey: 'Ctrl+T' });
    register('tab:close', 'Fermer l’onglet', () => ws.closeActive(), { hotkey: 'Ctrl+W' });
    register('tab:next', 'Onglet suivant', () => ws.cycle(1), { hotkey: 'Ctrl+Tab' });
    register('tab:previous', 'Onglet précédent', () => ws.cycle(-1), { hotkey: 'Ctrl+Maj+Tab' });
    register('nav:back', 'Revenir en arrière', () => ws.back(), { hotkey: 'Alt+ArrowLeft' });
    register('nav:forward', 'Aller en avant', () => ws.forward(), { hotkey: 'Alt+ArrowRight' });
    register('workspace:split-row', 'Scinder le volet à droite', () => splitCurrentPane('row'));
    register('workspace:split-col', 'Scinder le volet en bas', () => splitCurrentPane('col'));
    register('workspace:switch', 'Changer de workspace', () => {
      if (app.workspaces?.pillEl?.isConnected) return app.workspaces.openMenu(app.workspaces.pillEl);
      if (typeof app.workspaces?.openManagerModal === 'function') return app.workspaces.openManagerModal();
      return openUniversal('/');
    }, { when: () => !isRemote || app.workspaces?.available !== false });

    register('view:reading', 'Basculer entre lecture et édition', () => note().toggleReading(), { hotkey: 'Ctrl+E', when: hasNote });
    register('view:source', 'Basculer le mode source', () => note().toggleSource(), { when: hasNote });
    register('note:rename', 'Renommer la note', () => note().focusTitle(), { hotkey: 'F2', when: hasNote });
    register('note:move', 'Déplacer la note vers un autre dossier', () => app.explorer.moveDialog(note().path), { when: hasNote });
    register('note:delete', 'Supprimer la note', () => note().deleteNote(), { when: hasNote });
    register('note:bookmark', 'Ajouter ou retirer des signets', () => app.panels.toggleBookmark(note().path), { when: hasNote });
    register('note:reveal', 'Afficher la note dans l’explorateur de fichiers', () => app.explorer.reveal(note().path), { when: hasNote });
    register('note:copy-link', 'Copier le lien vers la note', () => navigator.clipboard.writeText(`[[${store.linkText(note().path)}]]`).then(() => toast('Lien copié')), { when: hasNote });
    register('note:save', 'Enregistrer maintenant', () => note().flush().then(() => toast('Enregistré')), { hotkey: 'Ctrl+S', when: hasNote });

    register('floating-note:new', 'Nouvelle note flottante', () => openFloatingNoteFor(null), { when: () => !isRemote });
    register('board:pureref', 'Ouvrir en fenêtre de référence flottante', () => openPureRefFor(activeBoard()?.path), { when: () => !isRemote && !!activeBoard() });
    register('color:pick', 'Pipette couleur à l’écran', () => pickScreenColor(), { when: () => !isRemote });
    register('clipboard:open', 'Presse-papiers intelligent', () => openClipboardHistory(), { when: () => !isRemote });

    const formats = [['bold', 'Gras', 'Ctrl+B'], ['italic', 'Italique', 'Ctrl+I'], ['strike', 'Barré', 'Ctrl+Maj+X'], ['highlight', 'Surligné', 'Ctrl+Maj+H'], ['code', 'Code en ligne', ''], ['link', 'Insérer un lien Markdown', 'Ctrl+Maj+K'], ['wikilink', 'Insérer un lien interne [[…]]', ''],
      ['task', 'Basculer la case à cocher', 'Ctrl+L'], ['bullet', 'Liste à puces', ''], ['numbered', 'Liste numérotée', ''], ['quote', 'Citation', ''], ['comment', 'Commentaire %%…%%', ''],
      ['h1', 'Titre 1', ''], ['h2', 'Titre 2', ''], ['h3', 'Titre 3', ''], ['h4', 'Titre 4', ''], ['paragraph', 'Retirer le titre', '']];
    // The editor handles these shortcuts itself; they are listed for the palette.
    for (const [kind, name, hotkey] of formats) register(`format:${kind}`, `Mise en forme : ${name}`, () => format(kind), { when: hasNote, hotkey: hotkey && `${hotkey}​` });

    register('sidebar:left', 'Afficher ou masquer le panneau gauche', () => app.layout.toggle('left'));
    register('sidebar:right', 'Afficher ou masquer le panneau droit', () => app.layout.toggle('right'));
    register('panel:files', 'Afficher l’explorateur de fichiers', () => app.layout.show('left', 'files'));
    register('panel:bookmarks', 'Afficher les signets', () => app.layout.show('left', 'bookmarks'));
    register('panel:tags', 'Afficher les étiquettes', () => app.layout.show('left', 'tags'));
    register('panel:backlinks', 'Afficher les rétroliens', () => app.layout.show('right', 'backlinks'));
    register('panel:outgoing', 'Afficher les liens sortants', () => app.layout.show('right', 'outgoing'));
    register('panel:outline', 'Afficher le plan de la note', () => app.layout.show('right', 'outline'));
    register('panel:graph', 'Afficher le graphe local', () => app.layout.show('right', 'graph'));

    register('settings:open', 'Ouvrir les paramètres', () => app.settings_ui.open(), { hotkey: 'Ctrl+,' });
    register('settings:connection', 'Connexion à zaalis IDE', () => app.settings_ui.open('connection'));
    register('theme:toggle', 'Basculer entre thème clair et sombre', () => app.settings_ui.change({ theme: app.settings.theme === 'light' ? 'dark' : 'light' }));
    register('vault:switch', 'Changer de coffre', () => app.launcher.open());
    register('vault:reveal', TEXT.revealVault, () => api('/api/reveal', { method: 'POST', body: { path: '' } }).catch(reportError), { when: () => !isRemote });
    register('app:reload', 'Recharger Opale', () => ws.flushAll().then(() => location.reload()), { hotkey: 'Ctrl+R' });

    document.addEventListener('keydown', onKeydown);
  },
  hotkeys() { return list.filter((command) => command.hotkey).map((command) => ({ name: command.name, hotkey: command.hotkey.replace('​', '') })); },
};

app.commands = commands;
