'use strict';

// Opale — persistent secondary windows (.opale/windows.json) and desktop
// floating notes (real Markdown files with YAML frontmatter).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Meta = require('../shared/meta.js');
const { VaultError, cleanRelative, CONFIG_DIR } = require('./vault.js');

const FLOATING_COLORS = Object.freeze(['yellow', 'mint', 'lavender', 'coral', 'sky', 'slate']);
const DEFAULT_FLOATING_FOLDER = 'Notes flottantes';
const VALID_KINDS = new Set(['pureref', 'floating-note', 'note', 'board', 'widget', 'pane', 'secondary']);
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function clampOpacity(value, fallback = 1) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0.2, Math.min(1, Math.round(num * 100) / 100));
}

function clampDim(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function sanitizeNoteName(raw) {
  const cleaned = String(raw || '')
    .replace(/\.md$/i, '')
    .replace(/[<>:"|?*\u0000-\u001f/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '');
  if (!cleaned || WINDOWS_RESERVED_NAME.test(cleaned)) return 'Note flottante';
  return cleaned.slice(0, 180);
}

function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const data = JSON.stringify(value, null, 2);
  const temp = path.join(path.dirname(file), `.~${crypto.randomBytes(6).toString('hex')}.tmp`);
  fs.writeFileSync(temp, data, 'utf8');
  try {
    fs.renameSync(temp, file);
  } catch {
    try { fs.writeFileSync(file, data, 'utf8'); } finally { fs.rmSync(temp, { force: true }); }
  }
}

function readJsonFile(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

class WindowsStore {
  windowsConfigPath(vault) {
    return vault.abs(path.join(CONFIG_DIR, 'windows.json'), { allowHidden: true });
  }

  sanitizeWindowRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id || '').trim().slice(0, 120);
    if (!id || id === 'main') return null;

    const kind = VALID_KINDS.has(raw.kind) ? raw.kind : 'secondary';
    let relPath = '';
    if (typeof raw.path === 'string' && raw.path.trim()) {
      relPath = cleanRelative(raw.path);
    }

    let url = '';
    if (typeof raw.url === 'string' && raw.url.trim()) {
      const trimmed = raw.url.trim();
      if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
        url = trimmed;
      } else if (/^https:\/\//i.test(trimmed)) {
        url = trimmed;
      }
    }

    const color = FLOATING_COLORS.includes(raw.color) ? raw.color : undefined;
    const record = {
      id,
      kind,
      path: relPath,
      url,
      title: String(raw.title || '').slice(0, 200),
      topmost: !!raw.topmost,
      frameless: !!raw.frameless,
      transparentBg: !!raw.transparentBg,
      clickThrough: false, // Never restore click-through locked across restarts.
      skipTaskbar: !!raw.skipTaskbar,
      opacity: clampOpacity(raw.opacity, 1),
      open: raw.open !== false,
    };

    if (color) record.color = color;
    if (Number.isFinite(Number(raw.x))) record.x = Math.round(Number(raw.x));
    if (Number.isFinite(Number(raw.y))) record.y = Math.round(Number(raw.y));
    if (Number.isFinite(Number(raw.w))) record.w = clampDim(raw.w, 160, 4096, 800);
    if (Number.isFinite(Number(raw.h))) record.h = clampDim(raw.h, 120, 4096, 600);
    if (raw.widgetType) record.widgetType = String(raw.widgetType).slice(0, 80);
    if (raw.updatedAt) record.updatedAt = Number(raw.updatedAt) || Date.now();
    return record;
  }

  loadWindows(vault) {
    const raw = readJsonFile(this.windowsConfigPath(vault), null);
    const list = Array.isArray(raw && raw.windows) ? raw.windows : Array.isArray(raw) ? raw : [];
    const windows = [];
    const seen = new Set();
    for (const item of list) {
      try {
        const clean = this.sanitizeWindowRecord(item);
        if (clean && !seen.has(clean.id)) {
          seen.add(clean.id);
          windows.push(clean);
        }
      } catch {
        // Skip invalid persisted entries rather than failing load.
      }
    }
    return {
      windows,
      updatedAt: Number(raw && raw.updatedAt) || 0,
    };
  }

  saveWindows(vault, payload) {
    const rawList = Array.isArray(payload)
      ? payload
      : payload && Array.isArray(payload.windows)
        ? payload.windows
        : null;
    if (!rawList) throw new VaultError('Format de fenêtres invalide.');

    const windows = [];
    const seen = new Set();
    for (const item of rawList.slice(0, 64)) {
      const clean = this.sanitizeWindowRecord(item);
      if (clean && !seen.has(clean.id)) {
        seen.add(clean.id);
        windows.push(clean);
      }
    }
    const next = { windows, updatedAt: Date.now() };
    atomicWriteJson(this.windowsConfigPath(vault), next);
    return next;
  }

  floatingFolder(vault) {
    const configured = vault && vault.settings && typeof vault.settings.floatingNoteFolder === 'string'
      ? vault.settings.floatingNoteFolder.trim()
      : '';
    if (!configured) return DEFAULT_FLOATING_FOLDER;
    return cleanRelative(configured, { allowRoot: true }) || DEFAULT_FLOATING_FOLDER;
  }

  _noteMeta(text) {
    const split = Meta.splitFrontmatter(text || '');
    const fm = split.yaml !== null ? Meta.parseYaml(split.yaml) : {};
    return { split, fm };
  }

  _previewOf(body) {
    return String(body || '')
      .replace(/^#+\s*/gm, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 160);
  }

  listFloatingNotes(vault) {
    const folder = this.floatingFolder(vault);
    const prefix = folder ? `${folder.toLowerCase()}/` : '';
    const notes = [];

    for (const entry of vault.files.values()) {
      if (entry.kind !== 'note') continue;
      let text = vault.texts.get(entry.path);
      if (text === undefined) {
        try { text = vault.read(entry.path).content; } catch { text = ''; }
      }
      const { split, fm } = this._noteMeta(text);
      const inFolder = prefix ? entry.path.toLowerCase().startsWith(prefix) : false;
      const isFloating = fm.floating === true || inFolder;
      if (!isFloating) continue;

      const color = FLOATING_COLORS.includes(fm.color) ? fm.color : 'yellow';
      const item = {
        path: entry.path,
        title: typeof fm.title === 'string' && fm.title.trim() ? fm.title.trim() : Meta.stem(entry.path),
        color,
        floating: fm.floating === true,
        topmost: fm.topmost !== false,
        opacity: clampOpacity(fm.opacity, 1),
        pinned: !!fm.pinned,
        mtime: entry.mtime || 0,
        ctime: entry.ctime || 0,
        preview: this._previewOf(split.body),
      };
      if (Number.isFinite(Number(fm.x))) item.x = Math.round(Number(fm.x));
      if (Number.isFinite(Number(fm.y))) item.y = Math.round(Number(fm.y));
      if (Number.isFinite(Number(fm.w))) item.w = clampDim(fm.w, 200, 1600, 320);
      if (Number.isFinite(Number(fm.h))) item.h = clampDim(fm.h, 160, 1600, 280);
      notes.push(item);
    }

    notes.sort((a, b) => (b.mtime - a.mtime) || a.path.localeCompare(b.path));
    return notes;
  }

  createFloatingNote(vault, opts = {}) {
    const color = opts.color === undefined ? 'yellow' : String(opts.color);
    if (!FLOATING_COLORS.includes(color)) {
      throw new VaultError(`Couleur invalide : « ${color} ».`);
    }

    const folder = typeof opts.folder === 'string' && opts.folder.trim()
      ? cleanRelative(opts.folder, { allowRoot: true })
      : this.floatingFolder(vault);

    const baseName = sanitizeNoteName(opts.title || 'Note flottante');
    const target = vault.uniquePath(folder, baseName, 'md');
    const body = typeof opts.content === 'string' ? opts.content : '';

    const fm = {
      floating: true,
      color,
    };
    if (opts.topmost !== undefined) fm.topmost = !!opts.topmost;
    if (opts.opacity !== undefined) fm.opacity = clampOpacity(opts.opacity, 1);
    if (Number.isFinite(Number(opts.x))) fm.x = Math.round(Number(opts.x));
    if (Number.isFinite(Number(opts.y))) fm.y = Math.round(Number(opts.y));
    if (Number.isFinite(Number(opts.w))) fm.w = clampDim(opts.w, 200, 1600, 320);
    if (Number.isFinite(Number(opts.h))) fm.h = clampDim(opts.h, 160, 1600, 280);

    const fullContent = Meta.withFrontmatter(body, fm);
    const entry = vault.write(target, fullContent, { createOnly: true });

    return {
      path: entry.path,
      title: Meta.stem(entry.path),
      color,
      floating: true,
      topmost: fm.topmost !== false,
      opacity: fm.opacity ?? 1,
      mtime: entry.mtime,
      content: fullContent,
    };
  }

  updateFloatingNoteMeta(vault, relPath, patch = {}) {
    const clean = vault.canonical(cleanRelative(String(relPath || '')));
    const current = vault.read(clean);
    const { split, fm } = this._noteMeta(current.content);
    const nextFm = { ...fm };

    if (patch.floating !== undefined) nextFm.floating = !!patch.floating;
    else if (nextFm.floating === undefined) nextFm.floating = true;

    if (patch.color !== undefined) {
      const color = String(patch.color);
      if (!FLOATING_COLORS.includes(color)) {
        throw new VaultError(`Couleur invalide : « ${color} ».`);
      }
      nextFm.color = color;
    } else if (!FLOATING_COLORS.includes(nextFm.color)) {
      nextFm.color = 'yellow';
    }

    if (patch.topmost !== undefined) nextFm.topmost = !!patch.topmost;
    if (patch.pinned !== undefined) nextFm.pinned = !!patch.pinned;
    if (patch.opacity !== undefined) nextFm.opacity = clampOpacity(patch.opacity, 1);
    if (patch.title !== undefined && String(patch.title).trim()) {
      nextFm.title = String(patch.title).trim().slice(0, 200);
    }
    for (const axis of ['x', 'y']) {
      if (patch[axis] !== undefined && Number.isFinite(Number(patch[axis]))) {
        nextFm[axis] = Math.round(Number(patch[axis]));
      }
    }
    if (patch.w !== undefined && Number.isFinite(Number(patch.w))) nextFm.w = clampDim(patch.w, 200, 1600, 320);
    if (patch.h !== undefined && Number.isFinite(Number(patch.h))) nextFm.h = clampDim(patch.h, 160, 1600, 280);

    const nextContent = Meta.withFrontmatter(split.body, nextFm);
    const entry = vault.write(clean, nextContent, { baseMtime: patch.baseMtime });

    return {
      path: entry.path,
      title: typeof nextFm.title === 'string' && nextFm.title ? nextFm.title : Meta.stem(entry.path),
      color: nextFm.color,
      floating: !!nextFm.floating,
      topmost: nextFm.topmost !== false,
      opacity: clampOpacity(nextFm.opacity, 1),
      meta: nextFm,
      mtime: entry.mtime,
    };
  }
}

function registerWindowRoutes(routes, { needVault, broadcast, store: providedStore } = {}) {
  const store = providedStore || new WindowsStore();

  routes['GET /api/windows'] = () => store.loadWindows(needVault());

  routes['PUT /api/windows'] = async (ctx) => {
    const saved = store.saveWindows(needVault(), await ctx.json());
    if (typeof broadcast === 'function') broadcast('windows', saved);
    return saved;
  };

  routes['GET /api/floating-notes'] = () => {
    const vault = needVault();
    return {
      folder: store.floatingFolder(vault),
      notes: store.listFloatingNotes(vault),
    };
  };

  routes['POST /api/floating-notes'] = async (ctx) => {
    const body = await ctx.json();
    if (body !== undefined && body !== null && (typeof body !== 'object' || Array.isArray(body))) {
      throw new VaultError('Corps de requête invalide.');
    }
    const created = store.createFloatingNote(needVault(), body || {});
    if (typeof broadcast === 'function') broadcast('floating-notes', { action: 'create', path: created.path });
    return created;
  };

  routes['PUT /api/floating-notes/meta'] = async (ctx) => {
    const body = await ctx.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new VaultError('Corps de requête invalide.');
    }
    const updated = store.updateFloatingNoteMeta(needVault(), body.path, body);
    if (typeof broadcast === 'function') broadcast('floating-notes', { action: 'meta', path: updated.path });
    return updated;
  };

  return store;
}

module.exports = {
  WindowsStore,
  registerWindowRoutes,
  FLOATING_COLORS,
  DEFAULT_FLOATING_FOLDER,
};
