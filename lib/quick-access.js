'use strict';

// Opale — Quick Access shortcuts stored per-vault (.opale/quick-access.json)
// and/or globally in appdata (quick-access.json). Opening only resolves by
// registered ID and spawns explorer.exe / rundll32.exe without shell: true.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const appdata = require('./appdata.js');
const { VaultError, cleanRelative, CONFIG_DIR } = require('./vault.js');

const VALID_KINDS = new Set(['folder', 'file', 'note', 'app', 'url', 'vault']);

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

function validateTarget(kind, rawTarget) {
  if (!VALID_KINDS.has(kind)) throw new VaultError('Type de raccourci invalide.');
  const target = String(rawTarget == null ? '' : rawTarget).trim();
  if (!target) throw new VaultError('Cible du raccourci manquante.');
  if (/[\u0000-\u001f\u007f]/.test(target)) throw new VaultError('Caractères de contrôle interdits dans la cible.');

  if (kind === 'url') {
    let parsed;
    try { parsed = new URL(target); } catch { throw new VaultError('URL invalide.'); }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new VaultError('Seules les URL http:// et https:// sont autorisées.');
    if (parsed.username || parsed.password) throw new VaultError('L’URL ne doit pas contenir d’identifiants.');
    return parsed.href;
  }

  if (kind === 'note') {
    if (path.isAbsolute(target)) throw new VaultError('Une note Opale doit être indiquée par son chemin dans le coffre.');
    if (path.extname(target).toLowerCase() !== '.md') throw new VaultError('Une note Opale doit être un fichier Markdown (.md).');
  }

  if (/^(\\\\|\/\/)/.test(target)) {
    throw new VaultError('Les chemins réseau UNC sont interdits.');
  }

  if (!path.isAbsolute(target)) {
    return cleanRelative(target);
  }
  return path.resolve(target);
}

function resolveDiskTarget(vault, item) {
  const target = validateTarget(item.kind, item.target);
  if (item.kind === 'url') return target;

  let resolved;
  if (path.isAbsolute(target)) {
    resolved = path.resolve(target);
  } else if (vault) {
    resolved = vault.abs(cleanRelative(target));
  } else {
    throw new VaultError('Chemin absolu requis sans coffre ouvert.');
  }

  if (!fs.existsSync(resolved)) {
    throw new VaultError(`Cible introuvable sur le disque : « ${item.label || resolved} ».`, 404, 'missing');
  }
  const stat = fs.statSync(resolved);
  if ((item.kind === 'folder' || item.kind === 'vault') && !stat.isDirectory()) {
    throw new VaultError('La cible n’est pas un dossier.');
  }
  if (item.kind === 'file' && !stat.isFile()) {
    throw new VaultError('La cible n’est pas un fichier.');
  }
  if (item.kind === 'note' && (!stat.isFile() || path.extname(resolved).toLowerCase() !== '.md')) {
    throw new VaultError('La cible n’est pas une note Markdown.');
  }
  if (item.kind === 'app' && !stat.isFile() && !(process.platform === 'darwin' && stat.isDirectory())) {
    throw new VaultError('L’application cible est introuvable.');
  }
  return resolved;
}

