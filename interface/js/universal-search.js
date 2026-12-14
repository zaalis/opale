// Opale — universal search UI: queries notes, moodboards, files, shared
// projects, integrations (local & optional live) and tools in one place.
import { api, app, bus, debounce, fuzzy, h, highlighted, icon, Meta, openModal, reportError, toast } from './core.js';
import { store } from './store.js';
import { isRemote } from './remote.js';

const SCOPES = [
  { id: 'all', label: 'Tout' },
  { id: 'notes', label: 'Notes' },
  { id: 'boards', label: 'Moodboards' },
  { id: 'files', label: 'Fichiers' },
  { id: 'shared', label: 'Partagés' },
  { id: 'integrations', label: 'Intégrations' },
  { id: 'tools', label: 'Outils' },
];

const GROUPS = [
  { key: 'notes', label: 'Notes', icon: 'file' },
  { key: 'boards', label: 'Moodboards', icon: 'layers' },
  { key: 'files', label: 'Fichiers', icon: 'image' },
  { key: 'shared', label: 'Projets partagés', icon: 'users' },
  { key: 'integrations', label: 'Intégrations', icon: 'cloud' },
  { key: 'tools', label: 'Outils', icon: 'command' },
];

const TYPE_BADGES = {
  note: 'Note',
  board: 'Moodboard',
  file: 'Fichier',
  shared: 'Partagé',
  miro: 'Miro',
  figma: 'Figma',
  gdoc: 'Google Docs',
  quick: 'Accès rapide',
  clip: 'Presse-papiers',
  inbox: 'Boîte de réception',
};

const TYPE_ICONS = {
  note: 'file',
  board: 'layers',
  file: 'image',
  shared: 'users',
  miro: 'layers',
  figma: 'design',
  gdoc: 'book',
  quick: 'external',
  clip: 'copy',
  inbox: 'folder',
};

const HELP_CHIPS = [
  ['type:board', 'Moodboards'],
  ['type:note', 'Notes'],
  ['type:file', 'Fichiers'],
  ['type:miro', 'Miro'],
  ['type:gdoc', 'Google Docs'],
  ['tag:#', 'Étiquette'],
  ['"phrase exacte"', 'Phrase exacte'],
  ['a OR b', 'Ou logique'],
];

function safeExternalUrl(raw) {
  try {
    const parsed = new URL(String(raw || ''));
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : '';
  } catch {
    return '';
  }
}

function emptyGroups() {
  return { notes: [], boards: [], files: [], shared: [], integrations: [], tools: [] };
}

function integrationProviderOf(relPath) {
  const p = String(relPath || '');
  if (p.startsWith('Imports Miro/')) return 'miro';
  if (p.startsWith('Imports Figma/')) return 'figma';
  if (p.startsWith('Imports Google Docs/')) return 'gdoc';
  return '';
}

function extractLocalTypeFilter(query) {
  const parts = String(query || '').trim().split(/\s+/).filter(Boolean);
  const types = new Set();
  const rest = [];
  for (const part of parts) {
    const m = /^type:(.+)$/i.exec(part);
    if (m) {
      for (const t of m[1].split(',')) {
        const clean = t.trim().toLowerCase();
        if (clean) types.add(clean);
      }
    } else {
      rest.push(part);
    }
  }
  return { types, textQuery: rest.join(' ').trim() };
}

