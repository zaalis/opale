// Opale — cross-window / cross-pane document synchronization via BroadcastChannel.
import { app, bus } from './core.js';

const CHANNEL_NAME = 'opale-doc-sync';

function makeSenderId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `win-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

class DocSync {
  constructor() {
    this.senderId = makeSenderId();
    this._channel = null;
    this._listeners = new Map();
    this._onMessage = (event) => this._handle(event && event.data);
  }

  init() {
    if (this._channel) return this;
    if (typeof BroadcastChannel === 'function') {
      this._channel = new BroadcastChannel(CHANNEL_NAME);
      this._channel.addEventListener('message', this._onMessage);
    }
    return this;
  }

  _handle(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.senderId === this.senderId) return;
    const kind = String(msg.kind || '');
    if (!kind) return;

    const list = this._listeners.get(kind);
    if (list) {
      for (const fn of [...list]) {
        try { fn(msg); } catch (err) { console.error(err); }
      }
    }
    const wildcard = this._listeners.get('*');
    if (wildcard) {
      for (const fn of [...wildcard]) {
        try { fn(msg); } catch (err) { console.error(err); }
      }
    }
    bus.emit('doc-sync', msg);
    bus.emit(`doc-sync:${kind}`, msg);
  }

  on(kind, fn) {
    this.init();
    if (!this._listeners.has(kind)) this._listeners.set(kind, new Set());
    this._listeners.get(kind).add(fn);
    return () => this._listeners.get(kind)?.delete(fn);
  }

  send(kind, payload = {}) {
    this.init();
    const message = {
      ...payload,
      kind,
      senderId: this.senderId,
      ts: Date.now(),
    };
    if (this._channel) {
      try {
        this._channel.postMessage(message);
      } catch (err) {
        console.error(err);
      }
    }
    return message;
  }

  publish(kind, payload = {}) {
    return this.send(kind, payload);
  }

  notifyNoteEdit(path, { content, mtime } = {}) {
    return this.send('note:edit', { path, content, mtime });
  }

  notifyNoteSaved(path, { mtime, content } = {}) {
    return this.send('note:save', { path, mtime, content });
  }

  notifyBoardEdit(path, { content, mtime } = {}) {
    return this.send('board:edit', { path, content, mtime });
  }

  notifyBoardSaved(path, { mtime } = {}) {
    return this.send('board:save', { path, mtime });
  }

  notifyWorkspaceChanged(workspace) {
    return this.send('workspace:update', { workspace });
  }

  notifyPaletteChanged(palettes) {
    return this.send('palette:update', { palettes });
  }

  notifyFloatingNoteMeta(path, meta = {}) {
    return this.send('floating-note:meta', { path, meta });
  }

  notifyWindowsChanged(windows) {
    return this.send('windows:update', { windows });
  }

  destroy() {
    if (this._channel) {
      this._channel.removeEventListener('message', this._onMessage);
      this._channel.close();
      this._channel = null;
    }
    this._listeners.clear();
  }
}

export const docSync = new DocSync();
app.docSync = docSync;
