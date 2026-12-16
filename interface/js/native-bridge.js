// Opale — native shell bridge (WKWebView on macOS) with clean browser fallback.
import { api, app, bus } from './core.js';

const DEFAULT_CAPABILITIES = Object.freeze({
  windows: false,
  topmost: false,
  opacity: false,
  clickThrough: false,
  transparentBg: false,
  globalHotkeys: false,
  clipboardMonitor: false,
  screenPicker: false,
  shellOpen: false,
  webPanel: false,
  filePicker: false,
});

function parseHexRgb(hex) {
  const clean = String(hex || '').trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return { r: 0, g: 0, b: 0 };
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

class NativeBridge {
  constructor() {
    this._initialized = false;
    this._initPromise = null;
    this._isNative = false;
    this._windowId = 'main';
    this._capabilities = { ...DEFAULT_CAPABILITIES };
    this._reqSeq = 1;
    this._pending = new Map();
    this._listeners = new Map();
    this._browserPopups = new Map();
  }

  get isNative() {
    return this._isNative;
  }

  get windowId() {
    return this._windowId;
  }

  get capabilities() {
    return { ...this._capabilities };
  }

  // The macOS shell speaks the same messages as the Windows one: this gives
  // its message handler the shape of a WebView2 channel.
  _webview() {
    const handler = typeof window !== 'undefined' && window.webkit?.messageHandlers?.opaleBridge;
    if (!handler) return null;
    this._channel ||= {
      postMessage: (text) => handler.postMessage(text),
      addEventListener: (_name, listener) => { window.opaleNativeMessage = (data) => listener({ data }); },
    };
    return this._channel;
  }

  async init() {
    if (this._initPromise) return this._initPromise;
    this._initPromise = (async () => {
      const wv = this._webview();
      if (!wv) {
        this._isNative = false;
        this._capabilities = {
          ...DEFAULT_CAPABILITIES,
          screenPicker: typeof window !== 'undefined' && 'EyeDropper' in window,
        };
        this._initialized = true;
        return this.capabilities;
      }

      if (!this._initialized) {
        this._initialized = true;
        wv.addEventListener('message', (event) => this._onMessage(event));
      }

      try {
        const res = await this.request('bridge:hello', {}, 3500);
        if (res && res.ok) {
          this._isNative = true;
          this._windowId = res.windowId || 'main';
          this._capabilities = { ...DEFAULT_CAPABILITIES, ...(res.capabilities || {}) };
        }
      } catch {
        this._isNative = false;
      }
      return this.capabilities;
    })();
    return this._initPromise;
  }

  _onMessage(event) {
    let msg = event && event.data;
    if (typeof msg === 'string') {
      const trimmed = msg.trim();
      if (!trimmed.startsWith('{')) return;
      try { msg = JSON.parse(trimmed); } catch { return; }
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.reqId !== undefined && msg.reqId !== null && this._pending.has(msg.reqId)) {
      const entry = this._pending.get(msg.reqId);
      this._pending.delete(msg.reqId);
      clearTimeout(entry.timer);
      entry.resolve(msg);
      return;
    }

    if (msg.event) {
      this._emit(msg.event, msg);
      this._emit('*', msg);
      bus.emit(`native:${msg.event}`, msg);
      if (msg.event === 'window:closed' && msg.id) {
        this._browserPopups.delete(msg.id);
      }
    }
  }

  _emit(eventName, payload) {
    const set = this._listeners.get(eventName);
    if (!set) return;
    for (const fn of [...set]) {
      try { fn(payload); } catch (err) { console.error(err); }
    }
  }

  on(eventName, fn) {
    if (!this._listeners.has(eventName)) this._listeners.set(eventName, new Set());
    this._listeners.get(eventName).add(fn);
    return () => this._listeners.get(eventName)?.delete(fn);
  }

  request(type, payload = {}, timeoutMs = 15000) {
    const wv = this._webview();
    if (!wv) {
      return Promise.reject(new Error('Pont natif indisponible dans le navigateur.'));
    }
    const reqId = this._reqSeq++;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            if (!this._pending.has(reqId)) return;
            this._pending.delete(reqId);
            reject(new Error(`Délai dépassé pour la commande native « ${type} ».`));
          }, timeoutMs)
        : null;
      this._pending.set(reqId, { resolve, reject, timer });
      try {
        wv.postMessage(JSON.stringify({ reqId, type, ...payload }));
      } catch (err) {
        this._pending.delete(reqId);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  async openWindow(opts = {}) {
    await this.init();
    const url = String(opts.url || '/');
    if (this._isNative) {
      const res = await this.request('window:open', opts, 15000);
      if (!res.ok) throw new Error(res.error || 'Impossible d’ouvrir la fenêtre.');
      return res;
    }

    // Browser fallback: open a popup with safe same-origin URL
    if (!url.startsWith('/') || url.startsWith('//')) {
      throw new Error('URL de fenêtre invalide.');
    }
    const id = opts.id || `opale-win-${Date.now()}`;
    const w = Math.max(240, Math.round(Number(opts.w) || 900));
    const h = Math.max(180, Math.round(Number(opts.h) || 640));
    const left = Number.isFinite(Number(opts.x)) ? Math.round(Number(opts.x)) : Math.max(40, Math.round((screen.availWidth - w) / 2));
    const top = Number.isFinite(Number(opts.y)) ? Math.round(Number(opts.y)) : Math.max(40, Math.round((screen.availHeight - h) / 2));
    const features = `popup=yes,width=${w},height=${h},left=${left},top=${top},resizable=yes`;
    const popup = window.open(url, id, features);
    if (popup) {
      this._browserPopups.set(id, popup);
      try { popup.focus(); } catch {}
    }
    return { ok: true, id, fallback: true, blocked: !popup };
  }

  async updateWindow(idOrPatch = 'self', maybePatch = null) {
    await this.init();
    const id = typeof idOrPatch === 'string' ? idOrPatch : 'self';
    const patch = typeof idOrPatch === 'string' ? (maybePatch || {}) : (idOrPatch || {});
    if (!this._isNative) return { ok: true, fallback: true };
    const res = await this.request('window:update', { id, ...patch });
    if (!res.ok) throw new Error(res.error || 'Mise à jour de fenêtre impossible.');
    return res;
  }

  async closeWindow(id = 'self') {
    await this.init();
    if (!this._isNative) {
      if (id === 'self') {
        window.close();
      } else {
        const popup = this._browserPopups.get(id);
        if (popup && !popup.closed) popup.close();
        this._browserPopups.delete(id);
      }
      return { ok: true, fallback: true };
    }
    const res = await this.request('window:close', { id });
    if (!res.ok) throw new Error(res.error || 'Fermeture de fenêtre impossible.');
    return res;
  }

  async focusWindow(id = 'main') {
    await this.init();
    if (!this._isNative) {
      const popup = this._browserPopups.get(id);
      if (popup && !popup.closed) popup.focus();
      else window.focus();
      return { ok: true, fallback: true };
    }
    const res = await this.request('window:focus', { id });
    if (!res.ok) throw new Error(res.error || 'Impossible de focaliser la fenêtre.');
    return res;
  }

  async listWindows() {
    await this.init();
    if (!this._isNative) {
      return [...this._browserPopups.entries()]
        .filter(([, win]) => win && !win.closed)
        .map(([id]) => ({ id, kind: 'popup', isMain: false }));
    }
    const res = await this.request('window:list');
    if (!res.ok) throw new Error(res.error || 'Impossible de lister les fenêtres.');
    return res.windows || [];
  }

  async startDrag(id = 'self') {
    await this.init();
    if (!this._isNative) return { ok: false, fallback: true };
    return this.request('window:startDrag', { id }, 3000);
  }

  async unlockAllClickThrough() {
    await this.init();
    if (!this._isNative) return { ok: true, fallback: true };
    const res = await this.request('window:unlockAll');
    if (!res.ok) throw new Error(res.error || 'Déverrouillage impossible.');
    return res;
  }

  async pickScreenColor({ signal, cancelRect = null } = {}) {
    await this.init();
    if (this._isNative && this._capabilities.screenPicker) {
      if (signal?.aborted) return { ok: false, cancelled: true };
      const onAbort = () => this.cancelScreenColorPick().catch(() => {});
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const res = await this.request('color:pick', cancelRect ? { cancelRect } : {}, 0);
        if (res.ok && res.hex) return res;
        if (res.cancelled) return { ok: false, cancelled: true };
        throw new Error(res.error || 'Capture de couleur annulée.');
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
    }
    if (typeof window !== 'undefined' && 'EyeDropper' in window) {
      try {
        const dropper = new window.EyeDropper();
        const { sRGBHex } = await dropper.open(signal ? { signal } : undefined);
        const hex = String(sRGBHex || '').toUpperCase();
        const { r, g, b } = parseHexRgb(hex);
        return { ok: true, hex, r, g, b };
      } catch (err) {
        if (err && err.name === 'AbortError') return { ok: false, cancelled: true };
        throw err;
      }
    }
    throw new Error('La pipette écran n’est pas prise en charge dans ce navigateur.');
  }

  async cancelScreenColorPick() {
    await this.init();
    if (!this._isNative || !this._capabilities.screenPicker) return { ok: true, fallback: true };
    const res = await this.request('color:cancel');
    if (!res.ok) throw new Error(res.error || 'Impossible d’annuler la pipette écran.');
    return res;
  }

  async setClipboardMonitor(enabled = true) {
    await this.init();
    if (!this._isNative) return { ok: false, enabled: false, fallback: true };
    const res = await this.request('clipboard:monitor', { enabled: !!enabled });
    if (!res.ok) throw new Error(res.error || 'Impossible de piloter le presse-papiers.');
    return res;
  }

  async pickFile(opts = {}) {
    await this.init();
    if (!this._isNative) {
      return { ok: true, cancelled: true, paths: [], fallback: true };
    }
    const res = await this.request('dialog:pickFile', opts, 0);
    if (!res.ok) throw new Error(res.error || 'Sélection de fichier impossible.');
    return res;
  }

  async pickFolder(opts = {}) {
    await this.init();
    if (!this._isNative) {
      return api('/api/pick-folder', { method: 'POST', body: {} });
    }
    const res = await this.request('dialog:pickFolder', opts, 0);
    if (!res.ok) throw new Error(res.error || 'Sélection de dossier impossible.');
    return res;
  }

  async shellOpen(target) {
    await this.init();
    const raw = String(target || '').trim();
    if (!raw) throw new Error('Cible manquante.');
    if (!this._isNative) {
      if (/^https?:\/\//i.test(raw)) {
        window.open(raw, '_blank', 'noopener,noreferrer');
        return { ok: true, fallback: true };
      }
      throw new Error('L’ouverture de fichiers locaux nécessite l’application macOS Opale.');
    }
    const res = await this.request('shell:open', { target: raw });
    if (!res.ok) throw new Error(res.error || 'Ouverture impossible.');
    return res;
  }

  get webPanel() {
    const self = this;
    let activeOwner = null;
    const normalizeBounds = (raw = {}) => {
      const bounds = {};
      if (!raw || typeof raw !== 'object') return bounds;
      if (raw.x !== undefined) bounds.x = raw.x;
      if (raw.y !== undefined) bounds.y = raw.y;
      if (raw.w !== undefined || raw.width !== undefined) bounds.w = raw.w ?? raw.width;
      if (raw.h !== undefined || raw.height !== undefined) bounds.h = raw.h ?? raw.height;
      if (raw.visible !== undefined) bounds.visible = raw.visible;
      return bounds;
    };
    const isForeignOwner = (id) => id !== undefined && id !== null && activeOwner !== null && String(id) !== activeOwner;
    return {
      async open(urlOrOpts, maybeBounds = {}) {
        await self.init();
        let url = '';
        let rawBounds = maybeBounds;
        let ownerId = null;
        if (urlOrOpts && typeof urlOrOpts === 'object') {
          url = String(urlOrOpts.url || '');
          rawBounds = urlOrOpts.bounds && typeof urlOrOpts.bounds === 'object' ? urlOrOpts.bounds : urlOrOpts;
          if (urlOrOpts.id !== undefined && urlOrOpts.id !== null) ownerId = String(urlOrOpts.id);
        } else {
          url = String(urlOrOpts || '');
          if (maybeBounds && typeof maybeBounds === 'object' && maybeBounds.id !== undefined && maybeBounds.id !== null) {
            ownerId = String(maybeBounds.id);
          }
        }
        if (ownerId !== null) activeOwner = ownerId;
        if (!self._isNative) return { ok: false, fallback: true };
        const bounds = normalizeBounds(rawBounds);
        const res = await self.request('webpanel:open', { url, bounds });
        if (!res.ok) throw new Error(res.error || 'Impossible d’ouvrir le panneau web.');
        return res;
      },
      async bounds(boundsOrOpts = {}) {
        await self.init();
        if (boundsOrOpts && typeof boundsOrOpts === 'object' && isForeignOwner(boundsOrOpts.id)) {
          return { ok: false, ignored: true };
        }
        if (!self._isNative) return { ok: false, fallback: true };
        const raw = boundsOrOpts?.bounds && typeof boundsOrOpts.bounds === 'object' ? boundsOrOpts.bounds : boundsOrOpts;
        const bounds = normalizeBounds(raw);
        return self.request('webpanel:bounds', { bounds, visible: bounds.visible });
      },
      async navigate(urlOrOpts) {
        await self.init();
        const isObj = urlOrOpts && typeof urlOrOpts === 'object';
        if (isObj && isForeignOwner(urlOrOpts.id)) return { ok: false, ignored: true };
        const url = isObj ? String(urlOrOpts.url || '') : String(urlOrOpts || '');
        if (!self._isNative) return { ok: false, fallback: true };
        const res = await self.request('webpanel:navigate', { url });
        if (!res.ok) throw new Error(res.error || 'Navigation impossible.');
        return res;
      },
      async action(actionOrOpts) {
        await self.init();
        const isObj = actionOrOpts && typeof actionOrOpts === 'object';
        if (isObj && isForeignOwner(actionOrOpts.id)) return { ok: false, ignored: true };
        const action = isObj ? actionOrOpts.action : actionOrOpts;
        if (!self._isNative) return { ok: false, fallback: true };
        return self.request('webpanel:action', { action });
      },
      async close(opts = {}) {
        await self.init();
        if (opts && typeof opts === 'object' && isForeignOwner(opts.id)) {
          return { ok: false, ignored: true };
        }
        activeOwner = null;
        if (!self._isNative) return { ok: false, fallback: true };
        return self.request('webpanel:close', {});
      },
    };
  }
}

export const nativeBridge = new NativeBridge();
app.nativeBridge = nativeBridge;