async function fallbackClientSearch(query, scope) {
  const groups = emptyGroups();
  const { types, textQuery } = extractLocalTypeFilter(query);
  const allowGroup = (groupKey, itemType) => {
    if (scope !== 'all' && scope !== groupKey) return false;
    if (types.size > 0 && !types.has(itemType)) return false;
    return true;
  };

  if (allowGroup('notes', 'note') && textQuery) {
    try {
      const noteFound = await api(`/api/search?q=${encodeURIComponent(textQuery)}&limit=100`);
      groups.notes = (noteFound.results || []).map((r) => ({
        ...r,
        type: 'note',
        title: Meta.stem(r.path),
        snippet: r.matches?.[0]?.text || r.path,
        ranges: r.matches?.[0]?.ranges || [],
      }));
    } catch {}
  }

  const needle = textQuery.replace(/^"|"$/g, '').trim();
  for (const entry of store.files.values()) {
    if (entry.kind === 'note' && allowGroup('notes', 'note') && !textQuery && types.has('note')) {
      groups.notes.push({ type: 'note', path: entry.path, title: Meta.stem(entry.path), mtime: entry.mtime, snippet: entry.path, ranges: [] });
      continue;
    }
    if (entry.kind === 'board' && allowGroup('boards', 'board')) {
      const title = Meta.stem(entry.path);
      const match = needle ? (fuzzy(needle, title) || fuzzy(needle, entry.path)) : { score: 0, ranges: [] };
      if (match) {
        groups.boards.push({
          type: 'board',
          path: entry.path,
          title,
          mtime: entry.mtime || 0,
          snippet: entry.path,
          ranges: fuzzy(needle, title)?.ranges || [],
        });
      }
    }
    if (entry.kind !== 'note' && entry.kind !== 'board' && allowGroup('files', 'file')) {
      const title = Meta.baseName(entry.path);
      const match = needle ? (fuzzy(needle, title) || fuzzy(needle, entry.path)) : { score: 0, ranges: [] };
      if (match) {
        groups.files.push({
          type: 'file',
          kind: entry.kind,
          ext: Meta.extOf(entry.path),
          path: entry.path,
          title,
          mtime: entry.mtime || 0,
          snippet: entry.path,
          ranges: fuzzy(needle, title)?.ranges || [],
        });
      }
    }
    const provider = integrationProviderOf(entry.path);
    if (provider && allowGroup('integrations', provider)) {
      const title = entry.kind === 'note' || entry.kind === 'board' ? Meta.stem(entry.path) : Meta.baseName(entry.path);
      const match = needle ? (fuzzy(needle, title) || fuzzy(needle, entry.path)) : { score: 0, ranges: [] };
      if (match) {
        groups.integrations.push({
          type: provider,
          provider,
          source: 'local',
          path: entry.path,
          title,
          mtime: entry.mtime || 0,
          snippet: entry.path,
          ranges: fuzzy(needle, title)?.ranges || [],
        });
      }
    }
  }

  const total = Object.values(groups).reduce((sum, list) => sum + list.length, 0);
  return { query, total, groups, fallback: true };
}

function itemIconFor(item) {
  if (item.type === 'file') {
    if (item.kind === 'image') return 'image';
    if (item.kind === 'pdf') return 'book';
    return 'file';
  }
  return TYPE_ICONS[item.type] || 'file';
}

function itemBadgeFor(item) {
  if (item.type === 'file' && item.ext) return item.ext.toUpperCase();
  if (item.source === 'live' && TYPE_BADGES[item.type]) return `${TYPE_BADGES[item.type]} · En ligne`;
  return TYPE_BADGES[item.type] || item.type || '';
}

function openResult(item, newTab = false) {
  if (item.type === 'quick') {
    if (item.kind === 'note' && item.target && store.has(item.target)) {
      app.workspace.openPath(item.target, { newTab });
      return;
    }
    if (isRemote) {
      if (item.target && store.has(item.target)) {
        app.workspace.openPath(item.target, { newTab });
        return;
      }
      const quickUrl = safeExternalUrl(item.url || item.target);
      if (quickUrl) {
        if (typeof app.workspace?.openWeb === 'function') app.workspace.openWeb(quickUrl, item.title || quickUrl, { newTab });
        else window.open(quickUrl, '_blank', 'noopener,noreferrer');
        return;
      }
      toast('Accès rapide disponible uniquement sur l’ordinateur.');
      return;
    }
    if (item.id) {
      if (app.quickAccess?.openItem) {
        app.quickAccess.openItem(item, { newTab });
        return;
      }
      api('/api/quick-access/open', { method: 'POST', body: { id: item.id } }).catch((error) => {
        if (item.target && store.has(item.target)) app.workspace.openPath(item.target, { newTab });
        else reportError(error);
      });
      return;
    }
  }

  if (item.type === 'clip') {
    if (item.kind === 'image' || (!item.text && !item.snippet)) {
      if (!isRemote && typeof app.clipboard?.openModal === 'function') app.clipboard.openModal();
      else toast('Presse-papiers image disponible sur l’ordinateur.');
      return;
    }
    const text = item.text || item.snippet || item.title || '';
    if (text && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => toast('Extrait copié dans le presse-papiers')).catch(() => {
        if (!isRemote && typeof app.clipboard?.openModal === 'function') app.clipboard.openModal();
      });
    } else if (!isRemote && typeof app.clipboard?.openModal === 'function') {
      app.clipboard.openModal();
    }
    return;
  }

  const external = safeExternalUrl(item.url);
  if (external && !item.path) {
    if (typeof app.workspace?.openWeb === 'function') {
      app.workspace.openWeb(external, item.title || external, { newTab });
    } else {
      window.open(external, '_blank', 'noopener,noreferrer');
    }
    return;
  }

  if (item.path) {
    if (!store.has(item.path) && !String(item.path).startsWith('@shared/')) {
      return reportError(new Error(`« ${item.path} » est introuvable.`));
    }
    const line = typeof item.line === 'number' ? item.line : item.matches?.[0]?.line;
    app.workspace.openPath(item.path, { newTab, line, elementId: item.elementId || undefined });
    return;
  }

  if (external) window.open(external, '_blank', 'noopener,noreferrer');
}

