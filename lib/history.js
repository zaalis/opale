'use strict';

// Opale — version history (compressed snapshots under .opale/history) and
// local trash restoration (.trash).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const Meta = require('../shared/meta.js');
const Board = require('../shared/board.js');
const { VaultError, cleanRelative, TRASH_DIR } = require('./vault.js');
const { diff } = require('./merge.js');

const HISTORY_DIR = 'history';
const DEFAULT_THROTTLE_MS = 120 * 1000;
const MAX_VERSIONS_PER_FILE = 200;
const DEFAULT_MAX_TOTAL_BYTES = 200 * 1024 * 1024;
const FORCE_REASONS = new Set(['delete', 'restore', 'ai', 'manual', 'rename']);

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

function pathKey(relPath) {
  return crypto.createHash('sha256').update(relPath.toLowerCase(), 'utf8').digest('hex');
}

function validId(id) {
  const clean = String(id || '').trim();
  if (!/^[a-f0-9_-]{4,64}$/i.test(clean)) throw new VaultError('Identifiant de version invalide.');
  return clean;
}

function summarizeBoardElement(el) {
  const d = el.data || {};
  const label = d.title || d.text || d.file || d.url || d.label || d.name || d.question || '';
  const short = String(label).replace(/\s+/g, ' ').trim().slice(0, 60);
  return short ? `${el.kind} (${short})` : el.kind;
}

function changedElementFields(a, b) {
  const changed = [];
  if (a.x !== b.x || a.y !== b.y) changed.push('position');
  if (a.w !== b.w || a.h !== b.h) changed.push('dimensions');
  if (a.rotation !== b.rotation) changed.push('rotation');
  if (a.layer !== b.layer) changed.push('calque');
  if (a.locked !== b.locked) changed.push('verrouillage');
  if (a.group !== b.group) changed.push('groupe');
  if (JSON.stringify(a.style) !== JSON.stringify(b.style)) changed.push('style');
  if (JSON.stringify(a.data) !== JSON.stringify(b.data)) changed.push('contenu');
  if (JSON.stringify(a.from) !== JSON.stringify(b.from) || JSON.stringify(a.to) !== JSON.stringify(b.to)) changed.push('connexions');
  return changed;
}

function diffBoardDocs(textA, textB) {
  const parsedA = Board.parse(textA);
  const parsedB = Board.parse(textB);
  const byIdA = new Map(parsedA.doc.elements.map((el) => [el.id, el]));
  const byIdB = new Map(parsedB.doc.elements.map((el) => [el.id, el]));

  const added = [];
  const removed = [];
  const modified = [];
  let unchangedCount = 0;

  for (const elB of parsedB.doc.elements) {
    const elA = byIdA.get(elB.id);
    if (!elA) {
      added.push({ id: elB.id, kind: elB.kind, summary: summarizeBoardElement(elB), after: elB });
      continue;
    }
    const fields = changedElementFields(elA, elB);
    if (fields.length) {
      modified.push({ id: elB.id, kind: elB.kind, summary: summarizeBoardElement(elB), fields, before: elA, after: elB });
    } else {
      unchangedCount++;
    }
  }
  for (const elA of parsedA.doc.elements) {
    if (!byIdB.has(elA.id)) {
      removed.push({ id: elA.id, kind: elA.kind, summary: summarizeBoardElement(elA), before: elA });
    }
  }

  const layersChanged = JSON.stringify(parsedA.doc.layers) !== JSON.stringify(parsedB.doc.layers);
  const settingsChanged = JSON.stringify(parsedA.doc.settings) !== JSON.stringify(parsedB.doc.settings);

  const parts = [];
  if (added.length) parts.push(`+${added.length} ajouté${added.length > 1 ? 's' : ''}`);
  if (removed.length) parts.push(`-${removed.length} supprimé${removed.length > 1 ? 's' : ''}`);
  if (modified.length) parts.push(`~${modified.length} modifié${modified.length > 1 ? 's' : ''}`);
  if (layersChanged) parts.push('calques modifiés');
  if (settingsChanged) parts.push('réglages modifiés');

  return {
    kind: 'canvas',
    summary: parts.length ? parts.join(', ') : 'Aucune différence',
    added,
    removed,
    modified,
    unchangedCount,
    layersChanged,
    settingsChanged,
    stats: { added: added.length, removed: removed.length, modified: modified.length },
  };
}

