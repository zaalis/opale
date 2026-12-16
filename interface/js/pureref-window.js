// Opale — floating reference window for moodboards.
import { api, app, bus, h, icon, iconButton, isTextInput, Meta, reportError, toast } from './core.js';
import { store } from './store.js';
import { BoardView } from './board/view.js';
import { nativeBridge } from './native-bridge.js';
import { docSync } from './doc-sync.js';

function ensureWindowsStylesheet() {
  if (typeof document === 'undefined') return;
  if (document.querySelector('link[href*="/css/windows.css"]')) return;
  document.head.append(h('link', { rel: 'stylesheet', href: '/css/windows.css' }));
}

function readParam(params, key, fallback = '') {
  if (!params) return fallback;
  if (typeof params.get === 'function') {
    const val = params.get(key);
    return val === null ? fallback : val;
  }
  return params[key] !== undefined ? params[key] : fallback;
}

function frameColor() {
  const accent = app.settings?.accent;
  return /^#[0-9a-f]{6}$/i.test(accent || '') ? accent : '#fbbf24';
}

function applyThemeFromSettings(settings) {
  if (!settings || typeof document === 'undefined') return;
  if (settings.theme) document.documentElement.dataset.theme = settings.theme === 'light' ? 'light' : 'dark';
  if (settings.accent) document.documentElement.style.setProperty('--accent', settings.accent);
}

async function ensureStandaloneContext() {
  try {
    const state = await api('/api/state');
    if (state.settings) {
      app.settings = state.settings;
      applyThemeFromSettings(state.settings);
    }
    if (state.vault) app.vault = state.vault;
  } catch {}
  try {
    await store.load();
  } catch {}
}

function ensureWorkspaceShim(view) {
  if (!app.workspace || !app.workspace.root) {
    app.workspace = {
      activeView: view || null,
      activeNote: null,
      canGo: () => false,
      back: () => {},
      forward: () => {},
      persist: () => {},
      openPath: (target) => {
        docSync.send('open-in-opale', { path: target });
        nativeBridge.focusWindow('main').catch(() => {});
      },
      openLink: ({ target, source }) => {
        const resolved = store.resolve(target, source) || target;
        docSync.send('open-in-opale', { path: resolved });
        nativeBridge.focusWindow('main').catch(() => {});
      },
      waitFor: async () => {},
      flushAll: async () => app.workspace.activeView?.flush?.(),
    };
  } else if (view) {
    try { app.workspace.activeView = view; } catch {}
  }
}

export async function openPureRefWindow(path, opts = {}) {
  if (!path) throw new Error('Chemin du moodboard manquant.');
  await nativeBridge.init();
  const id = opts.id || `pureref:${path}`;
  const query = new URLSearchParams({ window: 'pureref', path });
  if (opts.transparentBg) query.set('transparentBg', '1');
  if (opts.opacity !== undefined) query.set('opacity', String(opts.opacity));
  if (opts.topmost === false) query.set('topmost', '0');

  const res = await nativeBridge.openWindow({
    id,
    kind: 'pureref',
    url: `/?${query.toString()}`,
    title: opts.title || `${Meta.stem(path)} — Fenêtre de référence`,
    frameless: true,
    topmost: opts.topmost !== false,
    transparentBg: !!opts.transparentBg,
    opacity: opts.opacity ?? 1,
    frameColor: frameColor(),
    skipTaskbar: !!opts.skipTaskbar,
    w: opts.w || 880,
    h: opts.h || 620,
    x: opts.x,
    y: opts.y,
  });

  if (res && res.blocked) {
    toast('Autorisez les fenêtres contextuelles pour ouvrir la fenêtre de référence.', { kind: 'error' });
  }
  return res;
}

