import { isRemote } from './remote.js';
import { installMotion } from './motion.js';
// Opale — start-up: load the vault, build the window (or secondary window mode), follow server events.
import { api, app, bus, fileUrl, h, icon, iconButton, Meta, reportError, toast } from './core.js';
import { store } from './store.js';
import { layout } from './layout.js';
import { workspace } from './workspace.js';
import { explorer } from './explorer.js';
import { panels } from './panels.js';
import { commands } from './commands.js';
import { settingsUi } from './settings.js';
import { launcher } from './launcher.js';
import { uploadFile } from './editing.js';
import { droppedImageUrl, mayDropImage } from './drop-image.js';
import { syncUi } from './sync.js';
import { collab } from './collab/client.js';
import { collabUi } from './collab/ui.js';
import { nativeBridge } from './native-bridge.js';
import { docSync } from './doc-sync.js';
import { mountPureRefWindow, openPureRefWindow } from './pureref-window.js';
import { createFloatingNote, mountFloatingNoteWindow, openFloatingNote, openFloatingNotesManager } from './floating-note.js';
import { registerBuiltinWidgets } from './widgets/builtins.js';
import { mountWidgetWindow } from './widgets/registry.js';
import { workspacesUi } from './workspaces-ui.js';
import { historyUi } from './history.js';
import { clipboardUi } from './clipboard.js';
import { quickAccessUi } from './quick-access.js';
import { dropzoneUi } from './dropzone.js';
import { colorPickerUi } from './color-picker.js';
import { assistantUi, registerPaletteProvider as registerAssistantPaletteProvider } from './assistant.js';
import { universalSearchUi } from './universal-search.js';
import { openQuickGuide } from './guide.js';
import { NoteView } from './note.js';
import { BoardView } from './board/view.js';
import { GraphView } from './graph.js';
import { WebPaneView } from './web-pane.js';
import { DashboardView } from './dashboard.js';

installMotion();
const root = document.getElementById('app');

const ACTIVITY = {
  write_note: 'a écrit', append_to_note: 'a complété', edit_note: 'a modifié', set_properties: 'a mis à jour les propriétés de',
  create_folder: 'a créé le dossier', move: 'a déplacé', delete: 'a supprimé', daily_note: 'a ouvert la note du jour',
};
let lastActivityToast = 0;

function onActivity(event) {
  if (event.tool === 'connect') { toast(`${event.client || 'Un assistant'} est connecté à ce coffre`, { kind: 'agent', duration: 6000 }); return; }
  // A batch of edits should not bury the screen in messages.
  if (Date.now() - lastActivityToast < 2500) return;
  lastActivityToast = Date.now();
  const who = app.agent.client || 'L’assistant';
  if (event.tool === 'move_many') { toast(`${who} a réorganisé des fichiers`, { kind: 'agent' }); return; }
  const verb = ACTIVITY[event.tool];
  if (!verb || !event.path) return;
  const name = Meta.kindOf(event.path) === 'note' ? Meta.stem(event.path) : Meta.baseName(event.path);
  const canOpen = event.tool !== 'delete' && event.tool !== 'create_folder';
  toast(`${who} ${verb} « ${name} »`, { kind: 'agent', action: canOpen ? { label: 'Ouvrir', run: () => workspace.waitFor(event.path).then(() => workspace.openPath(event.path)) } : undefined });
}

async function refreshInboxBadge() {
  if (isRemote) return;
  try {
    const res = await api('/api/inbox?status=pending');
    layout.setInboxCount((res.items || []).length);
  } catch {}
}