function buildTextLines(linesA, linesB, hunks) {
  const lines = [];
  let added = 0;
  let removed = 0;
  if (!hunks) {
    for (let i = 0; i < linesA.length; i++) { removed++; lines.push({ type: 'del', text: linesA[i], oldLine: i + 1, newLine: null }); }
    for (let i = 0; i < linesB.length; i++) { added++; lines.push({ type: 'add', text: linesB[i], oldLine: null, newLine: i + 1 }); }
    return { lines, stats: { added, removed } };
  }
  let aPos = 0;
  let bPos = 0;
  for (const hunk of hunks) {
    while (aPos < hunk.aStart && bPos < hunk.bStart) {
      lines.push({ type: 'context', text: linesA[aPos], oldLine: aPos + 1, newLine: bPos + 1 });
      aPos++;
      bPos++;
    }
    for (let k = 0; k < hunk.aLen; k++) {
      removed++;
      lines.push({ type: 'del', text: linesA[aPos], oldLine: aPos + 1, newLine: null });
      aPos++;
    }
    for (let k = 0; k < hunk.bLen; k++) {
      added++;
      lines.push({ type: 'add', text: linesB[bPos], oldLine: null, newLine: bPos + 1 });
      bPos++;
    }
  }
  while (aPos < linesA.length && bPos < linesB.length) {
    lines.push({ type: 'context', text: linesA[aPos], oldLine: aPos + 1, newLine: bPos + 1 });
    aPos++;
    bPos++;
  }
  return { lines, stats: { added, removed } };
}

class HistoryStore {
  constructor(options = {}) {
    this.throttleMs = Number.isFinite(options.throttleMs) ? options.throttleMs : DEFAULT_THROTTLE_MS;
    this.maxVersions = Number.isFinite(options.maxVersions) ? options.maxVersions : MAX_VERSIONS_PER_FILE;
    this.maxTotalBytes = Number.isFinite(options.maxTotalBytes) && options.maxTotalBytes > 0
      ? options.maxTotalBytes
      : DEFAULT_MAX_TOTAL_BYTES;
  }

  _rootDir(vault) {
    return path.join(vault.root, '.opale', HISTORY_DIR);
  }

  _dirFor(vault, relPath) {
    return path.join(this._rootDir(vault), pathKey(relPath));
  }

