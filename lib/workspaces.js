'use strict';

// Opale — Workspaces & Dashboard persistence (.opale/workspaces.json & .opale/dashboard.json).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { VaultError } = require('./vault.js');

const WORKSPACES_FILE = 'workspaces.json';
const DASHBOARD_FILE = 'dashboard.json';
const MAX_TREE_DEPTH = 12;
const MAX_TREE_NODES = 64;
const MAX_TABS_PER_GROUP = 50;
const MAX_DASHBOARD_WIDGETS = 60;

const DEFAULT_DASHBOARD_WIDGETS = Object.freeze([
  { id: 'w-recent', type: 'recent-files', title: 'Fichiers récents', colSpan: 6, rowSpan: 2, order: 0, config: { filter: 'all', limit: 10 } },
  { id: 'w-quick-note', type: 'quick-note', title: 'Note rapide', colSpan: 6, rowSpan: 2, order: 1, config: { path: '', text: '' } },
  { id: 'w-tasks', type: 'tasks', title: 'Tâches du coffre', colSpan: 4, rowSpan: 2, order: 2, config: { filter: 'open', limit: 20 } },
  { id: 'w-calendar', type: 'calendar', title: 'Calendrier', colSpan: 4, rowSpan: 2, order: 3, config: {} },
  { id: 'w-quick-access', type: 'quick-access', title: 'Accès rapide', colSpan: 4, rowSpan: 2, order: 4, config: {} },
]);

