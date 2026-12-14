'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Vault, VaultError } = require('../lib/vault.js');
const { WindowsStore, registerWindowRoutes, FLOATING_COLORS, DEFAULT_FLOATING_FOLDER } = require('../lib/windows.js');

function makeTempVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opale-windows-test-'));
  const vault = new Vault(dir);
  return { dir, vault };
}

test('WindowsStore persists and sanitizes .opale/windows.json', () => {
  const { dir, vault } = makeTempVault();
  try {
    const store = new WindowsStore();
    assert.deepEqual(store.loadWindows(vault), { windows: [], updatedAt: 0 });

    const saved = store.saveWindows(vault, {
      windows: [
        {
          id: 'main', // reserved, must be dropped
          kind: 'main',
        },
        {
          id: 'pureref-1',
          kind: 'pureref',
          path: 'Moodboard.canvas',
          url: '/?window=pureref&path=Moodboard.canvas',
          title: 'Moodboard',
          topmost: true,
          frameless: true,
          transparentBg: true,
          clickThrough: true, // never persisted as true across restarts
          opacity: 0.75,
          x: 100,
          y: 120,
          w: 800,
          h: 600,
        },
        {
          id: 'pureref-1', // duplicate id dropped
          kind: 'pureref',
        },
      ],
    });

    assert.equal(saved.windows.length, 1);
    const rec = saved.windows[0];
    assert.equal(rec.id, 'pureref-1');
    assert.equal(rec.kind, 'pureref');
    assert.equal(rec.topmost, true);
    assert.equal(rec.frameless, true);
    assert.equal(rec.transparentBg, true);
    assert.equal(rec.clickThrough, false);
    assert.equal(rec.opacity, 0.75);

    const reloaded = store.loadWindows(vault);
    assert.equal(reloaded.windows.length, 1);
    assert.equal(reloaded.windows[0].path, 'Moodboard.canvas');
    assert.ok(fs.existsSync(path.join(vault.root, '.opale', 'windows.json')));

    assert.throws(
      () => store.saveWindows(vault, { windows: [{ id: 'bad', path: '../outside.md' }] }),
      (err) => err instanceof VaultError && err.status === 403
    );
    assert.throws(
      () => store.saveWindows(vault, { invalid: true }),
      (err) => err instanceof VaultError
    );
  } finally {
    vault.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WindowsStore refuses a .opale junction that points outside the vault', () => {
  const { dir, vault } = makeTempVault();
  const outside = `${dir}-outside`;
  try {
    fs.mkdirSync(outside, { recursive: true });
    const sentinel = path.join(outside, 'windows.json');
    fs.writeFileSync(sentinel, 'keep this file');
    fs.symlinkSync(outside, path.join(dir, '.opale'), process.platform === 'win32' ? 'junction' : 'dir');

    const store = new WindowsStore();
    assert.throws(() => store.loadWindows(vault), (err) => err instanceof VaultError && err.status === 403);
    assert.throws(() => store.saveWindows(vault, { windows: [{ id: 'outside-write' }] }), (err) => err instanceof VaultError && err.status === 403);
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep this file');
  } finally {
    vault.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('WindowsStore creates, lists, and updates floating notes as real .md files', () => {
  const { dir, vault } = makeTempVault();
  try {
    const store = new WindowsStore();
    assert.equal(store.floatingFolder(vault), DEFAULT_FLOATING_FOLDER);

    const created = store.createFloatingNote(vault, {
      title: 'Idée 3D',
      color: 'mint',
      content: '# Idée\n- [ ] Tester shader',
      opacity: 0.9,
      topmost: true,
      x: 40,
      y: 60,
    });

    assert.equal(created.path, `${DEFAULT_FLOATING_FOLDER}/Idée 3D.md`);
    assert.equal(created.color, 'mint');
    assert.equal(created.floating, true);
    assert.ok(fs.existsSync(vault.abs(created.path)));

    // Unique name collision handling
    const second = store.createFloatingNote(vault, {
      title: 'Idée 3D',
      color: 'lavender',
      content: 'Autre note',
    });
    assert.equal(second.path, `${DEFAULT_FLOATING_FOLDER}/Idée 3D 1.md`);

    // Note outside floating folder with floating: true frontmatter should also be listed
    vault.write('HorsDossier.md', '---\nfloating: true\ncolor: coral\n---\nContenu flottant');

    const listed = store.listFloatingNotes(vault);
    assert.equal(listed.length, 3);
    const byPath = new Map(listed.map((n) => [n.path, n]));
    assert.equal(byPath.get(created.path).color, 'mint');
    assert.equal(byPath.get('HorsDossier.md').color, 'coral');
    assert.ok(FLOATING_COLORS.includes(byPath.get(second.path).color));

    // Update metadata while preserving body
    const updated = store.updateFloatingNoteMeta(vault, created.path, {
      color: 'sky',
      opacity: 0.65,
      topmost: false,
      x: 220,
      y: 180,
    });
    assert.equal(updated.color, 'sky');
    assert.equal(updated.opacity, 0.65);
    assert.equal(updated.topmost, false);

    const disk = vault.read(created.path).content;
    assert.match(disk, /floating: true/);
    assert.match(disk, /color: sky/);
    assert.match(disk, /- \[ \] Tester shader/);

    // Invalid color rejected
    assert.throws(
      () => store.createFloatingNote(vault, { color: 'neon-pink' }),
      (err) => err instanceof VaultError
    );
    assert.throws(
      () => store.updateFloatingNoteMeta(vault, created.path, { color: 'invalid' }),
      (err) => err instanceof VaultError
    );
  } finally {
    vault.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WindowsStore enforces vault path safety and respects floatingNoteFolder setting', () => {
  const { dir, vault } = makeTempVault();
  try {
    vault.settings.floatingNoteFolder = 'Post-its';
    const store = new WindowsStore();
    assert.equal(store.floatingFolder(vault), 'Post-its');

    const note = store.createFloatingNote(vault, { title: 'Test/Slash:Bad*Name?' });
    assert.ok(note.path.startsWith('Post-its/'));

    for (const bad of ['../secret.md', '.opale/app.json', 'C:/Windows/win.ini', '/etc/passwd']) {
      assert.throws(
        () => store.updateFloatingNoteMeta(vault, bad, { color: 'yellow' }),
        (err) => err instanceof VaultError
      );
    }

    assert.throws(
      () => store.createFloatingNote(vault, { folder: '../outside' }),
      (err) => err instanceof VaultError
    );
  } finally {
    vault.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('registerWindowRoutes wires all 5 API endpoints and broadcasts updates', async () => {
  const { dir, vault } = makeTempVault();
  try {
    const routes = {};
    const events = [];
    registerWindowRoutes(routes, {
      needVault: () => vault,
      broadcast: (type, payload) => events.push({ type, payload }),
    });

    assert.equal(typeof routes['GET /api/windows'], 'function');
    assert.equal(typeof routes['PUT /api/windows'], 'function');
    assert.equal(typeof routes['GET /api/floating-notes'], 'function');
    assert.equal(typeof routes['POST /api/floating-notes'], 'function');
    assert.equal(typeof routes['PUT /api/floating-notes/meta'], 'function');

    const putWin = await routes['PUT /api/windows']({
      json: async () => ({ windows: [{ id: 'w1', kind: 'floating-note', path: 'Notes flottantes/A.md' }] }),
    });
    assert.equal(putWin.windows.length, 1);
    assert.equal(routes['GET /api/windows']().windows.length, 1);

    const created = await routes['POST /api/floating-notes']({
      json: async () => ({ title: 'Rapide', color: 'slate', content: 'Bonjour' }),
    });
    assert.equal(created.color, 'slate');

    const listed = routes['GET /api/floating-notes']();
    assert.equal(listed.notes.length, 1);

    const meta = await routes['PUT /api/floating-notes/meta']({
      json: async () => ({ path: created.path, color: 'coral', topmost: true }),
    });
    assert.equal(meta.color, 'coral');
    assert.equal(events.length, 3);
    assert.equal(events[0].type, 'windows');
    assert.equal(events[1].type, 'floating-notes');
    assert.equal(events[2].type, 'floating-notes');

    // Null or non-object payload on PUT /api/floating-notes/meta must reject cleanly with VaultError (400), not TypeError
    await assert.rejects(
      () => routes['PUT /api/floating-notes/meta']({ json: async () => null }),
      (err) => err instanceof VaultError && err.status === 400
    );
    await assert.rejects(
      () => routes['PUT /api/floating-notes/meta']({ json: async () => ['bad'] }),
      (err) => err instanceof VaultError && err.status === 400
    );
  } finally {
    vault.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WindowsStore filters Windows reserved names, leading dots, and enforces baseMtime conflicts', () => {
  const { dir, vault } = makeTempVault();
  try {
    const store = new WindowsStore();

    for (const reserved of ['CON', 'prn', 'Aux.md', 'NUL', 'com1', 'LPT9', 'con.txt', '...']) {
      const created = store.createFloatingNote(vault, { title: reserved });
      assert.match(path.basename(created.path, '.md'), /^Note flottante/);
    }

    const dotted = store.createFloatingNote(vault, { title: '...hidden' });
    assert.equal(path.basename(dotted.path), 'hidden.md');

    const note = store.createFloatingNote(vault, { title: 'Conflit', content: 'v1' });
    assert.throws(
      () => store.updateFloatingNoteMeta(vault, note.path, { color: 'mint', baseMtime: note.mtime - 5000 }),
      (err) => err instanceof VaultError && err.status === 409 && err.code === 'conflict'
    );

    const updated = store.updateFloatingNoteMeta(vault, note.path, { color: 'mint', baseMtime: note.mtime });
    assert.equal(updated.color, 'mint');
  } finally {
    vault.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('registerWindowRoutes uses provided options.store instance', async () => {
  const { dir, vault } = makeTempVault();
  try {
    const customStore = new WindowsStore();
    let called = 0;
    const origLoad = customStore.loadWindows.bind(customStore);
    customStore.loadWindows = (v) => {
      called++;
      return origLoad(v);
    };

    const routes = {};
    const returned = registerWindowRoutes(routes, {
      needVault: () => vault,
      store: customStore,
    });
    assert.equal(returned, customStore);
    routes['GET /api/windows']();
    assert.equal(called, 1);
  } finally {
    vault.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
