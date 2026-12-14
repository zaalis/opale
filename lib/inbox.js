'use strict';

// Opale — Drop Zone & Inbox: captures arbitrary binary files (.blend, .fbx,
// .obj, .glb, PDF, images…), text snippets, and URLs into a configurable vault
// inbox folder with .opale/inbox.json index and 1-click triage actions.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Meta = require('../shared/meta.js');
const { VaultError, cleanRelative, CONFIG_DIR } = require('./vault.js');

const DEFAULT_INBOX_FOLDER = 'Boîte de réception';
const MAX_UPLOAD_BYTES = 300 * 1024 * 1024;
const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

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

function sanitizeFileName(rawName) {
  const base = path.basename(String(rawName || 'Fichier').replace(/\\/g, '/').trim()) || 'Fichier';
  let cleaned = base
    .replace(/[<>:"|?*\u0000-\u001f/\\]/g, '_')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  if (!cleaned) cleaned = 'Fichier';
  if (RESERVED_NAME.test(cleaned)) cleaned = `_${cleaned}`;
  return cleaned;
}

function sanitizeTitleForFile(title, fallback = 'Capture') {
  let cleaned = String(title || '')
    .replace(/[<>:"|?*\u0000-\u001f/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .trim()
    .slice(0, 80);
  if (!cleaned) return fallback;
  if (RESERVED_NAME.test(cleaned)) cleaned = `_${cleaned}`;
  return cleaned;
}

class InboxStore {
  inboxFolder(vault) {
    let configured = vault.settings?.inboxFolder;
    if (!configured) {
      try {
        const appCfg = JSON.parse(fs.readFileSync(path.join(vault.root, CONFIG_DIR, 'app.json'), 'utf8'));
        if (appCfg && typeof appCfg.inboxFolder === 'string') configured = appCfg.inboxFolder;
      } catch {}
    }
    const raw = String(configured || DEFAULT_INBOX_FOLDER).trim() || DEFAULT_INBOX_FOLDER;
    return cleanRelative(raw);
  }

  _indexFile(vault) {
    return path.join(vault.root, CONFIG_DIR, 'inbox.json');
  }

  _load(vault) {
    try {
      const data = JSON.parse(fs.readFileSync(this._indexFile(vault), 'utf8'));
      if (data && Array.isArray(data.items)) return data.items;
    } catch {}
    return [];
  }

  _save(vault, items) {
    atomicWrite(this._indexFile(vault), JSON.stringify({ version: 1, items }, null, 2));
  }

  list(vault, options = {}) {
    const folder = this.inboxFolder(vault);
    const items = this._load(vault);
    let changed = false;

    // Keep file items synchronized if files were moved/deleted externally.
    const kept = [];
    const indexedPaths = new Set();
    for (const item of items) {
      if (item.kind === 'file' && item.path) {
        if (!vault.exists(item.path)) {
          changed = true;
          continue;
        }
        indexedPaths.add(item.path.toLowerCase());
      }
      kept.push(item);
    }

    // Discover untracked files sitting directly in the inbox folder.
    const prefix = folder.toLowerCase() + '/';
    const archivesPrefix = (folder + '/Archives/').toLowerCase();
    for (const entry of vault.files.values()) {
      const lower = entry.path.toLowerCase();
      if (lower.startsWith(prefix) && !lower.startsWith(archivesPrefix) && !indexedPaths.has(lower)) {
        kept.unshift({
          id: crypto.randomBytes(6).toString('hex'),
          kind: 'file',
          title: Meta.baseName(entry.path),
          path: entry.path,
          ext: Meta.extOf(entry.path),
          size: entry.size,
          createdAt: entry.ctime || entry.mtime || Date.now(),
          status: 'pending',
        });
        changed = true;
      }
    }

    if (changed) this._save(vault, kept);

    const status = options.status || 'pending';
    const filtered = status === 'all' ? kept : kept.filter((item) => (item.status || 'pending') === status);
    return { folder, items: filtered };
  }

  addItem(vault, data = {}) {
    const rawUrl = String(data.url || '').trim();
    const rawText = String(data.text || '').trim();
    let kind = String(data.kind || '').trim();
    if (!kind) {
      kind = rawUrl || /^https?:\/\/\S+$/i.test(rawText) ? 'url' : 'text';
    }
    if (kind !== 'text' && kind !== 'url') {
      throw new VaultError('Type d’élément invalide pour la boîte de réception.');
    }

    let url = '';
    let text = rawText;
    if (kind === 'url') {
      const candidate = rawUrl || rawText;
      let parsed;
      try { parsed = new URL(candidate); } catch { throw new VaultError('URL invalide.'); }
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
        throw new VaultError('Seules les URL http:// et https:// sans identifiants sont acceptées.');
      }
      url = parsed.href;
      text = rawText && rawText !== candidate ? rawText : '';
    } else if (!text) {
      throw new VaultError('Le texte à capturer est vide.');
    }

    const title = String(data.title || '').trim() || (
      kind === 'url'
        ? (() => { try { return new URL(url).hostname; } catch { return 'Lien'; } })()
        : text.split(/\r?\n/)[0].trim().slice(0, 60) || 'Note rapide'
    );

    const item = {
      id: crypto.randomBytes(6).toString('hex'),
      kind,
      title,
      url: url || undefined,
      text: text || undefined,
      source: String(data.source || ''),
      createdAt: Date.now(),
      status: 'pending',
    };

    const items = this._load(vault);
    items.unshift(item);
    this._save(vault, items);
    return item;
  }

  uploadFile(vault, rawName, buffer, options = {}) {
    if (!Buffer.isBuffer(buffer)) throw new VaultError('Contenu de fichier invalide.');
    if (buffer.length > MAX_UPLOAD_BYTES) throw new VaultError('Fichier trop volumineux.', 413, 'too-large');
    const cleanName = sanitizeFileName(rawName);
    const ext = Meta.extOf(cleanName);
    const stem = ext ? cleanName.slice(0, -(ext.length + 1)) : cleanName;
    const folder = this.inboxFolder(vault);
    const target = vault.uniquePath(folder, stem || 'Fichier', ext);
    const entry = vault.writeBinary(target, buffer);

    const item = {
      id: crypto.randomBytes(6).toString('hex'),
      kind: 'file',
      title: Meta.baseName(entry.path),
      path: entry.path,
      ext: Meta.extOf(entry.path),
      mime: String(options.mime || 'application/octet-stream'),
      size: entry.size,
      createdAt: Date.now(),
      status: 'pending',
    };
    const items = this._load(vault);
    items.unshift(item);
    this._save(vault, items);
    return item;
  }

  triage(vault, id, options = {}) {
    const cleanId = String(id || '').trim();
    const action = String(options.action || '').trim();
    if (!['move', 'to-note', 'archive', 'delete'].includes(action)) {
      throw new VaultError('Action de tri invalide.');
    }

    const items = this._load(vault);
    const idx = items.findIndex((item) => item.id === cleanId);
    if (idx < 0) throw new VaultError('Élément introuvable dans la boîte de réception.', 404, 'missing');
    const item = items[idx];

    if (action === 'delete') {
      if (item.kind === 'file' && item.path && vault.exists(item.path)) {
        vault.remove(item.path, { permanent: options.permanent === true });
      }
      items.splice(idx, 1);
      this._save(vault, items);
      return { ok: true, action, id: cleanId };
    }

    if (action === 'archive') {
      const folder = this.inboxFolder(vault);
      let nextPath = item.path;
      if (item.kind === 'file' && item.path && vault.exists(item.path)) {
        const archiveFolder = cleanRelative(`${folder}/Archives`);
        const ext = Meta.extOf(item.path);
        const target = vault.uniquePath(archiveFolder, Meta.stem(item.path), ext);
        const moved = vault.rename(item.path, target);
        nextPath = moved.to;
      }
      items[idx] = { ...item, path: nextPath, status: 'archived', archivedAt: Date.now() };
      this._save(vault, items);
      return { ok: true, action, id: cleanId, item: items[idx] };
    }

    if (action === 'move') {
      const targetFolder = cleanRelative(String(options.folder || ''), { allowRoot: true });
      if (item.kind === 'file' && item.path) {
        if (!vault.exists(item.path)) throw new VaultError('Le fichier source est introuvable.', 404, 'missing');
        const ext = Meta.extOf(item.path);
        const target = vault.uniquePath(targetFolder, Meta.stem(item.path), ext);
        const moved = vault.rename(item.path, target);
        items.splice(idx, 1);
        this._save(vault, items);
        return { ok: true, action, id: cleanId, path: moved.to };
      }
      const notePath = this._createNoteFromItem(vault, item, targetFolder, options.noteTitle);
      items.splice(idx, 1);
      this._save(vault, items);
      return { ok: true, action, id: cleanId, path: notePath };
    }

    // action === 'to-note'
    const noteFolder = typeof options.folder === 'string'
      ? cleanRelative(options.folder, { allowRoot: true })
      : vault.newNoteFolder();
    const notePath = this._createNoteFromItem(vault, item, noteFolder, options.noteTitle);
    items.splice(idx, 1);
    this._save(vault, items);
    return { ok: true, action, id: cleanId, notePath, path: notePath };
  }

  _createNoteFromItem(vault, item, folder, customTitle) {
    const safeTitle = sanitizeTitleForFile(customTitle || item.title, 'Capture');
    const target = vault.uniquePath(folder, safeTitle, 'md');
    let content = '';
    if (item.kind === 'file') {
      const kind = Meta.kindOf(item.path);
      const embed = kind === 'image' || kind === 'pdf' || kind === 'audio' || kind === 'video'
        ? `![[${item.path}]]`
        : `[[${item.path}]]`;
      content = `# ${safeTitle}\n\n${embed}\n`;
    } else if (item.kind === 'url') {
      content = `# ${safeTitle}\n\n[${item.url}](${item.url})\n${item.text ? `\n${item.text}\n` : ''}`;
    } else {
      content = item.text || `# ${safeTitle}\n`;
    }
    const entry = vault.write(target, content, { createOnly: true });
    return entry.path;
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
        reject(new VaultError('Fichier trop volumineux.', 413, 'too-large'));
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

function registerInboxRoutes(routes, { needVault, broadcast, inbox } = {}) {
  const store = inbox || new InboxStore();

  routes['GET /api/inbox'] = (ctx) => store.list(needVault(), { status: ctx.query.get('status') || 'pending' });

  routes['POST /api/inbox/item'] = async (ctx) => {
    const item = store.addItem(needVault(), await ctx.json());
    broadcast?.('inbox', { action: 'add', item });
    return { item };
  };

  routes['PUT /api/inbox/upload'] = async (ctx) => {
    const name = ctx.query.get('name') || 'Fichier';
    const mime = ctx.query.get('mime') || String(ctx.req?.headers?.['content-type'] || '');
    const buffer = await readRawBody(ctx.req, MAX_UPLOAD_BYTES);
    const item = store.uploadFile(needVault(), name, buffer, { mime });
    broadcast?.('inbox', { action: 'upload', item });
    return { item };
  };

  routes['POST /api/inbox/triage'] = async (ctx) => {
    const body = await ctx.json();
    const res = store.triage(needVault(), body.id, body);
    broadcast?.('inbox', { action: 'triage', ...res });
    return res;
  };

  return store;
}

module.exports = { InboxStore, registerInboxRoutes, DEFAULT_INBOX_FOLDER, sanitizeFileName };