  _readIndex(dir, relPath) {
    const file = path.join(dir, 'index.json');
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data && typeof data === 'object' && Array.isArray(data.versions)) {
        return { path: data.path || relPath, versions: data.versions };
      }
    } catch {}
    return { path: relPath, versions: [] };
  }

  _writeIndex(dir, index) {
    atomicWrite(path.join(dir, 'index.json'), JSON.stringify(index, null, 2));
  }

  _assertInside(baseDir, target) {
    const resolvedBase = path.resolve(baseDir);
    const resolvedTarget = path.resolve(target);
    const baseKey = resolvedBase.toLowerCase();
    const targetKey = resolvedTarget.toLowerCase();
    if (targetKey !== baseKey && !targetKey.startsWith(baseKey + path.sep)) {
      throw new VaultError('Chemin invalide.', 403, 'outside');
    }
  }

  _trimVersions(dir, index) {
    const evicted = [];
    while (index.versions.length > this.maxVersions) {
      const removed = index.versions.pop();
      if (removed && removed.file) {
        evicted.push(path.join(dir, path.basename(removed.file)));
      }
    }
    this._writeIndex(dir, index);
    for (const oldFile of evicted) {
      try { fs.rmSync(oldFile, { force: true }); } catch {}
    }
  }

  _enforceGlobalLimit(vault, protectedDir, protectedId) {
    const rootDir = this._rootDir(vault);
    if (!fs.existsSync(rootDir)) return;

    let entries;
    try { entries = fs.readdirSync(rootDir, { withFileTypes: true }); } catch { return; }

    const snapshots = [];
    let totalBytes = 0;

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const subDir = path.join(rootDir, entry.name);
      const idx = this._readIndex(subDir, '');
      for (const ver of idx.versions) {
        let bytes = Number(ver.compressedSize);
        if (!Number.isFinite(bytes) || bytes < 0) {
          try {
            bytes = fs.statSync(path.join(subDir, path.basename(ver.file || ''))).size;
          } catch {
            bytes = 0;
          }
        }
        totalBytes += bytes;
        const isProtected = subDir.toLowerCase() === protectedDir.toLowerCase() && ver.id === protectedId;
        if (!isProtected) {
          snapshots.push({ subDir, idx, ver, bytes });
        }
      }
    }

    if (totalBytes <= this.maxTotalBytes) return;

    snapshots.sort((a, b) => (Number(a.ver.ts) || 0) - (Number(b.ver.ts) || 0));

    const touched = new Map();
    for (const snap of snapshots) {
      if (totalBytes <= this.maxTotalBytes) break;
      totalBytes -= snap.bytes;
      let state = touched.get(snap.subDir);
      if (!state) {
        state = { idx: snap.idx, removeIds: new Set(), filesToDelete: [] };
        touched.set(snap.subDir, state);
      }
      state.removeIds.add(snap.ver.id);
      if (snap.ver.file) {
        state.filesToDelete.push(path.join(snap.subDir, path.basename(snap.ver.file)));
      }
    }

    for (const [subDir, state] of touched.entries()) {
      state.idx.versions = state.idx.versions.filter((v) => !state.removeIds.has(v.id));
      this._writeIndex(subDir, state.idx);
      for (const oldFile of state.filesToDelete) {
        try { fs.rmSync(oldFile, { force: true }); } catch {}
      }
      if (state.idx.versions.length === 0) {
        try { fs.rmSync(subDir, { recursive: true, force: true }); } catch {}
      }
    }
  }

  capture(vault, relPath, content, options = {}) {
    const clean = vault.canonical(cleanRelative(relPath));
    const text = String(content == null ? '' : content);
    const reason = String(options.reason || 'edit');
    const force = options.force === true || FORCE_REASONS.has(reason);
    const now = Number.isFinite(options.now) ? options.now : Date.now();
    const sha256 = crypto.createHash('sha256').update(text, 'utf8').digest('hex');

    const dir = this._dirFor(vault, clean);
    const index = this._readIndex(dir, clean);
    index.path = clean;
    const latest = index.versions[0] || null;

    if (latest && latest.sha256 === sha256) {
      return { saved: false, reason: 'duplicate', entry: latest };
    }
    if (!force && latest && now - latest.ts < this.throttleMs) {
      return { saved: false, reason: 'throttled', entry: latest };
    }

    const id = crypto.randomBytes(4).toString('hex');
    const file = `${now}-${id}.gz`;
    const full = path.join(dir, file);
    this._assertInside(dir, full);
    const compressed = zlib.gzipSync(Buffer.from(text, 'utf8'));
    atomicWrite(full, compressed);

    const entry = {
      id,
      ts: now,
      sha256,
      size: Buffer.byteLength(text, 'utf8'),
      compressedSize: compressed.length,
      reason,
      file,
    };
    index.versions.unshift(entry);
    this._trimVersions(dir, index);
    this._enforceGlobalLimit(vault, dir, entry.id);
    return { saved: true, entry };
  }

  onRename(vault, fromRef, toRef) {
    const fromClean = cleanRelative(fromRef);
    const toClean = cleanRelative(toRef);
    if (fromClean === toClean) return { moved: 0 };

    const rootDir = this._rootDir(vault);
    if (!fs.existsSync(rootDir)) return { moved: 0 };

    let moved = 0;
    const migrateSingle = (oldRel, newRel) => {
      const fromDir = this._dirFor(vault, oldRel);
      if (!fs.existsSync(fromDir)) return;
      const toDir = this._dirFor(vault, newRel);
      if (fromDir.toLowerCase() === toDir.toLowerCase()) {
        const index = this._readIndex(fromDir, newRel);
        index.path = newRel;
        this._trimVersions(fromDir, index);
        moved++;
        return;
      }
      const fromIndex = this._readIndex(fromDir, oldRel);
      const toIndex = this._readIndex(toDir, newRel);
      fs.mkdirSync(toDir, { recursive: true });
      const seenIds = new Set(toIndex.versions.map((v) => v.id));
      for (const item of fromIndex.versions) {
        if (!item.file) continue;
        const src = path.join(fromDir, path.basename(item.file));
        const dst = path.join(toDir, path.basename(item.file));
        if (fs.existsSync(src) && !fs.existsSync(dst)) {
          fs.renameSync(src, dst);
        }
        if (!seenIds.has(item.id)) {
          toIndex.versions.push(item);
          seenIds.add(item.id);
        }
      }
      toIndex.versions.sort((a, b) => b.ts - a.ts);
      toIndex.path = newRel;
      this._trimVersions(toDir, toIndex);
      fs.rmSync(fromDir, { recursive: true, force: true });
      moved++;
    };

    migrateSingle(fromClean, toClean);

    // Also migrate any child paths if a folder was renamed.
    const prefix = fromClean.toLowerCase() + '/';
    for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(rootDir, entry.name);
      const idx = this._readIndex(dir, '');
      if (idx.path && idx.path.toLowerCase().startsWith(prefix)) {
        const suffix = idx.path.slice(fromClean.length);
        migrateSingle(idx.path, toClean + suffix);
      }
    }
    return { moved };
  }

  list(vault, relPath) {
    const clean = vault.canonical(cleanRelative(relPath));
    const dir = this._dirFor(vault, clean);
    const index = this._readIndex(dir, clean);
    return {
      path: clean,
      versions: index.versions.map(({ id, ts, sha256, size, compressedSize, reason }) => ({
        id, ts, sha256, size, compressedSize, reason,
      })),
    };
  }

  readVersion(vault, relPath, id) {
    const clean = vault.canonical(cleanRelative(relPath));
    if (id === 'current') {
      const current = vault.read(clean);
      return {
        path: clean,
        id: 'current',
        ts: current.mtime,
        sha256: crypto.createHash('sha256').update(current.content, 'utf8').digest('hex'),
        size: current.size,
        reason: 'current',
        content: current.content,
      };
    }
    const cleanId = validId(id);
    const dir = this._dirFor(vault, clean);
    const index = this._readIndex(dir, clean);
    const entry = index.versions.find((v) => v.id === cleanId);
    if (!entry) throw new VaultError('Version introuvable.', 404, 'missing');
    const full = path.join(dir, path.basename(entry.file));
    this._assertInside(dir, full);
    if (!fs.existsSync(full)) throw new VaultError('Archive de version introuvable.', 404, 'missing');
    const content = zlib.gunzipSync(fs.readFileSync(full)).toString('utf8');
    return {
      path: clean,
      id: entry.id,
      ts: entry.ts,
      sha256: entry.sha256,
      size: entry.size,
      reason: entry.reason,
      content,
    };
  }

  diffVersions(vault, relPath, fromId, toId) {
    const clean = vault.canonical(cleanRelative(relPath));
    const fromVersion = this.readVersion(vault, clean, fromId);
    const toVersion = this.readVersion(vault, clean, toId);
    const ext = Meta.extOf(clean);
    if (ext === 'canvas' || ext === 'op') {
      return {
        path: clean,
        from: { id: fromVersion.id, ts: fromVersion.ts, reason: fromVersion.reason },
        to: { id: toVersion.id, ts: toVersion.ts, reason: toVersion.reason },
        ...diffBoardDocs(fromVersion.content, toVersion.content),
      };
    }
    const linesA = fromVersion.content.replace(/\r\n?/g, '\n').split('\n');
    const linesB = toVersion.content.replace(/\r\n?/g, '\n').split('\n');
    const hunks = diff(linesA, linesB);
    const { lines, stats } = buildTextLines(linesA, linesB, hunks);
    return {
      path: clean,
      kind: 'text',
      from: { id: fromVersion.id, ts: fromVersion.ts, reason: fromVersion.reason },
      to: { id: toVersion.id, ts: toVersion.ts, reason: toVersion.reason },
      hunks: hunks || [],
      lines,
      stats,
      tooLarge: hunks === null,
    };
  }

  restore(vault, relPath, id, options = {}) {
    const clean = vault.canonical(cleanRelative(relPath));
    const version = this.readVersion(vault, clean, id);
    if (options.asCopy) {
      const folder = Meta.dirName(clean);
      const ext = Meta.extOf(clean);
      const stem = Meta.stem(clean);
      const target = vault.uniquePath(folder, `${stem} (version)`, ext);
      const entry = vault.write(target, version.content, { createOnly: true });
      this.capture(vault, entry.path, version.content, { reason: 'restore', force: true });
      return { path: entry.path, restoredFrom: version.id, asCopy: true, mtime: entry.mtime };
    }
    if (vault.exists(clean)) {
      try {
        const current = vault.read(clean);
        this.capture(vault, clean, current.content, { reason: 'restore', force: true });
      } catch {}
    }
    const entry = vault.write(clean, version.content);
    this.capture(vault, entry.path, version.content, { reason: 'restore', force: true });
    return { path: entry.path, restoredFrom: version.id, asCopy: false, mtime: entry.mtime };
  }

  listTrash(vault) {
    const trashRoot = path.join(vault.root, TRASH_DIR);
    if (!fs.existsSync(trashRoot)) return [];
    const items = [];
    const walk = (rel) => {
      const dir = rel ? path.join(trashRoot, ...rel.split('/')) : trashRoot;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const child = rel ? `${rel}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(child);
        } else if (entry.isFile()) {
          try {
            const stat = fs.statSync(full);
            items.push({
              trashName: child,
              name: entry.name,
              folder: Meta.dirName(child),
              kind: Meta.kindOf(child),
              size: stat.size,
              mtime: Math.round(stat.mtimeMs),
            });
          } catch {}
        }
      }
    };
    walk('');
    items.sort((a, b) => b.mtime - a.mtime || a.trashName.localeCompare(b.trashName));
    return items;
  }

  restoreTrash(vault, trashName) {
    const cleanTrash = cleanRelative(String(trashName || ''));
    const trashRoot = path.join(vault.root, TRASH_DIR);
    const fullTrash = path.join(trashRoot, ...cleanTrash.split('/'));
    if (!fs.existsSync(fullTrash)) throw new VaultError('Élément introuvable dans la corbeille.', 404, 'missing');
    const realTrashRoot = fs.realpathSync(trashRoot);
    const realFull = fs.realpathSync(fullTrash);
    if (!realFull.toLowerCase().startsWith(realTrashRoot.toLowerCase() + path.sep)) {
      throw new VaultError('Chemin de corbeille invalide.', 403, 'outside');
    }
    const stat = fs.statSync(fullTrash);
    if (stat.isDirectory()) throw new VaultError('Restauration de dossier non prise en charge directement.', 400, 'folder');

    let dest = cleanTrash;
    if (vault.exists(dest)) {
      dest = vault.uniquePath(Meta.dirName(cleanTrash), Meta.stem(cleanTrash), Meta.extOf(cleanTrash));
    }
    const bytes = fs.readFileSync(fullTrash);
    const kind = Meta.kindOf(dest);
    let entry;
    if (kind === 'note' || kind === 'board') {
      entry = vault.write(dest, bytes.toString('utf8'));
    } else {
      entry = vault.writeBinary(dest, bytes);
    }
    fs.rmSync(fullTrash, { force: true });
    // Clean up empty parent directories inside .trash.
    let parent = path.dirname(fullTrash);
    while (parent.toLowerCase() !== realTrashRoot.toLowerCase() && parent.toLowerCase().startsWith(realTrashRoot.toLowerCase() + path.sep)) {
      try {
        if (fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
        else break;
      } catch { break; }
      parent = path.dirname(parent);
    }
    return { trashName: cleanTrash, path: entry.path, mtime: entry.mtime };
  }
}

function registerHistoryRoutes(routes, { needVault, history = new HistoryStore() }) {
  routes['GET /api/history'] = (ctx) => history.list(needVault(), ctx.query.get('path') || '');
  routes['GET /api/history/version'] = (ctx) => history.readVersion(needVault(), ctx.query.get('path') || '', ctx.query.get('id') || '');
  routes['GET /api/history/diff'] = (ctx) => history.diffVersions(needVault(), ctx.query.get('path') || '', ctx.query.get('from') || '', ctx.query.get('to') || '');
  routes['POST /api/history/restore'] = async (ctx) => {
    const body = await ctx.json();
    return history.restore(needVault(), String(body.path || ''), String(body.id || ''), { asCopy: body.asCopy === true });
  };
  routes['GET /api/trash'] = () => ({ items: history.listTrash(needVault()) });
  routes['POST /api/trash/restore'] = async (ctx) => {
    const body = await ctx.json();
    return history.restoreTrash(needVault(), String(body.trashName || body.path || ''));
  };
  return history;
}

module.exports = { HistoryStore, registerHistoryRoutes, diffBoardDocs, DEFAULT_THROTTLE_MS, DEFAULT_MAX_TOTAL_BYTES };