export async function mountPureRefWindow(root, params = null) {
  ensureWindowsStylesheet();
  const search = params || (typeof location !== 'undefined' ? new URLSearchParams(location.search) : {});
  const path = String(readParam(search, 'path', '')).trim();
  if (!path) {
    root.replaceChildren(h('div.empty-state', h('p', 'Aucun moodboard indiqué pour la fenêtre de référence.')));
    return null;
  }

  await nativeBridge.init();
  docSync.init();
  await ensureStandaloneContext();

  const state = {
    topmost: readParam(search, 'topmost', '1') !== '0',
    opacity: Math.max(0.2, Math.min(1, Number(readParam(search, 'opacity', '1')) || 1)),
    transparentBg: readParam(search, 'transparentBg', '0') === '1',
    clickThrough: false,
    grayscale: false,
    flipH: false,
    flipY: false,
  };

  ensureWorkspaceShim(null);
  const view = new BoardView(path);
  const worldWrap = h('div.pureref-world-wrap', view.world);
  view.stage.prepend(worldWrap);
  ensureWorkspaceShim(view);

  const stageHost = h('div.pureref-stage-host', view.el);
  const badge = h('button.pureref-clickthrough-badge', {
    type: 'button',
    hidden: true,
    'aria-label': 'Déverrouiller la fenêtre de référence',
    onClick: () => setClickThrough(false),
  },
    h('span', { html: icon('lock', 14) }),
    h('span', 'Cliquer pour déverrouiller · Ctrl+Alt+T en secours'));

  const shell = h('div.pureref-shell', stageHost, badge);
  // In the desktop app the window itself draws the coloured frame.
  if (nativeBridge.isNative) {
    shell.classList.add('is-native');
    nativeBridge.updateWindow('self', { frameColor: frameColor() }).catch(() => {});
  }
  if (state.transparentBg) shell.classList.add('is-transparent-bg');

  const btnTopmost = h('button.pureref-btn', {
    type: 'button',
    title: 'Toujours au premier plan (Ctrl+Maj+A)',
    onClick: () => setTopmost(!state.topmost),
  }, h('span', { html: icon('pin', 15) }), 'Dessus');

  const opacityValue = h('span', `${Math.round(state.opacity * 100)} %`);
  const opacityInput = h('input', {
    type: 'range',
    min: '20',
    max: '100',
    step: '5',
    value: String(Math.round(state.opacity * 100)),
    'aria-label': 'Opacité de la fenêtre',
    onInput: (e) => setOpacity(Number(e.target.value) / 100),
  });

  const btnBg = h('button.pureref-btn', {
    type: 'button',
    title: 'Fond transparent',
    onClick: () => setTransparentBg(!state.transparentBg),
  }, h('span', { html: icon('layers', 15) }), 'Transparent');

  const btnClickThrough = h('button.pureref-btn', {
    type: 'button',
    title: 'Laisser passer les clics (cliquer sur le badge pour reprendre)',
    onClick: () => setClickThrough(!state.clickThrough),
  }, h('span', { html: icon('lock', 15) }), 'Traversant');

  const btnGray = h('button.pureref-btn', {
    type: 'button',
    title: 'Niveaux de gris (G)',
    onClick: () => setGrayscale(!state.grayscale),
  }, 'Gris');

  const btnFlipH = h('button.pureref-btn', {
    type: 'button',
    title: 'Miroir horizontal',
    onClick: () => setFlip(!state.flipH, state.flipY),
  }, 'Miroir H');

  const btnFlipV = h('button.pureref-btn', {
    type: 'button',
    title: 'Miroir vertical',
    onClick: () => setFlip(state.flipH, !state.flipY),
  }, 'Miroir V');

  const btnFit = h('button.pureref-btn', {
    type: 'button',
    title: 'Cadrer tout (F)',
    onClick: () => view.zoomToFit(true),
  }, h('span', { html: icon('expand', 15) }), 'Cadrer');

  const btnReturn = h('button.pureref-btn', {
    type: 'button',
    title: 'Revenir dans Opale',
    onClick: () => returnToOpale(),
  }, h('span', { html: icon('arrow-left', 15) }), 'Opale');

  const btnClose = iconButton('x', 'Fermer la fenêtre de référence', () => closeSelf(), '.pureref-btn.danger');

  const topbar = h('div.pureref-topbar',
    {
      onPointerdown: (e) => {
        if (e.button !== 0 || e.target.closest('button, input, select, a')) return;
        nativeBridge.startDrag('self').catch(() => {});
      },
    },
    h('span.pureref-title', Meta.stem(path)),
    h('span.pureref-sep'),
    btnTopmost,
    h('label.pureref-opacity', opacityInput, opacityValue),
    btnBg,
    btnClickThrough,
    h('span.pureref-sep'),
    btnGray,
    btnFlipH,
    btnFlipV,
    btnFit,
    h('span.pureref-sep'),
    btnReturn,
    btnClose
  );

  topbar.addEventListener('wheel', (e) => {
    if (e.ctrlKey) return;
    e.preventDefault();
    e.stopPropagation();
    topbar.scrollLeft += e.deltaX || e.deltaY;
  }, { passive: false });

  shell.prepend(h('div.pureref-hover-zone', topbar));
  root.replaceChildren(shell);

  let unlockRegionFrame = 0;
  const syncUnlockRegion = () => {
    if (unlockRegionFrame) cancelAnimationFrame(unlockRegionFrame);
    unlockRegionFrame = requestAnimationFrame(() => {
      unlockRegionFrame = 0;
      if (!nativeBridge.isNative) return;
      if (!state.clickThrough || badge.hidden) {
        nativeBridge.updateWindow('self', { unlockRegion: { x: 0, y: 0, width: 0, height: 0 } }).catch(() => {});
        return;
      }
      const bounds = badge.getBoundingClientRect();
      const width = Math.max(1, window.innerWidth);
      const height = Math.max(1, window.innerHeight);
      nativeBridge.updateWindow('self', {
        unlockRegion: {
          x: Math.max(0, bounds.left / width),
          y: Math.max(0, bounds.top / height),
          width: Math.min(1, bounds.width / width),
          height: Math.min(1, bounds.height / height),
        },
      }).catch(() => {});
    });
  };
  const unlockRegionObserver = new ResizeObserver(syncUnlockRegion);
  unlockRegionObserver.observe(shell);
  unlockRegionObserver.observe(badge);
  window.addEventListener('resize', syncUnlockRegion);

  function syncUiState() {
    btnTopmost.classList.toggle('active', state.topmost);
    btnTopmost.setAttribute('aria-pressed', String(state.topmost));

    btnBg.classList.toggle('active', state.transparentBg);
    btnBg.setAttribute('aria-pressed', String(state.transparentBg));
    shell.classList.toggle('is-transparent-bg', state.transparentBg);

    btnClickThrough.classList.toggle('active', state.clickThrough);
    btnClickThrough.setAttribute('aria-pressed', String(state.clickThrough));
    shell.classList.toggle('is-clickthrough', state.clickThrough);
    badge.hidden = !state.clickThrough;
    syncUnlockRegion();

    btnGray.classList.toggle('active', state.grayscale);
    stageHost.classList.toggle('is-grayscale', state.grayscale);

    btnFlipH.classList.toggle('active', state.flipH);
    btnFlipV.classList.toggle('active', state.flipY);
    stageHost.classList.toggle('is-flip-h', state.flipH);
    stageHost.classList.toggle('is-flip-v', state.flipY);

    const pct = Math.round(state.opacity * 100);
    opacityInput.value = String(pct);
    opacityValue.textContent = `${pct} %`;
    if (!nativeBridge.isNative) {
      shell.style.opacity = String(state.opacity);
    }
  }

  async function setTopmost(next) {
    state.topmost = !!next;
    syncUiState();
    try { await nativeBridge.updateWindow('self', { topmost: state.topmost }); } catch (err) { reportError(err); }
  }

  async function setOpacity(next) {
    state.opacity = Math.max(0.2, Math.min(1, Math.round(Number(next) * 20) / 20));
    syncUiState();
    try { await nativeBridge.updateWindow('self', { opacity: state.opacity }); } catch {}
  }

  async function setTransparentBg(next) {
    state.transparentBg = !!next;
    syncUiState();
    try { await nativeBridge.updateWindow('self', { transparentBg: state.transparentBg }); } catch (err) { reportError(err); }
  }

  async function setClickThrough(next) {
    state.clickThrough = !!next;
    syncUiState();
    try {
      await nativeBridge.updateWindow('self', { clickThrough: state.clickThrough });
      if (state.clickThrough) {
        toast('Mode traversant activé : cliquez sur le badge pour déverrouiller (Ctrl+Alt+T en secours).');
      }
    } catch (err) {
      reportError(err);
    }
  }

  function setGrayscale(next) {
    state.grayscale = !!next;
    syncUiState();
  }

  function setFlip(hFlip, vFlip) {
    state.flipH = !!hFlip;
    state.flipY = !!vFlip;
    syncUiState();
  }

  async function returnToOpale() {
    try { await view.flush(); } catch {}
    docSync.send('open-in-opale', { path });
    try { await nativeBridge.focusWindow('main'); } catch {}
    await closeSelf();
  }

  async function closeSelf() {
    try { await view.flush(); } catch {}
    try { await nativeBridge.closeWindow('self'); } catch {}
  }

  // Ctrl + Wheel adjusts opacity (20% - 100%); plain wheel over the top bar
  // scrolls its controls horizontally so narrower windows keep every action reachable.
  const onWheelCapture = (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    const delta = e.deltaY < 0 ? 0.05 : -0.05;
    setOpacity(state.opacity + delta);
  };
  shell.addEventListener('wheel', onWheelCapture, { capture: true, passive: false });

  // Right-click drag on empty canvas background drags the frameless window (PureRef gesture)
  let rightDrag = null;
  let suppressContext = false;
  const flushDragMove = () => {
    if (!rightDrag || rightDrag.inFlight || !rightDrag.pendingPos) return;
    const pos = rightDrag.pendingPos;
    rightDrag.pendingPos = null;
    rightDrag.inFlight = true;
    nativeBridge.updateWindow('self', pos)
      .catch(() => {})
      .finally(() => {
        if (!rightDrag) return;
        rightDrag.inFlight = false;
        if (rightDrag.pendingPos) flushDragMove();
      });
  };
  const onStagePointerDown = (e) => {
    if (e.button !== 2) return;
    if (e.target.closest('.b-el, .board-ui, .pureref-topbar, .b-editor')) return;
    rightDrag = {
      startScreenX: e.screenX,
      startScreenY: e.screenY,
      winX: null,
      winY: null,
      started: false,
      pendingPos: null,
      inFlight: false,
    };
    view.stage.classList.add('is-window-drag-ready');
    suppressContext = false;
    if (nativeBridge.isNative) {
      const dragRef = rightDrag;
      nativeBridge.updateWindow('self', {}).then((res) => {
        if (rightDrag !== dragRef || !res?.window) return;
        dragRef.winX = res.window.x;
        dragRef.winY = res.window.y;
        if (dragRef.pendingPos) flushDragMove();
      }).catch(() => {});
    }
  };
  const onStagePointerMove = (e) => {
    if (!rightDrag) return;
    if (!(e.buttons & 2)) { rightDrag = null; view.stage.classList.remove('is-window-drag-ready', 'is-window-dragging'); return; }
    if (!rightDrag.started) {
      if (Math.hypot(e.screenX - rightDrag.startScreenX, e.screenY - rightDrag.startScreenY) < 4) return;
      rightDrag.started = true;
      view.stage.classList.add('is-window-dragging');
      suppressContext = true;
    }
    if (!nativeBridge.isNative || rightDrag.winX === null || rightDrag.winY === null) return;
    const dpr = window.devicePixelRatio || 1;
    rightDrag.pendingPos = {
      x: Math.round(rightDrag.winX + (e.screenX - rightDrag.startScreenX) * dpr),
      y: Math.round(rightDrag.winY + (e.screenY - rightDrag.startScreenY) * dpr),
    };
    flushDragMove();
  };
  const onStagePointerUp = (e) => {
    if (e.button === 2 || !(e.buttons & 2)) {
      rightDrag = null;
      view.stage.classList.remove('is-window-drag-ready', 'is-window-dragging');
    }
  };
  const onStageContextMenu = (e) => {
    if (suppressContext) {
      suppressContext = false;
      e.preventDefault();
      e.stopPropagation();
    }
  };
  view.stage.addEventListener('pointerdown', onStagePointerDown, true);
  window.addEventListener('pointermove', onStagePointerMove, true);
  window.addEventListener('pointerup', onStagePointerUp, true);
  view.stage.addEventListener('contextmenu', onStageContextMenu, true);

  // PureRef shortcuts: Ctrl+Shift+A (Always-on-Top), Ctrl+Alt+T (Unlock), G (Grayscale), F (Fit all)
  const onKeyDown = (e) => {
    const key = e.key.toLowerCase();
    if (e.ctrlKey && e.altKey && key === 't') {
      e.preventDefault();
      nativeBridge.unlockAllClickThrough().catch(() => {});
      setClickThrough(false);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && key === 'a') {
      e.preventDefault();
      setTopmost(!state.topmost);
      return;
    }
    if (isTextInput(document.activeElement) || view.editing) return;
    if (!e.ctrlKey && !e.altKey && !e.metaKey && key === 'g') {
      e.preventDefault();
      e.stopPropagation();
      setGrayscale(!state.grayscale);
    } else if (!e.ctrlKey && !e.altKey && !e.metaKey && key === 'f') {
      e.preventDefault();
      e.stopPropagation();
      view.zoomToFit(true);
    }
  };
  document.addEventListener('keydown', onKeyDown, true);

  // Native unlock-all event
  const offUnlock = nativeBridge.on('window:unlocked-all', () => {
    if (state.clickThrough) {
      state.clickThrough = false;
      syncUiState();
    }
  });
  const offHotkey = nativeBridge.on('hotkey:triggered', (msg) => {
    if (msg.action === 'pureref:unlock-all' && state.clickThrough) {
      state.clickThrough = false;
      syncUiState();
    }
  });

  // Cross-window board synchronization & pagehide flush
  const onPageHide = () => {
    app.unloading = true;
    view.flush();
  };
  window.addEventListener('pagehide', onPageHide);

  const offBusSave = bus.on('note-saved', (savedView) => {
    if (savedView === view && !view.unsaved && !view.saving) {
      docSync.notifyBoardSaved(path, { mtime: view.mtime });
    }
  });
  const handleExternalBoardSaved = (msg) => {
    if (!msg || msg.path !== path) return;
    if (msg.mtime && msg.mtime === view.mtime) return;
    if (!view.unsaved && !view.saving) {
      view.externalChange();
    }
  };
  const offDocSync = docSync.on('board:save', handleExternalBoardSaved);
  const offDocSyncSaved = docSync.on('board:saved', handleExternalBoardSaved);
  const offIndex = bus.on('index', (change) => {
    if (!change) return;
    const upserted = (change.upserts || []).find((entry) => entry.path === path);
    if (upserted && upserted.mtime !== view.mtime && !view.unsaved && !view.saving) {
      view.externalChange();
    }
  });

  syncUiState();
  try {
    await view.ready;
    view.zoomToFit(false);
    view.stage.focus({ preventScroll: true });
  } catch (err) {
    reportError(err);
  }

  return {
    view,
    destroy() {
      window.removeEventListener('pagehide', onPageHide);
      shell.removeEventListener('wheel', onWheelCapture, { capture: true });
      window.removeEventListener('resize', syncUnlockRegion);
      unlockRegionObserver.disconnect();
      if (unlockRegionFrame) cancelAnimationFrame(unlockRegionFrame);
      view.stage.removeEventListener('pointerdown', onStagePointerDown, true);
      window.removeEventListener('pointermove', onStagePointerMove, true);
      window.removeEventListener('pointerup', onStagePointerUp, true);
      view.stage.removeEventListener('contextmenu', onStageContextMenu, true);
      document.removeEventListener('keydown', onKeyDown, true);
      offUnlock();
      offHotkey();
      offBusSave();
      offDocSync();
      offDocSyncSaved();
      offIndex();
      view.destroy();
    },
  };
}

app.openPureRefWindow = openPureRefWindow;
