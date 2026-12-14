'use strict';

// Opale — intelligent clipboard history stored in appdata (clipboard.json +
// clipboard-media/) with automatic classification, SHA-256 deduplication, and
// a 200-item limit for unpinned entries.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const appdata = require('./appdata.js');
const { VaultError } = require('./vault.js');

const DEFAULT_MAX_UNPINNED = 200;
const MAX_TEXT_CHARS = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

const IMAGE_MIMES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
};

function detectImageExt(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.length >= 6 && (buffer.slice(0, 6).toString('ascii') === 'GIF87a' || buffer.slice(0, 6).toString('ascii') === 'GIF89a')) return 'gif';
  if (buffer.length >= 12 && buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP') return 'webp';
  if (buffer[0] === 0x42 && buffer[1] === 0x4d) return 'bmp';
  const head = buffer.slice(0, 512).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (/^<svg[\s>]/i.test(head) || (/^<\?xml\b/i.test(head) && /<svg[\s>]/i.test(head))) {
    const text = buffer.toString('utf8');
    if (/<\s*script\b/i.test(text)) return null;
    return 'svg';
  }
  return null;
}

function classifyText(raw) {
  const text = String(raw == null ? '' : raw);
  const trimmed = text.trim();
  if (!trimmed) return 'text';

  if (/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed)) return 'color';
  if (/^(rgb|rgba|hsl|hsla|oklch|oklab)\(\s*[-+0-9.%\s,/degturnrad]+\)$/i.test(trimmed)) return 'color';

  if (/^https?:\/\/[^\s<>"']+$/i.test(trimmed) && !trimmed.includes('\n')) return 'link';

  // Code heuristics: structured syntax, keywords, tags, or multi-line code blocks.
  if (
    /^```[\s\S]*```$/m.test(trimmed) ||
    /^(import|export|const|let|var|function|async\s+function|class|interface|type|def|from|package|using|#include|SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER)\b/m.test(trimmed) ||
    /^<[a-zA-Z!/?][^>]*>/.test(trimmed) ||
    ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) ||
    (/=>/.test(trimmed) && /[{}()]/.test(trimmed)) ||
    (/\n/.test(trimmed) && (/[{};]\s*$/m.test(trimmed) || /^\s{2,}(if|for|while|return|const|let|var)\b/m.test(trimmed)))
  ) {
    return 'code';
  }

  return 'text';
}

function makePreview(text, type) {
  const clean = String(text || '').replace(/\r\n?/g, '\n');
  if (type === 'color' || type === 'link') return clean.trim();
  const single = clean.trim();
  return single.length > 260 ? `${single.slice(0, 260)}…` : single;
}

function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), `.~${crypto.randomBytes(6).toString('hex')}.tmp`);
  fs.writeFileSync(temp, data);
  try {
    fs.renameSync(temp, file);
  } catch {
    try { fs.writeFileSync(file, data); } finally { fs.rmSync(temp, { force: true }); }
  }
}

class ClipboardStore {
  constructor(options = {}) {
    this.home = options.home || appdata.homeDir();
    this.maxUnpinned = Number.isFinite(options.maxUnpinned) ? options.maxUnpinned : DEFAULT_MAX_UNPINNED;
    this.file = path.join(this.home, 'clipboard.json');
    this.mediaDir = path.join(this.home, 'clipboard-media');
  }

  _load() {
    const data = appdata.readJson(this.file, { items: [] });
    return Array.isArray(data?.items) ? data.items : [];
  }

  _save(items) {
    atomicWrite(this.file, JSON.stringify({ version: 1, items }, null, 2));
  }

  _removeMedia(item) {
    if (!item || !item.imageFile) return;
    const base = path.basename(item.imageFile);
    const full = path.join(this.mediaDir, base);
    try { fs.rmSync(full, { force: true }); } catch {}
  }

  _enforceLimit(items) {
    const pinned = [];
    const unpinned = [];
    for (const item of items) {
      if (item.pinned) pinned.push(item);
      else unpinned.push(item);
    }
    if (unpinned.length <= this.maxUnpinned) return items;
    const keepUnpinned = new Set(unpinned.slice(0, this.maxUnpinned).map((it) => it.id));
    const kept = [];
    for (const item of items) {
      if (item.pinned || keepUnpinned.has(item.id)) kept.push(item);
      else this._removeMedia(item);
    }
    return kept;
  }

