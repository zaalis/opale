'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { Vault } = require('../lib/vault.js');
const Board = require('../shared/board.js');
const Meta = require('../shared/meta.js');
const Crdt = require('../shared/collab-crdt.js');
const { search, parseQuery, tokenizeQuery, extractBoardText, universalSearch } = require('../lib/search.js');

function createTempVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opale-search-test-'));
  fs.mkdirSync(path.join(dir, 'Projets'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'Pièces jointes'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'Modèles 3D'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'Imports Miro', 'Atelier'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'Imports Figma'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'Imports Google Docs'), { recursive: true });

  fs.writeFileSync(path.join(dir, 'Accueil.md'), '# Accueil\nBienvenue dans le coffre Opale. #départ\n');
  fs.writeFileSync(path.join(dir, 'Projets', 'Roadmap.md'), '---\ntags: [produit, planning]\n---\n# Feuille de route\nLancer la recherche universelle "Ctrl+K" et -brouillon.\n');
  fs.writeFileSync(path.join(dir, 'Projets', 'Notes.md'), 'Un brouillon rapide sur Blender et ThreeJS. #3d\n');

  const doc = Board.emptyDoc();
  doc.elements.push(
    Board.create('sticky', { id: 'el-sticky', data: { text: 'Post-it brainstorm interface' } }),
    Board.create('text', { id: 'el-text', data: { text: 'Titre libre architecture' } }),
    Board.create('mdcard', { id: 'el-md', data: { text: '## Carte Markdown\nDétails techniques' } }),
    Board.create('frame', { id: 'el-frame', data: { title: 'Cadre Design System' } }),
    Board.create('link', { id: 'el-link', data: { title: 'Documentation WebGPU', url: 'https://example.org/webgpu' } }),
    Board.create('comment', { id: 'el-comment', data: { thread: [{ text: 'Vérifier contraste clair/sombre', author: 'Alice' }] } }),
    Board.create('card', { id: 'el-card', data: { title: 'Tâche Shader', description: 'Écrire fragment GLSL', assignee: 'Léo', tags: ['shader'] } }),
    Board.create('code', { id: 'el-code', data: { code: 'const palette = new CommandPalette();', lang: 'js' } }),
    Board.create('mindmap', {
      id: 'el-mindmap',
      data: {
        root: {
          id: 'r1',
          text: 'Cœur Opale',
          children: [{ id: 'c1', text: 'Recherche globale', children: [] }],
        },
      },
    }),
    Board.create('table', { id: 'el-table', data: { rows: [['Composant', 'Statut'], ['Palette', 'Prêt']], header: true } }),
    Board.create('kanban', {
      id: 'el-kanban',
      data: {
        title: 'Sprint Q1',
        columns: [{ id: 'col1', title: 'À faire', cards: [{ id: 'k1', text: 'Exporter en PureRef' }] }],
      },
    })
  );
  fs.writeFileSync(path.join(dir, 'Projets', 'Studio.canvas'), Board.serialize(doc));
  fs.writeFileSync(path.join(dir, 'Projets', 'Prototype.op'), JSON.stringify({
    nodes: [{ id: 'op-1', type: 'text', text: 'Maquette écran accueil', opale: { kind: 'text' } }],
    edges: [],
  }));

  fs.writeFileSync(path.join(dir, 'Pièces jointes', 'maquette.png'), Buffer.from([137, 80, 78, 71]));
  fs.writeFileSync(path.join(dir, 'Pièces jointes', 'cahier-charges.pdf'), '%PDF-1.4');
  fs.writeFileSync(path.join(dir, 'Modèles 3D', 'vaisseau.blend'), 'BLENDER-v300');

  fs.writeFileSync(path.join(dir, 'Imports Miro', 'Atelier', 'Atelier.canvas'), JSON.stringify({
    nodes: [{ id: 'm1', type: 'text', text: 'Flux utilisateur Miro', opale: { kind: 'sticky' } }],
    edges: [],
  }));
  fs.writeFileSync(path.join(dir, 'Imports Figma', 'DesignKit.png'), Buffer.from([137, 80, 78, 71]));
  fs.writeFileSync(path.join(dir, 'Imports Google Docs', 'Cahier Editorial.md'), 'Guide éditorial et ton de voix Opale.\n');

  const vault = new Vault(dir);
  return { dir, vault };
}