function connectEvents({ secondary = false } = {}) {
  const source = new EventSource('/api/events');
  let dropped = false; let banner = null;
  source.addEventListener('hello', async () => {
    if (!dropped) return;
    dropped = false;
    if (banner) { banner.remove(); banner = null; }
    // Anything may have changed while the stream was down: reload the index.
    try { await store.load(); bus.emit('index', { upserts: [], removes: [], renames: [] }); } catch {}
  });
  source.addEventListener('fs', (event) => store.apply(JSON.parse(event.data)));
  source.addEventListener('vault', () => location.reload());
  source.addEventListener('agent', (event) => { app.agent = JSON.parse(event.data); bus.emit('agent', app.agent); });
  source.addEventListener('design', (event) => bus.emit('design-progress', JSON.parse(event.data)));
  source.addEventListener('collab', (event) => collab.onEvent(JSON.parse(event.data)));
  source.addEventListener('ai', (event) => {
    const data = JSON.parse(event.data);
    bus.emit('ai', data);
    bus.emit('ai-progress', data);
  });
  source.addEventListener('inbox', (event) => {
    const data = JSON.parse(event.data);
    bus.emit('inbox', data);
    bus.emit('inbox-changed', data);
    if (!secondary) refreshInboxBadge();
  });
  source.addEventListener('clipboard', (event) => {
    const data = JSON.parse(event.data);
    bus.emit('clipboard', data);
    bus.emit('clipboard-changed', data);
  });
  source.addEventListener('windows', (event) => bus.emit('windows', JSON.parse(event.data)));
  source.addEventListener('floating-notes', (event) => bus.emit('floating-notes', JSON.parse(event.data)));
  source.addEventListener('workspaces', (event) => bus.emit('workspaces', JSON.parse(event.data)));
  source.addEventListener('dashboard', (event) => {
    const data = JSON.parse(event.data);
    bus.emit('dashboard', data);
    bus.emit('dashboard-updated', data);
  });

  if (!secondary) {
    source.addEventListener('activity', (event) => onActivity(JSON.parse(event.data)));
    source.addEventListener('sync', (event) => syncUi.onStatus(JSON.parse(event.data)));
    source.addEventListener('phone', (event) => bus.emit('phone', JSON.parse(event.data)));
    // An assistant asks to show a note: never replace what the user is reading.
    source.addEventListener('open-note', (event) => {
      const { path } = JSON.parse(event.data);
      workspace.waitFor(path).then(() => {
        const open = workspace.tabs.find((tab) => tab.view.path === path);
        if (open) workspace.activate(open.id); else workspace.openPath(path, { newTab: true });
      });
    });
  }

  source.onerror = () => {
    if (dropped) return;
    dropped = true;
    banner = h('div.offline', 'Connexion au serveur Opale interrompue. Nouvelle tentative en cours…');
    document.body.append(banner);
  };
  return source;
}

