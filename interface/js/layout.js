import { installUpdater } from './updater.js';
// Opale — window frame: ribbon, the two resizable side bars with their tabs,
// the central area and the status bar.
import { app, bus, debounce, h, icon, iconButton, toast } from './core.js';
import { store } from './store.js';
import { syncUi } from './sync.js';
import { installPhone } from './phone.js';
import { isRemote } from './remote.js';

const LEFT_TABS = [
  ['files', 'files', 'Fichiers'],
  ['search', 'search', 'Rechercher (Ctrl+Maj+F)'],
  ['bookmarks', 'bookmark', 'Signets'],
  ['tags', 'tag', 'Étiquettes'],
  ['quick', 'zap', 'Accès rapide'],
  ['inbox', 'inbox', 'Boîte de réception (Drop Zone)'],
];
const RIGHT_TABS = [
  ['backlinks', 'link-in', 'Rétroliens'],
  ['outgoing', 'link-out', 'Liens sortants'],
  ['outline', 'outline', 'Plan de la note'],
  ['graph', 'graph', 'Graphe local'],
  ['history', 'history', 'Historique des versions'],
  ['ai', 'sparkles', 'Assistant IA'],
];

function resolveSideTab(side, tab) {
  if (side === 'right' && tab === 'assistant') return 'ai';
  return tab;
}

function buildSide(side, tabs) {
  const panes = {}; const buttons = {};
  const tabBar = h('div.sidebar-tabs', { role: 'tablist' });
  const body = h('div.sidebar-body');
  for (const [key, iconName, title] of tabs) {
    buttons[key] = iconButton(iconName, title, () => layout.show(side, key), '.sidebar-tab');
    buttons[key].setAttribute('role', 'tab');
    if (isRemote && ['quick', 'inbox', 'history', 'ai'].includes(key)) buttons[key].hidden = true;
    panes[key] = h('div.sidebar-pane', { hidden: true, role: 'tabpanel', 'aria-label': title });
    tabBar.append(buttons[key]); body.append(panes[key]);
  }
  const el = h(`aside.sidebar.${side}`, tabBar, body);
  return { el, panes, buttons, tab: tabs[0][0], open: true, width: side === 'left' ? 280 : 300 };
}

