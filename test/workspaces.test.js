'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Vault, VaultError } = require('../lib/vault.js');
const { WorkspaceStore, registerWorkspaceRoutes, WORKSPACES_FILE, DASHBOARD_FILE } = require('../lib/workspaces.js');

function makeVault() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opale-ws-test-'));
  const vault = new Vault(root);
  return {
    root,
    vault,
    cleanup() {
      vault.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('new vaults open a light blank tab by default and keep the dashboard opt-in', () => {
  const ctx = makeVault();
  try {
    assert.equal(ctx.vault.settings.openDashboardOnNewTab, false);
  } finally {
    ctx.cleanup();
  }
});

test('legacy saved dashboard default migrates to blank while a later opt-in remains saved', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opale-ws-migrate-'));
  const config = path.join(root, '.opale');
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, 'app.json'), JSON.stringify({ theme: 'light', openDashboardOnNewTab: true }));
  let vault = new Vault(root);
  try {
    assert.equal(vault.settings.openDashboardOnNewTab, false);
    assert.equal(vault.settings.theme, 'light');
    vault.saveSettings({ openDashboardOnNewTab: true });
    vault.close();
    vault = new Vault(root);
    assert.equal(vault.settings.openDashboardOnNewTab, true);
  } finally {
    vault.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('WorkspaceStore exposes 4 presets: default, 3d, dev, study', () => {
  const presets = WorkspaceStore.listPresets();
  assert.equal(presets.length, 4);
  assert.deepEqual(presets.map((p) => p.preset), ['default', '3d', 'dev', 'study']);
  assert.deepEqual(presets.map((p) => p.name), ['Défaut', 'Création 3D', 'Développement', 'Études']);
});

test('WorkspaceStore.load initializes .opale/workspaces.json with Défaut', () => {
  const ctx = makeVault();
  try {
    const data = WorkspaceStore.load(ctx.vault);
    assert.equal(data.activeId, 'default');
    assert.equal(data.items.length, 1);
    assert.equal(data.items[0].name, 'Défaut');
    assert.equal(data.items[0].tree.type, 'group');
    assert.ok(fs.existsSync(path.join(ctx.root, '.opale', WORKSPACES_FILE)));
  } finally {
    ctx.cleanup();
  }
});

test('WorkspaceStore supports create from presets, duplicate, update, activate and remove', () => {
  const ctx = makeVault();
  try {
    WorkspaceStore.load(ctx.vault);

    const created3d = WorkspaceStore.create(ctx.vault, { preset: '3d' });
    assert.equal(created3d.created.name, 'Création 3D');
    assert.equal(created3d.created.tree.type, 'split');
    assert.equal(created3d.created.tree.dir, 'row');
    assert.equal(created3d.activeId, created3d.created.id);

    const createdDev = WorkspaceStore.create(ctx.vault, { preset: 'dev', name: 'Mon Dev', activate: false });
    assert.equal(createdDev.created.name, 'Mon Dev');
    assert.equal(createdDev.activeId, created3d.created.id);

    const duplicated = WorkspaceStore.duplicate(ctx.vault, createdDev.created.id);
    assert.equal(duplicated.created.name, 'Mon Dev (copie)');
    assert.equal(duplicated.items.length, 4);

    const updated = WorkspaceStore.update(ctx.vault, duplicated.created.id, {
      name: 'Dev Studio',
      tree: {
        type: 'split',
        id: 's-custom',
        dir: 'col',
        sizes: [40, 60],
        children: [
          { type: 'group', id: 'g1', active: 0, tabs: [{ type: 'dashboard' }] },
          { type: 'group', id: 'g2', active: 0, tabs: [{ type: 'web', url: 'https://github.com', title: 'GitHub' }] },
        ],
      },
    });
    assert.equal(updated.updated.name, 'Dev Studio');
    assert.equal(updated.updated.tree.dir, 'col');

    const activated = WorkspaceStore.activate(ctx.vault, 'default');
    assert.equal(activated.activeId, 'default');
    assert.equal(activated.active.id, 'default');

    const afterDelete = WorkspaceStore.remove(ctx.vault, duplicated.created.id);
    assert.equal(afterDelete.items.length, 3);
    assert.ok(!afterDelete.items.some((w) => w.id === duplicated.created.id));
  } finally {
    ctx.cleanup();
  }
});

test('WorkspaceStore enforces guardrails on invalid presets, missing ids and last workspace deletion', () => {
  const ctx = makeVault();
  try {
    WorkspaceStore.load(ctx.vault);
    assert.throws(() => WorkspaceStore.remove(ctx.vault, 'default'), (err) => err instanceof VaultError);
    assert.throws(() => WorkspaceStore.activate(ctx.vault, 'inexistant'), (err) => err instanceof VaultError && err.status === 404);
    assert.throws(() => WorkspaceStore.create(ctx.vault, { preset: 'unknown-preset' }), (err) => err instanceof VaultError);
    assert.throws(() => WorkspaceStore.create(ctx.vault, { name: '   ' }), (err) => err instanceof VaultError);
  } finally {
    ctx.cleanup();
  }
});

test('WorkspaceStore loads, normalizes, clamps and persists .opale/dashboard.json', () => {
  const ctx = makeVault();
  try {
    const initial = WorkspaceStore.loadDashboard(ctx.vault);
    assert.equal(initial.columns, 12);
    assert.ok(initial.widgets.length >= 4);

    const saved = WorkspaceStore.saveDashboard(ctx.vault, {
      widgets: [
        { id: 'a', type: 'code-pad', title: 'Code', colSpan: 99, rowSpan: 0, order: 2, config: { language: 'glsl', code: 'void main() {}' } },
        { id: 'b', type: 'calendar', title: 'Agenda', colSpan: 1, rowSpan: 20, order: 0, config: {} },
      ],
    });
    assert.equal(saved.widgets.length, 2);
    assert.equal(saved.widgets[0].id, 'b');
    assert.equal(saved.widgets[0].colSpan, 2); // clamped min 2
    assert.equal(saved.widgets[0].rowSpan, 6); // clamped max 6
    assert.equal(saved.widgets[1].id, 'a');
    assert.equal(saved.widgets[1].colSpan, 12); // clamped max 12
    assert.equal(saved.widgets[1].rowSpan, 1); // clamped min 1

    const diskPath = path.join(ctx.root, '.opale', DASHBOARD_FILE);
    assert.ok(fs.existsSync(diskPath));
    const reloaded = WorkspaceStore.loadDashboard(ctx.vault);
    assert.deepEqual(reloaded, saved);
  } finally {
    ctx.cleanup();
  }
});

test('registerWorkspaceRoutes handles all workspace and dashboard endpoints and broadcasts updates', async () => {
  const ctx = makeVault();
  const events = [];
  const routes = {};
  registerWorkspaceRoutes(routes, {
    needVault: () => ctx.vault,
    broadcast: (type, payload) => events.push({ type, payload }),
  });

  try {
    const initial = await routes['GET /api/workspaces']();
    assert.equal(initial.activeId, 'default');

    const created = await routes['POST /api/workspaces']({
      json: async () => ({ action: 'create', preset: 'study', name: 'Licence Info' }),
    });
    assert.equal(created.created.name, 'Licence Info');
    assert.equal(events.at(-1).type, 'workspaces');

    const updated = await routes['PUT /api/workspaces']({
      json: async () => ({ id: created.created.id, patch: { name: 'Master Info' } }),
    });
    assert.equal(updated.updated.name, 'Master Info');

    const activated = await routes['POST /api/workspaces']({
      json: async () => ({ action: 'activate', id: 'default' }),
    });
    assert.equal(activated.activeId, 'default');

    const deleted = await routes['DELETE /api/workspaces']({
      query: new URLSearchParams(`id=${created.created.id}`),
      json: async () => ({}),
    });
    assert.equal(deleted.items.length, 1);

    const dash0 = await routes['GET /api/dashboard']();
    assert.equal(dash0.columns, 12);

    const dash1 = await routes['PUT /api/dashboard']({
      json: async () => ({ widgets: [{ id: 'w1', type: 'tasks', colSpan: 6, rowSpan: 2, order: 0, config: { filter: 'open' } }] }),
    });
    assert.equal(dash1.widgets.length, 1);
    assert.equal(dash1.widgets[0].type, 'tasks');
    assert.equal(events.at(-1).type, 'dashboard');
  } finally {
    ctx.cleanup();
  }
});

test('WorkspaceStore bounds tree/tabs/widgets and rejects non-http(s) URLs on write', () => {
  const ctx = makeVault();
  try {
    WorkspaceStore.load(ctx.vault);

    assert.throws(
      () => WorkspaceStore.create(ctx.vault, {
        name: 'Bad URL Tab',
        tree: { type: 'group', id: 'g1', active: 0, tabs: [{ type: 'web', url: 'javascript:alert(1)' }] },
      }),
      VaultError,
    );

    assert.throws(
      () => WorkspaceStore.saveDashboard(ctx.vault, {
        widgets: [{ id: 'w1', type: 'web-embed', config: { url: 'file:///C:/Windows/win.ini' } }],
      }),
      VaultError,
    );

    const manyTabs = Array.from({ length: 80 }, (_, i) => ({ type: 'note', path: `Note-${i}.md` }));
    const boundedWs = WorkspaceStore.create(ctx.vault, {
      name: 'Bounded',
      tree: { type: 'group', id: 'g1', active: 99, tabs: manyTabs },
    });
    assert.equal(boundedWs.created.tree.tabs.length, 50);
    assert.equal(boundedWs.created.tree.active, 49);

    const manyWidgets = Array.from({ length: 80 }, (_, i) => ({ id: `w-${i}`, type: 'tasks', order: i }));
    const boundedDash = WorkspaceStore.saveDashboard(ctx.vault, { widgets: manyWidgets });
    assert.equal(boundedDash.widgets.length, 60);
  } finally {
    ctx.cleanup();
  }
});
