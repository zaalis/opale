#!/usr/bin/env node
'use strict';

// Opale — local server. Serves the interface, the vault API it talks to, and
// the MCP endpoint an assistant connects to. Listens on 127.0.0.1 only.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const appdata = require('./lib/appdata.js');
const { Vault, VaultError, cleanRelative } = require('./lib/vault.js');
const { search, universalSearch } = require('./lib/search.js');
const { WindowsStore, registerWindowRoutes } = require('./lib/windows.js');
const { WorkspaceStore, registerWorkspaceRoutes } = require('./lib/workspaces.js');
const { HistoryStore, registerHistoryRoutes } = require('./lib/history.js');
const { ClipboardStore, registerClipboardRoutes } = require('./lib/clipboard.js');
const { QuickAccessStore, registerQuickAccessRoutes } = require('./lib/quick-access.js');
const { InboxStore, registerInboxRoutes } = require('./lib/inbox.js');
const { PaletteStore, registerPaletteRoutes } = require('./lib/palettes.js');
const { registerAssistantRoutes } = require('./lib/assistant.js');
const mcp = require('./lib/mcp.js');
const starter = require('./lib/starter.js');
const { GoogleAccount, DriveClient } = require('./lib/google.js');
const { SyncService } = require('./lib/sync.js');
const { CollabService } = require('./lib/collab/service.js');
const { ProjectDrive, FakeDrive } = require('./lib/collab/drive.js');
const { MiroAccount, MiroService } = require('./lib/miro.js');
const { PhoneShare } = require('./lib/phone.js');
const Meta = require('./shared/meta.js');
const Board = require('./shared/board.js');

const VERSION = require('./package.json').version;
const DEFAULT_PORT = 27184;
const STATIC_ROOTS = { '/shared/': path.join(__dirname, 'shared'), '/': path.join(__dirname, 'interface') };
const STATIC_TYPES = {
  '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream', '.ttf': 'font/ttf',
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2',
};
// Vault files served inline. Anything else is sent as a download: a note
// folder can contain HTML, and it must never run with this origin's rights.
const INLINE_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', ogv: 'video/ogg',
  pdf: 'application/pdf',
};
const MAX_JSON_BYTES = 40 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 300 * 1024 * 1024;