function spawnTarget(kind, resolved) {
  if (process.platform === 'win32') {
    if (kind === 'folder' || kind === 'vault') {
      spawn('explorer.exe', [resolved], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (kind === 'url' || kind === 'file') {
      spawn('rundll32.exe', ['url.dll,FileProtocolHandler', resolved], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else {
      // 'app': executable or shortcut
      const ext = path.extname(resolved).toLowerCase();
      if (ext === '.exe') {
        spawn(resolved, [], { detached: true, stdio: 'ignore' }).unref();
      } else {
        spawn('rundll32.exe', ['url.dll,FileProtocolHandler', resolved], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      }
    }
    return;
  }
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawn(cmd, [resolved], { detached: true, stdio: 'ignore' }).unref();
}

class QuickAccessStore {
  constructor(options = {}) {
    this.home = options.home || appdata.homeDir();
    this.globalFile = path.join(this.home, 'quick-access.json');
  }

  _vaultFile(vault) {
    return path.join(vault.root, CONFIG_DIR, 'quick-access.json');
  }

  _readList(file, scope) {
    const data = appdata.readJson(file, { items: [] });
    const list = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
    return list
      .filter((item) => item && typeof item === 'object' && item.id && item.label && item.target)
      .map((item) => ({ ...item, scope: item.scope || scope }));
  }

  _writeList(file, items) {
    atomicWrite(file, JSON.stringify({ version: 1, items }, null, 2));
  }

  list(vault) {
    const globalItems = this._readList(this.globalFile, 'global');
    const vaultItems = vault ? this._readList(this._vaultFile(vault), 'vault') : [];
    const merged = [...vaultItems, ...globalItems];
    merged.sort((a, b) => {
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      const g = String(a.group || '').localeCompare(String(b.group || ''), 'fr');
      if (g !== 0) return g;
      return String(a.label || '').localeCompare(String(b.label || ''), 'fr');
    });
    return merged;
  }

  add(vault, data = {}) {
    const label = String(data.label || '').trim();
    if (!label) throw new VaultError('Libellé du raccourci requis.');
    const kind = String(data.kind || 'folder').trim();
    const target = validateTarget(kind, data.target);
    const scope = data.scope === 'global' || !vault ? 'global' : 'vault';
    if (scope === 'vault' && !vault) throw new VaultError('Aucun coffre ouvert.', 409, 'no-vault');
    if (kind === 'note' && scope !== 'vault') throw new VaultError('Un raccourci de note doit être enregistré dans le coffre.');

    const item = {
      id: crypto.randomBytes(6).toString('hex'),
      label: label.slice(0, 120),
      kind,
      target,
      group: String(data.group || 'Général').trim().slice(0, 60) || 'Général',
      pinned: !!data.pinned,
      scope,
      createdAt: Date.now(),
    };

    const file = scope === 'vault' ? this._vaultFile(vault) : this.globalFile;
    const list = this._readList(file, scope);
    list.push(item);
    this._writeList(file, list);
    return item;
  }

  update(vault, id, patch = {}) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new VaultError('Identifiant requis.');
    const locations = [
      ...(vault ? [{ file: this._vaultFile(vault), scope: 'vault' }] : []),
      { file: this.globalFile, scope: 'global' },
    ];
    for (const loc of locations) {
      const list = this._readList(loc.file, loc.scope);
      const idx = list.findIndex((item) => item.id === cleanId);
      if (idx < 0) continue;
      const current = list[idx];
      const nextKind = patch.kind !== undefined ? String(patch.kind).trim() : current.kind;
      if (nextKind === 'note' && loc.scope !== 'vault') throw new VaultError('Un raccourci de note doit être enregistré dans le coffre.');
      const nextTarget = patch.target !== undefined ? validateTarget(nextKind, patch.target) : validateTarget(nextKind, current.target);
      const nextLabel = patch.label !== undefined ? String(patch.label).trim() : current.label;
      if (!nextLabel) throw new VaultError('Libellé du raccourci requis.');
      const updated = {
        ...current,
        label: nextLabel.slice(0, 120),
        kind: nextKind,
        target: nextTarget,
        group: patch.group !== undefined ? (String(patch.group).trim().slice(0, 60) || 'Général') : current.group,
        pinned: patch.pinned !== undefined ? !!patch.pinned : current.pinned,
      };
      list[idx] = updated;
      this._writeList(loc.file, list);
      return updated;
    }
    throw new VaultError('Raccourci introuvable.', 404, 'missing');
  }

  remove(vault, id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new VaultError('Identifiant requis.');
    const locations = [
      ...(vault ? [{ file: this._vaultFile(vault), scope: 'vault' }] : []),
      { file: this.globalFile, scope: 'global' },
    ];
    for (const loc of locations) {
      const list = this._readList(loc.file, loc.scope);
      const next = list.filter((item) => item.id !== cleanId);
      if (next.length !== list.length) {
        this._writeList(loc.file, next);
        return { ok: true, id: cleanId };
      }
    }
    throw new VaultError('Raccourci introuvable.', 404, 'missing');
  }

  open(vault, id, options = {}) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new VaultError('Identifiant requis.');
    const item = this.list(vault).find((entry) => entry.id === cleanId);
    if (!item) throw new VaultError('Raccourci introuvable.', 404, 'missing');
    const resolved = resolveDiskTarget(vault, item);
    if (typeof options.opener === 'function') {
      options.opener(item, resolved);
    } else if (item.kind !== 'note') {
      spawnTarget(item.kind, resolved);
    }
    return { ok: true, item, resolved };
  }
}

function registerQuickAccessRoutes(routes, { needVault, quickAccess, home, opener } = {}) {
  const store = quickAccess || new QuickAccessStore({ home });
  const optionalVault = () => {
    try { return needVault(); } catch { return null; }
  };

  routes['GET /api/quick-access'] = () => ({ items: store.list(optionalVault()) });

  routes['POST /api/quick-access'] = async (ctx) => {
    const body = await ctx.json();
    const vault = body.scope === 'vault' ? needVault() : optionalVault();
    return { item: store.add(vault, body) };
  };

  routes['PUT /api/quick-access'] = async (ctx) => {
    const body = await ctx.json();
    return { item: store.update(optionalVault(), body.id, body) };
  };

  routes['DELETE /api/quick-access'] = async (ctx) => {
    let id = ctx.query.get('id') || '';
    if (!id) {
      const body = await ctx.json().catch(() => ({}));
      id = String(body.id || '');
    }
    return store.remove(optionalVault(), id);
  };

  routes['POST /api/quick-access/open'] = async (ctx) => {
    const body = await ctx.json();
    return store.open(optionalVault(), body.id, { opener });
  };

  return store;
}

module.exports = { QuickAccessStore, registerQuickAccessRoutes, validateTarget, resolveDiskTarget, VALID_KINDS };