export const layout = {
  init(root) {
    this.sides = { left: buildSide('left', LEFT_TABS), right: buildSide('right', RIGHT_TABS) };
    this.inboxBadge = h('span.sidebar-tab-badge', {
      hidden: true,
      style: {
        position: 'absolute',
        top: '2px',
        right: '2px',
        minWidth: '14px',
        height: '14px',
        padding: '0 3px',
        borderRadius: '999px',
        background: 'var(--accent)',
        color: 'var(--on-accent)',
        fontSize: '9.5px',
        fontWeight: '700',
        lineHeight: '14px',
        textAlign: 'center',
        pointerEvents: 'none',
      },
    });
    if (this.sides.left.buttons.inbox) {
      this.sides.left.buttons.inbox.style.position = 'relative';
      this.sides.left.buttons.inbox.append(this.inboxBadge);
    }
    this.explorerDock = h('div.explorer-dock-slot', {
      style: {
        flexShrink: '0',
        height: '34px',
        overflow: 'hidden',
        transition: 'height 150ms ease, background-color 150ms ease',
      },
    });
    this.main = h('main.main');
    const nativeHandler = window.webkit?.messageHandlers?.opale;
    const webview = window.chrome?.webview || (nativeHandler && { postMessage: command => nativeHandler.postMessage({type:'pinterest', command}), addEventListener: (type, fn) => window.addEventListener('opale-pinterest', event => fn({data:event.detail})) });
    this.pinterestBridge = webview;
    const pinterest = iconButton('pinterest', 'Pinterest', () => {
      if (webview) webview.postMessage('pinterest:toggle');
      else window.open('https://www.pinterest.com/', '_blank', 'noopener,noreferrer');
    }, '.sidebar-tab.pinterest-tab');
    pinterest.setAttribute('aria-pressed', 'false');
    const toolbar = h('div.pinterest-controls', { hidden: true, role: 'toolbar', 'aria-label': 'Navigation Pinterest' },
      iconButton('arrow-left', 'Retour sur Pinterest', () => webview.postMessage('pinterest:back')),
      iconButton('home', 'Accueil Pinterest', () => webview.postMessage('pinterest:home')),
      iconButton('refresh', 'Actualiser Pinterest', () => webview.postMessage('pinterest:reload')));
    const right = this.sides.right.el;
    right.querySelector('.sidebar-tabs').append(pinterest);
    right.querySelector('.sidebar-tabs').after(toolbar);
    webview?.addEventListener('message', ({ data }) => {
      if (data === 'pinterest:error') toast('Impossible d’ouvrir Pinterest dans Opale.', { kind: 'error' });
      if (data !== 'pinterest:open' && data !== 'pinterest:closed') return;
      const open = data === 'pinterest:open';
      pinterest.classList.toggle('active', open);
      pinterest.setAttribute('aria-pressed', String(open));
      toolbar.hidden = !open;
      this.pinterestOpen = open;
      this.apply();
      document.body.classList.toggle('pinterest-open', open);
      this.notify?.();
    });
    webview?.postMessage('pinterest:state');
    this.vaultName = h('span.vault-name');
    this.sides.left.el.append(h('div.vault-footer',
      h('button.vault-switch', { type: 'button', title: 'Changer de coffre', onClick: () => app.commands.run('vault:switch') }, h('span', { html: icon('vault', 16) }), this.vaultName),
      iconButton('settings', 'Paramètres (Ctrl+,)', () => app.commands.run('settings:open'))));
    const ribbon = h('nav.ribbon', { 'aria-label': 'Actions rapides' },
      iconButton('sidebar-left', 'Afficher ou masquer le panneau gauche', () => this.toggle('left')),
      iconButton('command', 'Palette universelle (Ctrl+K)', () => app.commands.run('palette:open')),
      iconButton('dashboard', 'Tableau de bord', () => app.workspace.openDashboard()),
      iconButton('graph', 'Graphe (Ctrl+G)', () => app.commands.run('graph:open')),
      iconButton('calendar', 'Note du jour', () => app.commands.run('daily:open')),
      !isRemote ? iconButton('sticky', 'Note flottante (Ctrl+Alt+N)', () => app.commands.run('floating-note:new')) : null,
      h('div.ribbon-sep', { role: 'separator', style: { width: '20px', height: '1px', background: 'var(--border)', margin: '4px 0', flexShrink: '0' } }),
      !isRemote ? iconButton('clipboard', 'Presse-papiers intelligent (Ctrl+Maj+V)', () => app.commands.run('clipboard:open')) : null,
      iconButton('eyedropper', 'Pipette & Palettes (Ctrl+Maj+C)', () => app.commands.run('color:open')),
      h('div.ribbon-space'),
      iconButton('sparkle', 'Connexion à zaalis IDE', () => app.commands.run('settings:connection'), '.ribbon-agent'));
    this.agentButton = ribbon.querySelector('.ribbon-agent');
    installPhone(ribbon);
    installUpdater(ribbon);
    ribbon.append(iconButton('help', 'Guide rapide (?)', () => app.commands.run('guide:open')));
    this.status = h('footer.statusbar');
    this.resizers = { left: this.resizer('left'), right: this.resizer('right') };
    root.append(h('div.workspace', ribbon, this.sides.left.el, this.resizers.left, this.main, this.resizers.right, this.sides.right.el), this.status);
    this.buildStatus();
    this.apply();
    this.notify = debounce(() => bus.emit('layout'), 30);
    if (isRemote) this.watchWidth(root.querySelector('.workspace'));
  },

  // On a narrow screen the side bars become drawers over the note, one at a
  // time, closed until asked for.
  watchWidth(workspace) {
    workspace.append(h('div.drawer-backdrop', { onClick: () => this.closeDrawers() }));
    const narrow = window.matchMedia('(max-width: 900px)');
    const change = () => {
      if (narrow.matches === !!this.compact) return;
      this.compact = narrow.matches;
      document.documentElement.classList.toggle('is-compact', this.compact);
      if (this.compact) { this.wide = Object.fromEntries(Object.entries(this.sides).map(([name, side]) => [name, side.open])); for (const side of Object.values(this.sides)) side.open = false; }
      else for (const [name, side] of Object.entries(this.sides)) side.open = this.wide?.[name] !== false;
      this.apply(); this.notify();
      // A panel that was hidden has not been filled yet.
      app.panels?.refreshRight?.();
    };
    narrow.addEventListener('change', change);
    change();
    // Choosing a note puts the drawer away to show it.
    bus.on('active-view', () => this.closeDrawers());
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') this.closeDrawers(); });
  },
  closeDrawers() {
    if (!this.compact || !Object.values(this.sides).some((side) => side.open)) return;
    for (const side of Object.values(this.sides)) side.open = false;
    this.apply(); this.notify();
  },
  onlyDrawer(name) { if (this.compact) for (const [other, side] of Object.entries(this.sides)) if (other !== name) side.open = false; },

  resizer(side) {
    const handle = h(`div.resizer.${side}`, { role: 'separator', 'aria-orientation': 'vertical', title: 'Glisser pour redimensionner' });
    handle.addEventListener('mousedown', (event) => {
      event.preventDefault();
      const start = event.clientX; const width = this.sides[side].width;
      document.body.classList.add('resizing');
      // One width per frame, applied straight away (no easing while held).
      let frame = 0; let x = start;
      const paint = () => {
        frame = 0;
        const delta = (x - start) * (side === 'left' ? 1 : -1);
        this.sides[side].width = Math.max(190, Math.min(640, width + delta));
        this.sides[side].el.style.width = `${this.sides[side].width}px`;
      };
      const move = (moveEvent) => { x = moveEvent.clientX; if (!frame) frame = requestAnimationFrame(paint); };
      const up = () => {
        window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
        if (frame) { cancelAnimationFrame(frame); paint(); }
        document.body.classList.remove('resizing'); app.workspace.persist(); bus.emit('layout');
      };
      window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
    });
    return handle;
  },

  apply() {
    document.documentElement.classList.toggle('has-drawer', !!this.compact && Object.values(this.sides).some((side) => side.open));
    for (const [name, side] of Object.entries(this.sides)) {
      side.el.hidden = false;
      side.el.classList.toggle('is-collapsed', !side.open);
      side.el.style.width = `${side.width}px`;
      this.resizers[name].hidden = false;
      this.resizers[name].classList.toggle('is-collapsed', !side.open);
      if (this.compact) side.el.inert = !side.open;
      else side.el.inert = false;
      for (const [key, pane] of Object.entries(side.panes)) {
        pane.hidden = key !== side.tab;
        const active = key === side.tab && !(name === 'right' && this.pinterestOpen);
        side.buttons[key].classList.toggle('active', active);
        side.buttons[key].setAttribute('aria-selected', String(active));
      }
    }
  },

  show(side, tab) {
    const target = this.sides[side];
    const resolved = resolveSideTab(side, tab);
    if (side === 'right' && this.pinterestOpen) this.pinterestBridge?.postMessage('pinterest:close');
    if (resolved && target.panes[resolved]) target.tab = resolved;
    target.open = true;
    this.onlyDrawer(side);
    this.apply(); this.notify();
    if (app.workspace.persist) app.workspace.persist();
  },
  toggle(side) {
    if (side === 'right' && this.pinterestOpen) { this.pinterestBridge?.postMessage('pinterest:close'); return; }
    this.sides[side].open = !this.sides[side].open;
    if (this.sides[side].open) this.onlyDrawer(side);
    this.apply(); this.notify();
    app.workspace.persist();
  },
  current(side) { return this.sides[side].tab; },
  visible(side, tab) { const target = this.sides[side]; const resolved = resolveSideTab(side, tab); return target.open && target.tab === resolved; },

  state() { return Object.fromEntries(Object.entries(this.sides).map(([name, side]) => [name, { open: side.open, tab: side.tab, width: side.width }])); },
  restore(state) {
    for (const [name, side] of Object.entries(this.sides)) {
      const saved = state && state[name];
      if (!saved) continue;
      side.open = !this.compact && saved.open !== false;
      const resolved = resolveSideTab(name, saved.tab);
      if (side.panes[resolved] && !side.buttons[resolved]?.hidden) side.tab = resolved;
      if (Number(saved.width) >= 190) side.width = Math.min(640, Number(saved.width));
    }
    this.apply();
  },

  setInboxCount(count) {
    if (!this.inboxBadge) return;
    const n = Math.max(0, Number(count) || 0);
    this.inboxBadge.textContent = n > 99 ? '99+' : String(n);
    this.inboxBadge.hidden = n === 0;
  },

  mountExplorerDock(dropzoneUi) {
    const filesPane = this.sides?.left?.panes?.files;
    if (!filesPane || !dropzoneUi?.mountExplorerDock) return null;
    if (!this.explorerDock.isConnected) filesPane.append(this.explorerDock);
    const widget = dropzoneUi.mountExplorerDock(this.explorerDock);
    const dockEl = this.explorerDock;
    let expanded = false;
    let dragDepth = 0;
    const syncDockHeight = (isDrag = false) => {
      dockEl.style.height = (expanded || isDrag) ? '220px' : '34px';
      dockEl.style.backgroundColor = isDrag ? 'var(--accent-softer)' : '';
    };
    const header = dockEl.querySelector('.ct-dock-header');
    if (header) {
      header.style.cursor = 'pointer';
      header.addEventListener('click', (event) => {
        if (event.target.closest('button')) return;
        expanded = !expanded;
        syncDockHeight(false);
      });
    }
    const isOpalePathDrag = (event) => !!event.dataTransfer?.types?.includes('application/x-opale-path');
    dockEl.addEventListener('dragenter', (event) => {
      if (isOpalePathDrag(event)) return;
      event.preventDefault();
      dragDepth++;
      syncDockHeight(true);
    });
    dockEl.addEventListener('dragover', (event) => {
      if (isOpalePathDrag(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      syncDockHeight(true);
    });
    dockEl.addEventListener('dragleave', (event) => {
      if (isOpalePathDrag(event)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) syncDockHeight(false);
    });
    dockEl.addEventListener('drop', (event) => {
      dragDepth = 0;
      syncDockHeight(false);
      if (isOpalePathDrag(event)) return;
      if (!event.defaultPrevented) dropzoneUi.handleDropEvent?.(event);
    });
    return widget;
  },

  // ------------------------------------------------------------ status bar
  buildStatus() {
    this.statusAgent = h('button.status-item.status-agent', { type: 'button', hidden: true, onClick: () => app.commands.run('settings:connection') });
    this.statusUnlock = h('button.status-item.status-unlock-pill', {
      type: 'button',
      hidden: true,
      title: 'Déverrouiller les fenêtres en mode traversant (Ctrl+Alt+T)',
      style: {
        display: 'none',
        alignItems: 'center',
        gap: '5px',
        padding: '1px 8px',
        borderRadius: '999px',
        background: 'color-mix(in srgb, var(--warn) 18%, transparent)',
        color: 'var(--warn)',
        fontWeight: '600',
      },
      onClick: () => app.nativeBridge?.unlockAllClickThrough?.(),
    }, h('span', { html: icon('unlock', 12) }), h('span', 'Overlay verrouillé · Déverrouiller (Ctrl+Alt+T)'));
    this.statusSave = h('span.status-item.status-save');
    this.statusBacklinks = h('button.status-item', { type: 'button', title: 'Afficher les rétroliens', onClick: () => this.show('right', 'backlinks') });
    this.statusWords = h('span.status-item');
    this.statusMode = h('button.status-item', { type: 'button', title: 'Changer de mode d’affichage', onClick: () => { const view = app.workspace.activeNote; if (view) view.toggleReading(); } });
    this.status.append(this.statusAgent, this.statusUnlock, h('div.status-space'), syncUi.statusItem(), this.statusSave, this.statusBacklinks, this.statusWords, this.statusMode);
    const refresh = debounce(() => this.updateStatus(), 200);
    for (const event of ['active-view', 'note-content', 'note-saved', 'note-mode', 'note-rendered', 'index']) bus.on(event, refresh);
    bus.on('agent', () => this.updateAgent());
  },

  setClickThroughLocked(locked) {
    if (!this.statusUnlock) return;
    const on = !!locked;
    this.statusUnlock.hidden = !on;
    this.statusUnlock.style.display = on ? 'inline-flex' : 'none';
  },

  updateStatus() {
    const view = app.workspace.activeNote;
    for (const item of [this.statusSave, this.statusBacklinks, this.statusWords, this.statusMode]) item.hidden = !view || !view.loaded;
    if (!view || !view.loaded) return;
    const stats = view.stats();
    this.statusSave.textContent = view.conflict ? 'Conflit' : view.dirty ? 'Enregistrement…' : 'Enregistré';
    this.statusSave.classList.toggle('warn', !!view.conflict);
    this.statusBacklinks.textContent = `${stats.backlinks} rétrolien${stats.backlinks > 1 ? 's' : ''}`;
    this.statusWords.textContent = `${stats.words} mot${stats.words > 1 ? 's' : ''} · ${stats.chars} caractère${stats.chars > 1 ? 's' : ''}`;
    this.statusMode.textContent = { live: 'Aperçu en direct', source: 'Source', reading: 'Lecture' }[view.mode];
  },

  updateAgent() {
    const agent = app.agent || {};
    const on = !!agent.active;
    this.statusAgent.hidden = !on;
    this.statusAgent.replaceChildren(h('span.dot'), `${agent.client || 'Assistant'} connecté`);
    this.statusAgent.title = on ? `${agent.calls || 0} action(s) dans ce coffre` : '';
    this.agentButton.classList.toggle('on', on);
    this.agentButton.title = on ? `${agent.client || 'Assistant'} est connecté à ce coffre` : 'Connexion à zaalis IDE';
  },

  setVault(vault) { this.vaultName.textContent = vault ? vault.name : ''; this.vaultName.title = vault ? vault.path : ''; },
  counts() { return { notes: store.notes().length }; },
};

app.layout = layout;