function safeEqual(a, b) {
  const left = Buffer.from(String(a)); const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function readBody(req, limit) {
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

async function readJson(req) {
  const body = await readBody(req, MAX_JSON_BYTES);
  if (!body.length) return {};
  try { const value = JSON.parse(body.toString('utf8')); return value && typeof value === 'object' ? value : {}; }
  catch { throw new VaultError('JSON invalide.'); }
}

function createOpale(options = {}) {
  const config = appdata.loadConfig();
  appdata.saveConfig(config);
  const uiToken = crypto.randomBytes(24).toString('hex');
  const clients = new Set();
  const agent = { client: '', connectedAt: 0, lastSeen: 0, calls: 0, lastTool: '' };
  const state = { vault: null, vaultSessionId: '', port: 0, activeNote: '', pendingOpen: '', hadClient: false, exitTimer: null };
  const google = options.google || new GoogleAccount();
  const miro = options.miro || new MiroAccount();
  const figma = options.figma || new (require('./lib/figma-account').FigmaAccount)();
  const miroService = new MiroService(miro, options.miroOptions);
  const miroInfo = () => ({ ...miroService.info(), redirectUri: `http://127.0.0.1:${state.port}/oauth/miro` });
  const sync = new SyncService({ account: google, drive: options.drive || new DriveClient(google), interval: options.syncInterval, device: options.device });
  const collab = options.collab || createCollab(google);
  const updater = options.updater || new (require('./lib/updater').Updater)();
  const design = options.design || new (require('./lib/design/service').DesignService)();
  const windowsStore = options.windowsStore || new WindowsStore();
  const history = options.history || new HistoryStore();
  const clipboard = options.clipboard || new ClipboardStore({ home: options.home });
  const quickAccess = options.quickAccess || new QuickAccessStore({ home: options.home });
  const inbox = options.inbox || new InboxStore();
  const palettes = options.palettes || new PaletteStore();

  // ---------------------------------------------------------------- events
  function broadcast(type, payload) {
    const frame = `event: ${type}\ndata: ${JSON.stringify(payload === undefined ? {} : payload)}\n\n`;
    for (const res of clients) { try { res.write(frame); } catch {} }
  }
  const agentPayload = () => ({ ...agent, active: agent.lastSeen > 0 && Date.now() - agent.lastSeen < 10 * 60 * 1000 });
  sync.on('status', (status) => broadcast('sync', status));
  const phone = new PhoneShare({ get port() { return state.port; }, uiToken }, (summary) => broadcast('phone', summary), options.phone);
  collab.on('event', (event) => broadcast('collab', event));

  // ----------------------------------------------------------------- vault
  function instanceInfo() {
    const url = `http://127.0.0.1:${state.port}`;
    return { app: 'opale', version: VERSION, pid: process.pid, port: state.port, url, mcp: `${url}/mcp`, token: config.token,
      vault: state.vault ? { name: state.vault.name, path: state.vault.root } : null, startedAt: state.startedAt };
  }
  function publishInstance() { if (state.port) { try { appdata.writeInstance(instanceInfo()); } catch {} } }

  function openVault(root) {
    const next = new Vault(root);
    if (state.vault) state.vault.close();
    state.vault = next; state.vaultSessionId = crypto.randomBytes(16).toString('hex'); state.activeNote = '';
    history.maxVersions = Math.max(5, Math.min(200, Number(next.settings?.historyMaxVersions) || 60));
    next.setHooks({
      onBeforeWrite(rel, prevContent, nextContent, writeOpts = {}) {
        if (prevContent === null) return;
        const normPrev = String(prevContent).replace(/\r\n?/g, '\n');
        const normNext = String(nextContent == null ? '' : nextContent).replace(/\r\n?/g, '\n');
        if (normPrev === normNext) return;
        history.capture(next, rel, normPrev, { reason: writeOpts.reason || 'edit' });
      },
      onBeforeRemove(rel, prevContent) {
        if (prevContent === null || prevContent === undefined) return;
        history.capture(next, rel, prevContent, { reason: 'delete', force: true });
      },
      onAfterRename(from, to) {
        history.onRename(next, from, to);
      },
    });
    next.on('change', (change) => broadcast('fs', change));
    if (options.watch !== false) next.watch();
    sync.attach(next);
    appdata.rememberVault(config, next.root);
    appdata.saveConfig(config);
    publishInstance();
    broadcast('vault', { name: next.name, path: next.root });
    return next;
  }
  function closeVault() {
    sync.detach();
    if (state.vault) state.vault.close();
    state.vault = null; state.vaultSessionId = ''; state.activeNote = '';
    config.lastVault = ''; appdata.saveConfig(config);
    publishInstance();
    broadcast('vault', null);
  }
  function needVault() {
    if (!state.vault) throw new VaultError('Aucun coffre ouvert.', 409, 'no-vault');
    return state.vault;
  }

  function statePayload() {
    const vault = state.vault;
    const pendingOpen = state.pendingOpen; state.pendingOpen = '';
    let workspaces = null;
    let inboxCount = 0;
    if (vault) {
      try {
        const wsRaw = vault._readConfig('workspaces.json', null);
        if (wsRaw && Array.isArray(wsRaw.items)) {
          workspaces = { activeId: wsRaw.activeId || wsRaw.items[0]?.id || 'default', count: wsRaw.items.length };
        } else {
          workspaces = { activeId: 'default', count: 1 };
        }
      } catch {}
      try {
        inboxCount = inbox._load(vault).filter((item) => (item.status || 'pending') === 'pending').length;
      } catch {}
    }
    return {
      version: VERSION,
      vault: vault ? { name: vault.name, path: vault.root } : null,
      vaultSessionId: vault ? state.vaultSessionId : null,
      vaults: config.vaults.map((item) => ({ ...item, exists: fs.existsSync(item.path) })),
      settings: vault ? vault.settings : null,
      workspace: vault ? vault.workspace() : null,
      workspaces,
      inboxCount,
      bookmarks: vault ? vault.bookmarks() : [],
      snippets: vault ? vault.snippets() : '',
      agent: agentPayload(),
      drive: sync.status(),
      defaultVaultParent: path.join(os.homedir(), 'Documents', 'Opale'),
      pendingOpen,
    };
  }

  const mcpApp = {
    version: VERSION,
    get vault() { return state.vault; },
    seen(tool) { agent.lastSeen = Date.now(); agent.calls++; agent.lastTool = tool; broadcast('agent', agentPayload()); },
    activity(info) { broadcast('activity', { ...info, at: Date.now() }); },
    activeNote() { return state.activeNote; },
    openInUi(file) { if (clients.size) { broadcast('open-note', { path: file }); return true; } state.pendingOpen = file; return false; },
  };

  // ------------------------------------------------------------- responses
  function send(res, status, body, headers = {}) {
    const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(data);
  }
  function sendPage(res, title, message) {
    const escape = (value) => String(value).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
    res.end(`<!doctype html><html lang="fr"><meta charset="utf-8"><title>Opale — ${escape(title)}</title><style>body{font:16px system-ui,sans-serif;background:#16161a;color:#e7e7ea;display:grid;place-items:center;min-height:100vh;margin:0}main{max-width:460px;padding:32px;border:1px solid #2c2c33;border-radius:12px;background:#1d1d22}h1{font-size:20px;margin:0 0 10px;color:#fbbf24}p{line-height:1.55;margin:0;color:#b9b9c2}</style><main><h1>${escape(title)}</h1><p>${escape(message)}</p></main></html>`);
  }
  function sendError(res, error) {
    if (res.headersSent) { try { res.end(); } catch {} return; }
    const known = error instanceof VaultError;
    const status = known ? error.status : error && error.code === 'ENOENT' ? 404 : 500;
    const headers = status === 413 ? { Connection: 'close' } : {};
    send(res, status, { error: known || status === 404 ? (error.message || 'Introuvable.') : `Erreur interne : ${error && error.message ? error.message : error}`, code: known ? error.code : 'internal', ...(known && error.current ? { current: error.current } : {}) }, headers);
  }

  // ---------------------------------------------------------------- static
  function serveStatic(req, res, pathname) {
    let file = null;
    for (const [prefix, root] of Object.entries(STATIC_ROOTS)) {
      if (!pathname.startsWith(prefix)) continue;
      const relative = pathname.slice(prefix.length) || 'index.html';
      const candidate = path.normalize(path.join(root, relative));
      if (candidate !== root && !candidate.startsWith(root + path.sep)) break;
      file = candidate; break;
    }
    const type = file && STATIC_TYPES[path.extname(file).toLowerCase()];
    if (!file || !type || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: 'Introuvable.' });
    const headers = { 'Content-Type': type, 'Cache-Control': 'no-store' };
    // The interface authenticates with this cookie. SameSite=Strict keeps
    // other websites from riding on it; HttpOnly keeps page scripts from it.
    if (path.basename(file) === 'index.html') headers['Set-Cookie'] = `opale_ui=${uiToken}; HttpOnly; SameSite=Strict; Path=/`;
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  }

  function serveVaultFile(req, res, rel, download = false) {
    const vault = needVault();
    const clean = vault.canonical(cleanRelative(rel));
    const full = vault.abs(clean);
    return serveFile(req, res, full, clean, download);
  }
  function serveFile(req, res, full, clean, download = false) {
    const stat = fs.statSync(full);
    if (!stat.isFile()) throw new VaultError('Fichier introuvable.', 404, 'missing');
    const ext = Meta.extOf(clean);
    const type = INLINE_TYPES[ext];
    const headers = {
      'Content-Type': type || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff', 'Last-Modified': stat.mtime.toUTCString(),
      'Content-Disposition': `${type && !download ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(Meta.baseName(clean))}`,
    };
    // An SVG opened on its own is a document: keep its scripts from running.
    if (ext !== 'pdf') headers['Content-Security-Policy'] = `sandbox${download ? ' allow-downloads' : ''}; default-src 'none'; style-src 'unsafe-inline'; img-src data:`;
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
      let end = range[1] && range[2] ? Number(range[2]) : stat.size - 1;
      end = Math.min(end, stat.size - 1);
      if (start > end || start >= stat.size) { res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }); return res.end(); }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1 });
      return fs.createReadStream(full, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, 'Content-Length': stat.size });
    fs.createReadStream(full).pipe(res);
  }

  // ---------------------------------------------------------- folder picker
  function pickFolder() {
    return new Promise((resolve, reject) => {
      if (process.platform !== 'win32') return reject(new VaultError('Le sélecteur de dossier n’est disponible que sous Windows.', 501, 'unsupported'));
      const done = (error, stdout) => (error ? reject(new VaultError(`Sélecteur de dossier indisponible : ${error.message}`, 500, 'picker')) : resolve(String(stdout || '').trim()));
      const base = process.pkg ? path.dirname(process.execPath) : __dirname;
      const picker = [path.join(base, 'pickfolder.exe'), path.join(base, 'dist', 'pickfolder.exe')].find((file) => fs.existsSync(file));
      if (picker) return execFile(picker, { timeout: 300000, windowsHide: true }, done);
      const script = "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'Choisissez le dossier du coffre'; $d.ShowNewFolderButton = $true; $null = $d.ShowDialog(); [Console]::Out.Write($d.SelectedPath)";
      execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { timeout: 300000, windowsHide: true }, done);
    });
  }

  // ------------------------------------------------------------ API routes
  const routes = {
    'GET /api/state': () => statePayload(),
    'GET /api/index': () => needVault().snapshot(),

    'POST /api/vault/open': async (ctx) => {
      const root = String((await ctx.json()).path || '').trim();
      if (!root || !path.isAbsolute(root)) throw new VaultError('Indiquez le chemin complet du dossier.');
      if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new VaultError('Ce dossier est introuvable.', 404, 'missing');
      openVault(root);
      return statePayload();
    },
    'POST /api/vault/create': async (ctx) => {
      const body = await ctx.json();
      const name = cleanRelative(String(body.name || '').trim());
      if (name.includes('/')) throw new VaultError('Le nom du coffre ne peut pas contenir de « / ».');
      const parent = String(body.parent || '').trim() || path.join(os.homedir(), 'Documents', 'Opale');
      if (!path.isAbsolute(parent)) throw new VaultError('Indiquez le chemin complet de l’emplacement.');
      const root = path.join(parent, name);
      if (fs.existsSync(root) && fs.readdirSync(root).length) throw new VaultError('Ce dossier existe déjà et n’est pas vide : ouvrez-le comme coffre.', 409, 'exists');
      fs.mkdirSync(root, { recursive: true });
      for (const [file, content] of Object.entries(starter.NOTES)) {
        const target = path.join(root, ...file.split('/'));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content, 'utf8');
      }
      openVault(root);
      return statePayload();
    },
    'POST /api/vault/close': () => { closeVault(); return statePayload(); },
    'POST /api/vault/forget': async (ctx) => {
      appdata.forgetVault(config, String((await ctx.json()).path || ''));
      appdata.saveConfig(config);
      return statePayload();
    },
    'POST /api/pick-folder': async () => { const folder = await pickFolder(); return folder ? { path: folder } : { cancelled: true }; },

    'GET /api/note': (ctx) => needVault().read(ctx.query.get('path') || ''),
    'PUT /api/note': async (ctx) => {
      const body = await ctx.json();
      // Pagehide saves may arrive after another window has switched the active vault.
      // Fence cookie-authenticated UI writes to the vault session that loaded them.
      if (!ctx.bearer && (!state.vaultSessionId || body.vaultSessionId !== state.vaultSessionId)) {
        throw new VaultError('Le coffre a changé. Cette sauvegarde appartient à une autre session.', 409, 'vault-changed');
      }
      const entry = needVault().write(String(body.path || ''), body.content, { baseMtime: body.baseMtime, createOnly: body.createOnly === true });
      return { path: entry.path, mtime: entry.mtime, size: entry.size };
    },
    // Create a note with a free name ("Sans titre", "Sans titre 1"…).
    'POST /api/note': async (ctx) => {
      const body = await ctx.json(); const vault = needVault();
      const folder = typeof body.folder === 'string' ? cleanRelative(body.folder, { allowRoot: true }) : vault.newNoteFolder(body.source);
      // `ext: 'canvas'` creates a moodboard instead of a note.
      const ext = ['canvas', 'op'].includes(body.ext) ? body.ext : 'md';
      const name = String(body.name || (ext === 'canvas' ? 'Moodboard' : ext === 'op' ? 'Maquette' : 'Sans titre')).replace(/\.(md|canvas|op)$/i, '');
      const target = body.exact ? Meta.joinPath(folder, `${name}.${ext}`) : vault.uniquePath(folder, name, ext);
      const content = typeof body.content === 'string' ? body.content : ext !== 'md' ? Board.serialize(Board.emptyDoc()) : '';
      const entry = vault.write(target, content, { createOnly: true });
      return { path: entry.path, mtime: entry.mtime };
    },
    'POST /api/folder': async (ctx) => {
      const body = await ctx.json(); const vault = needVault();
      const target = body.path ? String(body.path) : vault.uniquePath(cleanRelative(String(body.folder || ''), { allowRoot: true }), 'Nouveau dossier', '');
      return { path: vault.createFolder(target) };
    },
    'POST /api/rename': async (ctx) => { const body = await ctx.json(); return needVault().rename(String(body.from || ''), String(body.to || '')); },
    'POST /api/delete': async (ctx) => { const body = await ctx.json(); return needVault().remove(String(body.path || ''), { permanent: body.permanent === true }); },

    'GET /api/file': async (ctx) => {
      const requested = ctx.query.get('path') || '';
      const shared = /^@shared\/([A-Za-z0-9_-]+)\/assets\/([A-Za-z0-9_-]+)\/([^/\\]+)$/.exec(requested);
      if (shared) {
        const full = await collab.runtime(shared[1]).getAttachment(shared[2], { cacheOnly: ctx.query.get('cacheOnly') === '1' });
        serveFile(ctx.req, ctx.res, full, shared[3], ctx.query.get('download') === '1');
      } else serveVaultFile(ctx.req, ctx.res, requested, ctx.query.get('download') === '1');
      return undefined;
    },
    'PUT /api/collab/attachment-cache': async (ctx) => {
      const runtime = collab.runtime(ctx.query.get('project'));
      runtime.checkToken(ctx.query.get('token'));
      runtime.cacheAttachment(ctx.query.get('id'), await readBody(ctx.req, MAX_UPLOAD_BYTES));
      return { ok: true };
    },
    'GET /api/design/templates': () => design.templates(),
    'POST /api/design/templates': async ctx => design.saveTemplate(await ctx.json()),
    'GET /api/update': () => updater.info(),
    'POST /api/update/check': () => { updater.check(); return updater.info(); },
    'POST /api/update/apply': () => updater.apply(),
    'GET /api/design': () => design.info(),
    'PUT /api/design/connection': async ctx => { const body=await ctx.json(); return design.configure(String(body.provider||''),body); },
    'DELETE /api/design/connection': async ctx => design.disconnect(String((await ctx.json()).provider||'')),
    'POST /api/design/models': async ctx => design.discover(String((await ctx.json()).provider||'')),
    'POST /api/design/auth/start': async ctx => design.start(String((await ctx.json()).provider||'')),
    'POST /api/design/auth/poll': async ctx => { const body=await ctx.json(); return design.poll(String(body.provider||''),String(body.flowId||'')); },
    'DELETE /api/design/auth': async ctx => design.cancel(String((await ctx.json()).flowId||'')),
    'POST /api/design/run': async ctx => {
      const body=await ctx.json(); const source=String(body.source||'');
      const project=/^@shared\/([A-Za-z0-9_-]+)\//.exec(source);
      if(project){const runtime=collab.runtime(project[1]); runtime.load(); if(!runtime.myAccess().ok||runtime.role()==='reader')throw new VaultError('Ce projet est en lecture seule.',403,'readonly');}else needVault();
      const readImage=async requested=>{
        if(typeof requested!=='string'||!requested)throw new VaultError('Image d’entrée manquante.');
        const shared=/^@shared\/([A-Za-z0-9_-]+)\/assets\/([A-Za-z0-9_-]+)\/([^/\\]+)$/.exec(requested);
        if(project&&(!shared||shared[1]!==project[1]))throw new VaultError('Cette image doit appartenir au projet partagé.',403,'isolation');
        const full=shared?await collab.runtime(shared[1]).getAttachment(shared[2]):needVault().abs(needVault().canonical(cleanRelative(requested)));
        if(fs.statSync(full).size>25*1024*1024)throw new VaultError('L’image dépasse 25 Mo. Utilisez un nœud de redimensionnement.',413,'too-large');
        const bytes=fs.readFileSync(full);const ext=require('./lib/miro-media').imageExtension(bytes);if(!ext)throw new VaultError('Utilisez une image PNG, JPEG, GIF ou WebP pour ce modèle.');
        return {bytes,mime:`image/${ext==='jpg'?'jpeg':ext}`};
      };
      const images=await Promise.all((Array.isArray(body.images)?body.images:[]).slice(0,4).map(readImage));
      const mask=body.mask?await readImage(body.mask):undefined;
      const controller=new AbortController();ctx.res.on('close',()=>{if(!ctx.res.writableEnded)controller.abort();});
      const result=await design.run({...body,images,mask},{signal:controller.signal,onDelta:delta=>broadcast('design',{runId:String(body.runId||''),delta})});
      if(result.bytes){const ext=require('./lib/miro-media').imageExtension(result.bytes);if(!ext||result.bytes.length>25*1024*1024)throw new VaultError('Le modèle a renvoyé une image non prise en charge.',502,'invalid-image');
        const name=`Opal Design ${Date.now()}.${ext}`;let saved;
        if(project)saved=await collab.runtime(project[1]).stageAttachment(name,result.bytes);
        else {const vault=needVault();saved=vault.uniquePath(vault.attachmentFolder(source),name.slice(0,-ext.length-1),ext);vault.writeBinary(saved,result.bytes);}
        return {file:saved};
      }
      return {text:result.text||''};
    },
    'GET /api/link-icon': async (ctx) => {
      let target;
      try { target = new URL(ctx.query.get('url')); } catch { throw new VaultError('Lien invalide.'); }
      if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password) throw new VaultError('Lien invalide.');
      const iconUrl = new URL('/favicon.ico', target); iconUrl.protocol = 'https:';
      const media = require('./lib/miro-media.js');
      const bytes = await media.download(iconUrl.href, 0, 512 * 1024);
      const ext = media.imageExtension(bytes);
      const ico = bytes.length > 6 && bytes.readUInt32LE(0) === 0x00010000;
      if (!ext && !ico) throw new VaultError('Icône indisponible.', 404, 'missing');
      ctx.res.writeHead(200, { 'Content-Type': ico ? 'image/x-icon' : `image/${ext === 'jpg' ? 'jpeg' : ext}`, 'Content-Length': bytes.length, 'Cache-Control': 'private, max-age=86400', 'Content-Security-Policy': "sandbox; default-src 'none'" });
      ctx.res.end(bytes); return undefined;
    },
    'POST /api/presentation-pdf': async (ctx) => {
      const source = ctx.query.get('source') || '';
      const shared = /^@shared\/([A-Za-z0-9_-]+)\//.exec(source);
      if (shared) {
        const runtime = collab.runtime(shared[1]); runtime.load();
        if (!runtime.myAccess().ok || runtime.role() === 'reader') throw new VaultError('Ce projet est en lecture seule.', 403, 'readonly');
      } else needVault();
      const ext = String(ctx.query.get('ext') || '').toLowerCase();
      const bytes = await readBody(ctx.req, MAX_UPLOAD_BYTES);
      const pdf = await require('./lib/presentation-import.js').convertPresentation(bytes, ext);
      ctx.res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length, 'Cache-Control': 'no-store' });
      ctx.res.end(pdf); return undefined;
    },
    'POST /api/pureref/import': async (ctx) => {
      const pureRef = require('./lib/pureref.js');
      const bytes = await readBody(ctx.req, pureRef.LIMIT);
      try { return pureRef.decode(bytes); }
      catch (error) { throw new VaultError(error instanceof RangeError ? 'Fichier PureRef incomplet ou invalide.' : error.message); }
    },
    'POST /api/pureref/export': async (ctx) => {
      const pureRef = require('./lib/pureref.js');
      const body = await readBody(ctx.req, pureRef.EXPORT_LIMIT);
      let bytes;
      try { bytes = pureRef.encode(pureRef.parseExport(body)); }
      catch (error) { throw new VaultError(error.message); }
      ctx.res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length, 'Cache-Control': 'no-store' });
      ctx.res.end(bytes); return undefined;
    },
    // Import only public, validated raster images; never fetch local network addresses.
    'POST /api/image-from-url': async (ctx) => {
      const body = await ctx.json();
      const media = require('./lib/miro-media.js');
      const bytes = await media.download(String(body.url || ''));
      const ext = media.imageExtension(bytes);
      if (!ext) throw new VaultError('Le lien ne contient pas une image PNG, JPEG, GIF ou WebP valide.', 400, 'invalid-image');
      const shared = /^@shared\/([A-Za-z0-9_-]+)\//.exec(String(body.source || ''));
      if (shared) return { path: await collab.runtime(shared[1]).stageAttachment(`Image internet.${ext}`, bytes) };
      const vault = needVault();
      const folder = vault.attachmentFolder(String(body.source || ''));
      const target = vault.uniquePath(folder, 'Image internet', ext);
      vault.writeBinary(target, bytes);
      return { path: target };
    },
    // Attachment upload (paste or drop): raw bytes in the body.
    'PUT /api/file': async (ctx) => {
      const name = cleanRelative(String(ctx.query.get('name') || 'Fichier'));
      if (name.includes('/')) throw new VaultError('Nom de fichier invalide.');
      const shared = /^@shared\/([A-Za-z0-9_-]+)\//.exec(ctx.query.get('source') || '');
      if (shared) return { path: await collab.runtime(shared[1]).stageAttachment(name, await readBody(ctx.req, MAX_UPLOAD_BYTES)) };
      const vault = needVault();
      // A folder is supplied only by the explicit “add image” action in the
      // explorer. Keep ordinary paste/drop attachments governed by settings.
      const explicitFolder = ctx.query.get('folder');
      const folder = explicitFolder === null || explicitFolder === ''
        ? vault.attachmentFolder(ctx.query.get('source') || '')
        : cleanRelative(explicitFolder, { allowRoot: true });
      const ext = Meta.extOf(name);
      const target = vault.uniquePath(folder, ext ? name.slice(0, -(ext.length + 1)) : name, ext);
      const entry = vault.writeBinary(target, await readBody(ctx.req, MAX_UPLOAD_BYTES));
      return { path: entry.path };
    },

    'GET /api/search': (ctx) => search(needVault(), ctx.query.get('q') || '', { limit: Number(ctx.query.get('limit')) || 100 }),
    'GET /api/search/universal': (ctx) => universalSearch(
      { vault: needVault(), collab, miroService, google, figma, quickAccess, clipboard, inbox },
      ctx.query.get('q') || '',
      {
        scope: ctx.query.get('scope') || 'all',
        live: ctx.query.get('live') === '1' || ctx.query.get('live') === 'true',
        limit: Number(ctx.query.get('limit')) || 50,
      },
    ),
    'GET /api/backlinks': (ctx) => needVault().backlinks(ctx.query.get('path') || '', { unlinked: ctx.query.get('unlinked') === '1' }),
    'GET /api/templates': () => ({ templates: needVault().templates() }),
    'POST /api/daily': async (ctx) => {
      const body = await ctx.json();
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(body.date || ''));
      return needVault().ensureDaily(match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : new Date());
    },
    'POST /api/template': async (ctx) => {
      const body = await ctx.json(); const vault = needVault();
      return { content: vault.applyTemplate(vault.read(String(body.path || '')).content, String(body.title || '')) };
    },

    'PUT /api/settings': async (ctx) => {
      const settings = needVault().saveSettings(await ctx.json());
      history.maxVersions = Math.max(5, Math.min(200, Number(settings.historyMaxVersions) || 60));
      return { settings };
    },
    'PUT /api/workspace': async (ctx) => { needVault().saveWorkspace(await ctx.json()); return { ok: true }; },
    'PUT /api/bookmarks': async (ctx) => { const vault = needVault(); vault.saveBookmarks((await ctx.json()).bookmarks); return { bookmarks: vault.bookmarks() }; },
    'POST /api/active': async (ctx) => { state.activeNote = String((await ctx.json()).path || ''); return { ok: true }; },

    'POST /api/reveal': async (ctx) => {
      const vault = needVault();
      const rel = String((await ctx.json()).path || '');
      const full = rel ? vault.abs(vault.canonical(cleanRelative(rel))) : vault.root;
      if (process.platform === 'win32') spawn('explorer.exe', rel ? [`/select,${full}`] : [full], { detached: true, stdio: 'ignore' }).unref();
      return { ok: true };
    },

    'GET /api/connection': () => ({ endpoint: `http://127.0.0.1:${state.port}/mcp`, token: config.token, agent: agentPayload(), tools: mcp.TOOLS.map((tool) => ({ name: tool.name, description: tool.description })) }),
    'POST /api/connection/rotate': () => {
      config.token = crypto.randomBytes(32).toString('hex');
      appdata.saveConfig(config); publishInstance();
      agent.client = ''; agent.connectedAt = 0; agent.lastSeen = 0;
      broadcast('agent', agentPayload());
      return { endpoint: `http://127.0.0.1:${state.port}/mcp`, token: config.token, agent: agentPayload() };
    },
    // ------------------------------------------- phones and tablets (QR code)
    // Not relayed to those devices: only this computer starts or stops sharing.
    'GET /api/phone': () => phone.status(),
    'POST /api/phone/start': async () => {
      needVault();
      try { return await phone.start(); }
      catch (error) { throw new VaultError(error.code === 'no-network' ? error.message : `Impossible d’ouvrir le partage : ${error.message}`, 503, 'phone'); }
    },
    'POST /api/phone/stop': () => phone.stop(),
    // ------------------------------------------------ Miro moodboard import
    'GET /api/miro': miroInfo,
    'PUT /api/miro/client': async (ctx) => {
      if (miroService.running) throw new VaultError('Attendez la fin de l’import avant de changer la configuration Miro.', 409, 'miro-busy');
      miro.setClient(await ctx.json()); return miroInfo();
    },
    'POST /api/miro/connect': () => {
      if (miroService.running) throw new VaultError('Un import Miro est déjà en cours.', 409, 'miro-busy');
      const url = miro.beginAuth(miroInfo().redirectUri);
      (options.openExternal || openExternal)(url); return { url };
    },
    'POST /api/miro/disconnect': async () => {
      if (miroService.running) throw new VaultError('Attendez la fin de l’import avant de déconnecter Miro.', 409, 'miro-busy');
      await miro.disconnect(); return miroInfo();
    },
    'GET /api/miro/boards': (ctx) => miroService.boards(ctx.query.get('cursor') || ''),
    'POST /api/miro/import': async (ctx) => {
      const vault = needVault(); const body = await ctx.json();
      return miroService.startImport(vault, body.board, () => state.vault === vault);
    },
    // ------------------------------------------------ Google Drive integration
    'POST /api/figma/import': async (ctx) => {
      const vault = needVault(); const body = await ctx.json();
      const oauth = !body.token; const token = oauth ? await figma.accessToken() : body.token;
      return require('./lib/figma-import').importFigmaPreview(vault, body.link, token, () => state.vault === vault, { oauth });
    },
    'GET /api/figma': () => figma.info(),
    'POST /api/figma/connect': () => { const url = figma.beginAuth(state.port); (options.openExternal || openExternal)(url); return { ok: true }; },
    'POST /api/figma/disconnect': () => figma.disconnect(),
    'POST /api/google-docs/import': async (ctx) => {
      const vault = needVault(); const body = await ctx.json();
      return require('./lib/google-doc-import').importGoogleDoc(google, vault, body.link, () => state.vault === vault);
    },
    'GET /api/drive': () => sync.status(),
    'PUT /api/drive/client': async (ctx) => {
      const body = await ctx.json();
      google.setClient(body.json !== undefined ? body.json : { clientId: body.clientId, clientSecret: body.clientSecret });
      sync.emit('status', sync.status());
      return sync.status();
    },
    'POST /api/drive/connect': () => {
      const url = google.beginAuth(`http://127.0.0.1:${state.port}/oauth/google`);
      openExternal(url);
      sync.emit('status', sync.status());
      return { url };
    },
    'POST /api/drive/disconnect': async () => { await google.disconnect(); sync.emit('status', sync.status()); return sync.status(); },
    'GET /api/drive/vaults': async () => ({ vaults: await sync.drive.vaults() }),
    'POST /api/drive/link': async (ctx) => { needVault(); return sync.link(String((await ctx.json()).vaultId || '')); },
    'POST /api/drive/unlink': () => { needVault(); return sync.unlink(); },
    'PUT /api/drive/enabled': async (ctx) => { needVault(); return sync.setEnabled((await ctx.json()).enabled !== false); },
    'POST /api/drive/sync': async (ctx) => { needVault(); sync.syncNow({ force: (await ctx.json()).force === true }).catch(() => {}); return sync.status(); },
    'POST /api/drive/resolve': async (ctx) => { needVault(); const body = await ctx.json(); return sync.resolve(String(body.path || ''), String(body.keep || 'both')); },
    // A new computer: fetch a vault kept in Drive into a fresh local folder.
    'POST /api/drive/clone': async (ctx) => {
      const body = await ctx.json();
      const remote = (await sync.drive.vaults()).find((item) => item.vaultId === body.vaultId);
      if (!remote) throw new VaultError('Ce coffre n’existe plus dans Google Drive.', 404, 'missing');
      const parent = String(body.parent || '').trim() || path.join(os.homedir(), 'Documents', 'Opale');
      if (!path.isAbsolute(parent)) throw new VaultError('Indiquez le chemin complet de l’emplacement.');
      const name = cleanRelative(String(body.name || remote.name).trim());
      if (name.includes('/')) throw new VaultError('Le nom du coffre ne peut pas contenir de « / ».');
      const root = path.join(parent, name);
      if (fs.existsSync(root) && fs.readdirSync(root).length) throw new VaultError(`Le dossier « ${root} » existe déjà et n’est pas vide.`, 409, 'exists');
      fs.mkdirSync(root, { recursive: true });
      openVault(root);
      await sync.link(remote.vaultId);
      return statePayload();
    },

    // ----------------------------------------------------- shared projects
    'GET /api/collab': () => collab.overview(),
    'PUT /api/collab/network': async (ctx) => ({ network: collab.setNetwork(await ctx.json()), deviceName: collab.deviceName }),
    'POST /api/collab/authorize': () => {
      if (collab.fake) return collab.overview();
      const url = google.beginAuth(`http://127.0.0.1:${state.port}/oauth/google`, { shared: true });
      openExternal(url);
      return { url };
    },
    'POST /api/collab/create': async (ctx) => collab.create((await ctx.json()).name),
    'GET /api/collab/discover': async () => ({ projects: await collab.discover() }),
    'POST /api/collab/join': async (ctx) => collab.join(await ctx.json()),
    'POST /api/collab/open': async (ctx) => { const runtime = await project(ctx); runtime.start(); return runtime.bootstrap(); },
    'POST /api/collab/close': async (ctx) => { (await project(ctx)).stop(); return { ok: true }; },
    'POST /api/collab/persist': async (ctx) => { const body = await ctx.json(); return { changes: await (await project(ctx)).persist(body.changes, { local: body.local === true, from: String(body.from || ''), token: String(body.token || '') }) }; },
    'POST /api/collab/since': async (ctx) => (await project(ctx)).since((await ctx.json()).vv),
    'POST /api/collab/state': async (ctx) => { const body = await ctx.json(); return (await project(ctx)).acceptState(body.state, String(body.from || '')); },
    'POST /api/collab/coordinate': async (ctx) => (await project(ctx)).coordinate(await ctx.json()),
    'POST /api/collab/checkpoint': async (ctx) => (await project(ctx)).checkpoint(),
    'POST /api/collab/poll': async (ctx) => { const runtime = await project(ctx); await runtime.poll(); return runtime.summary(); },
    'POST /api/collab/hello': async (ctx) => (await project(ctx)).hello(),
    'POST /api/collab/proof': async (ctx) => (await project(ctx)).proof(await ctx.json()),
    'POST /api/collab/verify': async (ctx) => (await project(ctx)).verifyPeer(await ctx.json()),
    'POST /api/collab/signal': async (ctx) => { const body = await ctx.json(); return (await project(ctx)).signal(String(body.to || ''), body.payload); },
    'POST /api/collab/members': async (ctx) => (await project(ctx)).members(),
    'POST /api/collab/invite': async (ctx) => { const body = await ctx.json(); return (await project(ctx)).invite(body.email, String(body.role || 'editor')); },
    'POST /api/collab/role': async (ctx) => { const body = await ctx.json(); return (await project(ctx)).setRole(body.email, String(body.role || '')); },
    'POST /api/collab/remove': async (ctx) => (await project(ctx)).remove((await ctx.json()).email),
    'POST /api/collab/revoke': async (ctx) => (await project(ctx)).revokeDevice((await ctx.json()).device),
    'POST /api/collab/leave': async (ctx) => (await project(ctx)).leave(),
    'POST /api/collab/forget': async (ctx) => { (await project(ctx)).forget(false); return collab.overview(); },
    'POST /api/collab/export': async (ctx) => { const body = await ctx.json(); const target = String(body.path || '').trim(); if (target && !path.isAbsolute(target)) throw new VaultError('Indiquez le chemin complet du dossier.'); return collab.exportCopy(String(body.project || ''), target || undefined); },
    'POST /api/collab/reveal': async (ctx) => { const body = await ctx.json(); const target = String(body.path || ''); if (path.isAbsolute(target) && fs.existsSync(target) && process.platform === 'win32') spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' }).unref(); return { ok: true }; },

    // Called by a connecting program (zaalis IDE) so the window can say who is there.
    'POST /api/agent/hello': async (ctx) => {
      if (!ctx.bearer) throw new VaultError('Jeton requis.', 401, 'unauthorized');
      const body = await ctx.json();
      agent.client = String(body.client || 'Assistant').slice(0, 60); agent.connectedAt = Date.now(); agent.lastSeen = Date.now();
      broadcast('agent', agentPayload());
      broadcast('activity', { tool: 'connect', client: agent.client, at: Date.now() });
      return { ok: true, vault: state.vault ? { name: state.vault.name, path: state.vault.root } : null, tools: mcp.TOOLS.map((tool) => tool.name) };
    },
    'POST /api/agent/bye': (ctx) => {
      if (!ctx.bearer) throw new VaultError('Jeton requis.', 401, 'unauthorized');
      agent.client = ''; agent.connectedAt = 0; agent.lastSeen = 0;
      broadcast('agent', agentPayload());
      return { ok: true };
    },
  };

  async function project(ctx) { return collab.runtime(String((await ctx.json()).project || '')); }

  registerWindowRoutes(routes, { needVault, broadcast, store: windowsStore });
  registerWorkspaceRoutes(routes, { needVault, broadcast, WorkspaceStore });
  registerHistoryRoutes(routes, { needVault, history });
  registerClipboardRoutes(routes, { broadcast, store: clipboard });
  registerQuickAccessRoutes(routes, { needVault, quickAccess });
  registerInboxRoutes(routes, { needVault, broadcast, inbox });
  registerPaletteRoutes(routes, { needVault, palettes });
  registerAssistantRoutes(routes, { design, needVault, broadcast });

  function serveEvents(req, res) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(`event: hello\ndata: ${JSON.stringify({ version: VERSION })}\n\n`);
    clients.add(res); state.hadClient = true;
    clearTimeout(state.exitTimer);
    const beat = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
    req.on('close', () => {
      clearInterval(beat); clients.delete(res);
      // Started only to back a window: leave once that window is gone.
      if (options.exitWithUi && state.hadClient && !clients.size) {
        clearTimeout(state.exitTimer);
        state.exitTimer = setTimeout(() => { if (!clients.size) app.close().then(() => process.exit(0)); }, 8000);
      }
    });
  }

  // -------------------------------------------------------------- dispatch
  async function handle(req, res) {
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return send(res, 403, { error: 'Accès local uniquement.' });
    // A page on another site can point a hostname at 127.0.0.1 (DNS
    // rebinding); only the literal loopback names are served.
    const host = String(req.headers.host || '').toLowerCase();
    if (host !== `127.0.0.1:${state.port}` && host !== `localhost:${state.port}`) return send(res, 403, { error: 'Hôte refusé.' });

    const url = new URL(req.url, `http://${host}`);
    const pathname = decodeURIComponent(url.pathname);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');

    const origin = req.headers.origin;
    const ownOrigin = !origin || origin === `http://127.0.0.1:${state.port}` || origin === `http://localhost:${state.port}`;
    const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const hasBearer = !!bearer && safeEqual(bearer, config.token);

    if (pathname === '/api/ping') return send(res, 200, { app: 'opale', version: VERSION });
    // Google sends the system browser back here after sign-in. The one-time
    // state value ties the answer to the request made from this window.
    if (pathname === '/oauth/figma' && req.method === 'GET') {
      try {
        await figma.finishAuth(Object.fromEntries(url.searchParams));
        return sendPage(res, 'Connexion Figma réussie', 'Votre compte est connecté à Opale. Revenez dans Paramètres → Plugins → Figma.');
      } catch (error) {
        figma.lastError = error instanceof VaultError ? error.message : 'Impossible de terminer la connexion Figma.';
        return sendPage(res, 'Connexion Figma impossible', figma.lastError);
      }
    }
    if (pathname === '/oauth/miro' && req.method === 'GET') {
      try {
        await miro.finishAuth(Object.fromEntries(url.searchParams));
        return sendPage(res, 'Connexion Miro réussie', 'Votre compte est connecté à Opale. Fermez cet onglet et revenez dans Paramètres → Plugins → Miro pour importer un tableau.');
      } catch (error) {
        miro.lastError = error instanceof VaultError ? error.message : 'Impossible de terminer la connexion Miro. Réessayez depuis le plugin.';
        return sendPage(res, 'Connexion Miro impossible', miro.lastError);
      }
    }
    if (pathname === '/oauth/google' && req.method === 'GET') {
      let message; let ok = false;
      try { await google.finishAuth(Object.fromEntries(url.searchParams)); ok = true; message = `Opale est connecté à Google Drive${google.email ? ` (${google.email})` : ''}. Vous pouvez fermer cet onglet et revenir à Opale.`; }
      catch (error) { google.lastError = error.message; message = error.message; }
      sync.emit('status', sync.status());
      collab.emit('event', { project: '', type: 'account', account: collab.accountInfo() });
      if (ok) sync.schedule(0);
      return sendPage(res, ok ? 'Connexion réussie' : 'Connexion impossible', message);
    }

    if (pathname === '/mcp') {
      if (!ownOrigin) return send(res, 403, { error: 'Origine refusée.' });
      if (!hasBearer) return send(res, 401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Jeton Opale invalide ou absent.' } }, { 'WWW-Authenticate': 'Bearer' });
      if (req.method === 'DELETE') return send(res, 200, {});
      if (req.method !== 'POST') return send(res, 405, { error: 'POST attendu.' }, { Allow: 'POST, DELETE' });
      let payload;
      try { payload = JSON.parse((await readBody(req, MAX_JSON_BYTES)).toString('utf8')); }
      catch { return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON invalide.' } }); }
      const session = String(req.headers['mcp-session-id'] || '') || crypto.randomUUID();
      const batch = Array.isArray(payload);
      const replies = (await Promise.all((batch ? payload : [payload]).map((message) => mcp.handleMessage(message, mcpApp)))).filter(Boolean);
      // Notifications have no JSON-RPC reply; an empty object keeps clients
      // that always parse the body working.
      if (!replies.length) return send(res, 202, {}, { 'Mcp-Session-Id': session });
      return send(res, 200, batch ? replies : replies[0], { 'Mcp-Session-Id': session });
    }

    if (pathname.startsWith('/api/')) {
      const cookie = /(?:^|;\s*)opale_ui=([a-f0-9]+)/.exec(String(req.headers.cookie || ''));
      const hasCookie = !!cookie && safeEqual(cookie[1], uiToken);
      if (!hasBearer && !hasCookie) return send(res, 401, { error: 'Authentification requise.', code: 'unauthorized' });
      if (!ownOrigin) return send(res, 403, { error: 'Origine refusée.' });
      // Cookie-authenticated writes must carry a header no plain form or
      // cross-site request can set.
      if (!hasBearer && req.method !== 'GET' && req.headers['x-opale'] !== '1') return send(res, 403, { error: 'En-tête X-Opale requis.' });
      if (pathname === '/api/events' && req.method === 'GET') return serveEvents(req, res);
      const route = routes[`${req.method} ${pathname}`];
      if (!route) return send(res, 404, { error: 'Route inconnue.' });
      let parsed = null;
      const result = await route({ req, res, query: url.searchParams, bearer: hasBearer, json: async () => (parsed || (parsed = await readJson(req))) });
      if (result !== undefined && !res.headersSent) send(res, 200, result);
      return undefined;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Méthode refusée.' });
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: https: http:",
      "media-src 'self' blob: https:", "font-src 'self' data:", "connect-src 'self'", "frame-src 'self' https:", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    ].join('; '));
    return serveStatic(req, res, pathname);
  }

  const server = http.createServer((req, res) => { handle(req, res).catch((error) => sendError(res, error)); });

  function listenOn(port, attempts) {
    return new Promise((resolve, reject) => {
      const onError = (error) => {
        server.removeListener('listening', onListening);
        if (error.code === 'EADDRINUSE' && attempts > 0) resolve(listenOn(port + 1, attempts - 1)); else reject(error);
      };
      const onListening = () => { server.removeListener('error', onError); resolve(server.address().port); };
      server.once('error', onError); server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });
  }

  const app = {
    config, state,
    get port() { return state.port; },
    get token() { return config.token; },
    get uiToken() { return uiToken; },
    get vault() { return state.vault; },
    sync, google, collab, miro, miroService,
    openVault, closeVault,
    async listen() {
      const wanted = options.port !== undefined ? Number(options.port) : Number(process.env.OPALE_PORT) || DEFAULT_PORT;
      state.port = await listenOn(wanted, wanted === 0 ? 0 : 20);
      state.startedAt = Date.now();
      const initial = options.vaultPath || config.lastVault;
      if (initial && fs.existsSync(initial)) { try { openVault(initial); } catch {} }
      publishInstance();
      if (updater.info().supported) { updater.check(); updater.timer = setInterval(() => updater.check(), 3600000); updater.timer.unref(); }
      return state.port;
    },
    close() {
      return new Promise((resolve) => {
        clearTimeout(state.exitTimer);
        phone.stop();
        for (const res of clients) { try { res.end(); } catch {} }
        clients.clear();
        sync.detach();
        collab.closeAll();
        design.close?.();
        updater.close();
        if (state.vault) { state.vault.close(); state.vault = null; }
        appdata.clearInstance();
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      });
    },
  };
  return app;
}