function createInstance() {
  let rootEl = null;
  let inputEl = null;
  let infoEl = null;
  let resultsEl = null;
  let liveCheckbox = null;
  let currentScope = 'all';
  let liveEnabled = false;
  let ticket = 0;
  const pillButtons = new Map();

  const scheduleSearch = debounce(() => runSearch(), 180);

  function updatePills() {
    for (const [id, btn] of pillButtons) {
      const active = id === currentScope;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  function renderHelp() {
    infoEl.textContent = '';
    const chips = HELP_CHIPS.map(([code, label]) =>
      h('button.help-row.us-help-row', {
        type: 'button',
        onClick: () => {
          const val = code.endsWith('#') ? code : `${code} `;
          inputEl.value = val;
          inputEl.focus();
          if (!code.endsWith('#')) runSearch();
        },
      }, h('code', code), h('span', label)));

    resultsEl.replaceChildren(h('div.search-help.us-help',
      h('div.help-title', 'Recherche universelle'),
      h('p.us-help-desc', 'Explorez vos notes, moodboards, fichiers, projets partagés, intégrations et outils.'),
      ...chips));
  }

  function renderGroup(def, items) {
    const list = h('div.us-group-list', items.map((item) => {
      const title = item.title || (item.path ? (Meta.kindOf(item.path) === 'note' ? Meta.stem(item.path) : Meta.baseName(item.path)) : 'Résultat');
      const detail = item.projectName
        ? `${item.projectName}${item.path ? '' : ''}`
        : (item.path ? Meta.dirName(item.path) : (item.url || ''));
      const snippetText = item.snippet && item.snippet !== title ? item.snippet : '';

      return h('div.us-item', {
        role: 'button',
        tabIndex: 0,
        title: item.path || item.url || title,
        onClick: (event) => openResult(item, event.ctrlKey || event.metaKey),
        onAuxclick: (event) => { if (event.button === 1) openResult(item, true); },
        onKeydown: (event) => {
          if (event.key === 'Enter') openResult(item, event.ctrlKey || event.metaKey);
          else if (event.key === ' ') { event.preventDefault(); openResult(item, event.ctrlKey || event.metaKey); }
        },
      },
      h('div.us-item-head',
        h('span.us-item-icon', { html: icon(itemIconFor(item), 14) }),
        h('span.us-item-title', title),
        h('span.us-badge', itemBadgeFor(item))),
      detail ? h('div.us-item-detail', detail) : null,
      snippetText
        ? h('div.us-item-snippet', item.ranges && item.ranges.length ? highlighted(snippetText, item.ranges) : snippetText)
        : null);
    }));

    const details = h('details.panel-section.us-group', { open: true },
      h('summary', h('span', def.label), h('span.count', String(items.length))),
      list);
    return details;
  }

  async function runSearch() {
    if (!inputEl) return;
    const query = inputEl.value.trim();
    if (!query) { ticket++; renderHelp(); return; }

    const currentTicket = ++ticket;
    if (isRemote && (currentScope === 'shared' || currentScope === 'tools')) {
      infoEl.textContent = currentScope === 'shared'
        ? 'La recherche de projets partagés n’est pas disponible dans cette vue.'
        : 'La recherche des outils locaux n’est pas disponible dans cette vue.';
      resultsEl.replaceChildren();
      return;
    }
    infoEl.textContent = liveEnabled ? 'Recherche locale et en ligne…' : 'Recherche en cours…';

    let data;
    if (isRemote) {
      data = await fallbackClientSearch(query, currentScope);
    } else {
      try {
        const route = `/api/search/universal?q=${encodeURIComponent(query)}&scope=${encodeURIComponent(currentScope)}&live=${liveEnabled ? '1' : '0'}`;
        data = await api(route);
      } catch (error) {
        if (error && (error.status === 404 || error.status === 501 || error.status === 403 || error.code === 'web-disabled')) {
          data = await fallbackClientSearch(query, currentScope);
        } else {
          if (currentTicket !== ticket) return;
          infoEl.textContent = error?.message || 'Erreur pendant la recherche.';
          return;
        }
      }
    }

    if (currentTicket !== ticket) return;
    const groups = data?.groups || emptyGroups();
    const sections = [];
    let total = 0;

    for (const def of GROUPS) {
      const items = Array.isArray(groups[def.key]) ? groups[def.key] : [];
      if (!items.length) continue;
      total += items.length;
      sections.push(renderGroup(def, items));
    }

    infoEl.textContent = total
      ? `${total} résultat${total > 1 ? 's' : ''}${data.fallback ? ' (mode local)' : ''}`
      : 'Aucun résultat';

    resultsEl.replaceChildren(...(sections.length
      ? sections
      : [h('div.panel-empty.us-empty', 'Aucun élément ne correspond à votre recherche.')]));
  }

  function mount(container) {
    rootEl = container;
    inputEl = h('input.text-input.us-input', {
      type: 'search',
      placeholder: 'Rechercher partout (notes, moodboards, fichiers)…',
      spellcheck: false,
      'aria-label': 'Recherche universelle',
    });
    inputEl.addEventListener('input', () => scheduleSearch());
    inputEl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        scheduleSearch.cancel();
        runSearch();
      }
    });

    const pillRow = h('div.us-pills', { role: 'group', 'aria-label': 'Filtrer par catégorie' },
      SCOPES.map((scope) => {
        const btn = h('button.us-pill', {
          type: 'button',
          'aria-pressed': String(scope.id === currentScope),
          onClick: () => {
            currentScope = scope.id;
            updatePills();
            if (inputEl.value.trim()) { scheduleSearch.cancel(); runSearch(); }
          },
        }, scope.label);
        pillButtons.set(scope.id, btn);
        return btn;
      }));

    liveCheckbox = h('input', {
      type: 'checkbox',
      checked: liveEnabled,
      onChange: () => {
        liveEnabled = !!liveCheckbox.checked;
        if (inputEl.value.trim()) { scheduleSearch.cancel(); runSearch(); }
      },
    });
    const liveToggle = h('label.us-live-toggle',
      { hidden: isRemote },
      liveCheckbox,
      h('span', 'Inclure sources en ligne'));

    infoEl = h('div.panel-info.us-info');
    resultsEl = h('div.panel-scroll.us-results');

    const wrapper = h('div.universal-search',
      h('div.us-header',
        h('div.panel-toolbar.search-bar.us-search-row', inputEl),
        pillRow,
        liveToggle),
      infoEl,
      resultsEl);

    container.replaceChildren(wrapper);
    updatePills();
    renderHelp();
  }

  return {
    get mounted() { return !!rootEl && rootEl.isConnected; },
    mount,
    searchFor(query, scope) {
      if (scope && SCOPES.some((s) => s.id === scope)) {
        currentScope = scope;
        updatePills();
      }
      if (!this.mounted) {
        const host = h('div.us-modal-host');
        mount(host);
        openModal({ title: 'Recherche universelle', className: 'modal-universal-search', body: host });
      }
      inputEl.value = String(query || '');
      inputEl.focus();
      inputEl.select();
      scheduleSearch.cancel();
      if (inputEl.value.trim()) runSearch();
      else renderHelp();
    },
    refreshIfActive() {
      if (this.mounted && inputEl && inputEl.value.trim()) runSearch();
    },
  };
}

const instance = createInstance();
bus.on('index', () => instance.refreshIfActive());

export const universalSearchUi = {
  init(container) {
    if (!container) return;
    instance.mount(container);
  },
  searchFor(query = '', scope = 'all') {
    instance.searchFor(query, scope);
  },
};

app.universalSearch = universalSearchUi;
