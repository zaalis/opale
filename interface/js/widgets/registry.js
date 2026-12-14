// Opale — Modular widget registry & standalone floating widget window host.
import { app, h, icon, iconButton } from '../core.js';

const EXTRA_ICONS = {
  'split-right': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  'split-down': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 12h18"/>',
  detach: '<rect x="4" y="7" width="13" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2"/>',
  dashboard: '<rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="5" rx="1.5"/><rect x="13" y="10" width="8" height="11" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  inbox: '<path d="M4 4h16l2 10v6H2v-6Z"/><path d="M2 14h6l2 3h4l2-3h6"/>',
  palette: '<path d="M12 3a9 9 0 0 0 0 18c1.1 0 2-.9 2-2 0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1.1.9-2 2-2h2.4A4.6 4.6 0 0 0 21 10.8C21 6.4 17 3 12 3Z"/><circle cx="7.5" cy="10.5" r="1"/><circle cx="11" cy="7.5" r="1"/><circle cx="15.5" cy="8.5" r="1"/>',
  pipette: '<path d="m19 5-4 4m2-6 4 4-2 2-4-4Z"/><path d="M14 6 5 15l-2 6 6-2 9-9"/>',
  tasks: '<rect x="3" y="5" width="6" height="6" rx="1"/><path d="m4.5 8 1.2 1.2L8 6.8M13 8h8M3 16h6M13 16h8"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 0 1 4.9.8c0 1.7-2.4 2.2-2.4 3.7M12 17.5h.01"/>',
  drag: '<circle cx="9" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.2" fill="currentColor" stroke="none"/>',
  clipboard: '<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4V3h6v1M9 10h6M9 14h4"/>',
  sliders: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="2" fill="var(--bg-1)"/><circle cx="15" cy="12" r="2" fill="var(--bg-1)"/><circle cx="10" cy="18" r="2" fill="var(--bg-1)"/>',
  'arrow-up': '<path d="M12 19V5M6 11l6-6 6 6"/>',
  'arrow-down': '<path d="M12 5v14M6 13l6 6 6-6"/>',
};

export function uiIcon(name, size = 18) {
  if (EXTRA_ICONS[name]) {
    return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${EXTRA_ICONS[name]}</svg>`;
  }
  return icon(name, size);
}

export function ensureWorkspaceStyles() {
  if (typeof document === 'undefined') return;
  if (document.querySelector('link[href*="workspace-widgets.css"]')) return;
  document.head.append(h('link', { rel: 'stylesheet', href: '/css/workspace-widgets.css' }));
}

const registry = new Map();

export function registerWidget(definition) {
  if (!definition || typeof definition.type !== 'string' || !definition.type.trim()) {
    throw new Error('Type de widget invalide.');
  }
  if (typeof definition.mount !== 'function') {
    throw new Error(`Le widget « ${definition.type} » doit fournir une fonction mount().`);
  }
  const normalized = {
    type: definition.type.trim(),
    title: definition.title || definition.type,
    icon: definition.icon || 'dashboard',
    description: definition.description || '',
    defaultSize: {
      cols: Number(definition.defaultSize?.cols) || 4,
      rows: Number(definition.defaultSize?.rows) || 2,
    },
    minSize: {
      cols: Number(definition.minSize?.cols) || 3,
      rows: Number(definition.minSize?.rows) || 1,
    },
    defaults: definition.defaults && typeof definition.defaults === 'object' ? { ...definition.defaults } : {},
    configFields: Array.isArray(definition.configFields) ? definition.configFields : [],
    mount: definition.mount,
  };
  registry.set(normalized.type, normalized);
  return normalized;
}

export function getWidget(type) {
  return registry.get(type) || null;
}

export function hasWidget(type) {
  return registry.has(type);
}

export function listWidgets() {
  return [...registry.values()];
}

export function createWidgetHost(instance = {}, callbacks = {}) {
  return {
    id: instance.id || '',
    type: instance.type || '',
    openPath(path, options = {}) {
      if (callbacks.openPath) return callbacks.openPath(path, options);
      return app.workspace?.openPath?.(path, options);
    },
    openWeb(url, title, options = {}) {
      let safeUrl = '';
      try {
        const parsed = new URL(String(url || '').trim());
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') safeUrl = parsed.href;
      } catch {}
      if (!safeUrl) return undefined;
      if (callbacks.openWeb) return callbacks.openWeb(safeUrl, title, options);
      if (app.workspace?.openWeb) return app.workspace.openWeb(safeUrl, title, options);
      window.open(safeUrl, '_blank', 'noopener,noreferrer');
      return undefined;
    },
    openPureRef(path) {
      if (app.openPureRefWindow) return app.openPureRefWindow(path);
      return import('../pureref-window.js')
        .then((m) => m.openPureRefWindow?.(path))
        .catch(() => window.open(`/?window=pureref&path=${encodeURIComponent(path)}`, '_blank', 'width=900,height=640'));
    },
    updateConfig(patch) {
      if (callbacks.updateConfig) return callbacks.updateConfig(patch);
      return undefined;
    },
    setTitle(title) {
      if (callbacks.setTitle) return callbacks.setTitle(title);
      return undefined;
    },
  };
}

export function mountWidget(container, instance, callbacks = {}) {
  ensureWorkspaceStyles();
  const def = getWidget(instance.type);
  if (!def) {
    container.replaceChildren(h('div.widget-missing', `Widget inconnu : « ${instance.type || '?'} ».`));
    return { update() {}, destroy() {} };
  }
  const config = { ...def.defaults, ...(instance.config || {}) };
  const host = createWidgetHost(instance, callbacks);
  container.replaceChildren();
  const handle = def.mount(container, config, host) || {};
  return {
    update(nextConfig) {
      if (typeof handle.update === 'function') handle.update({ ...def.defaults, ...(nextConfig || {}) });
    },
    destroy() {
      if (typeof handle.destroy === 'function') handle.destroy();
    },
  };
}

export async function mountWidgetWindow(root, params = {}) {
  ensureWorkspaceStyles();
  // Ensure built-in widgets are registered if this window opened directly.
  await import('./builtins.js').catch(() => {});
  const type = params.type || new URLSearchParams(window.location.search).get('type') || 'recent-files';
  let config = params.config;
  if (!config) {
    const raw = new URLSearchParams(window.location.search).get('config');
    if (raw) {
      try { config = JSON.parse(raw); } catch { config = {}; }
    }
  }
  const def = getWidget(type);
  const title = params.title || new URLSearchParams(window.location.search).get('title') || def?.title || 'Widget';
  document.title = `${title} — Opale`;

  const body = h('div.widget-window-body');
  const closeBtn = iconButton('x', 'Fermer la fenêtre', () => {
    if (app.nativeBridge?.isNative) app.nativeBridge.closeWindow('self');
    else window.close();
  });
  const header = h('div.widget-window-head',
    {
      onPointerdown: (event) => {
        if (event.button === 0 && !event.target.closest('button') && app.nativeBridge?.isNative) {
          app.nativeBridge.startDrag?.();
        }
      },
    },
    h('span.widget-window-icon', { html: uiIcon(def?.icon || 'dashboard', 16) }),
    h('span.widget-window-title', title),
    closeBtn);

  const shell = h('div.widget-window', header, body);
  root.replaceChildren(shell);

  let currentConfig = { ...(config || {}) };
  const mounted = mountWidget(body, { id: 'floating', type, config: currentConfig }, {
    updateConfig(patch) {
      currentConfig = { ...currentConfig, ...patch };
    },
  });
  return {
    el: shell,
    destroy() { mounted.destroy(); },
  };
}