function installFileDrop() {
  let depth = 0;
  const hasFiles = (event) => event.dataTransfer && [...event.dataTransfer.types].includes('Files');
  // While a picture is dragged over the live view, show where it will land.
  let preview = 0;
  const clearPreview = () => { cancelAnimationFrame(preview); preview = 0; document.body.classList.remove('is-dropping-note'); const note = workspace.activeNote; if (note) note.clearDropPreview(); };
  const clear = () => { depth = 0; document.body.classList.remove('is-dropping'); clearPreview(); for (const target of document.querySelectorAll('.tree.drop-target, .tree .drop-target')) target.classList.remove('drop-target'); };
  // Images dragged from browser pages can contain HTML/URL without file bytes.
  document.addEventListener('dragover', (event) => {
    if (workspace.activeNote && mayDropImage(event.dataTransfer) && !event.target.closest('.tree, .ct-drop-target, .explorer-dock-slot')) event.preventDefault();
  });
  document.addEventListener('drop', async (event) => {
    if (event.defaultPrevented || event.dataTransfer?.files.length || event.target.closest('.tree, .board-stage, .ct-drop-target, .explorer-dock-slot')) return;
    const url = droppedImageUrl(event.dataTransfer); const note = workspace.activeNote;
    if (!url || !note) return;
    if (note.project?.readOnly) { event.preventDefault(); return; }
    event.preventDefault();
    const target = note.dropTargetAt(event.clientX, event.clientY);
    try {
      const { path } = await api('/api/image-from-url', { method: 'POST', body: { url, source: note.path } });
      if (!note.shared) await workspace.waitFor(path);
      await note.insertAttachments([path], { target });
      toast('Image ajoutée à la note.');
    } catch (error) { toast(error.message || String(error), { kind: 'error' }); }
  });
  // Child views handle their own drops and may stop propagation.
  document.addEventListener('drop', clear, true);
  document.addEventListener('dragend', clear, true);
  window.addEventListener('blur', clear);
  document.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    depth++;
    document.body.classList.add('is-dropping');
  });
  document.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    const note = workspace.activeNote;
    if (!note || preview || event.target.closest('.tree, textarea, .ct-drop-target, .explorer-dock-slot')) { if (note && event.target.closest('.tree, textarea, .ct-drop-target, .explorer-dock-slot')) { note.clearDropPreview(); document.body.classList.remove('is-dropping-note'); } return; }
    const { clientX: x, clientY: y } = event;
    preview = requestAnimationFrame(() => { preview = 0; document.body.classList.toggle('is-dropping-note', note.previewDrop(x, y)); });
  });
  document.addEventListener('dragleave', (event) => {
    if (!hasFiles(event)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) { document.body.classList.remove('is-dropping'); clearPreview(); }
  });
  document.addEventListener('drop', async (event) => {
    if (!hasFiles(event)) return;
    clear();
    // The explorer and drop zone own their direct imports; a textarea owns caret insertion.
    if (event.target.closest('.tree, textarea, .ct-drop-target, .explorer-dock-slot')) return;
    event.preventDefault();
    const files = [...event.dataTransfer.files];
    if (!files.length) { toast('Déposez une image (PNG, JPEG, WebP, SVG…).', { kind: 'error' }); return; }
    const note = workspace.activeNote;
    if (!note) return explorer.importImages(files.filter((file) => file.type.startsWith('image/') || Meta.kindOf(file.name) === 'image'), explorer.targetFolder() || '');
    // Decided now, before the upload: the page may move in the meantime.
    const target = note.dropTargetAt(event.clientX, event.clientY);
    try {
      const paths = [];
      for (const file of files) paths.push(await uploadFile(file, note.path));
      await Promise.all(paths.map((path) => workspace.waitFor(path)));
      await note.insertAttachments(paths, { files, target });
      toast(`${paths.length} fichier${paths.length > 1 ? 's ajoutés' : ' ajouté'} à la note.`);
    } catch (error) { console.error(error); toast(error.message || String(error), { kind: 'error' }); }
  });
}

function buildDetachedFileView(filePath) {
  const kind = Meta.kindOf(filePath);
  const url = fileUrl(filePath);
  let body;
  if (kind === 'image') body = h('div.file-stage', h('img.file-image', { src: url, alt: Meta.baseName(filePath) }));
  else if (kind === 'pdf') body = h('iframe.file-frame', { src: url, title: Meta.baseName(filePath) });
  else if (kind === 'audio') body = h('div.file-stage', h('audio', { controls: true, src: url }));
  else if (kind === 'video') body = h('div.file-stage', h('video.file-video', { controls: true, src: url }));
  else body = h('div.empty-state', h('p', Meta.baseName(filePath)), h('a.btn', { href: `${url}&download=1`, download: Meta.baseName(filePath) }, 'Télécharger le fichier'));
  const el = h('div.view.file-view', body);
  return { type: 'file', path: filePath, el, destroy() {} };
}