// Shared projects. OPALE_FAKE_DRIVE (tests only) replaces Google Drive with a
// local folder shared by several instances, each with its own account name.
function createCollab(google) {
  const fakeDir = process.env.OPALE_FAKE_DRIVE;
  if (fakeDir) {
    const email = String(process.env.OPALE_FAKE_EMAIL || 'moi@example.test').toLowerCase();
    const account = { connected: true, email, info: () => ({ configured: true, connected: true, email, sharedScope: true }) };
    const service = new CollabService({ account, drive: new FakeDrive(path.resolve(fakeDir), email) });
    service.fake = true;
    return service;
  }
  return new CollabService({ account: google, drive: new ProjectDrive(google) });
}

// The system browser, for Google's sign-in page (never the app's own window).
function openExternal(url) {
  if (!/^https:\/\//.test(url)) return;
  try {
    if (process.platform === 'win32') spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch {}
}

// ------------------------------------------------------------------ launch
function ping(port, timeout = 900) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/ping', timeout }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => { try { resolve(JSON.parse(body).app === 'opale'); } catch { resolve(false); } });
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

async function runningInstance() {
  const info = appdata.readJson(appdata.files().instance, null);
  if (!info || info.pid === process.pid || !appdata.pidAlive(info.pid)) return null;
  return (await ping(info.port)) ? info : null;
}

// How another program can start Opale again. Prefers the desktop shell.
function launchCommand() {
  const base = process.pkg ? path.dirname(process.execPath) : __dirname;
  const shell = process.env.OPALE_SHELL_EXE || [path.join(base, 'Opale.exe'), path.join(base, 'dist', 'Opale.exe')].find((file) => fs.existsSync(file));
  if (shell && fs.existsSync(shell)) return { file: shell, args: [], cwd: path.dirname(shell) };
  if (process.pkg) return { file: process.execPath, args: ['--window'], cwd: base };
  return { file: process.execPath, args: [path.join(__dirname, 'server.js'), '--window'], cwd: __dirname };
}

// The desktop shell, when it has been built and did not start this process.
function shellExe() {
  if (process.env.OPALE_SHELL_EXE) return null;
  const base = process.pkg ? path.dirname(process.execPath) : __dirname;
  return [path.join(base, 'Opale.exe'), path.join(base, 'dist', 'Opale.exe')].find((file) => fs.existsSync(file)) || null;
}

function openWindow(url) {
  const shell = shellExe();
  if (shell) { try { spawn(shell, [], { cwd: path.dirname(shell), detached: true, stdio: 'ignore' }).unref(); return; } catch {} }
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const edge = roots.map((root) => path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find((file) => fs.existsSync(file));
  try {
    if (edge) spawn(edge, [`--app=${url}`, `--user-data-dir=${path.join(appdata.homeDir(), 'Fenetre')}`, '--no-first-run', '--no-default-browser-check'], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'win32') spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch {}
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name) => args.includes(name);
  const value = (name) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
  const wantsWindow = flag('--window');

  const existing = await runningInstance();
  if (existing) {
    process.stdout.write(`Opale est déjà lancé : ${existing.url}\n`);
    if (wantsWindow) openWindow(existing.url);
    return;
  }
  // With the desktop shell available, let it own the server: closing its
  // window then stops everything, exactly as when it is started directly.
  if (wantsWindow && shellExe()) { openWindow(''); return; }
  const app = createOpale({ port: value('--port'), vaultPath: value('--vault'), exitWithUi: wantsWindow && !process.env.OPALE_SHELL_EXE });
  const port = await app.listen();
  appdata.writeInstall({ app: 'opale', version: VERSION, launch: launchCommand(), updatedAt: Date.now() });
  const url = `http://127.0.0.1:${port}`;
  process.stdout.write(`Opale ${VERSION} — ${url}\n`);
  if (wantsWindow) openWindow(url);

  const stop = () => { app.close().finally(() => process.exit(0)); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  process.on('exit', () => appdata.clearInstance());
}

if (require.main === module) {
  main().catch((error) => { process.stderr.write(`Opale n'a pas pu démarrer : ${error.message || error}\n`); process.exit(1); });
}

module.exports = { createOpale, runningInstance, VERSION, DEFAULT_PORT };