test('existing search, parseQuery and tokenizeQuery remain 100% compatible', () => {
  const { dir, vault } = createTempVault();
  try {
    const tokens = tokenizeQuery('file:Roadmap "recherche universelle" -brouillon tag:#produit OR /Three\\w+/');
    assert.equal(tokens.length, 6);
    assert.deepEqual(tokens[0], { field: 'file', kind: 'text', value: 'Roadmap', negate: false });
    assert.deepEqual(tokens[1], { field: 'any', kind: 'phrase', value: 'recherche universelle', negate: false });
    assert.deepEqual(tokens[2], { field: 'any', kind: 'text', value: 'brouillon', negate: true });
    assert.deepEqual(tokens[3], { field: 'tag', kind: 'text', value: '#produit', negate: false });
    assert.deepEqual(tokens[4], { or: true });
    assert.deepEqual(tokens[5], { field: 'any', kind: 'regex', value: 'Three\\w+', negate: false });

    const groups = parseQuery('a b OR c');
    assert.equal(groups.length, 2);
    assert.equal(groups[0].length, 2);
    assert.equal(groups[1].length, 1);

    assert.deepEqual(search(vault, '"recherche universelle"').results.map((r) => r.path), ['Projets/Roadmap.md']);
    assert.deepEqual(search(vault, 'Opale -brouillon').results.map((r) => r.path).sort(), ['Accueil.md', 'Imports Google Docs/Cahier Editorial.md']);
    assert.deepEqual(search(vault, 'tag:#produit').results.map((r) => r.path), ['Projets/Roadmap.md']);
    assert.deepEqual(search(vault, 'path:Projets blender').results.map((r) => r.path), ['Projets/Notes.md']);
    assert.deepEqual(search(vault, '/ThreeJS/').results.map((r) => r.path), ['Projets/Notes.md']);
    assert.deepEqual(search(vault, '').results, []);
  } finally {
    vault.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('extractBoardText safely parses all 11 element kinds and ignores invalid JSON', () => {
  assert.deepEqual(extractBoardText(null), []);
  assert.deepEqual(extractBoardText(undefined), []);
  assert.deepEqual(extractBoardText(''), []);
  assert.deepEqual(extractBoardText('{invalid json'), []);
  assert.deepEqual(extractBoardText('[]'), []);
  assert.deepEqual(extractBoardText(12345), []);
  assert.deepEqual(extractBoardText({ nodes: 'not-an-array' }), []);

  const { dir, vault } = createTempVault();
  try {
    const raw = fs.readFileSync(path.join(dir, 'Projets', 'Studio.canvas'), 'utf8');
    const items = extractBoardText(raw);
    const byId = new Map(items.map((item) => [item.elementId, item]));

    assert.equal(byId.get('el-sticky').kind, 'sticky');
    assert.match(byId.get('el-sticky').text, /Post-it brainstorm interface/);

    assert.equal(byId.get('el-text').kind, 'text');
    assert.match(byId.get('el-text').text, /Titre libre architecture/);

    assert.equal(byId.get('el-md').kind, 'mdcard');
    assert.match(byId.get('el-md').text, /Détails techniques/);

    assert.equal(byId.get('el-frame').kind, 'frame');
    assert.match(byId.get('el-frame').text, /Cadre Design System/);

    assert.equal(byId.get('el-link').kind, 'link');
    assert.match(byId.get('el-link').text, /Documentation WebGPU/);
    assert.match(byId.get('el-link').text, /example\.org\/webgpu/);

    assert.equal(byId.get('el-comment').kind, 'comment');
    assert.match(byId.get('el-comment').text, /contraste clair\/sombre/);

    assert.equal(byId.get('el-card').kind, 'card');
    assert.match(byId.get('el-card').text, /Tâche Shader/);
    assert.match(byId.get('el-card').text, /fragment GLSL/);

    assert.equal(byId.get('el-code').kind, 'code');
    assert.match(byId.get('el-code').text, /CommandPalette/);

    assert.equal(byId.get('el-mindmap').kind, 'mindmap');
    assert.match(byId.get('el-mindmap').text, /Cœur Opale/);
    assert.match(byId.get('el-mindmap').text, /Recherche globale/);

    assert.equal(byId.get('el-table').kind, 'table');
    assert.match(byId.get('el-table').text, /Composant/);
    assert.match(byId.get('el-table').text, /Prêt/);

    assert.equal(byId.get('el-kanban').kind, 'kanban');
    assert.match(byId.get('el-kanban').text, /Sprint Q1/);
    assert.match(byId.get('el-kanban').text, /Exporter en PureRef/);
  } finally {
    vault.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('universalSearch searches notes, boards (.canvas/.op), files, shared, local integrations, tools, scope and type:', async () => {
  const { dir, vault } = createTempVault();
  try {
    // Shared project CRDT replica mock
    const replica = new Crdt.Replica('dev-1');
    replica.local(Crdt.createFileOps(replica, { id: 'n-shared', name: 'Spécification Shader', kind: 'note', text: 'Notes partagées sur le Shader PBR.' }));
    const collab = {
      ids: () => ['proj-1'],
      runtime: (pid) => (pid === 'proj-1' ? { local: { projectId: 'proj-1', name: 'Équipe Rendu' }, replica, load() {} } : null),
    };

    const quickAccess = { list: () => [{ id: 'qa-1', label: 'Dossier Textures Shader', kind: 'folder', target: 'C:/Assets/Shader', group: '3D' }] };
    const clipboard = { list: () => [{ id: 'cl-1', kind: 'code', text: 'vec3 shaderColor = vec3(1.0);', pinned: true }] };
    const inbox = { list: () => [{ id: 'in-1', title: 'Référence Shader eau', text: 'À trier dans Projets', path: 'Boîte de réception/eau.md' }] };

    const ctx = { vault, collab, quickAccess, clipboard, inbox };

    // 1. Cross-category search for "Shader"
    const resShader = await universalSearch(ctx, 'Shader');
    assert.equal(resShader.groups.boards.length, 1);
    assert.equal(resShader.groups.boards[0].path, 'Projets/Studio.canvas');
    assert.equal(resShader.groups.boards[0].elementId, 'el-card');
    assert.equal(resShader.groups.shared.length, 1);
    assert.equal(resShader.groups.shared[0].path, '@shared/proj-1/n-shared.md');
    assert.equal(resShader.groups.tools.length, 3);
    assert.ok(resShader.total >= 5);

    // 2. .op board & files (including 3D .blend / .pdf / .png)
    const resOp = await universalSearch(ctx, 'Maquette');
    assert.ok(resOp.groups.boards.some((b) => b.path === 'Projets/Prototype.op' && b.elementId === 'op-1'));
    assert.ok(resOp.groups.files.some((f) => f.path === 'Pièces jointes/maquette.png'));

    const resBlend = await universalSearch(ctx, 'blend');
    assert.equal(resBlend.groups.files.length, 1);
    assert.equal(resBlend.groups.files[0].path, 'Modèles 3D/vaisseau.blend');

    // 3. Scope filtering
    const filesOnly = await universalSearch(ctx, 'Maquette', { scope: 'files' });
    assert.equal(filesOnly.groups.boards.length, 0);
    assert.equal(filesOnly.groups.notes.length, 0);
    assert.equal(filesOnly.groups.files.length, 1);

    // 4. type: operator filtering (including standalone type: without text query)
    const typeBoard = await universalSearch(ctx, 'type:board');
    assert.equal(typeBoard.groups.notes.length, 0);
    assert.equal(typeBoard.groups.files.length, 0);
    assert.ok(typeBoard.groups.boards.length >= 2);

    const typeClip = await universalSearch(ctx, 'type:clip vec3');
    assert.equal(typeClip.groups.tools.length, 1);
    assert.equal(typeClip.groups.tools[0].type, 'clip');

    // ClipboardStore real schema (item.type + item.preview for links/colors/images)
    const realClipCtx = {
      vault,
      clipboard: {
        list: () => [
          { id: 'c-link', type: 'link', text: 'https://zaalis.dev/opale', preview: 'https://zaalis.dev/opale', pinned: false },
          { id: 'c-color', type: 'color', text: '#fbbf24', preview: '#fbbf24', pinned: true },
          { id: 'c-img', type: 'image', text: '', preview: 'maquette-hero.png', pinned: false },
        ],
      },
    };
    const clipLink = await universalSearch(realClipCtx, 'type:clip zaalis');
    assert.equal(clipLink.groups.tools.length, 1);
    assert.equal(clipLink.groups.tools[0].kind, 'link');
    assert.equal(clipLink.groups.tools[0].url, 'https://zaalis.dev/opale');

    const clipColor = await universalSearch(realClipCtx, 'type:clip fbbf24');
    assert.equal(clipColor.groups.tools.length, 1);
    assert.equal(clipColor.groups.tools[0].kind, 'color');

    const clipImg = await universalSearch(realClipCtx, 'type:clip maquette-hero');
    assert.equal(clipImg.groups.tools.length, 1);
    assert.equal(clipImg.groups.tools[0].kind, 'image');

    const typeMiro = await universalSearch(ctx, 'type:miro');
    assert.equal(typeMiro.groups.integrations.length, 1);
    assert.equal(typeMiro.groups.integrations[0].provider, 'miro');

    const typeFigma = await universalSearch(ctx, 'type:figma');
    assert.equal(typeFigma.groups.integrations.length, 1);
    assert.equal(typeFigma.groups.integrations[0].provider, 'figma');

    const typeGdoc = await universalSearch(ctx, 'type:gdoc');
    assert.equal(typeGdoc.groups.integrations.length, 1);
    assert.equal(typeGdoc.groups.integrations[0].provider, 'gdoc');
  } finally {
    vault.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('universalSearch live integrations are error-tolerant and bounded to 1800ms', async () => {
  const { dir, vault } = createTempVault();
  try {
    let miroCalled = false;
    const miroService = {
      account: { connected: true },
      async boards() {
        miroCalled = true;
        return { data: [{ id: 'b-42', name: 'Board Architecture Live', viewLink: 'https://miro.com/app/board/b-42/' }] };
      },
    };
    const google = {
      connected: true,
      async request() {
        throw new Error('Réseau Google indisponible');
      },
    };
    const figma = {
      connected: true,
      async search() {
        await new Promise((resolve) => setTimeout(resolve, 4000));
        return [{ key: 'fig-slow', name: 'Slow Architecture' }];
      },
    };

    // Without live: true, live services must NOT be invoked.
    const offlineRes = await universalSearch({ vault, miroService, google, figma }, 'Architecture', { live: false });
    assert.equal(miroCalled, false);
    assert.ok(offlineRes.groups.boards.length >= 1);

    // With live: true, Miro succeeds, Google error is ignored, and slow Figma times out around <= 1800ms.
    const t0 = Date.now();
    const liveRes = await universalSearch({ vault, miroService, google, figma }, 'Architecture', { live: true });
    const elapsed = Date.now() - t0;

    assert.equal(miroCalled, true);
    assert.ok(elapsed < 2600, `Expected live search timeout around 1800ms, took ${elapsed}ms`);
    assert.ok(liveRes.groups.integrations.some((item) => item.source === 'live' && item.provider === 'miro' && item.id === 'b-42'));
  } finally {
    vault.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('commands.js and universal-search.js export expected APIs and hotkeys', async () => {
  // Minimal browser global shim to import ES modules in Node and test command registry & hotkeys.
  const storage = new Map();
  const noop = () => {};
  const makeEl = (tag = 'div') => ({
    tagName: String(tag).toUpperCase(),
    className: '',
    style: {},
    dataset: {},
    children: [],
    value: '',
    isConnected: true,
    classList: {
      toggle: noop,
      add: noop,
      remove: noop,
      contains: () => false,
    },
    setAttribute: noop,
    addEventListener: noop,
    removeEventListener: noop,
    append(...nodes) { this.children.push(...nodes); },
    prepend(...nodes) { this.children.unshift(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    querySelector: () => null,
    querySelectorAll: () => [],
    focus: noop,
    select: noop,
    setSelectionRange: noop,
    scrollIntoView: noop,
    closest: () => null,
    remove: noop,
  });

  globalThis.window = {
    OpaleMeta: Meta,
    OpaleMarkdown: { plainText: (s) => String(s || '') },
    addEventListener: noop,
    removeEventListener: noop,
    open: noop,
  };
  if (!globalThis.location) globalThis.location = { hostname: '127.0.0.1' };
  globalThis.document = {
    activeElement: null,
    body: makeEl('body'),
    head: makeEl('head'),
    documentElement: makeEl('html'),
    createElement: (tag) => makeEl(tag),
    createTextNode: (t) => ({ nodeType: 3, textContent: t }),
    createDocumentFragment: () => makeEl('fragment'),
    addEventListener: noop,
    removeEventListener: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    contains: () => false,
  };
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  globalThis.Node = function Node() {};
  globalThis.requestAnimationFrame = (fn) => fn();

  const esmDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opale-esm-test-'));
  try {
    fs.writeFileSync(path.join(esmDir, 'package.json'), JSON.stringify({ type: 'module' }));
    for (const file of ['platform.js', 'core.js', 'store.js', 'editing.js', 'remote.js', 'commands.js', 'universal-search.js']) {
      fs.copyFileSync(path.resolve(__dirname, '../interface/js', file), path.join(esmDir, file));
    }

    const commandsUrl = pathToFileURL(path.join(esmDir, 'commands.js')).href;
    const searchUiUrl = pathToFileURL(path.join(esmDir, 'universal-search.js')).href;

    const { commands, openPicker, run } = await import(commandsUrl);
    const { universalSearchUi } = await import(searchUiUrl);

    assert.equal(typeof openPicker, 'function');
    assert.equal(typeof run, 'function');
    for (const key of ['list', 'run', 'register', 'registerProvider', 'openUniversal', 'openPalette', 'init', 'hotkeys']) {
      assert.ok(key in commands, `commands.${key} missing`);
    }

    commands.init();

    const paletteCmd = commands.list.find((c) => c.id === 'palette:open');
    const paletteAlias = commands.list.find((c) => c.id === 'palette:open-p');
    const linkCmd = commands.list.find((c) => c.id === 'format:link');
    assert.equal(paletteCmd.hotkey, 'Ctrl+K');
    assert.equal(paletteAlias.hotkey, 'Ctrl+P');
    assert.equal(paletteAlias.hidden, true);
    assert.equal(linkCmd.hotkey.replace('\u200b', ''), 'Ctrl+Maj+K');

    // register() deduplicates / updates existing command id
    const initialCount = commands.list.length;
    commands.register('custom:ping', 'Ping 1', () => 'pong1');
    assert.equal(commands.list.length, initialCount + 1);
    commands.register('custom:ping', 'Ping 2', () => 'pong2');
    assert.equal(commands.list.length, initialCount + 1);
    assert.equal(run('custom:ping'), 'pong2');

    // registerProvider() registers and unregisters cleanly
    const dispose = commands.registerProvider({
      id: 'test-ai',
      prefix: ':',
      label: 'IA Test',
      icon: 'sparkle',
      priority: 10,
      search: (q) => [{ label: `IA: ${q}`, run: () => {} }],
    });
    assert.equal(typeof dispose, 'function');

    // openUniversal() and openPalette() render without error
    const modal = commands.openUniversal('');
    assert.ok(modal && typeof modal.close === 'function');
    await new Promise((resolve) => setTimeout(resolve, 25));
    modal.close();
    const cmdModal = commands.openPalette();
    assert.ok(cmdModal && typeof cmdModal.close === 'function');
    await new Promise((resolve) => setTimeout(resolve, 25));
    cmdModal.close();

    dispose();

    // universalSearchUi exports & mounts cleanly
    assert.equal(typeof universalSearchUi.init, 'function');
    assert.equal(typeof universalSearchUi.searchFor, 'function');
    const host = makeEl('div');
    universalSearchUi.init(host);
    assert.equal(host.children.length, 1);
  } finally {
    fs.rmSync(esmDir, { recursive: true, force: true });
  }
});