async function mountDetachedWindow(host, params) {
  await store.load();
  await collab.load();

  const relPath = String(params.get('path') || '').trim();
  const webUrl = String(params.get('url') || '').trim();
  let viewType = String(params.get('type') || '').trim();
  if (!viewType) {
    if (webUrl) viewType = 'web';
    else if (relPath) {
      const kind = Meta.kindOf(relPath);
      viewType = kind === 'board' ? 'board' : kind === 'note' ? 'note' : 'file';
    } else viewType = 'graph';
  }
  const title = params.get('title')
    || (viewType === 'graph' ? 'Graphe'
      : viewType === 'dashboard' ? 'Tableau de bord'
        : viewType === 'empty' ? 'Nouvel onglet'
          : viewType === 'web' ? (webUrl || 'Page web')
            : relPath ? (Meta.kindOf(relPath) === 'note' ? Meta.stem(relPath) : Meta.baseName(relPath)) : 'Opale');
  document.title = `${title} — Opale`;

  let view;
  const openInMain = (targetPath, targetType = '', targetUrl = '', targetTitle = '') => {
    docSync.send('open-in-opale', { path: targetPath, type: targetType, url: targetUrl, title: targetTitle });
    nativeBridge.focusWindow('main').catch(() => {});
  };
  app.workspace = {
    activeView: null,
    get activeNote() { return view && view.type === 'note' ? view : null; },
    canGo: () => false,
    back: () => {},
    forward: () => {},
    persist: () => {},
    openPath: (target) => openInMain(target),
    openLink: ({ target, source }) => {
      const resolved = store.resolve(target, source) || target;
      openInMain(resolved);
    },
    waitFor: (target) => store.waitFor(target),
    flushAll: async () => view?.flush?.(),
  };

  if (viewType === 'note' && relPath) view = new NoteView(relPath);
  else if (viewType === 'board' && relPath) view = new BoardView(relPath);
  else if (viewType === 'dashboard') view = new DashboardView({});
  else if (viewType === 'graph') view = new GraphView({});
  else if (viewType === 'web') view = new WebPaneView(webUrl || 'https://www.figma.com', title);
  else if (viewType === 'empty') view = { type: 'empty', el: h('div.view.empty-view', h('div.empty-state', h('p', 'Nouvel onglet'))), destroy() {} };
  else if (viewType === 'widget') {
    registerBuiltinWidgets();
    view = await mountWidgetWindow(host, params);
    return;
  }
  else if (relPath) view = buildDetachedFileView(relPath);
  else view = new GraphView({});
  app.workspace.activeView = view;

  const reattachBtn = h('button.btn.small', {
    type: 'button',
    title: 'Réattacher cet onglet dans la fenêtre principale d’Opale',
    onClick: async () => {
      try { await view?.flush?.(); } catch {}
      openInMain(relPath, viewType, view?.url || webUrl, title);
      await nativeBridge.closeWindow('self').catch(() => window.close());
    },
  }, h('span', { html: icon('arrow-left', 14) }), 'Réattacher');

  const topbar = h('div.detached-bar', {
    style: {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '8px',
      height: '38px',
      padding: '0 10px',
      background: 'var(--bg-0)',
      borderBottom: '1px solid var(--border)',
      flexShrink: '0',
    },
  },
  h('span', { style: { fontWeight: '600', color: 'var(--text-0)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, title),
  h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
    reattachBtn,
    iconButton('x', 'Fermer', () => nativeBridge.closeWindow('self').catch(() => window.close()))));

  const body = h('div.detached-body', { style: { flex: '1', minHeight: '0', display: 'flex', flexDirection: 'column' } }, view.el);
  const shell = h('div.detached-window', { style: { height: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--bg-2)' } }, topbar, body);
  host.replaceChildren(shell);
  if (view.onShow) view.onShow();

  const offNoteSave = docSync.on('note:save', (msg) => {
    if (view?.type === 'note' && msg.path === view.path && msg.mtime !== view.mtime) view.onFileChanged?.({ path: msg.path, mtime: msg.mtime });
  });
  const offBoardSave = docSync.on('board:save', (msg) => {
    if (view?.type === 'board' && msg.path === view.path && msg.mtime !== view.mtime) view.externalChange?.();
  });

  window.addEventListener('pagehide', () => {
    app.unloading = true;
    offNoteSave();
    offBoardSave();
    view?.flush?.();
  });
}

function openDropzoneWindow() {
  if (nativeBridge.isNative) {
    return nativeBridge.openWindow({
      id: 'dropzone',
      kind: 'dropzone',
      url: '/?window=dropzone',
      title: 'Boîte de réception — Opale',
      w: 360,
      h: 480,
      topmost: true,
      skipTaskbar: true,
    });
  }
  return dropzoneUi.openModal();
}

function detachActiveTab() {
  const tab = workspace.active;
  if (!tab) return;
  const entry = workspace.current(tab);
  if (!entry) return;
  if (entry.type === 'board' && entry.path) return openPureRefWindow(entry.path).catch(reportError);
  if (entry.type === 'widget') return workspace.detachTab(tab);

  const qs = new URLSearchParams({ window: 'detached', type: entry.type });
  if (entry.path) qs.set('path', entry.path);
  if (entry.url || tab.view?.url) qs.set('url', tab.view?.url || entry.url);
  if (entry.title || tab.view?.title) qs.set('title', tab.view?.title || entry.title);
  const url = `/?${qs.toString()}`;
  if (nativeBridge.isNative) {
    return nativeBridge.openWindow({ kind: 'secondary', url, title: tab.view?.title || entry.path || 'Opale', w: 960, h: 680 });
  }
  window.open(url, '_blank', 'width=960,height=680');
  return undefined;
}

function registerMainCommands() {
  commands.register('dashboard:open', 'Ouvrir le Tableau de bord', () => workspace.openDashboard({ newTab: true }), { icon: 'dashboard' });
  commands.register('floating-note:new', 'Nouvelle note flottante', () => createFloatingNote().catch(reportError), { when: () => !isRemote, icon: 'sticky' });
  commands.register('floating-notes:manage', 'Gérer les notes flottantes', () => openFloatingNotesManager().catch(reportError), { when: () => !isRemote, icon: 'sticky' });
  commands.register('board:pureref', 'Ouvrir le moodboard en fenêtre de référence flottante', () => {
    const view = workspace.activeView;
    if (!view || view.type !== 'board' || !view.path) return toast('Ouvrez un moodboard pour lancer la fenêtre de référence flottante.');
    return openPureRefWindow(view.path).catch(reportError);
  }, { when: () => !isRemote && workspace.activeView?.type === 'board', icon: 'float' });
  commands.register('tab:detach', 'Détacher l’onglet actif dans une fenêtre', () => detachActiveTab(), { when: () => !isRemote, icon: 'detach' });
  commands.register('history:open', 'Historique des versions et corbeille', () => historyUi.openModal(workspace.activeView?.path || ''), { when: () => !isRemote, icon: 'history' });
  commands.register('clipboard:open', 'Presse-papiers intelligent', () => clipboardUi.openModal(), { when: () => !isRemote, hotkey: 'Ctrl+Maj+V', icon: 'clipboard' });
  commands.register('quick-access:open', 'Accès rapide : ajouter un raccourci', () => quickAccessUi.openAddDialog(), { when: () => !isRemote, icon: 'zap' });
  commands.register('panel:quick', 'Afficher l’Accès rapide', () => layout.show('left', 'quick'), { when: () => !isRemote, icon: 'zap' });
  commands.register('dropzone:open', 'Boîte de réception / Drop Zone flottante', () => openDropzoneWindow(), { when: () => !isRemote, icon: 'inbox' });
  commands.register('panel:inbox', 'Afficher la Boîte de réception', () => layout.show('left', 'inbox'), { when: () => !isRemote, icon: 'inbox' });
  commands.register('color:pick', 'Pipette couleur à l’écran', () => colorPickerUi.pickFromScreen().catch(reportError), { when: () => !isRemote, hotkey: 'Ctrl+Maj+C', icon: 'eyedropper' });
  commands.register('color:open', 'Color Picker & Palettes', () => colorPickerUi.open(), { icon: 'palette' });
  commands.register('guide:open', 'Guide rapide Opale', () => openQuickGuide(), { hotkey: '?', icon: 'help' });

  // Provider Ctrl+K pour retrouver rapidement les notes flottantes
  let cachedFloating = { at: 0, items: [] };
  commands.registerProvider({
    id: 'floating-notes',
    prefix: '',
    label: 'Note flottante',
    icon: 'sticky',
    priority: 15,
    async search(query) {
      if (isRemote) return [];
      const q = String(query || '').trim().toLowerCase();
      if (!q) return [];
      if (Date.now() - cachedFloating.at > 4000) {
        try {
          const res = await api('/api/floating-notes');
          cachedFloating = { at: Date.now(), items: res.notes || [] };
        } catch {
          cachedFloating = { at: Date.now(), items: cachedFloating.items };
        }
      }
      return cachedFloating.items
        .filter((item) => (item.title || '').toLowerCase().includes(q) || (item.path || '').toLowerCase().includes(q))
        .slice(0, 8)
        .map((item) => ({
          mruKey: `floating:${item.path}`,
          label: `${item.title || Meta.stem(item.path)} (flottante)`,
          detail: item.path,
          badge: 'Note flottante',
          icon: 'sticky',
          run: () => openFloatingNote(item.path).catch(reportError),
        }));
    },
  });
}

async function start() {
  await nativeBridge.init();
  docSync.init();

  let state;
  try { state = await api('/api/state'); }
  catch (error) { root.replaceChildren(h('div.fatal', h('h1', 'Opale ne répond pas'), h('p', error.message), h('button.btn.primary', { type: 'button', onClick: () => location.reload() }, 'Réessayer'))); return; }

  const params = new URLSearchParams(location.search);
  const windowMode = params.get('window') || params.get('view');

  app.version = state.version;
  app.drive = state.drive;
  app.vaultSessionId = state.vaultSessionId || null;
  if (!state.vault) {
    document.title = 'Opale';
    if (windowMode) {
      root.replaceChildren(h('div.empty-state', h('p', 'Aucun coffre ouvert dans Opale.')));
      return;
    }
    launcher.showFull(state, root);
    return;
  }

  app.vault = state.vault;
  app.settings = state.settings || {};
  app.bookmarks = state.bookmarks || [];
  app.snippets = state.snippets || '';
  app.agent = state.agent || {};
  settingsUi.apply();

  // --------------------------------------------------- secondary window modes
  if (windowMode === 'pureref') {
    connectEvents({ secondary: true });
    await mountPureRefWindow(root, params);
    const shell = root.querySelector('.pureref-shell');
    if (shell && typeof MutationObserver === 'function') {
      const emitState = () => docSync.send('window:clickthrough', { windowId: nativeBridge.windowId, clickThrough: shell.classList.contains('is-clickthrough') });
      new MutationObserver(emitState).observe(shell, { attributes: true, attributeFilter: ['class'] });
    }
    return;
  }

  if (windowMode === 'sticky' || windowMode === 'floating-note') {
    await store.load();
    connectEvents({ secondary: true });
    await mountFloatingNoteWindow(root, params);
    return;
  }

  if (windowMode === 'dropzone') {
    await store.load();
    connectEvents({ secondary: true });
    dropzoneUi.init();
    dropzoneUi.mountFloatingWindow(root, params);
    return;
  }

  if (windowMode === 'widget') {
    registerBuiltinWidgets();
    await store.load();
    connectEvents({ secondary: true });
    await mountWidgetWindow(root, params);
    return;
  }

  if (windowMode === 'detached') {
    connectEvents({ secondary: true });
    await mountDetachedWindow(root, params);
    return;
  }

  // ------------------------------------------------------- main window boot
  registerBuiltinWidgets();
  await store.load();

  layout.init(root);
  layout.setInboxCount(state.inboxCount || 0);
  workspace.init(layout.main);
  explorer.init(layout.sides.left.panes.files);
  if (!isRemote) layout.mountExplorerDock(dropzoneUi);
  collabUi.init(explorer.el);
  panels.init(layout.sides.left.panes, layout.sides.right.panes);
  commands.init();

  app.workspaces = workspacesUi;
  app.openFloatingNote = openFloatingNote;
  app.createFloatingNote = createFloatingNote;
  app.openPureRefWindow = openPureRefWindow;

  registerMainCommands();
  workspacesUi.init().catch(() => {});
  historyUi.init(layout.sides.right.panes.history);
  clipboardUi.init();
  quickAccessUi.init(layout.sides.left.panes.quick);
  dropzoneUi.init(layout.sides.left.panes.inbox);
  colorPickerUi.init();
  assistantUi.init(layout.sides.right.panes.ai);
  if (!isRemote) registerAssistantPaletteProvider(commands);

  const saved = state.workspace || {};
  layout.restore(saved.layout);
  layout.setVault(app.vault);
  explorer.restore(saved.explorer);
  // Shared projects first, so that their tabs come back too.
  await collab.load();

  const openParam = params.get('open') || '';
  const initialOpen = state.pendingOpen || openParam;
  workspace.restore(saved, initialOpen);

  const hadSavedTabs = !!(saved.tree || (Array.isArray(saved.tabs) && saved.tabs.length));
  if (!hadSavedTabs && !initialOpen && app.settings.openDashboardOnNewTab === true) {
    if (workspace.activeView?.type !== 'dashboard') {
      workspace.openDashboard({ newTab: workspace.tabs.length > 0 });
    }
  }

  panels.renderTags();
  panels.renderBookmarks();
  panels.refreshRight();
  layout.updateAgent();
  layout.updateStatus();
  installFileDrop();
  collabUi.start();

  // Sync native clipboard monitor & global hotkeys.
  if (nativeBridge.isNative) {
    nativeBridge.setClipboardMonitor(!!app.settings.clipboardMonitor).catch(() => {});
  }
  const clickThroughWindows = new Set();
  const refreshClickThroughPill = async () => {
    if (nativeBridge.isNative) {
      try {
        const wins = await nativeBridge.listWindows();
        layout.setClickThroughLocked(wins.some((w) => w.clickThrough));
        return;
      } catch {}
    }
    layout.setClickThroughLocked(clickThroughWindows.size > 0);
  };

  nativeBridge.on('hotkey:triggered', (payload) => {
    if (payload?.action === 'floating-note:new') createFloatingNote().catch(reportError);
    if (payload?.action === 'pureref:unlock-all') {
      clickThroughWindows.clear();
      layout.setClickThroughLocked(false);
    }
  });
  nativeBridge.on('window:unlocked-all', () => {
    clickThroughWindows.clear();
    layout.setClickThroughLocked(false);
  });
  nativeBridge.on('window:closed', (msg) => {
    if (msg?.id) clickThroughWindows.delete(msg.id);
    refreshClickThroughPill();
  });
  window.addEventListener('focus', () => {
    if (nativeBridge.isNative) refreshClickThroughPill();
  });

  docSync.on('window:clickthrough', (msg) => {
    if (msg?.windowId) {
      if (msg.clickThrough) clickThroughWindows.add(msg.windowId);
      else clickThroughWindows.delete(msg.windowId);
    }
    refreshClickThroughPill();
  });
  docSync.on('open-in-opale', (msg) => {
    if (msg?.path) {
      workspace.waitFor(msg.path).then(() => workspace.openPath(msg.path, { newTab: true })).catch(() => {});
    } else if (msg?.type === 'graph') {
      workspace.openGraph();
    } else if (msg?.type === 'web' && msg?.url) {
      workspace.openWeb(msg.url, msg.title || '');
    }
  });
  docSync.on('note:save', (msg) => {
    if (!msg?.path) return;
    for (const tab of workspace.tabs) {
      if (tab.view?.type === 'note' && tab.view.path === msg.path && tab.view.mtime !== msg.mtime) {
        tab.view.onFileChanged?.({ path: msg.path, mtime: msg.mtime });
      }
    }
  });
  docSync.on('board:save', (msg) => {
    if (!msg?.path) return;
    for (const tab of workspace.tabs) {
      if (tab.view?.type === 'board' && tab.view.path === msg.path && tab.view.mtime !== msg.mtime) {
        tab.view.externalChange?.();
      }
    }
  });

  // Settings that change how an open note is drawn.
  bus.on('settings', (patch) => { if (patch && ('spellcheck' in patch || 'showProperties' in patch)) for (const tab of workspace.tabs) if (tab.view.type === 'note' && tab.view.loaded && !tab.view.active) tab.view.render(); });

  connectEvents();
  const flush = () => { app.unloading = true; workspace.flushAll(); workspace.persist.flush(); };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') workspace.flushAll(); });
}

start();
