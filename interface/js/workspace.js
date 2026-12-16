import { fetchMedia, watchImage } from './media-loading.js';
// Opale — the central area: Split-Pane Tree, tabs per pane group, view lifecycle,
// drag-and-drop across panes, and per-tab back/forward history.
import { api, app, bus, debounce, fileUrl, h, icon, iconButton, Meta, noteTitle, reportError, showMenu } from './core.js';
import { TEXT } from './platform.js';
import { store } from './store.js';
import { NoteView } from './note.js';
import { GraphView } from './graph.js';
import { BoardView } from './board/view.js';
import { collab, isShared } from './collab/client.js';
import { SharedBoardView, SharedNoteView } from './collab/views.js';
import { DashboardView } from './dashboard.js';
import { WebPaneView } from './web-pane.js';
import { ensureWorkspaceStyles, getWidget, mountWidget, uiIcon } from './widgets/registry.js';
import { registerBuiltinWidgets } from './widgets/builtins.js';
import { workspacesUi } from './workspaces-ui.js';
import { isRemote } from './remote.js';

registerBuiltinWidgets();

let nextId = 1;
let nextNodeId = 1;

function bumpNodeIdFrom(id) {
  const match = /^[gs](\d+)$/.exec(String(id || ''));
  if (match) nextNodeId = Math.max(nextNodeId, Number(match[1]) + 1);
}

function simpleHeader(title) {
  const back = iconButton('back', 'Précédent (Alt+←)', () => workspace.back());
  const forward = iconButton('forward', 'Suivant (Alt+→)', () => workspace.forward());
  const header = h('div.view-header', h('div.view-nav', back, forward), h('div.view-crumbs', h('span.crumb.current', title)), h('div.view-actions'));
  header.update = () => { back.disabled = !workspace.canGo(-1); forward.disabled = !workspace.canGo(1); };
  return header;
}

class FileView {
  constructor(path) {
    this.type = 'file'; this.path = path;
    this.header = simpleHeader(Meta.baseName(path));
    const kind = Meta.kindOf(path); const url = fileUrl(path);
    let content;
    if (kind === 'image') content = h('div.file-stage', h('img.file-image', { src: url, alt: Meta.baseName(path) }));
    else if (kind === 'pdf') {
      content = h('iframe.file-frame', { src: url, title: Meta.baseName(path) });
      this.header.querySelector('.view-actions').append(h('button.btn.small', { type: 'button', onClick: () => import('./note-documents.js').then(m => m.editablePdfCopy(this.path)).catch(reportError) }, 'Créer une note modifiable'));
    }
    else if (kind === 'audio') content = h('div.file-stage', h('audio', { controls: true, src: url }));
    else if (kind === 'video') content = h('div.file-stage', h('video.file-video', { controls: true, src: url }));
    else if (Meta.extOf(path).toLowerCase() === 'txt') {
      this.abort = new AbortController();
      content = h('pre.file-text.media-loading', { tabIndex: 0, 'aria-label': Meta.baseName(path), 'aria-busy': 'true' }, 'Chargement du texte…');
      fetchMedia(url, { signal: this.abort.signal }).then(async response => {
        if (Number(response.headers.get('content-length')) > 8 * 1024 * 1024) throw new Error('Ce fichier dépasse 8 Mo. Téléchargez-le pour le lire.');
        const bytes = new Uint8Array(await response.arrayBuffer());
        const utf16 = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
        content.textContent = new TextDecoder(utf16).decode(bytes);
      }).catch(error => { if (error.name !== 'AbortError') content.textContent = error.message; }).finally(() => { content.classList.remove('media-loading'); content.setAttribute('aria-busy', 'false'); });
    }
    else content = h('div.empty-state', h('p', `Opale n’affiche pas les fichiers « .${Meta.extOf(path) || '?'} ».`),
      isShared(path) ? h('a.btn', { href: url, download: Meta.baseName(path) }, 'Télécharger le fichier') : h('button.btn', { type: 'button', onClick: () => api('/api/reveal', { method: 'POST', body: { path } }).catch(reportError) }, TEXT.revealItem));
    this.el = h('div.view.file-view', this.header, content);
    for (const img of content.querySelectorAll('img')) watchImage(img);
  }
  updateHeader() { this.header.update(); }
  setPath(path) { this.path = path; }
  destroy() { this.abort?.abort(); }
}

class EmptyView {
  constructor() {
    this.type = 'empty';
    this.header = simpleHeader('Nouvel onglet');
    const action = (label, hint, run) => h('button.empty-action', { type: 'button', onClick: run }, h('span', label), hint ? h('kbd', hint) : null);
    this.el = h('div.view.empty-view', this.header, h('div.empty-state',
      h('div.empty-logo', { html: '<svg viewBox="0 0 64 64" width="56" height="56" aria-hidden="true"><defs><linearGradient id="og" x1="0" y1="0" x2="1" y2="1"><stop offset="0" style="stop-color:color-mix(in srgb, var(--accent) 55%, white)"/><stop offset=".5" style="stop-color:var(--accent)"/><stop offset="1" style="stop-color:color-mix(in srgb, var(--accent) 65%, black)"/></linearGradient></defs><path d="M32 4 54 20 46 52 18 52 10 20Z" fill="url(#og)" opacity=".92"/><path d="M32 4 38 24 54 20M38 24 46 52M38 24 24 30 10 20M24 30 18 52M24 30 32 4" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="1.4" stroke-linejoin="round"/></svg>' }),
      h('div.empty-actions',
        action('Créer une note', 'Ctrl+N', () => app.commands.run('note:new')),
        action('Créer un moodboard', '', () => app.commands.run('board:new')),
        action('Ouvrir une note', 'Ctrl+O', () => app.commands.run('switcher:open')),
        action('Note du jour', '', () => app.commands.run('daily:open')),
        action('Voir le graphe', 'Ctrl+G', () => app.commands.run('graph:open')),
        action('Tableau de bord', '', () => workspace.openDashboard()),
        action('Toutes les commandes', 'Ctrl+K', () => app.commands.run('palette:open')))));
  }
  updateHeader() { this.header.update(); }
  destroy() {}
}

class WidgetPaneView {
  constructor(widgetType, config = {}, title = '') {
    this.type = 'widget';
    this.widgetType = widgetType;
    this.config = { ...(config || {}) };
    const def = getWidget(widgetType);
    this.title = title || def?.title || widgetType || 'Widget';
    this.header = simpleHeader(this.title);
    const body = h('div.widget-pane-body');
    this.el = h('div.view.widget-pane-view', this.header, body);
    this.mounted = mountWidget(body, { id: `pane-${widgetType}`, type: widgetType, config: this.config }, {
      updateConfig: (patch) => {
        Object.assign(this.config, patch || {});
        workspace.persist();
      },
    });
  }
  updateHeader() { this.header.update(); }
  destroy() { this.mounted?.destroy?.(); }
}

