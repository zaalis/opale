'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'opale-creative-test-'));
process.env.OPALE_HOME = path.join(temp, 'home');

const { Vault, VaultError } = require('../lib/vault.js');
const Board = require('../shared/board.js');
const { HistoryStore, registerHistoryRoutes } = require('../lib/history.js');
const { ClipboardStore, classifyText, detectImageExt, registerClipboardRoutes, DEFAULT_MAX_UNPINNED, MAX_IMAGE_BYTES } = require('../lib/clipboard.js');
const { QuickAccessStore, registerQuickAccessRoutes, validateTarget } = require('../lib/quick-access.js');
const { InboxStore, registerInboxRoutes, sanitizeFileName } = require('../lib/inbox.js');
const {
  PaletteStore,
  registerPaletteRoutes,
  convertColor,
  contrastRatio,
  exportPalette,
} = require('../lib/palettes.js');

function makeVault(name = 'Coffre') {
  const root = path.join(temp, `${name}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(root, { recursive: true });
  return new Vault(root);
}

function makeCtx({ query = {}, body = {}, headers = {} } = {}) {
  const params = new URLSearchParams(query);
  const resState = { status: 0, headers: {}, body: null, headersSent: false };
  const res = {
    get headersSent() { return resState.headersSent; },
    writeHead(status, hdrs = {}) { resState.status = status; resState.headers = hdrs; resState.headersSent = true; },
    end(chunk) { resState.body = chunk; },
  };
  return {
    req: { headers },
    res,
    resState,
    query: params,
    json: async () => body,
  };
}

test.after(() => {
  fs.rmSync(temp, { recursive: true, force: true });
});

// ===================================================================== History
test('HistoryStore: capture, dedup, 120s throttle, force/reasons, and gzip storage', () => {
  const vault = makeVault('history');
  const history = new HistoryStore();
  vault.write('Notes/Test.md', 'Ligne 1\n');

  const t0 = 1_700_000_000_000;
  const r1 = history.capture(vault, 'Notes/Test.md', 'Ligne 1\n', { reason: 'edit', now: t0 });
  assert.equal(r1.saved, true);

  // Duplicate SHA-256 is skipped even with force.
  const dup = history.capture(vault, 'Notes/Test.md', 'Ligne 1\n', { force: true, now: t0 + 1000 });
  assert.equal(dup.saved, false);
  assert.equal(dup.reason, 'duplicate');

  // Different content within 120s is throttled.
  const throttled = history.capture(vault, 'Notes/Test.md', 'Ligne 1\nLigne 2\n', { reason: 'edit', now: t0 + 30_000 });
  assert.equal(throttled.saved, false);
  assert.equal(throttled.reason, 'throttled');

  // Different content with reason 'ai' or 'manual' or after 120s is saved.
  const r2 = history.capture(vault, 'Notes/Test.md', 'Ligne 1\nLigne 2\n', { reason: 'ai', now: t0 + 30_000 });
  assert.equal(r2.saved, true);

  const r3 = history.capture(vault, 'Notes/Test.md', 'Ligne 1\nLigne 2\nLigne 3\n', { reason: 'edit', now: t0 + 150_000 });
  assert.equal(r3.saved, true);

  const list = history.list(vault, 'Notes/Test.md');
  assert.equal(list.versions.length, 3);
  assert.equal(history.readVersion(vault, 'Notes/Test.md', r1.entry.id).content, 'Ligne 1\n');

  // Diff between r1 and r3
  const d = history.diffVersions(vault, 'Notes/Test.md', r1.entry.id, r3.entry.id);
  assert.equal(d.kind, 'text');
  assert.equal(d.stats.added, 2);
  assert.equal(d.stats.removed, 0);

  // Restore as copy
  const copy = history.restore(vault, 'Notes/Test.md', r1.entry.id, { asCopy: true });
  assert.equal(copy.asCopy, true);
  assert.equal(vault.read(copy.path).content, 'Ligne 1\n');

  // Restore in place (captures current state first)
  vault.write('Notes/Test.md', 'Actuel\n');
  const restored = history.restore(vault, 'Notes/Test.md', r1.entry.id, { asCopy: false });
  assert.equal(restored.asCopy, false);
  assert.equal(vault.read('Notes/Test.md').content, 'Ligne 1\n');
  const afterList = history.list(vault, 'Notes/Test.md');
  assert.ok(afterList.versions.length >= 4);

  // Security: invalid version id throws
  assert.throws(() => history.readVersion(vault, 'Notes/Test.md', '../../secret'), VaultError);
  vault.close();
});

test('HistoryStore: .canvas semantic diff, onRename, and trash restoration', async () => {
  const vault = makeVault('history-canvas');
  const history = new HistoryStore();

  const doc1 = Board.emptyDoc();
  const s1 = Board.create('sticky', { id: 's1', x: 0, y: 0, data: { text: 'Idée A' } });
  const s2 = Board.create('sticky', { id: 's2', x: 250, y: 0, data: { text: 'Idée B' } });
  doc1.elements.push(s1, s2);
  const raw1 = Board.serialize(doc1);
  vault.write('Boards/Mood.canvas', raw1);
  const v1 = history.capture(vault, 'Boards/Mood.canvas', raw1, { force: true, now: 1000 });

  const doc2 = Board.emptyDoc();
  const s1mod = Board.create('sticky', { id: 's1', x: 40, y: 0, data: { text: 'Idée A modifiée' } });
  const s3 = Board.create('text', { id: 's3', x: 500, y: 0, data: { text: 'Titre' } });
  doc2.elements.push(s1mod, s3);
  const raw2 = Board.serialize(doc2);
  const v2 = history.capture(vault, 'Boards/Mood.canvas', raw2, { force: true, now: 2000 });

  const diffRes = history.diffVersions(vault, 'Boards/Mood.canvas', v1.entry.id, v2.entry.id);
  assert.equal(diffRes.kind, 'canvas');
  assert.equal(diffRes.added.length, 1);
  assert.equal(diffRes.added[0].id, 's3');
  assert.equal(diffRes.removed.length, 1);
  assert.equal(diffRes.removed[0].id, 's2');
  assert.equal(diffRes.modified.length, 1);
  assert.equal(diffRes.modified[0].id, 's1');
  assert.ok(diffRes.modified[0].fields.includes('contenu'));

  // Rename folder & file keeps history
  vault.rename('Boards', 'Archives');
  history.onRename(vault, 'Boards', 'Archives');
  const renamedList = history.list(vault, 'Archives/Mood.canvas');
  assert.equal(renamedList.versions.length, 2);

  // Trash list & restoreTrash
  vault.write('Temp.md', 'À ne pas perdre\n');
  vault.remove('Temp.md', { mode: 'local' });
  const trash = history.listTrash(vault);
  assert.equal(trash.length, 1);
  assert.equal(trash[0].trashName, 'Temp.md');
  const restored = history.restoreTrash(vault, 'Temp.md');
  assert.equal(restored.path, 'Temp.md');
  assert.equal(vault.read('Temp.md').content, 'À ne pas perdre\n');
  assert.equal(history.listTrash(vault).length, 0);
  assert.throws(() => history.restoreTrash(vault, '../escape.md'), VaultError);

  // Route wiring smoke test
  const routes = {};
  registerHistoryRoutes(routes, { needVault: () => vault, history });
  const listRoute = routes['GET /api/history'](makeCtx({ query: { path: 'Archives/Mood.canvas' } }));
  assert.equal(listRoute.versions.length, 2);
  vault.close();
});

// =================================================================== Clipboard
test('ClipboardStore: classification, SHA-256 dedup, 200-unpinned limit, pinned unlimited, image media', async () => {
  assert.equal(classifyText('#ffaa00'), 'color');
  assert.equal(classifyText('rgb(10, 20, 30)'), 'color');
  assert.equal(classifyText('hsl(120, 50%, 40%)'), 'color');
  assert.equal(classifyText('https://opale.example/docs'), 'link');
  assert.equal(classifyText('const sum = (a, b) => a + b;'), 'code');
  assert.equal(classifyText('Bonjour le monde, voici une note.'), 'text');

  assert.equal(DEFAULT_MAX_UNPINNED, 200);

  const clipHome = path.join(temp, 'clip-home');
  const store = new ClipboardStore({ home: clipHome, maxUnpinned: 3 });

  const c1 = store.addText('#112233', { now: 100 });
  assert.equal(c1.item.type, 'color');
  store.setPinned(c1.item.id, true);

  // Deduplication preserves pinned status & bumps to top
  const c1dup = store.addText('#112233', { now: 200 });
  assert.equal(c1dup.deduplicated, true);
  assert.equal(c1dup.item.pinned, true);
  assert.equal(c1dup.item.id, c1.item.id);

  // Add PNG image (valid 8-byte PNG signature + payload)
  const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
  const imgEntry = store.addImage(pngBuf, { mime: 'image/png', now: 300 });
  assert.equal(imgEntry.item.type, 'image');
  assert.equal(store.getImage(imgEntry.item.id).mime, 'image/png');

  // Add 3 more unpinned items -> imgEntry (oldest unpinned) should be evicted + its media file deleted
  store.addText('note 1', { now: 400 });
  store.addText('note 2', { now: 500 });
  store.addText('https://example.org', { now: 600 });

  const all = store.list();
  // 1 pinned + 3 unpinned = 4
  assert.equal(all.length, 4);
  assert.ok(all.some((it) => it.id === c1.item.id));
  assert.ok(!all.some((it) => it.id === imgEntry.item.id));
  assert.ok(!fs.existsSync(path.join(clipHome, imgEntry.item.imageFile)));

  // Clear unpinned keeps pinned
  const cleared = store.clear({ includePinned: false });
  assert.equal(cleared.removed, 3);
  assert.equal(store.list().length, 1);

  // Routes test
  const routes = {};
  const events = [];
  registerClipboardRoutes(routes, { home: clipHome, broadcast: (t, p) => events.push([t, p]) });
  await routes['POST /api/clipboard'](makeCtx({ body: { text: 'https://zaalis.dev' } }));
  assert.equal(events.length, 1);
  assert.equal(routes['GET /api/clipboard'](makeCtx({ query: { type: 'link' } })).items.length, 1);
});

// ================================================================ Quick Access
test('QuickAccessStore: vault/global storage and strict ID-only opening security', async () => {
  const vault = makeVault('qa');
  const qaHome = path.join(temp, 'qa-home');
  const qa = new QuickAccessStore({ home: qaHome });

  vault.createFolder('Assets');
  vault.write('Assets/guide.md', '# Guide');

  const fItem = qa.add(vault, { label: 'Assets', kind: 'folder', target: 'Assets', group: '3D', pinned: true });
  const uItem = qa.add(vault, { label: 'Doc', kind: 'url', target: 'https://example.com/ref', scope: 'global' });

  assert.equal(qa.list(vault).length, 2);
  assert.equal(qa.list(vault)[0].id, fItem.id);

  const opened = [];
  qa.open(vault, fItem.id, { opener: (item, resolved) => opened.push({ id: item.id, resolved }) });
  qa.open(vault, uItem.id, { opener: (item, resolved) => opened.push({ id: item.id, resolved }) });
  assert.equal(opened.length, 2);
  assert.equal(opened[1].resolved, 'https://example.com/ref');

  // Security validations
  assert.throws(() => qa.open(vault, 'nonexistent-id', { opener: () => {} }), VaultError);
  assert.throws(() => validateTarget('url', 'javascript:alert(1)'), VaultError);
  assert.throws(() => validateTarget('url', 'https://user:pass@example.com'), VaultError);
  assert.throws(() => validateTarget('folder', 'foo\nbar'), VaultError);
  assert.throws(() => qa.add(vault, { label: 'Bad', kind: 'folder', target: '../outside' }), VaultError);
  const missingItem = qa.add(vault, { label: 'Missing', kind: 'file', target: path.join(temp, 'does-not-exist.txt') });
  assert.throws(() => qa.open(vault, missingItem.id, { opener: () => {} }), VaultError);

  // Update & remove + routes
  const updated = qa.update(vault, fItem.id, { label: 'Assets 3D' });
  assert.equal(updated.label, 'Assets 3D');

  const routes = {};
  registerQuickAccessRoutes(routes, { needVault: () => vault, quickAccess: qa, opener: () => {} });
  const got = routes['GET /api/quick-access'](makeCtx());
  assert.equal(got.items.length, 3);
  await routes['POST /api/quick-access/open'](makeCtx({ body: { id: uItem.id } }));
  await routes['DELETE /api/quick-access'](makeCtx({ query: { id: missingItem.id } }));
  assert.equal(qa.list(vault).length, 2);
  vault.close();
});

// ================================================================= Drop Zone
test('InboxStore: binary files (.blend/.fbx), URLs, text, and 1-click triage', async () => {
  const vault = makeVault('inbox');
  const inbox = new InboxStore();
  // Default inbox folder
  const defaultTxt = inbox.addItem(vault, { text: 'Test par défaut' });
  assert.equal(inbox.inboxFolder(vault), 'Boîte de réception');
  inbox.triage(vault, defaultTxt.id, { action: 'delete' });

  // Custom inboxFolder via vault.settings
  vault.settings.inboxFolder = 'Inbox Perso';

  const blendItem = inbox.uploadFile(vault, 'personnage.blend', Buffer.from('BLENDER-v300'));
  assert.equal(blendItem.path, 'Inbox Perso/personnage.blend');
  assert.ok(vault.exists('Inbox Perso/personnage.blend'));

  const urlItem = inbox.addItem(vault, { url: 'https://blender.org/download/' });
  assert.equal(urlItem.kind, 'url');

  const textItem = inbox.addItem(vault, { text: 'Idée de shader PBR' });
  assert.equal(textItem.kind, 'text');

  assert.throws(() => inbox.addItem(vault, { kind: 'url', url: 'file:///C:/Windows/win.ini' }), VaultError);

  // Triage: move binary file
  vault.createFolder('Modèles 3D');
  const moved = inbox.triage(vault, blendItem.id, { action: 'move', folder: 'Modèles 3D' });
  assert.equal(moved.path, 'Modèles 3D/personnage.blend');
  assert.ok(vault.exists('Modèles 3D/personnage.blend'));

  // Triage: to-note from URL
  const toNote = inbox.triage(vault, urlItem.id, { action: 'to-note', noteTitle: 'Lien Blender' });
  assert.equal(toNote.notePath, 'Lien Blender.md');
  assert.match(vault.read('Lien Blender.md').content, /https:\/\/blender\.org\/download\//);

  // Triage: archive text item
  const archived = inbox.triage(vault, textItem.id, { action: 'archive' });
  assert.equal(archived.item.status, 'archived');
  assert.equal(inbox.list(vault, { status: 'pending' }).items.length, 0);
  assert.equal(inbox.list(vault, { status: 'archived' }).items.length, 1);

  // Routes test
  const routes = {};
  registerInboxRoutes(routes, { needVault: () => vault, inbox });
  const added = await routes['POST /api/inbox/item'](makeCtx({ body: { text: 'Note rapide' } }));
  assert.equal(added.item.kind, 'text');
  assert.equal(routes['GET /api/inbox'](makeCtx()).items.length, 1);
  vault.close();
});

// ======================================================== Color Picker & Palettes
test('Palettes: HEX/RGB/HSL/OKLCH conversions, WCAG contrast, exports (CSS/Tailwind/JSON/GPL/ASE)', async () => {
  const conv = convertColor('#3B82F6');
  assert.equal(conv.hex, '#3B82F6');
  assert.deepEqual(conv.rgb, { r: 59, g: 130, b: 246 });
  assert.equal(conv.hsl.h, 217);

  // Round-trip from OKLCH string back to RGB/HEX within +/- 1 channel rounding
  const fromOklch = convertColor(conv.css.oklch);
  assert.ok(Math.abs(fromOklch.rgb.r - 59) <= 2);
  assert.ok(Math.abs(fromOklch.rgb.g - 130) <= 2);
  assert.ok(Math.abs(fromOklch.rgb.b - 246) <= 2);

  // WCAG contrast
  const bw = contrastRatio('#000000', '#FFFFFF');
  assert.equal(bw.ratio, 21);
  assert.equal(bw.aa, true);
  assert.equal(bw.aaa, true);

  const low = contrastRatio('#777777', '#888888');
  assert.equal(low.aa, false);

  const samplePalette = {
    name: 'Nuit Dorée',
    colors: [
      { hex: '#131218', name: 'Fond' },
      { hex: '#FBBF24', name: 'Or' },
    ],
  };

  const css = exportPalette(samplePalette, 'css');
  assert.match(css.content, /--nuit-doree-1: #131218;/);
  assert.match(css.content, /--nuit-doree-2: #FBBF24;/);

  const tw = exportPalette(samplePalette, 'tailwind');
  assert.match(tw.content, /"nuit-doree"/);
  assert.match(tw.content, /#FBBF24/);

  const json = exportPalette(samplePalette, 'json');
  assert.equal(JSON.parse(json.content).colors.length, 2);

  const gpl = exportPalette(samplePalette, 'gpl');
  assert.match(gpl.content, /^GIMP Palette\nName: Nuit Dorée\nColumns: 4\n#\n/);
  assert.match(gpl.content, /251 191  36\tOr/);

  // Validate binary ASE structure
  const ase = exportPalette(samplePalette, 'ase');
  assert.ok(Buffer.isBuffer(ase.buffer));
  assert.equal(ase.buffer.slice(0, 4).toString('ascii'), 'ASEF');
  assert.equal(ase.buffer.readUInt16BE(4), 1); // major version
  assert.equal(ase.buffer.readUInt16BE(6), 0); // minor version
  assert.equal(ase.buffer.readUInt32BE(8), 2); // 2 color blocks
  assert.equal(ase.buffer.readUInt16BE(12), 0x0001); // first block type = color entry

  // Persistence & routes
  const vault = makeVault('palettes');
  const routes = {};
  registerPaletteRoutes(routes, { needVault: () => vault });

  const hist = await routes['POST /api/palettes/history'](makeCtx({ body: { hex: '#fbbf24' } }));
  assert.equal(hist.history[0].hex, '#FBBF24');

  const created = await routes['POST /api/palettes'](makeCtx({ body: samplePalette }));
  assert.equal(created.palette.name, 'Nuit Dorée');

  const exportedCss = routes['GET /api/palettes/export'](makeCtx({ query: { id: created.palette.id, format: 'css' } }));
  assert.match(exportedCss.content, /#FBBF24/);

  const ctxDownload = makeCtx({ query: { id: created.palette.id, format: 'ase', download: '1' } });
  const dlResult = routes['GET /api/palettes/export'](ctxDownload);
  assert.equal(dlResult, undefined);
  assert.equal(ctxDownload.resState.status, 200);
  assert.equal(ctxDownload.resState.body.slice(0, 4).toString('ascii'), 'ASEF');

  vault.close();
});

// ================================================== Security & Hardening Tests
test('HistoryStore: plafond global maxTotalBytes, maxVersions sur onRename, et hooks Vault.rename / saveSettings', () => {
  const vault = makeVault('history-hardening');
  const captured = [];
  vault.setHooks({
    onBeforeWrite(rel, prev, next, opts) {
      captured.push({ rel, prev, next, opts });
    },
  });

  // .markdown inclus dans _isTextHookPath
  assert.equal(vault._isTextHookPath('Note.markdown'), true);

  // Vault.rename capture l'état précédent des notes dont les liens sont réécrits
  vault.write('Cible.md', '# Cible\n');
  vault.write('Source.md', 'Voir [[Cible]].\n');
  captured.length = 0;
  vault.rename('Cible.md', 'Cible Renommée.md');
  assert.ok(captured.some((c) => c.rel === 'Source.md' && c.opts?.reason === 'rename' && c.prev.includes('[[Cible]]')));

  // saveSettings valide les champs dossiers
  assert.throws(() => vault.saveSettings({ inboxFolder: '../hors-coffre' }), VaultError);
  assert.throws(() => vault.saveSettings({ floatingNoteFolder: '.opale' }), VaultError);
  assert.throws(() => vault.saveSettings({ dailyFolder: 'CON' }), VaultError);
  const okSettings = vault.saveSettings({ inboxFolder: 'Inbox/Sous', newNoteFolder: '' });
  assert.equal(okSettings.inboxFolder, 'Inbox/Sous');
  assert.equal(okSettings.newNoteFolder, '');

  // Plafond global maxTotalBytes sur HistoryStore
  const h = new HistoryStore({ maxVersions: 5, maxTotalBytes: 220 });
  vault.write('A.md', 'A1');
  const a1 = h.capture(vault, 'A.md', crypto.randomBytes(120).toString('hex'), { force: true, now: 1000 });
  const b1 = h.capture(vault, 'B.md', crypto.randomBytes(120).toString('hex'), { force: true, now: 2000 });
  const c1 = h.capture(vault, 'C.md', crypto.randomBytes(120).toString('hex'), { force: true, now: 3000 });
  assert.equal(a1.saved && b1.saved && c1.saved, true);
  // Le plus vieux snapshot (A.md) doit avoir été évincé et son index mis à jour
  assert.equal(h.list(vault, 'A.md').versions.length, 0);

  // onRename réapplique maxVersions lors d'une fusion
  const hMerge = new HistoryStore({ maxVersions: 2 });
  vault.write('Old.md', 'old');
  vault.write('New.md', 'new');
  hMerge.capture(vault, 'Old.md', 'v1', { force: true, now: 100 });
  hMerge.capture(vault, 'Old.md', 'v2', { force: true, now: 200 });
  hMerge.capture(vault, 'New.md', 'v3', { force: true, now: 300 });
  hMerge.onRename(vault, 'Old.md', 'New.md');
  assert.equal(hMerge.list(vault, 'New.md').versions.length, 2);

  vault.close();
});

test('ClipboardStore: magic bytes stricts, rejet SVG <script, limite base64 avant Buffer.from', async () => {
  assert.equal(detectImageExt(Buffer.from('not an image'), 'image/png'), null);
  assert.equal(detectImageExt(Buffer.from('<svg><script>alert(1)</script></svg>')), null);
  assert.equal(detectImageExt(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), 'svg');

  const clipHome = path.join(temp, 'clip-hardening');
  const store = new ClipboardStore({ home: clipHome });
  assert.throws(() => store.addImage(Buffer.from('<h1>fake</h1>'), { mime: 'image/png' }), VaultError);

  const routes = {};
  registerClipboardRoutes(routes, { store });
  const tooLongBase64 = 'A'.repeat(Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8);
  await assert.rejects(
    () => routes['POST /api/clipboard'](makeCtx({ body: { imageBase64: tooLongBase64, mime: 'image/png' } })),
    (err) => err instanceof VaultError && err.status === 413,
  );
});

test('InboxStore & QuickAccessStore: points initiaux, noms réservés Windows et rejet UNC', () => {
  assert.equal(sanitizeFileName('.env'), 'env');
  assert.equal(sanitizeFileName('...secret.md'), 'secret.md');
  assert.equal(sanitizeFileName('CON'), '_CON');
  assert.equal(sanitizeFileName('lpt1.blend'), '_lpt1.blend');

  const vault = makeVault('inbox-hardening');
  const inbox = new InboxStore();
  const dotItem = inbox.uploadFile(vault, '.env', Buffer.from('KEY=1'));
  assert.equal(dotItem.path, 'Boîte de réception/env');
  const conItem = inbox.uploadFile(vault, 'CON.txt', Buffer.from('hi'));
  assert.equal(conItem.path, 'Boîte de réception/_CON.txt');
  vault.close();

  assert.throws(() => validateTarget('folder', '\\\\serveur\\partage\\secret'), VaultError);
  assert.throws(() => validateTarget('file', '//serveur/partage/file.txt'), VaultError);
});