const PRESET_DEFINITIONS = Object.freeze({
  default: {
    preset: 'default',
    name: 'Défaut',
    icon: 'home',
    description: 'Espace équilibré avec tableau de bord et explorateur de fichiers.',
    tree: {
      type: 'group',
      id: 'g1',
      active: 0,
      tabs: [{ type: 'dashboard' }],
    },
    layout: {
      left: { open: true, tab: 'files', width: 280 },
      right: { open: false, tab: 'backlinks', width: 300 },
    },
    dashboard: {
      columns: 12,
      widgets: DEFAULT_DASHBOARD_WIDGETS,
    },
  },
  '3d': {
    preset: '3d',
    name: 'Création 3D',
    icon: 'layers',
    description: 'Moodboards, palettes couleurs, Drop Zone d’assets et références visuelles.',
    tree: {
      type: 'split',
      id: 's1',
      dir: 'row',
      sizes: [62, 38],
      children: [
        { type: 'group', id: 'g1', active: 0, tabs: [{ type: 'dashboard' }] },
        {
          type: 'group',
          id: 'g2',
          active: 0,
          tabs: [
            { type: 'widget', widgetType: 'palette', title: 'Palettes couleurs', config: {} },
            { type: 'widget', widgetType: 'inbox', title: 'Drop Zone', config: {} },
          ],
        },
      ],
    },
    layout: {
      left: { open: true, tab: 'files', width: 260 },
      right: { open: true, tab: 'backlinks', width: 280 },
    },
    dashboard: {
      columns: 12,
      widgets: [
        { id: 'w-board', type: 'mini-board', title: 'Moodboards', colSpan: 6, rowSpan: 2, order: 0, config: {} },
        { id: 'w-palette', type: 'palette', title: 'Couleurs & Palettes', colSpan: 6, rowSpan: 2, order: 1, config: {} },
        { id: 'w-inbox', type: 'inbox', title: 'Boîte de réception', colSpan: 6, rowSpan: 2, order: 2, config: {} },
        { id: 'w-recent', type: 'recent-files', title: 'Assets & Notes récents', colSpan: 6, rowSpan: 2, order: 3, config: { filter: 'all', limit: 8 } },
      ],
    },
  },
  dev: {
    preset: 'dev',
    name: 'Développement',
    icon: 'code',
    description: 'Bloc de code, tâches techniques, documentation web et notes côte à côte.',
    tree: {
      type: 'split',
      id: 's1',
      dir: 'row',
      sizes: [58, 42],
      children: [
        { type: 'group', id: 'g1', active: 0, tabs: [{ type: 'dashboard' }] },
        {
          type: 'group',
          id: 'g2',
          active: 0,
          tabs: [
            { type: 'widget', widgetType: 'code-pad', title: 'Bloc de code', config: { language: 'javascript', code: '' } },
            { type: 'widget', widgetType: 'tasks', title: 'Tâches', config: { filter: 'open', limit: 25 } },
          ],
        },
      ],
    },
    layout: {
      left: { open: true, tab: 'search', width: 280 },
      right: { open: true, tab: 'outline', width: 300 },
    },
    dashboard: {
      columns: 12,
      widgets: [
        { id: 'w-code', type: 'code-pad', title: 'Bloc de code', colSpan: 6, rowSpan: 2, order: 0, config: { language: 'javascript', code: '' } },
        { id: 'w-tasks', type: 'tasks', title: 'Tâches en cours', colSpan: 6, rowSpan: 2, order: 1, config: { filter: 'open', limit: 20 } },
        { id: 'w-recent', type: 'recent-files', title: 'Notes récentes', colSpan: 6, rowSpan: 2, order: 2, config: { filter: 'note', limit: 10 } },
        { id: 'w-web', type: 'web-embed', title: 'Outils & Docs Web', colSpan: 6, rowSpan: 2, order: 3, config: { url: 'https://github.com', label: 'GitHub' } },
      ],
    },
  },
  study: {
    preset: 'study',
    name: 'Études',
    icon: 'book',
    description: 'Calendrier, suivi des révisions, prise de notes rapide et raccourcis.',
    tree: {
      type: 'group',
      id: 'g1',
      active: 0,
      tabs: [{ type: 'dashboard' }],
    },
    layout: {
      left: { open: true, tab: 'files', width: 280 },
      right: { open: true, tab: 'backlinks', width: 300 },
    },
    dashboard: {
      columns: 12,
      widgets: [
        { id: 'w-calendar', type: 'calendar', title: 'Calendrier de révision', colSpan: 4, rowSpan: 2, order: 0, config: {} },
        { id: 'w-tasks', type: 'tasks', title: 'Devoirs & Tâches', colSpan: 4, rowSpan: 2, order: 1, config: { filter: 'open', limit: 20 } },
        { id: 'w-quick-note', type: 'quick-note', title: 'Bloc-notes rapide', colSpan: 4, rowSpan: 2, order: 2, config: { path: '', text: '' } },
        { id: 'w-recent', type: 'recent-files', title: 'Fiches récentes', colSpan: 6, rowSpan: 2, order: 3, config: { filter: 'note', limit: 10 } },
        { id: 'w-quick-access', type: 'quick-access', title: 'Ressources rapides', colSpan: 6, rowSpan: 2, order: 4, config: {} },
      ],
    },
  },
});

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function clamp(num, min, max, fallback) {
  const n = Number(num);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
}