  list(options = {}) {
    let items = this._load();
    if (options.type && options.type !== 'all') {
      items = items.filter((item) => item.type === options.type);
    }
    if (options.pinnedOnly) {
      items = items.filter((item) => item.pinned);
    }
    const query = String(options.query || '').trim().toLowerCase();
    if (query) {
      items = items.filter((item) =>
        String(item.text || '').toLowerCase().includes(query) ||
        String(item.preview || '').toLowerCase().includes(query) ||
        String(item.source || '').toLowerCase().includes(query)
      );
    }
    return items;
  }

  addText(rawText, meta = {}) {
    const text = String(rawText == null ? '' : rawText);
    if (!text.trim()) throw new VaultError('Contenu vide.');
    const bounded = text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS) : text;
    const sha256 = crypto.createHash('sha256').update(bounded, 'utf8').digest('hex');
    const now = Number.isFinite(meta.now) ? meta.now : Date.now();
    const type = classifyText(bounded);

    let items = this._load();
    const existingIdx = items.findIndex((item) => item.sha256 === sha256 && item.type !== 'image');
    if (existingIdx >= 0) {
      const existing = { ...items[existingIdx], ts: now, source: meta.source || items[existingIdx].source || '' };
      items.splice(existingIdx, 1);
      items.unshift(existing);
      this._save(items);
      return { item: existing, deduplicated: true };
    }

    const item = {
      id: crypto.randomBytes(8).toString('hex'),
      type,
      text: bounded,
      preview: makePreview(bounded, type),
      sha256,
      pinned: !!meta.pinned,
      ts: now,
      source: String(meta.source || ''),
    };
    items.unshift(item);
    items = this._enforceLimit(items);
    this._save(items);
    return { item, deduplicated: false };
  }

  addImage(buffer, meta = {}) {
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw new VaultError('Image vide.');
    if (buffer.length > MAX_IMAGE_BYTES) throw new VaultError('Image trop volumineuse (max 25 Mo).', 413, 'too-large');
    const ext = detectImageExt(buffer);
    if (!ext) throw new VaultError('Format d’image non pris en charge.');

    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const now = Number.isFinite(meta.now) ? meta.now : Date.now();

    let items = this._load();
    const existingIdx = items.findIndex((item) => item.sha256 === sha256 && item.type === 'image');
    if (existingIdx >= 0) {
      const existing = { ...items[existingIdx], ts: now, source: meta.source || items[existingIdx].source || '' };
      items.splice(existingIdx, 1);
      items.unshift(existing);
      this._save(items);
      return { item: existing, deduplicated: true };
    }

    const id = crypto.randomBytes(8).toString('hex');
    const imageFile = `${id}.${ext}`;
    fs.mkdirSync(this.mediaDir, { recursive: true });
    atomicWrite(path.join(this.mediaDir, imageFile), buffer);

    const item = {
      id,
      type: 'image',
      text: '',
      preview: meta.name ? String(meta.name) : `Image ${ext.toUpperCase()} (${Math.max(1, Math.round(buffer.length / 1024))} Ko)`,
      imageFile,
      mime: IMAGE_MIMES[ext] || 'image/png',
      size: buffer.length,
      sha256,
      pinned: !!meta.pinned,
      ts: now,
      source: String(meta.source || ''),
    };
    items.unshift(item);
    items = this._enforceLimit(items);
    this._save(items);
    return { item, deduplicated: false };
  }

  setPinned(id, pinned) {
    const cleanId = String(id || '').trim();
    const items = this._load();
    const idx = items.findIndex((item) => item.id === cleanId);
    if (idx < 0) throw new VaultError('Élément du presse-papiers introuvable.', 404, 'missing');
    const nextPinned = pinned === undefined ? !items[idx].pinned : !!pinned;
    items[idx] = { ...items[idx], pinned: nextPinned };
    this._save(items);
    return items[idx];
  }

  remove(id) {
    const cleanId = String(id || '').trim();
    const items = this._load();
    const idx = items.findIndex((item) => item.id === cleanId);
    if (idx < 0) throw new VaultError('Élément du presse-papiers introuvable.', 404, 'missing');
    const [removed] = items.splice(idx, 1);
    this._removeMedia(removed);
    this._save(items);
    return { ok: true, id: cleanId };
  }

  clear(options = {}) {
    const includePinned = options.includePinned === true;
    const items = this._load();
    const kept = [];
    let removedCount = 0;
    for (const item of items) {
      if (!includePinned && item.pinned) {
        kept.push(item);
      } else {
        this._removeMedia(item);
        removedCount++;
      }
    }
    this._save(kept);
    return { ok: true, removed: removedCount, remaining: kept.length };
  }

  getImage(id) {
    const cleanId = String(id || '').trim();
    if (!/^[a-f0-9_-]{4,64}$/i.test(cleanId)) throw new VaultError('Identifiant invalide.');
    const items = this._load();
    const item = items.find((entry) => entry.id === cleanId && entry.type === 'image' && entry.imageFile);
    if (!item) throw new VaultError('Image introuvable.', 404, 'missing');
    const base = path.basename(item.imageFile);
    const full = path.join(this.mediaDir, base);
    const resolvedBase = path.resolve(this.mediaDir).toLowerCase();
    const resolvedFull = path.resolve(full).toLowerCase();
    if (!resolvedFull.startsWith(resolvedBase + path.sep) || !fs.existsSync(full)) {
      throw new VaultError('Fichier image introuvable.', 404, 'missing');
    }
    return { full, mime: item.mime || 'image/png', buffer: fs.readFileSync(full) };
  }
}

function readRawBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const onData = (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        req.removeListener('data', onData);
        req.removeListener('end', onEnd);
        req.removeListener('error', onError);
        req.pause?.();
        reject(new VaultError('Requête trop volumineuse.', 413, 'too-large'));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    };
    const onError = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}

function registerClipboardRoutes(routes, { broadcast, store, home } = {}) {
  const clipboard = store || new ClipboardStore({ home });

  routes['GET /api/clipboard'] = (ctx) => ({
    items: clipboard.list({
      type: ctx.query.get('type') || 'all',
      query: ctx.query.get('q') || '',
      pinnedOnly: ctx.query.get('pinned') === '1',
    }),
  });

  routes['POST /api/clipboard'] = async (ctx) => {
    const ct = String(ctx.req?.headers?.['content-type'] || '').toLowerCase();
    let result;
    if (ct.startsWith('image/')) {
      const buf = await readRawBody(ctx.req, MAX_IMAGE_BYTES);
      result = clipboard.addImage(buf, { mime: ct, source: ctx.query.get('source') || '', name: ctx.query.get('name') || '' });
    } else {
      const body = await ctx.json();
      if (body.dataUrl || body.imageBase64) {
        let base64 = String(body.imageBase64 || '');
        let mime = String(body.mime || 'image/png');
        if (body.dataUrl) {
          const match = /^data:([^;]+);base64,(.+)$/i.exec(String(body.dataUrl));
          if (!match) throw new VaultError('URL de données image invalide.');
          mime = match[1];
          base64 = match[2];
        }
        if (base64.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 4) {
          throw new VaultError('Image trop volumineuse (max 25 Mo).', 413, 'too-large');
        }
        const buf = Buffer.from(base64, 'base64');
        result = clipboard.addImage(buf, { mime, source: body.source || '', name: body.name || '', pinned: body.pinned });
      } else {
        result = clipboard.addText(body.text, { source: body.source || '', pinned: body.pinned });
      }
    }
    broadcast?.('clipboard', { action: 'add', item: result.item });
    return result;
  };

  routes['PUT /api/clipboard/pin'] = async (ctx) => {
    const body = await ctx.json();
    const item = clipboard.setPinned(body.id, body.pinned);
    broadcast?.('clipboard', { action: 'pin', item });
    return { item };
  };

  routes['DELETE /api/clipboard'] = async (ctx) => {
    let id = ctx.query.get('id') || '';
    if (!id) {
      const body = await ctx.json().catch(() => ({}));
      id = String(body.id || '');
    }
    const res = clipboard.remove(id);
    broadcast?.('clipboard', { action: 'delete', id });
    return res;
  };

  routes['POST /api/clipboard/clear'] = async (ctx) => {
    const body = await ctx.json().catch(() => ({}));
    const res = clipboard.clear({ includePinned: body.includePinned === true });
    broadcast?.('clipboard', { action: 'clear' });
    return res;
  };

  routes['GET /api/clipboard/image'] = (ctx) => {
    const img = clipboard.getImage(ctx.query.get('id') || '');
    ctx.res.writeHead(200, {
      'Content-Type': img.mime,
      'Content-Length': img.buffer.length,
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
    });
    ctx.res.end(img.buffer);
    return undefined;
  };

  return clipboard;
}

module.exports = { ClipboardStore, classifyText, detectImageExt, registerClipboardRoutes, DEFAULT_MAX_UNPINNED, MAX_IMAGE_BYTES };