function entryFor(path) {
  const kind = Meta.kindOf(path);
  return { type: /^@shared\/[^/]+\/assets\//.test(path) ? 'file' : ['note', 'board'].includes(kind) ? kind : 'file', path };
}

function titleOf(entry) {
  if (!entry) return 'Nouvel onglet';
  if (entry.type === 'graph') return 'Graphe';
  if (entry.type === 'dashboard') return 'Tableau de bord';
  if (entry.type === 'web') {
    if (entry.title) return entry.title;
    try { return new URL(entry.url || '').hostname.replace(/^www\./, '') || 'Web'; } catch { return 'Web'; }
  }
  if (entry.type === 'widget') {
    return entry.title || getWidget(entry.widgetType)?.title || 'Widget';
  }
  if (entry.type === 'empty') return 'Nouvel onglet';
  if (isShared(entry.path)) return collab.titleOf(entry.path);
  return noteTitle(entry.path);
}

function iconKindOf(entry) {
  if (!entry) return 'plus';
  if (entry.type === 'graph') return 'graph';
  if (entry.type === 'dashboard') return 'dashboard';
  if (entry.type === 'web') return 'globe';
  if (entry.type === 'widget') return getWidget(entry.widgetType)?.icon || 'dashboard';
  if (entry.type === 'empty') return 'plus';
  if (entry.type === 'board') return 'template';
  if (entry.type === 'file') return 'image';
  return 'file';
}

function defaultNewTabEntry() {
  return app.settings?.openDashboardOnNewTab === true ? { type: 'dashboard' } : { type: 'empty' };
}

function serializeEntry(tab) {
  const entry = workspace.current(tab);
  if (!entry) return { type: 'empty' };
  const out = { type: entry.type };
  if (entry.path) out.path = entry.path;
  if (entry.type === 'web') {
    out.url = tab.view?.url || entry.url || '';
    out.title = tab.view?.title || entry.title || '';
  }
  if (entry.type === 'widget') {
    out.widgetType = entry.widgetType;
    out.title = entry.title || '';
    out.config = tab.view?.config ? { ...tab.view.config } : (entry.config || {});
  }
  if (tab.view?.type === 'note') out.mode = tab.view.mode;
  if (tab.view?.type === 'board') out.camera = tab.view.camera;
  return out;
}

export const workspace = {
  tree: null,
  focusedGroupId: 'g1',
  tabEls: null,
  ready: false,
  dragging: false,

  // ----------------------------------------------------------- compatibility
  get tabs() {
    return this.allGroups().flatMap((group) => group.tabs);
  },
  get activeGroup() {
    return this.findGroup(this.focusedGroupId) || this.allGroups()[0] || null;
  },
  get activeId() {
    const group = this.activeGroup;
    return group ? group.activeId : null;
  },
  set activeId(value) {
    if (value === null || value === undefined) {
      if (this.activeGroup) this.activeGroup.activeId = null;
      return;
    }
    const group = this.groupOf(value);
    if (group) {
      this.focusedGroupId = group.id;
      group.activeId = value;
    }
  },
  get active() {
    const group = this.activeGroup;
    return group ? group.tabs.find((tab) => tab.id === group.activeId) || null : null;
  },
  get activeView() { const tab = this.active; return tab ? tab.view : null; },
  get activeNote() { const view = this.activeView; return view && view.type === 'note' ? view : null; },
  get tabsEl() { return this.activeGroup?.tabsEl || null; },
  get viewsEl() { return this.activeGroup?.viewsEl || null; },

  current(tab) { return tab.history[tab.index]; },

  // --------------------------------------------------------------- lifecycle
  init(root) {
    ensureWorkspaceStyles();
    this.root = root;
    this.tabEls = new Map();
    this.tree = this.makeGroup();
    this.focusedGroupId = this.tree.id;
    this.treeEl = h('div.pane-tree');
    root.append(this.treeEl);
    this.renderTree();
    this.persist = debounce(() => this.persistNow(), 500);
    bus.on('index', (change) => this.onIndex(change));
  },

  nextUniqueNodeId(prefix = 'g') {
    let candidate;
    do {
      candidate = `${prefix}${nextNodeId++}`;
    } while (this.tree && this.findParent(candidate));
    return candidate;
  },

  makeGroup(requestedId = null) {
    let id = requestedId ? String(requestedId) : '';
    if (!id || (this.tree && this.findParent(id))) {
      id = this.nextUniqueNodeId('g');
    } else {
      bumpNodeIdFrom(id);
    }
    const tabsEl = h('div.tabs', { role: 'tablist' });
    const viewsEl = h('div.views');
    const dropOverlayEl = h('div.pane-drop-overlay', { hidden: true });
    const newBtn = iconButton('plus', 'Nouvel onglet (Ctrl+T)', () => this.newTab(group.id), '.tab-new');
    const splitRightBtn = h('button.icon-btn.tabbar-tool', {
      type: 'button',
      title: 'Scinder à droite',
      'aria-label': 'Scinder à droite',
      html: uiIcon('split-right', 16),
      onClick: () => this.splitGroup(group.id, 'row'),
    });
    const splitDownBtn = h('button.icon-btn.tabbar-tool', {
      type: 'button',
      title: 'Scinder en bas',
      'aria-label': 'Scinder en bas',
      html: uiIcon('split-down', 16),
      onClick: () => this.splitGroup(group.id, 'col'),
    });
    const detachBtn = h('button.icon-btn.tabbar-tool', {
      type: 'button',
      title: 'Détacher dans une fenêtre flottante',
      'aria-label': 'Détacher dans une fenêtre flottante',
      html: uiIcon('detach', 16),
      onClick: () => {
        const active = group.tabs.find((t) => t.id === group.activeId);
        if (active) this.detachTab(active);
      },
    });
    const closeGroupBtn = h('button.icon-btn.tabbar-close-group', {
      type: 'button',
      hidden: true,
      title: 'Fermer ce volet',
      'aria-label': 'Fermer ce volet',
      html: icon('x', 15),
      onClick: () => this.closeGroup(group.id),
    });
    const rightSidebarBtn = iconButton('sidebar-right', 'Afficher ou masquer le panneau droit', () => app.layout.toggle('right'), '.tabbar-sidebar-right');
    const workspaceSlot = h('div.tabbar-workspace-slot');

    const actionsEl = h('div.tabbar-actions',
      splitRightBtn,
      splitDownBtn,
      detachBtn,
      closeGroupBtn,
      workspaceSlot,
      rightSidebarBtn);

    const barEl = h('div.tabbar',
      tabsEl,
      newBtn,
      h('div.tabbar-space'),
      actionsEl);

    const el = h('section.pane-group', {
      dataset: { groupId: id },
      onPointerdown: () => this.focusGroup(group.id),
    }, barEl, viewsEl, dropOverlayEl);

    const group = {
      type: 'group',
      id,
      tabs: [],
      activeId: null,
      el,
      barEl,
      tabsEl,
      viewsEl,
      dropOverlayEl,
      actionsEl,
      closeGroupBtn,
      rightSidebarBtn,
      workspaceSlot,
    };
    return group;
  },

  // ------------------------------------------------------------- tree queries
  allGroups(node = this.tree, out = []) {
    if (!node) return out;
    if (node.type === 'group') out.push(node);
    else if (node.type === 'split') for (const child of node.children) this.allGroups(child, out);
    return out;
  },

  rightmostGroup(node = this.tree) {
    if (!node) return null;
    if (node.type === 'group') return node;
    const child = node.dir === 'row' ? node.children[node.children.length - 1] : node.children[0];
    return this.rightmostGroup(child);
  },

  findGroup(groupId, node = this.tree) {
    if (!node) return null;
    if (node.type === 'group') return node.id === groupId ? node : null;
    for (const child of node.children) {
      const hit = this.findGroup(groupId, child);
      if (hit) return hit;
    }
    return null;
  },

  groupOf(tabId, node = this.tree) {
    if (!node) return null;
    if (node.type === 'group') return node.tabs.some((tab) => tab.id === tabId) ? node : null;
    for (const child of node.children) {
      const hit = this.groupOf(tabId, child);
      if (hit) return hit;
    }
    return null;
  },

  findParent(targetId, node = this.tree, parent = null) {
    if (!node) return null;
    if (node.id === targetId) return { parent, index: -1, node };
    if (node.type === 'split') {
      for (let i = 0; i < node.children.length; i++) {
        if (node.children[i].id === targetId) return { parent: node, index: i, node: node.children[i] };
        const nested = this.findParent(targetId, node.children[i], node);
        if (nested) return nested;
      }
    }
    return null;
  },

  // --------------------------------------------------------------- tree DOM
  renderTree() {
    if (!this.treeEl) return;
    if (!this.tree) {
      this.tree = this.makeGroup();
      this.focusedGroupId = this.tree.id;
    }
    const buildNode = (node) => {
      if (node.type === 'group') return node.el;
      const splitEl = h(`div.pane-split.dir-${node.dir}`, { dataset: { splitId: node.id } });
      node.el = splitEl;
      node.children.forEach((child, idx) => {
        if (idx > 0) {
          splitEl.append(this.makeResizer(node, idx - 1));
        }
        const childEl = buildNode(child);
        const size = node.sizes[idx] || (100 / node.children.length);
        childEl.style.flex = `${size} 1 0%`;
        splitEl.append(childEl);
      });
      return splitEl;
    };

    const rootEl = buildNode(this.tree);
    rootEl.style.flex = '1 1 0%';
    this.treeEl.replaceChildren(rootEl);
    this.updateGroupChrome();
    this.renderTabs();
  },

  makeResizer(splitNode, index) {
    const isRow = splitNode.dir === 'row';
    const handle = h(`div.pane-resizer.${isRow ? 'is-row' : 'is-col'}`, {
      role: 'separator',
      'aria-orientation': isRow ? 'vertical' : 'horizontal',
      title: 'Glisser pour redimensionner les volets',
    });

    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const firstEl = splitNode.children[index].el;
      const secondEl = splitNode.children[index + 1].el;
      const rect1 = firstEl.getBoundingClientRect();
      const rect2 = secondEl.getBoundingClientRect();
      const totalPx = (isRow ? rect1.width + rect2.width : rect1.height + rect2.height) || 1;
      const pairPct = (splitNode.sizes[index] || 50) + (splitNode.sizes[index + 1] || 50);
      const startPos = isRow ? event.clientX : event.clientY;
      const startFirstPx = isRow ? rect1.width : rect1.height;
      const minPx = Math.min(140, totalPx * 0.2);

      document.body.classList.add(isRow ? 'resizing' : 'resizing-row');
      let frame = 0;
      let latestPos = startPos;

      const paint = () => {
        frame = 0;
        const delta = latestPos - startPos;
        const nextFirstPx = Math.max(minPx, Math.min(totalPx - minPx, startFirstPx + delta));
        const pct1 = (nextFirstPx / totalPx) * pairPct;
        const pct2 = pairPct - pct1;
        splitNode.sizes[index] = Number(pct1.toFixed(2));
        splitNode.sizes[index + 1] = Number(pct2.toFixed(2));
        firstEl.style.flex = `${splitNode.sizes[index]} 1 0%`;
        secondEl.style.flex = `${splitNode.sizes[index + 1]} 1 0%`;
      };

      const move = (e) => {
        latestPos = isRow ? e.clientX : e.clientY;
        if (!frame) frame = requestAnimationFrame(paint);
      };
      const finish = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        if (frame) { cancelAnimationFrame(frame); paint(); }
        document.body.classList.remove('resizing', 'resizing-row');
        this.persist();
        bus.emit('layout');
      };

      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
    });

    return handle;
  },

  updateGroupChrome() {
    const groups = this.allGroups();
    const multi = groups.length > 1;
    const rightMost = this.rightmostGroup();

    for (const group of groups) {
      group.el.classList.toggle('is-focused', multi && group.id === this.focusedGroupId);
      group.closeGroupBtn.hidden = !multi;
      const isRightMost = rightMost && group.id === rightMost.id;
      group.rightSidebarBtn.hidden = !isRightMost;
      if (isRightMost && workspacesUi.pillEl && group.workspaceSlot && !group.workspaceSlot.contains(workspacesUi.pillEl)) {
        group.workspaceSlot.append(workspacesUi.pillEl);
      }
      group.workspaceSlot.hidden = !isRightMost;
      const activeTab = group.tabs.find((t) => t.id === group.activeId);
      const entry = activeTab ? this.current(activeTab) : null;
      const detachEl = group.el.querySelector('.tabbar-actions button[title="Détacher dans une fenêtre flottante"]');
      if (detachEl) detachEl.hidden = isRemote;
    }
  },

  focusGroup(groupId) {
    const group = this.findGroup(groupId);
    if (!group) return;
    if (this.focusedGroupId === groupId) return;
    const prevNote = this.activeNote;
    if (prevNote && prevNote.active) prevNote.commitActive();
    this.focusedGroupId = groupId;
    this.updateGroupChrome();
    this.afterActivate();
  },

  // ------------------------------------------------------------------ views
  makeView(entry, options = {}) {
    if (isShared(entry.path) && entry.type !== 'file') {
      return entry.type === 'board' ? new SharedBoardView(entry.path, options) : new SharedNoteView(entry.path, options);
    }
    if (entry.type === 'note') return new NoteView(entry.path, options);
    if (entry.type === 'board') return new BoardView(entry.path, options);
    if (entry.type === 'graph') return new GraphView();
    if (entry.type === 'file') return new FileView(entry.path);
    if (entry.type === 'dashboard') return new DashboardView(options);
    if (entry.type === 'web') return new WebPaneView(entry.url || options.url, entry.title || options.title, options);
    if (entry.type === 'widget') return new WidgetPaneView(entry.widgetType || options.widgetType, entry.config || options.config, entry.title || options.title);
    return new EmptyView();
  },

  // Show `entry` in a tab: replaces what the tab displays.
  show(tab, entry, options = {}, record = true) {
    const group = this.groupOf(tab.id) || this.activeGroup;
    if (tab.view) {
      try { tab.view.destroy(); } catch {}
      tab.view.el.remove();
    }
    if (record) {
      tab.history.splice(tab.index + 1);
      const item = { type: entry.type };
      if (entry.path) item.path = entry.path;
      if (entry.url) item.url = entry.url;
      if (entry.title) item.title = entry.title;
      if (entry.widgetType) item.widgetType = entry.widgetType;
      if (entry.config) item.config = { ...entry.config };
      tab.history.push(item);
      tab.index = tab.history.length - 1;
    }
    tab.view = this.makeView(entry, options);
    tab.view.el.hidden = tab.id !== group.activeId;
    group.viewsEl.append(tab.view.el);
    this.updateGroupChrome();
    this.renderTabs();
    if (tab.id === group.activeId && group.id === this.focusedGroupId) this.afterActivate();
    else if (tab.id === group.activeId && tab.view.onShow) tab.view.onShow();
    this.persist();
  },

  createTab(entry, options = {}, activate = true, groupId = null) {
    let group = groupId ? this.findGroup(groupId) : this.activeGroup;
    if (!group) {
      this.tree = this.makeGroup();
      this.focusedGroupId = this.tree.id;
      this.renderTree();
      group = this.tree;
    }
    const tab = { id: nextId++, history: [], index: -1, view: null };
    group.tabs.push(tab);
    this.show(tab, entry, options);
    if (activate || group.activeId === null) this.activate(tab.id);
    return tab;
  },

  activate(id) {
    const group = this.groupOf(id);
    const tab = group ? group.tabs.find((item) => item.id === id) : null;
    if (!group || !tab) return;

    const prevGroupActive = group.tabs.find((item) => item.id === group.activeId);
    const previousNote = this.activeNote;
    if (prevGroupActive && prevGroupActive.view !== tab.view && prevGroupActive.view?.onHide) {
      prevGroupActive.view.onHide();
    }
    if (previousNote && previousNote.active && tab.view !== previousNote) previousNote.commitActive();

    this.focusedGroupId = group.id;
    group.activeId = id;
    for (const item of group.tabs) {
      if (item.view?.el) item.view.el.hidden = item.id !== id;
    }
    this.updateGroupChrome();
    this.renderTabs();
    this.afterActivate();
    this.persist();
  },

  afterActivate() {
    const tab = this.active;
    if (!tab) return;
    if (tab.view.updateHeader) tab.view.updateHeader();
    if (tab.view.onShow) tab.view.onShow();
    this.announce();
    bus.emit('active-view', tab.view);
  },

  // Window title, and what the server reports as "the note being looked at".
  announce() {
    const tab = this.active;
    if (!tab) return;
    const entry = this.current(tab);
    document.title = `${titleOf(entry)} — ${app.vault ? app.vault.name : ''} — Opale`;
    api('/api/active', { method: 'POST', body: { path: ['note', 'board'].includes(entry?.type) && !isShared(entry.path) ? entry.path : '' } }).catch(() => {});
  },

  // --------------------------------------------------------------- opening
  openPath(path, options = {}) {
    if (!store.has(path)) return reportError(new Error(`« ${path} » est introuvable.`));
    const entry = entryFor(path);
    if (options.asText) entry.type = 'note';
    const viewOptions = { mode: options.mode, subpath: options.subpath, line: options.line, focusTitle: options.focusTitle };

    const jump = (view) => {
      if (!view || view.type !== 'note') return;
      view.ready.then(() => {
        if (options.subpath) view.followAnchor(options.subpath);
        else if (typeof options.line === 'number') view.scrollToLine(options.line, true);
      });
    };

    if (options.split === 'row' || options.split === 'col') {
      const targetGroup = options.groupId ? this.findGroup(options.groupId) : this.activeGroup;
      const tab = this.splitGroup(targetGroup.id, options.split, entry, viewOptions);
      if (tab) jump(tab.view);
      return tab;
    }

    const targetGroup = options.groupId ? this.findGroup(options.groupId) : this.activeGroup;
    const active = targetGroup ? targetGroup.tabs.find((t) => t.id === targetGroup.activeId) || null : null;

    if (!options.newTab) {
      if (active && this.current(active)?.path === path && this.current(active)?.type === entry.type) {
        this.focusGroup(targetGroup.id);
        return jump(active.view);
      }
      const pool = options.groupId && targetGroup ? targetGroup.tabs : this.tabs;
      const existing = pool.find((tab) => this.current(tab)?.path === path && this.current(tab)?.type === entry.type);
      if (existing) {
        this.activate(existing.id);
        return jump(existing.view);
      }
      if (active) {
        this.focusGroup(targetGroup.id);
        return this.show(active, entry, viewOptions);
      }
    }
    return this.createTab(entry, viewOptions, !options.background, targetGroup?.id || null);
  },

  // Follow a link from a note. An unresolved link creates its note.
  async openLink({ target, subpath, path, source, newTab, split, view }) {
    if (!target && subpath && view && view.followAnchor) return view.followAnchor(subpath);
    const resolved = path && store.has(path) ? path : store.resolve(target, source);
    if (resolved) return this.openPath(resolved, { newTab, split, subpath });
    const clean = String(target || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\.md$/i, '');
    if (!clean) return undefined;
    if (isShared(source)) return collab.createLinked(source, clean, newTab);
    try {
      const body = clean.includes('/') ? { folder: Meta.dirName(clean), name: Meta.baseName(clean), exact: true } : { name: clean, source, exact: true };
      const created = await api('/api/note', { method: 'POST', body });
      await this.waitFor(created.path);
      return this.openPath(created.path, { newTab, split });
    } catch (error) { return reportError(error); }
  },

  async waitFor(path) {
    for (let i = 0; i < 40 && !store.has(path); i++) await new Promise((resolve) => setTimeout(resolve, 25));
    if (!store.has(path)) await store.load();
  },

  openGraph(options = {}) {
    if (options.split === 'row' || options.split === 'col') {
      return this.splitGroup(options.groupId || this.activeGroup.id, options.split, { type: 'graph' }, options);
    }
    const existing = this.tabs.find((tab) => this.current(tab)?.type === 'graph');
    if (existing && !options.newTab) return this.activate(existing.id);
    const active = this.active;
    if (active && this.current(active)?.type === 'empty' && !options.newTab) return this.show(active, { type: 'graph' });
    return this.createTab({ type: 'graph' }, {}, !options.background, options.groupId);
  },

  openDashboard(options = {}) {
    if (options.split === 'row' || options.split === 'col') {
      return this.splitGroup(options.groupId || this.activeGroup.id, options.split, { type: 'dashboard' }, options);
    }
    const group = options.groupId ? this.findGroup(options.groupId) : this.activeGroup;
    if (!options.newTab) {
      const pool = options.groupId && group ? group.tabs : this.tabs;
      const existing = pool.find((tab) => this.current(tab)?.type === 'dashboard');
      if (existing) return this.activate(existing.id);
      const active = group ? group.tabs.find((t) => t.id === group.activeId) : null;
      if (active && this.current(active)?.type === 'empty') return this.show(active, { type: 'dashboard' });
    }
    return this.createTab({ type: 'dashboard' }, options, !options.background, group?.id);
  },

  openWeb(url = 'https://www.figma.com', title = '', options = {}) {
    let parsed;
    try { parsed = new URL(String(url || '').trim().match(/^[a-zA-Z][a-zA-Z0-9+.-]*:/) ? String(url).trim() : `https://${String(url || '').trim()}`); } catch {}
    if (parsed?.protocol === 'http:') {
      const target = parsed.href;
      if (app.nativeBridge?.shellOpen) app.nativeBridge.shellOpen(target).catch(() => window.open(target, '_blank', 'noopener,noreferrer'));
      else window.open(target, '_blank', 'noopener,noreferrer');
      return;
    }
    if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      toast('Saisissez une adresse HTTPS valide pour l’ouvrir dans un volet.', { kind: 'error' });
      return;
    }
    url = parsed.href;
    const entry = { type: 'web', url, title };
    if (options.split === 'row' || options.split === 'col') {
      return this.splitGroup(options.groupId || this.activeGroup.id, options.split, entry, options);
    }
    return this.createTab(entry, options, !options.background, options.groupId);
  },

  openWidget(widgetType, config = {}, options = {}) {
    const entry = { type: 'widget', widgetType, config, title: options.title || '' };
    if (options.split === 'row' || options.split === 'col') {
      return this.splitGroup(options.groupId || this.activeGroup.id, options.split, entry, options);
    }
    return this.createTab(entry, options, !options.background, options.groupId);
  },

  newTab(groupId = null) {
    return this.createTab(defaultNewTabEntry(), {}, true, groupId);
  },

  // ------------------------------------------------------------- split panes
  splitActive(dir = 'row', entry = null, options = {}) {
    const group = this.activeGroup;
    if (!group) return null;
    return this.splitGroup(group.id, dir, entry, options);
  },

  splitGroup(groupId, dir = 'row', entry = null, options = {}) {
    const group = this.findGroup(groupId);
    if (!group) return null;
    const splitDir = dir === 'col' ? 'col' : 'row';
    const newGroup = this.makeGroup();

    const loc = this.findParent(group.id);
    if (!loc.parent) {
      this.tree = {
        type: 'split',
        id: this.nextUniqueNodeId('s'),
        dir: splitDir,
        sizes: [50, 50],
        children: options.insertBefore ? [newGroup, group] : [group, newGroup],
      };
    } else if (loc.parent.dir === splitDir) {
      const insertAt = options.insertBefore ? loc.index : loc.index + 1;
      const oldPct = loc.parent.sizes[loc.index] || 50;
      loc.parent.children.splice(insertAt, 0, newGroup);
      loc.parent.sizes.splice(loc.index, 1, Number((oldPct / 2).toFixed(2)), Number((oldPct / 2).toFixed(2)));
    } else {
      const wrapper = {
        type: 'split',
        id: this.nextUniqueNodeId('s'),
        dir: splitDir,
        sizes: [50, 50],
        children: options.insertBefore ? [newGroup, group] : [group, newGroup],
      };
      loc.parent.children[loc.index] = wrapper;
    }

    this.renderTree();

    let createdTab = null;
    if (!options.skipInitialTab) {
      let targetEntry = entry;
      if (!targetEntry) {
        if (options.duplicate) {
          const cur = group.tabs.find((t) => t.id === group.activeId);
          targetEntry = cur ? { ...this.current(cur) } : defaultNewTabEntry();
        } else {
          targetEntry = defaultNewTabEntry();
        }
      }
      createdTab = this.createTab(targetEntry, options, true, newGroup.id);
    } else {
      this.focusedGroupId = newGroup.id;
      this.updateGroupChrome();
    }
    this.persist();
    return createdTab;
  },

  closeGroup(groupId) {
    const groups = this.allGroups();
    const group = this.findGroup(groupId);
    if (!group) return;
    if (groups.length <= 1) {
      for (const tab of [...group.tabs]) {
        try { tab.view?.destroy(); } catch {}
        tab.view?.el?.remove();
      }
      group.tabs = [];
      group.activeId = null;
      this.newTab(group.id);
      return;
    }

    for (const tab of [...group.tabs]) {
      try { tab.view?.destroy(); } catch {}
      tab.view?.el?.remove();
      const el = this.tabEls.get(tab.id);
      if (el) { this.tabEls.delete(tab.id); el.remove(); }
    }
    group.tabs = [];

    const loc = this.findParent(group.id);
    if (loc && loc.parent) {
      const split = loc.parent;
      split.children.splice(loc.index, 1);
      const removedPct = split.sizes.splice(loc.index, 1)[0] || 0;
      if (split.sizes.length) {
        const total = split.sizes.reduce((a, b) => a + b, 0) || 1;
        split.sizes = split.sizes.map((s) => Number(((s / total) * (total + removedPct)).toFixed(2)));
      }
      if (split.children.length === 1) {
        const survivor = split.children[0];
        const grand = this.findParent(split.id);
        if (!grand.parent) this.tree = survivor;
        else grand.parent.children[grand.index] = survivor;
      }
    }

    const remaining = this.allGroups();
    if (!this.findGroup(this.focusedGroupId) && remaining.length) {
      this.focusedGroupId = remaining[0].id;
    }
    this.renderTree();
    this.afterActivate();
    this.persist();
  },

  // ------------------------------------------------------------- closing/nav
  closeTab(id) {
    const group = this.groupOf(id);
    if (!group) return;
    const at = group.tabs.findIndex((tab) => tab.id === id);
    if (at < 0) return;
    const [tab] = group.tabs.splice(at, 1);
    try { tab.view?.destroy(); } catch {}
    tab.view?.el?.remove();

    if (!group.tabs.length) {
      if (this.allGroups().length > 1) {
        this.closeGroup(group.id);
        return;
      }
      group.activeId = null;
      this.newTab(group.id);
      return;
    }

    if (group.activeId === id) {
      this.activate(group.tabs[Math.min(at, group.tabs.length - 1)].id);
    } else {
      this.renderTabs();
      this.persist();
    }
  },

  closeOthers(id) {
    const group = this.groupOf(id);
    if (!group) return;
    for (const tab of [...group.tabs]) {
      if (tab.id !== id) this.closeTab(tab.id);
    }
  },

  closeActive() {
    if (this.active) this.closeTab(this.activeId);
  },

  cycle(step) {
    const group = this.activeGroup;
    if (!group || group.tabs.length < 2) return;
    const at = group.tabs.findIndex((tab) => tab.id === group.activeId);
    this.activate(group.tabs[(at + step + group.tabs.length) % group.tabs.length].id);
  },

  canGo(step) { const tab = this.active; return !!tab && !!tab.history[tab.index + step]; },
  go(step) {
    const tab = this.active;
    if (!tab) return;
    let index = tab.index + step;
    while (tab.history[index] && tab.history[index].path && !store.has(tab.history[index].path)) index += step;
    if (!tab.history[index]) return;
    tab.index = index;
    this.show(tab, tab.history[index], {}, false);
  },
  back() { this.go(-1); },
  forward() { this.go(1); },

  // ------------------------------------------------------------- window detach
  openPureRef(path) {
    if (!path) return;
    if (app.openPureRefWindow) { app.openPureRefWindow(path); return; }
    import('./pureref-window.js')
      .then((m) => m.openPureRefWindow?.(path))
      .catch(() => window.open(`/?window=pureref&path=${encodeURIComponent(path)}`, '_blank', 'width=960,height=680'));
  },

  detachTab(tab) {
    const entry = this.current(tab);
    if (!entry) return;
    if (entry.type === 'board' && entry.path) {
      this.openPureRef(entry.path);
      return;
    }
    if (entry.type === 'note' && entry.path) {
      if (app.openFloatingNote) { app.openFloatingNote(entry.path); return; }
      import('./floating-note.js')
        .then((m) => m.openFloatingNote?.(entry.path))
        .catch(() => window.open(`/?window=note&path=${encodeURIComponent(entry.path)}`, '_blank', 'width=440,height=520'));
      return;
    }
    if (entry.type === 'widget') {
      const qs = new URLSearchParams({ window: 'widget', type: entry.widgetType || 'recent-files', title: titleOf(entry) });
      if (tab.view?.config) qs.set('config', JSON.stringify(tab.view.config));
      const url = `/?${qs.toString()}`;
      if (app.nativeBridge?.openWindow) app.nativeBridge.openWindow({ kind: 'widget', url, title: titleOf(entry), w: 460, h: 420 });
      else window.open(url, '_blank', 'width=460,height=420');
      return;
    }
    if (entry.type === 'web' && (tab.view?.url || entry.url)) {
      const target = tab.view?.url || entry.url;
      if (app.nativeBridge?.shellOpen) app.nativeBridge.shellOpen(target);
      else window.open(target, '_blank', 'noopener,noreferrer');
      return;
    }
    const url = entry.path ? `/?open=${encodeURIComponent(entry.path)}` : '/';
    if (app.nativeBridge?.openWindow) app.nativeBridge.openWindow({ kind: 'pane', url, title: titleOf(entry), w: 1000, h: 720 });
    else window.open(url, '_blank', 'width=1000,height=720');
  },

  // ------------------------------------------------------------- tab rendering
  renderTabs() {
    if (!this.tabEls) this.tabEls = new Map();
    const groups = this.allGroups();
    const alive = new Set();

    for (const group of groups) {
      const order = group.tabs.map((tab) => {
        alive.add(tab.id);
        let el = this.tabEls.get(tab.id);
        if (!el) {
          el = this.tabElement(tab);
          this.tabEls.set(tab.id, el);
          if (this.ready && group.tabsEl.offsetParent !== null) {
            el.classList.add('is-opening');
            el.addEventListener('animationend', () => el.classList.remove('is-opening'), { once: true });
          }
        }
        this.updateTab(tab, el, group);
        return el;
      });

      let cursor = group.tabsEl.firstChild;
      for (const el of order) {
        while (cursor && cursor.classList.contains('is-closing')) cursor = cursor.nextSibling;
        if (cursor === el) cursor = cursor.nextSibling;
        else group.tabsEl.insertBefore(el, cursor);
      }

      const activeEl = this.tabEls.get(group.activeId);
      if (activeEl && !this.dragging) activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }

    for (const [id, el] of this.tabEls) {
      if (alive.has(id)) continue;
      this.tabEls.delete(id);
      this.closeAnimation(el);
    }
  },

  tabElement(tab) {
    const el = h('div.tab', {
      role: 'tab', dataset: { id: String(tab.id) },
      onPointerdown: (event) => {
        if (event.button !== 0 || event.target.closest('.tab-close')) return;
        this.activate(tab.id);
        this.dragTab(event, tab.id);
      },
      onAuxclick: (event) => { if (event.button === 1) { event.preventDefault(); this.closeTab(tab.id); } },
      onContextmenu: (event) => {
        event.preventDefault();
        const group = this.groupOf(tab.id);
        const entry = this.current(tab) || {};
        showMenu(event.clientX, event.clientY, [
          { label: 'Fermer', icon: 'x', run: () => this.closeTab(tab.id), hint: 'Ctrl+W' },
          { label: 'Fermer les autres onglets', run: () => this.closeOthers(tab.id), disabled: !group || group.tabs.length < 2 },
          'separator',
          { label: 'Scinder à droite', icon: 'sidebar-right', run: () => group && this.splitGroup(group.id, 'row', entry.path ? { type: entry.type, path: entry.path } : null) },
          { label: 'Scinder en bas', icon: 'template', run: () => group && this.splitGroup(group.id, 'col', entry.path ? { type: entry.type, path: entry.path } : null) },
          !isRemote ? { label: 'Détacher en fenêtre', icon: 'external', run: () => this.detachTab(tab) } : null,
          !isRemote && entry.path && ['note', 'board'].includes(entry.type) ? {
            label: 'Historique des versions', icon: 'refresh',
            run: () => {
              if (app.history?.openFor) app.history.openFor(entry.path);
              else import('./history.js').then((m) => m.historyUi?.openFor?.(entry.path)).catch(() => {});
            },
          } : null,
          entry.path && !isRemote ? 'separator' : null,
          entry.path && !isRemote ? { label: 'Afficher dans l’explorateur de fichiers', icon: 'locate', run: () => app.explorer.reveal(entry.path) } : null,
        ]);
      },
    },
    h('span.tab-icon'),
    h('span.tab-title'),
    h('button.tab-close', { type: 'button', title: 'Fermer l’onglet', 'aria-label': 'Fermer l’onglet', html: icon('x', 13), onClick: (event) => { event.stopPropagation(); this.closeTab(tab.id); } }));
    return el;
  },

  updateTab(tab, el, group) {
    const entry = this.current(tab);
    const active = tab.id === group.activeId;
    el.classList.toggle('active', active);
    el.setAttribute('aria-selected', active ? 'true' : 'false');
    el.title = entry?.path || entry?.url || titleOf(entry);
    const kind = iconKindOf(entry);
    const iconEl = el.querySelector('.tab-icon');
    if (iconEl.dataset.kind !== kind) { iconEl.dataset.kind = kind; iconEl.innerHTML = uiIcon(kind, 14); }
    const title = titleOf(entry);
    const titleEl = el.querySelector('.tab-title');
    if (titleEl.textContent !== title) titleEl.textContent = title;
  },

  closeAnimation(el) {
    if (!el.isConnected || el.offsetParent === null || matchMedia('(prefers-reduced-motion: reduce)').matches) { el.remove(); return; }
    el.classList.add('is-closing');
    const width = el.getBoundingClientRect().width;
    const animation = el.animate([
      { maxWidth: `${width}px`, minWidth: `${width}px`, opacity: 1 },
      { maxWidth: '0px', minWidth: '0px', opacity: 0, paddingLeft: '0px', paddingRight: '0px' },
    ], { duration: 190, easing: 'cubic-bezier(.4, 0, .2, 1)' });
    animation.onfinish = () => el.remove();
    animation.oncancel = () => el.remove();
  },

  // --------------------------------------------------------------- drag & drop
  moveTabToGroup(tabId, targetGroupId, zone = 'center') {
    const sourceGroup = this.groupOf(tabId);
    const targetGroup = this.findGroup(targetGroupId);
    if (!sourceGroup || !targetGroup) return;
    const tabIndex = sourceGroup.tabs.findIndex((t) => t.id === tabId);
    if (tabIndex < 0) return;
    const tab = sourceGroup.tabs[tabIndex];

    const syncSourceActive = () => {
      if (!sourceGroup.tabs.length) return;
      for (const item of sourceGroup.tabs) {
        if (item.view?.el) item.view.el.hidden = item.id !== sourceGroup.activeId;
      }
      const nextSourceTab = sourceGroup.tabs.find((t) => t.id === sourceGroup.activeId);
      if (nextSourceTab?.view) {
        nextSourceTab.view.updateHeader?.();
        nextSourceTab.view.onShow?.();
      }
    };

    if (zone === 'center') {
      if (sourceGroup.id === targetGroup.id) return;
      sourceGroup.tabs.splice(tabIndex, 1);
      if (sourceGroup.activeId === tab.id) {
        sourceGroup.activeId = sourceGroup.tabs[Math.min(tabIndex, sourceGroup.tabs.length - 1)]?.id ?? null;
      }
      targetGroup.tabs.push(tab);
      if (tab.view?.el) targetGroup.viewsEl.append(tab.view.el);
      if (!sourceGroup.tabs.length && this.allGroups().length > 1) {
        this.closeGroup(sourceGroup.id);
      } else {
        syncSourceActive();
      }
      this.activate(tab.id);
      return;
    }

    // Edge drop: split targetGroup and move tab into the new pane.
    if (sourceGroup.id === targetGroup.id && sourceGroup.tabs.length < 2) return;
    const dir = zone === 'left' || zone === 'right' ? 'row' : 'col';
    const insertBefore = zone === 'left' || zone === 'top';
    sourceGroup.tabs.splice(tabIndex, 1);
    if (sourceGroup.activeId === tab.id) {
      sourceGroup.activeId = sourceGroup.tabs[Math.min(tabIndex, sourceGroup.tabs.length - 1)]?.id ?? null;
    }
    this.splitGroup(targetGroup.id, dir, null, { insertBefore, skipInitialTab: true });
    const groups = this.allGroups();
    // Newly created group is now focusedGroupId.
    const newGroup = this.findGroup(this.focusedGroupId);
    if (newGroup) {
      newGroup.tabs.push(tab);
      if (tab.view?.el) newGroup.viewsEl.append(tab.view.el);
      newGroup.activeId = tab.id;
    }
    if (!sourceGroup.tabs.length && this.allGroups().length > 1) {
      this.closeGroup(sourceGroup.id);
    } else {
      syncSourceActive();
    }
    this.activate(tab.id);
  },

  detectDropTarget(x, y, sourceGroup) {
    const groups = this.allGroups();
    for (const group of groups) {
      const rect = group.el.getBoundingClientRect();
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue;
      const barRect = group.barEl.getBoundingClientRect();
      if (y <= barRect.bottom + 4) {
        return group.id === sourceGroup.id ? null : { group, zone: 'center' };
      }
      const rx = (x - rect.left) / Math.max(1, rect.width);
      const ry = (y - barRect.bottom) / Math.max(1, rect.bottom - barRect.bottom);
      let zone = 'center';
      if (rx < 0.24) zone = 'left';
      else if (rx > 0.76) zone = 'right';
      else if (ry < 0.24) zone = 'top';
      else if (ry > 0.76) zone = 'bottom';
      if (zone === 'center' && group.id === sourceGroup.id) return null;
      if (zone !== 'center' && group.id === sourceGroup.id && sourceGroup.tabs.length < 2) return null;
      return { group, zone };
    }
    return null;
  },

  dragTab(event, id) {
    const sourceGroup = this.groupOf(id);
    const el = this.tabEls.get(id);
    if (!sourceGroup || !el) return;
    if (sourceGroup.tabs.length < 2 && this.allGroups().length < 2) return;

    const startX = event.clientX; const startY = event.clientY; const pointer = event.pointerId;
    let dragging = false; let elements = []; let rects = []; let from = -1; let to = -1; let offset = 0; let frame = 0;
    let lastX = startX; let lastY = startY;
    let dropTarget = null;

    const clearDropOverlays = () => {
      for (const g of this.allGroups()) {
        g.dropOverlayEl.hidden = true;
        g.dropOverlayEl.dataset.zone = '';
      }
    };

    const begin = () => {
      dragging = true; this.dragging = true;
      elements = sourceGroup.tabs.map((tab) => this.tabEls.get(tab.id));
      rects = elements.map((item) => item.getBoundingClientRect());
      from = elements.indexOf(el); to = from;
      try { el.setPointerCapture(pointer); } catch {}
      sourceGroup.tabsEl.classList.add('is-sorting');
      el.classList.add('is-dragging');
      document.body.classList.add('is-dragging-tab');
    };

    const shiftOthers = () => {
      if (elements.length < 2) return;
      const width = rects[from].width + (rects.length > 1 ? Math.max(0, rects[1].left - rects[0].right) : 0);
      elements.forEach((item, i) => {
        if (i === from) return;
        const shift = from < i && i <= to ? -width : to <= i && i < from ? width : 0;
        item.style.transform = shift ? `translateX(${shift}px)` : '';
      });
    };

    const paint = () => {
      frame = 0;
      const hit = this.detectDropTarget(lastX, lastY, sourceGroup);
      clearDropOverlays();
      dropTarget = hit;
      if (hit) {
        hit.group.dropOverlayEl.hidden = false;
        hit.group.dropOverlayEl.dataset.zone = hit.zone;
        el.style.transform = `translate(${lastX - startX}px, ${lastY - startY}px) scale(1.02)`;
        return;
      }
      if (elements.length >= 2) {
        const min = rects[0].left - rects[from].left - 6;
        const max = rects[rects.length - 1].right - rects[from].right + 6;
        offset = Math.max(min, Math.min(max, lastX - startX));
        el.style.transform = `translate(${offset}px, -2px) scale(1.035)`;
        const center = rects[from].left + rects[from].width / 2 + offset;
        let target = 0;
        rects.forEach((rect, i) => { if (i !== from && rect.left + rect.width / 2 < center) target++; });
        if (target !== to) { to = target; shiftOthers(); }
      }
    };

    const move = (e) => {
      if (e.pointerId !== pointer) return;
      lastX = e.clientX; lastY = e.clientY;
      if (!dragging) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < 5) return;
        begin();
      }
      if (!frame) frame = requestAnimationFrame(paint);
    };

    const finish = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      if (frame) cancelAnimationFrame(frame);
      clearDropOverlays();
      if (!dragging) return;
      try { el.releasePointerCapture(pointer); } catch {}

      if (dropTarget) {
        for (const item of elements) { item.style.transition = 'none'; item.style.transform = ''; }
        sourceGroup.tabsEl.classList.remove('is-sorting');
        el.classList.remove('is-dragging', 'is-landing');
        document.body.classList.remove('is-dragging-tab');
        this.dragging = false;
        this.moveTabToGroup(id, dropTarget.group.id, dropTarget.zone);
        this.persist();
        return;
      }

      const landing = to > from ? rects[to].right - rects[from].right : rects[to].left - rects[from].left;
      el.classList.add('is-landing');
      el.style.transform = `translate(${landing}px, 0) scale(1)`;
      let done = false;
      const ended = (e) => { if (e.target === el && e.propertyName === 'transform') settle(); };
      const settle = () => {
        if (done) return;
        done = true;
        el.removeEventListener('transitionend', ended);
        for (const item of elements) { item.style.transition = 'none'; item.style.transform = ''; }
        if (to !== from) sourceGroup.tabs.splice(to, 0, sourceGroup.tabs.splice(from, 1)[0]);
        this.dragging = false;
        this.renderTabs();
        void sourceGroup.tabsEl.offsetWidth;
        for (const item of elements) item.style.transition = '';
        sourceGroup.tabsEl.classList.remove('is-sorting');
        el.classList.remove('is-dragging', 'is-landing');
        document.body.classList.remove('is-dragging-tab');
        if (to !== from) this.persist();
      };
      el.addEventListener('transitionend', ended);
      setTimeout(settle, 340);
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  },

  // ------------------------------------------------------------- index sync
  onIndex(change) {
    const renamed = new Map((change.renames || []).filter((pair) => pair[2] !== 'folder').map((pair) => [pair[0], pair[1]]));
    const removed = new Set((change.removes || []).filter((path) => !renamed.has(path)));
    const upserts = new Map((change.upserts || []).map((entry) => [entry.path, entry]));
    for (const tab of [...this.tabs]) {
      for (const entry of tab.history) if (entry.path && renamed.has(entry.path)) entry.path = renamed.get(entry.path);
      const view = tab.view;
      if (!view || !view.path) continue;
      if (renamed.has(view.path)) view.setPath(renamed.get(view.path));
      if (removed.has(view.path)) {
        if (view.type === 'note') { view.saveSoon?.cancel?.(); view.saved = view.content; }
        if (view.type === 'board') { clearTimeout(view.saveTimer); view.unsaved = false; view.readOnly = true; }
        this.closeTab(tab.id);
        continue;
      }
      if (['note', 'board'].includes(view.type) && upserts.has(view.path)) view.onFileChanged(upserts.get(view.path));
    }
    this.renderTabs();
    if (this.activeView && this.activeView.updateHeader) this.activeView.updateHeader();
    if (renamed.size) { this.announce(); this.persist(); }
  },

  // ------------------------------------------------------------- persistence
  serializeTree(node = this.tree) {
    if (!node) return null;
    if (node.type === 'split') {
      return {
        type: 'split',
        id: node.id,
        dir: node.dir,
        sizes: node.sizes.slice(),
        children: node.children.map((child) => this.serializeTree(child)),
      };
    }
    const active = Math.max(0, node.tabs.findIndex((t) => t.id === node.activeId));
    return {
      type: 'group',
      id: node.id,
      active,
      tabs: node.tabs.map(serializeEntry),
    };
  },

  _applyTree(savedTree, focusedGroupId = null) {
    for (const tab of this.tabs) {
      try { tab.view?.destroy(); } catch {}
      tab.view?.el?.remove();
    }
    for (const el of this.tabEls.values()) el.remove();
    this.tabEls.clear();

    const usedIds = new Set();
    const claimId = (rawId, prefix) => {
      let id = rawId ? String(rawId) : '';
      if (!id || usedIds.has(id)) {
        do { id = `${prefix}${nextNodeId++}`; } while (usedIds.has(id));
      } else {
        bumpNodeIdFrom(id);
      }
      usedIds.add(id);
      return id;
    };

    const buildNode = (raw) => {
      if (raw && raw.type === 'split' && Array.isArray(raw.children) && raw.children.length >= 2) {
        const splitId = claimId(raw.id, 's');
        const children = raw.children.map(buildNode).filter(Boolean);
        if (children.length < 2) return children[0] || null;
        return {
          type: 'split',
          id: splitId,
          dir: raw.dir === 'col' ? 'col' : 'row',
          sizes: Array.isArray(raw.sizes) && raw.sizes.length === children.length ? raw.sizes.slice() : children.map(() => 100 / children.length),
          children,
        };
      }
      const groupId = claimId(raw?.id, 'g');
      const group = this.makeGroup(groupId);
      const rawTabs = Array.isArray(raw?.tabs) ? raw.tabs : [];
      const created = [];
      for (const item of rawTabs) {
        const entry = this.entryFromSaved(item);
        if (!entry) continue;
        const tab = { id: nextId++, history: [{ ...entry }], index: 0, view: null };
        tab.view = this.makeView(entry, { mode: item.mode, camera: item.camera });
        group.tabs.push(tab);
        created.push(tab);
      }
      if (created.length) {
        const idx = Math.max(0, Math.min(Number(raw?.active) || 0, created.length - 1));
        group.activeId = created[idx].id;
        for (const tab of created) {
          tab.view.el.hidden = tab.id !== group.activeId;
          group.viewsEl.append(tab.view.el);
        }
      }
      return group;
    };

    this.tree = null;
    this.tree = buildNode(savedTree) || this.makeGroup();
    const groups = this.allGroups();
    for (const group of groups) {
      if (!group.tabs.length) {
        const entry = defaultNewTabEntry();
        const tab = { id: nextId++, history: [entry], index: 0, view: this.makeView(entry) };
        group.tabs.push(tab);
        group.activeId = tab.id;
        tab.view.el.hidden = false;
        group.viewsEl.append(tab.view.el);
      }
    }
    this.focusedGroupId = (focusedGroupId && this.findGroup(focusedGroupId)) ? focusedGroupId : groups[0].id;
    this.renderTree();
    for (const group of groups) {
      const tab = group.tabs.find((t) => t.id === group.activeId);
      if (tab?.view?.onShow) tab.view.onShow();
    }
    this.afterActivate();
  },

  async restoreTree(savedTree, focusedGroupId = null) {
    if (this.tabs.length) await this.flushAll();
    this._applyTree(savedTree, focusedGroupId);
  },

  entryFromSaved(item) {
    if (!item || typeof item !== 'object') return null;
    if (item.type === 'graph') return { type: 'graph' };
    if (item.type === 'empty') return { type: 'empty' };
    if (item.type === 'dashboard') return { type: 'dashboard' };
    if (item.type === 'web') return { type: 'web', url: item.url || 'https://www.figma.com', title: item.title || '' };
    if (item.type === 'widget') return { type: 'widget', widgetType: item.widgetType || 'recent-files', title: item.title || '', config: item.config || {} };
    if (item.path && store.has(item.path)) {
      return item.type === 'note' ? { type: 'note', path: item.path } : entryFor(item.path);
    }
    return null;
  },

  persistNow() {
    if (!app.vault) return;
    const flatTabs = this.tabs.map(serializeEntry);
    const activeTab = this.active;
    const activeIndex = activeTab ? this.tabs.findIndex((t) => t.id === activeTab.id) : 0;
    const state = {
      tree: this.serializeTree(),
      focusedGroupId: this.focusedGroupId,
      tabs: flatTabs,
      active: activeIndex,
      layout: app.layout.state(),
      explorer: app.explorer.state(),
    };
    api('/api/workspace', { method: 'PUT', body: state, keepalive: !!app.unloading }).catch(() => {});
  },

  restore(saved, pendingOpen) {
    setTimeout(() => { this.ready = true; }, 0);

    if (saved && saved.tree) {
      this._applyTree(saved.tree, saved.focusedGroupId);
      if (pendingOpen && store.has(pendingOpen)) {
        this.openPath(pendingOpen, { newTab: this.tabs.length > 0 });
      }
      return;
    }

    // Legacy migration: { tabs, active } -> single group.
    const legacyTabs = Array.isArray(saved && saved.tabs) ? saved.tabs : [];
    const group = this.activeGroup;
    for (const item of legacyTabs) {
      const entry = this.entryFromSaved(item);
      if (!entry) continue;
      this.createTab(entry, { mode: item.mode, camera: item.camera }, false, group.id);
    }

    if (pendingOpen && store.has(pendingOpen)) {
      this.openPath(pendingOpen, { newTab: this.tabs.length > 0 });
      return;
    }

    if (!this.tabs.length) {
      const welcome = store.has('Bienvenue.md') ? 'Bienvenue.md' : null;
      if (welcome) this.createTab(entryFor(welcome));
      else this.newTab();
      return;
    }

    const wanted = group.tabs[Math.max(0, Math.min(Number(saved && saved.active) || 0, group.tabs.length - 1))];
    if (wanted) this.activate(wanted.id);
  },

  async flushAll() {
    await Promise.all(this.tabs.map((tab) => (tab.view?.flush ? tab.view.flush() : null)));
  },
};

app.workspace = workspace;