function makeId(prefix = 'ws') {
  return `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
}

function atomicWriteJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), `.~${crypto.randomBytes(6).toString('hex')}.tmp`);
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(temp, file);
  } catch {
    try { fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8'); }
    finally { fs.rmSync(temp, { force: true }); }
  }
}

function readConfig(vault, name, fallback) {
  if (!vault || !vault.root) throw new VaultError('Aucun coffre ouvert.', 409, 'no-vault');
  if (typeof vault._readConfig === 'function') return vault._readConfig(name, fallback);
  const file = path.join(vault.root, '.opale', name);
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeConfig(vault, name, value) {
  if (!vault || !vault.root) throw new VaultError('Aucun coffre ouvert.', 409, 'no-vault');
  if (typeof vault._writeConfig === 'function') { vault._writeConfig(name, value); return; }
  atomicWriteJson(path.join(vault.root, '.opale', name), value);
}

function sanitizeWebUrl(rawUrl, { strict = false } = {}) {
  const url = String(rawUrl || '').trim();
  if (!url) return '';
  let parsed;
  try { parsed = new URL(url); } catch {
    if (strict) throw new VaultError('Seules les URL http:// et https:// sont autorisées.');
    return '';
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    if (strict) throw new VaultError('Seules les URL http:// et https:// sont autorisées.');
    return '';
  }
  return url;
}

function normalizeWidget(item, index, options = {}) {
  if (!item || typeof item !== 'object') return null;
  const type = String(item.type || '').trim();
  if (!type) return null;
  const config = item.config && typeof item.config === 'object' && !Array.isArray(item.config) ? cloneJson(item.config) : {};
  if (typeof config.url === 'string' && config.url.trim()) {
    const cleanUrl = sanitizeWebUrl(config.url, { strict: !!options.strict });
    if (cleanUrl) config.url = cleanUrl;
    else delete config.url;
  }
  return {
    id: String(item.id || makeId('w')).slice(0, 64),
    type: type.slice(0, 64),
    title: typeof item.title === 'string' ? item.title.slice(0, 80) : '',
    colSpan: clamp(item.colSpan, 2, 12, 4),
    rowSpan: clamp(item.rowSpan, 1, 6, 2),
    order: Number.isFinite(Number(item.order)) ? Number(item.order) : index,
    config,
  };
}

function normalizeDashboard(raw, options = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const list = (Array.isArray(source.widgets) ? source.widgets : DEFAULT_DASHBOARD_WIDGETS).slice(0, MAX_DASHBOARD_WIDGETS);
  const widgets = list.map((w, i) => normalizeWidget(w, i, options)).filter(Boolean);
  widgets.sort((a, b) => a.order - b.order);
  widgets.forEach((w, i) => { w.order = i; });
  return {
    columns: 12,
    widgets,
  };
}

function normalizeTree(node, options = {}, state = { nodes: 0, depth: 0 }) {
  if (state.depth > MAX_TREE_DEPTH || state.nodes >= MAX_TREE_NODES) {
    return null;
  }
  state.nodes += 1;
  if (!node || typeof node !== 'object') {
    return { type: 'group', id: 'g1', active: 0, tabs: [{ type: 'dashboard' }] };
  }
  if (node.type === 'split') {
    const dir = node.dir === 'col' ? 'col' : 'row';
    const rawChildren = Array.isArray(node.children) ? node.children.slice(0, 8) : [];
    const children = rawChildren
      .map((child) => normalizeTree(child, options, { nodes: state.nodes, depth: state.depth + 1 }))
      .filter(Boolean);
    if (children.length < 2) return children[0] || { type: 'group', id: 'g1', active: 0, tabs: [{ type: 'dashboard' }] };
    const rawSizes = Array.isArray(node.sizes) && node.sizes.length === children.length
      ? node.sizes.map((s) => Math.max(10, Number(s) || 50))
      : children.map(() => 100 / children.length);
    const total = rawSizes.reduce((acc, s) => acc + s, 0) || 100;
    return {
      type: 'split',
      id: String(node.id || makeId('s')),
      dir,
      sizes: rawSizes.map((s) => Number(((s / total) * 100).toFixed(2))),
      children,
    };
  }
  const tabs = (Array.isArray(node.tabs) ? node.tabs : [])
    .filter((tab) => tab && typeof tab === 'object' && typeof tab.type === 'string')
    .slice(0, MAX_TABS_PER_GROUP)
    .map((tab) => {
      const cleanUrl = tab.url ? sanitizeWebUrl(tab.url, { strict: !!options.strict }) : '';
      const config = tab.config && typeof tab.config === 'object' ? cloneJson(tab.config) : undefined;
      if (config && typeof config.url === 'string' && config.url.trim()) {
        const cleanCfgUrl = sanitizeWebUrl(config.url, { strict: !!options.strict });
        if (cleanCfgUrl) config.url = cleanCfgUrl;
        else delete config.url;
      }
      return {
        type: tab.type,
        ...(tab.path ? { path: String(tab.path) } : {}),
        ...(cleanUrl ? { url: cleanUrl } : {}),
        ...(tab.title ? { title: String(tab.title) } : {}),
        ...(tab.widgetType ? { widgetType: String(tab.widgetType) } : {}),
        ...(config ? { config } : {}),
        ...(tab.mode ? { mode: String(tab.mode) } : {}),
        ...(tab.camera && typeof tab.camera === 'object' ? { camera: cloneJson(tab.camera) } : {}),
      };
    });
  const active = tabs.length ? clamp(node.active, 0, tabs.length - 1, 0) : 0;
  return {
    type: 'group',
    id: String(node.id || makeId('g')),
    active,
    tabs,
  };
}

function buildFromPreset(presetKey, overrides = {}) {
  const key = String(presetKey || 'default').toLowerCase();
  const base = PRESET_DEFINITIONS[key];
  const now = Date.now();
  if (!base) {
    return {
      id: overrides.id || makeId('ws'),
      name: String(overrides.name || 'Nouvel espace').trim().slice(0, 60) || 'Nouvel espace',
      preset: 'blank',
      icon: overrides.icon || 'template',
      description: overrides.description || 'Espace de travail personnalisé.',
      createdAt: now,
      updatedAt: now,
      tree: normalizeTree(overrides.tree || { type: 'group', id: 'g1', active: 0, tabs: [{ type: 'dashboard' }] }, { strict: true }),
      focusedGroupId: typeof overrides.focusedGroupId === 'string' ? overrides.focusedGroupId : null,
      layout: overrides.layout && typeof overrides.layout === 'object' ? cloneJson(overrides.layout) : cloneJson(PRESET_DEFINITIONS.default.layout),
      explorer: overrides.explorer && typeof overrides.explorer === 'object' ? cloneJson(overrides.explorer) : { expanded: [], pinned: [] },
      dashboard: overrides.dashboard ? normalizeDashboard(overrides.dashboard, { strict: true }) : normalizeDashboard({ widgets: DEFAULT_DASHBOARD_WIDGETS }, { strict: true }),
    };
  }
  return {
    id: overrides.id || (key === 'default' && !overrides.forceNewId ? 'default' : makeId('ws')),
    name: String(overrides.name || base.name).trim().slice(0, 60) || base.name,
    preset: base.preset,
    icon: overrides.icon || base.icon,
    description: overrides.description || base.description,
    createdAt: now,
    updatedAt: now,
    tree: normalizeTree(overrides.tree || cloneJson(base.tree), { strict: true }),
    focusedGroupId: typeof overrides.focusedGroupId === 'string' ? overrides.focusedGroupId : null,
    layout: overrides.layout && typeof overrides.layout === 'object' ? cloneJson(overrides.layout) : cloneJson(base.layout),
    explorer: overrides.explorer && typeof overrides.explorer === 'object' ? cloneJson(overrides.explorer) : { expanded: [], pinned: [] },
    dashboard: normalizeDashboard(overrides.dashboard || cloneJson(base.dashboard), { strict: true }),
  };
}

function normalizeWorkspaceItem(item, options = {}) {
  if (!item || typeof item !== 'object') return null;
  const id = String(item.id || '').trim();
  const name = String(item.name || '').trim().slice(0, 60);
  if (!id || !name) return null;
  return {
    id,
    name,
    preset: String(item.preset || 'blank'),
    icon: String(item.icon || 'template'),
    description: typeof item.description === 'string' ? item.description.slice(0, 200) : '',
    createdAt: Number(item.createdAt) || Date.now(),
    updatedAt: Number(item.updatedAt) || Date.now(),
    tree: normalizeTree(item.tree, options),
    focusedGroupId: typeof item.focusedGroupId === 'string' ? item.focusedGroupId : null,
    layout: item.layout && typeof item.layout === 'object' ? cloneJson(item.layout) : cloneJson(PRESET_DEFINITIONS.default.layout),
    explorer: item.explorer && typeof item.explorer === 'object' ? cloneJson(item.explorer) : { expanded: [], pinned: [] },
    dashboard: item.dashboard ? normalizeDashboard(item.dashboard, options) : normalizeDashboard({ widgets: DEFAULT_DASHBOARD_WIDGETS }, options),
  };
}

const WorkspaceStore = {
  PRESETS: PRESET_DEFINITIONS,
  DEFAULT_DASHBOARD_WIDGETS,

  listPresets() {
    return Object.values(PRESET_DEFINITIONS).map((p) => ({
      preset: p.preset,
      name: p.name,
      icon: p.icon,
      description: p.description,
    }));
  },

  load(vault) {
    const raw = readConfig(vault, WORKSPACES_FILE, null);
    let items = Array.isArray(raw && raw.items) ? raw.items.map(normalizeWorkspaceItem).filter(Boolean) : [];
    if (!items.length) {
      items = [buildFromPreset('default')];
      const initial = { activeId: items[0].id, items };
      writeConfig(vault, WORKSPACES_FILE, initial);
      return { ...initial, presets: this.listPresets() };
    }
    const activeId = items.some((w) => w.id === raw.activeId) ? raw.activeId : items[0].id;
    return { activeId, items, presets: this.listPresets() };
  },

  saveAll(vault, payload) {
    const rawItems = Array.isArray(payload && payload.items) ? payload.items : [];
    const items = rawItems.map((item) => normalizeWorkspaceItem(item, { strict: true })).filter(Boolean);
    if (!items.length) throw new VaultError('Un coffre doit conserver au moins un espace de travail.');
    const activeId = items.some((w) => w.id === payload.activeId) ? payload.activeId : items[0].id;
    const saved = { activeId, items };
    writeConfig(vault, WORKSPACES_FILE, saved);
    return { ...saved, presets: this.listPresets() };
  },

  create(vault, input = {}) {
    const data = this.load(vault);
    const presetKey = input.preset ? String(input.preset).toLowerCase() : 'blank';
    if (input.preset && presetKey !== 'blank' && presetKey !== 'empty' && !PRESET_DEFINITIONS[presetKey]) {
      throw new VaultError(`Modèle d’espace de travail inconnu : « ${input.preset} ».`);
    }
    const baseName = input.name !== undefined ? String(input.name).trim() : (PRESET_DEFINITIONS[presetKey]?.name || 'Nouvel espace');
    if (!baseName) throw new VaultError('Le nom de l’espace de travail est requis.');

    // Deduplicate name cleanly if a preset is created multiple times without explicit custom name.
    let finalName = baseName.slice(0, 60);
    if (input.name === undefined) {
      const existing = new Set(data.items.map((w) => w.name.toLowerCase()));
      let idx = 1;
      while (existing.has(finalName.toLowerCase())) {
        idx += 1;
        finalName = `${baseName} ${idx}`.slice(0, 60);
      }
    }

    const state = input.state && typeof input.state === 'object' ? input.state : {};
    const created = buildFromPreset(presetKey, {
      forceNewId: true,
      name: finalName,
      icon: input.icon,
      description: input.description,
      tree: input.tree || state.tree,
      focusedGroupId: input.focusedGroupId || state.focusedGroupId,
      layout: input.layout || state.layout,
      explorer: input.explorer || state.explorer,
      dashboard: input.dashboard || state.dashboard,
    });
    const items = [...data.items, created];
    const activeId = input.activate !== false ? created.id : data.activeId;
    const saved = this.saveAll(vault, { activeId, items });
    return { created, ...saved };
  },

  update(vault, id, patch = {}) {
    const data = this.load(vault);
    const targetId = String(id || data.activeId || '');
    const index = data.items.findIndex((w) => w.id === targetId);
    if (index < 0) throw new VaultError('Espace de travail introuvable.', 404, 'missing');
    const current = data.items[index];
    const nextName = patch.name !== undefined ? String(patch.name).trim().slice(0, 60) : current.name;
    if (!nextName) throw new VaultError('Le nom de l’espace de travail est requis.');
    const updated = normalizeWorkspaceItem({
      ...current,
      name: nextName,
      icon: patch.icon !== undefined ? String(patch.icon) : current.icon,
      description: patch.description !== undefined ? String(patch.description) : current.description,
      tree: patch.tree !== undefined ? patch.tree : current.tree,
      focusedGroupId: patch.focusedGroupId !== undefined ? patch.focusedGroupId : current.focusedGroupId,
      layout: patch.layout !== undefined ? patch.layout : current.layout,
      explorer: patch.explorer !== undefined ? patch.explorer : current.explorer,
      dashboard: patch.dashboard !== undefined ? patch.dashboard : current.dashboard,
      updatedAt: Date.now(),
    }, { strict: true });
    const items = data.items.slice();
    items[index] = updated;
    const saved = this.saveAll(vault, { activeId: data.activeId, items });
    return { updated, ...saved };
  },

  activate(vault, id) {
    const data = this.load(vault);
    const target = data.items.find((w) => w.id === String(id || ''));
    if (!target) throw new VaultError('Espace de travail introuvable.', 404, 'missing');
    const saved = this.saveAll(vault, { activeId: target.id, items: data.items });
    return { active: target, ...saved };
  },

  duplicate(vault, id, name) {
    const data = this.load(vault);
    const source = data.items.find((w) => w.id === String(id || ''));
    if (!source) throw new VaultError('Espace de travail introuvable.', 404, 'missing');
    const copyName = String(name || `${source.name} (copie)`).trim().slice(0, 60) || `${source.name} (copie)`;
    const created = normalizeWorkspaceItem({
      ...cloneJson(source),
      id: makeId('ws'),
      name: copyName,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    const items = [...data.items, created];
    const saved = this.saveAll(vault, { activeId: created.id, items });
    return { created, ...saved };
  },

  remove(vault, id) {
    const data = this.load(vault);
    if (data.items.length <= 1) throw new VaultError('Impossible de supprimer le dernier espace de travail.');
    const targetId = String(id || '');
    if (!data.items.some((w) => w.id === targetId)) throw new VaultError('Espace de travail introuvable.', 404, 'missing');
    const items = data.items.filter((w) => w.id !== targetId);
    const activeId = data.activeId === targetId ? items[0].id : data.activeId;
    return this.saveAll(vault, { activeId, items });
  },

  loadDashboard(vault) {
    const raw = readConfig(vault, DASHBOARD_FILE, null);
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.widgets)) {
      return normalizeDashboard({ widgets: DEFAULT_DASHBOARD_WIDGETS });
    }
    return normalizeDashboard(raw);
  },

  saveDashboard(vault, payload) {
    const normalized = normalizeDashboard(payload, { strict: true });
    writeConfig(vault, DASHBOARD_FILE, normalized);
    return normalized;
  },
};

function registerWorkspaceRoutes(routes, { needVault, broadcast } = {}) {
  const notify = (event, payload) => {
    if (typeof broadcast === 'function') broadcast(event, payload);
  };

  routes['GET /api/workspaces'] = () => WorkspaceStore.load(needVault());

  routes['PUT /api/workspaces'] = async (ctx) => {
    const vault = needVault();
    const body = await ctx.json();
    let result;
    if (Array.isArray(body.items)) result = WorkspaceStore.saveAll(vault, body);
    else result = WorkspaceStore.update(vault, body.id, body.patch || body);
    notify('workspaces', { activeId: result.activeId });
    return result;
  };

  routes['POST /api/workspaces'] = async (ctx) => {
    const vault = needVault();
    const body = await ctx.json();
    const action = String(body.action || 'create');
    let result;
    if (action === 'activate') result = WorkspaceStore.activate(vault, body.id);
    else if (action === 'duplicate') result = WorkspaceStore.duplicate(vault, body.id, body.name);
    else if (action === 'save' || action === 'update') result = WorkspaceStore.update(vault, body.id, body.patch || body);
    else result = WorkspaceStore.create(vault, body);
    notify('workspaces', { action, activeId: result.activeId });
    return result;
  };

  routes['DELETE /api/workspaces'] = async (ctx) => {
    const vault = needVault();
    let id = ctx.query && ctx.query.get('id');
    if (!id) {
      const body = await ctx.json();
      id = body && body.id;
    }
    const result = WorkspaceStore.remove(vault, id);
    notify('workspaces', { action: 'delete', activeId: result.activeId });
    return result;
  };

  routes['GET /api/dashboard'] = () => WorkspaceStore.loadDashboard(needVault());

  routes['PUT /api/dashboard'] = async (ctx) => {
    const vault = needVault();
    const body = await ctx.json();
    const result = WorkspaceStore.saveDashboard(vault, body);
    notify('dashboard', result);
    return result;
  };

  return routes;
}

module.exports = {
  WorkspaceStore,
  registerWorkspaceRoutes,
  WORKSPACES_FILE,
  DASHBOARD_FILE,
};
