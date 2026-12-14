'use strict';
// End-to-end browser verification for Opale v0.5 Creative Workspace.
// Run with NODE_PATH pointing to a Playwright installation (or local node_modules).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const SCREENSHOT_DIR = process.env.OPALE_SCREENSHOT_DIR || '';
const ARTIFACT_DIR = SCREENSHOT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'opale-v05-shots-'));

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'opale-v05-e2e-'));
process.env.OPALE_HOME = path.join(temp, 'home');
const vault = path.join(temp, 'Coffre v0.5');
fs.mkdirSync(vault, { recursive: true });
fs.mkdirSync(path.join(vault, 'Notes'), { recursive: true });
if (SCREENSHOT_DIR) fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

// 1x1 valid PNG
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=',
  'base64',
);
fs.writeFileSync(path.join(vault, 'pixel.png'), PNG_BYTES);

// Notes & moodboard (the default new tab is intentionally light and empty).
fs.writeFileSync(
  path.join(vault, 'Projet 3D.md'),
  [
    '# Projet 3D',
    '',
    '#Projet3D #ConceptArt',
    '',
    'Mot-clé de recherche unique : ALPHA_NOTE_KEYWORD',
    '',
    'Première occurrence CIBLE. Deuxième occurrence CIBLE.',
    '',
    '- [ ] Modéliser personnage v0.5',
    '- [ ] Préparer les textures PBR',
    '',
  ].join('\n'),
);

fs.writeFileSync(
  path.join(vault, 'Notes', 'Architecture.md'),
  '# Architecture\n\nRéférence technique du pipeline créatif.\n',
);

const { createOpale } = require('../server.js');
const Board = require('../shared/board.js');
const { HistoryStore } = require('../lib/history.js');

const initialBoard = {
  kind: 'board',
  version: 1,
  settings: {},
  layers: [{ id: 'base', name: 'Calque 1', visible: true, locked: false }],
  elements: [
    {
      id: 'el-sticky-1',
      kind: 'sticky',
      layer: 'base',
      x: 80,
      y: 80,
      w: 240,
      h: 160,
      style: { fill: '#fef08a', color: '#1f2937' },
      data: { text: 'Référence lumière BETA_BOARD_KEYWORD' },
    },
    {
      id: 'el-img-1',
      kind: 'image',
      layer: 'base',
      x: 380,
      y: 80,
      w: 220,
      h: 180,
      style: { radius: 8 },
      data: { file: 'pixel.png', alt: 'Pixel ref' },
    },
  ],
};
fs.writeFileSync(path.join(vault, 'Inspiration.canvas'), Board.serialize(initialBoard));

const VIEWPORT = { width: 1440, height: 900 };

function attachErrorCollectors(page, label, { consoleErrors, pageErrors, requestFailures, httpErrors }) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(`[${label}] console.error: ${msg.text()}`);
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(`[${label}] pageerror: ${err.message}`);
  });
  page.on('requestfailed', (req) => {
    const errText = req.failure()?.errorText || '';
    if (errText === 'net::ERR_ABORTED') return;
    requestFailures.push(`[${label}] requestfailed: ${req.method()} ${req.url()} (${errText})`);
  });
  page.on('response', (res) => {
    if (res.url().startsWith('http://127.0.0.1') && res.status() >= 400) {
      httpErrors.push(`[${label}] HTTP ${res.status()}: ${res.request().method()} ${res.url()}`);
    }
  });
}

(async () => {
  const server = createOpale({ port: 0, vaultPath: vault });
  let browser;
  const consoleErrors = [];
  const pageErrors = [];
  const requestFailures = [];
  const httpErrors = [];
  const collectors = { consoleErrors, pageErrors, requestFailures, httpErrors };
  const screenshots = [];

  try {
    const port = await server.listen();
    const baseUrl = `http://127.0.0.1:${port}`;
    browser = await chromium.launch({
      headless: true,
      channel: process.env.OPALE_TEST_BROWSER || 'chrome',
    });

    const context = await browser.newContext({ viewport: VIEWPORT, acceptDownloads: true });
    const page = await context.newPage();
    attachErrorCollectors(page, 'main', collectors);

    // Intercept external HTTPS URLs used by WebPaneView / QuickAccess so offline runs produce 0 console errors.
    await context.route('https://**/*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html><body style="font-family:sans-serif;padding:24px;background:#18181b;color:#f4f4f5"><h2>Mock Web Pane</h2><p>Figma / Web preview loaded cleanly.</p></body></html>',
      });
    });

    // ------------------------------------------------------------------ 1. Light blank start, Dashboard (Dark + Light), Tips, Customize, Quick Guide
    await page.goto(baseUrl);
    await page.waitForSelector('.view.empty-view');
    assert.equal(await page.locator('.view.dashboard-view').count(), 0, 'New workspace should start on the light blank tab');
    await page.locator('.empty-actions').getByRole('button', { name: 'Tableau de bord', exact: true }).click();
    await page.waitForSelector('.view.dashboard-view');
    await page.waitForSelector('.dashboard-tips');
    await page.waitForSelector('.widget-card');

    const themeInitial = await page.evaluate(() => document.documentElement.dataset.theme || 'dark');
    assert.notEqual(themeInitial, 'light', 'Expected dark theme initially');
    assert.ok(await page.locator('.dashboard-tips-badge').isVisible(), 'Tips banner should be visible');

    // Collapse and expand « Bien démarrer » banner
    await page.getByRole('button', { name: 'Replier', exact: true }).click();
    assert.equal(await page.locator('.dashboard-tips-body').count(), 0);
    await page.getByRole('button', { name: 'Déplier', exact: true }).click();
    assert.equal(await page.locator('.dashboard-tips-body').count(), 1);

    const shotDashDark = path.join(ARTIFACT_DIR, 'v05-dashboard-dark.png');
    await page.screenshot({ path: shotDashDark, fullPage: false });
    screenshots.push({ file: shotDashDark, desc: 'Tableau de bord Opale v0.5 thème sombre' });

    // Customize dashboard + resize widget + add widget from catalog
    const initialCardCount = await page.locator('.widget-card').count();
    await page.locator('.dashboard-actions').getByRole('button', { name: 'Personnaliser' }).click();
    await page.waitForSelector('.dashboard-customize-bar:not([hidden])');
    await page.locator('.widget-card.is-customizing .widget-size-btn', { hasText: 'L' }).first().click();
    await page.locator('.dashboard-customize-bar').getByRole('button', { name: 'Terminer' }).click();

    await page.locator('.dashboard-actions').getByRole('button', { name: 'Widget' }).click();
    await page.waitForSelector('.modal-catalog');
    await page.locator('.catalog-card').filter({ hasText: 'Bloc de code' }).getByRole('button', { name: 'Ajouter' }).click();
    await page.waitForFunction((expected) => document.querySelectorAll('.widget-card').length === expected, initialCardCount + 1);
    await page.waitForFunction(async (expected) => {
      const res = await fetch('/api/dashboard');
      if (!res.ok) return false;
      const data = await res.json();
      return Array.isArray(data.widgets) && data.widgets.length === expected;
    }, initialCardCount + 1);

    // Switch to light theme via command palette / settings API
    await page.evaluate(async () => {
      const { app } = await import('/js/core.js');
      await app.settings_ui.change({ theme: 'light' });
    });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');

    const shotDashLight = path.join(ARTIFACT_DIR, 'v05-dashboard-light.png');
    await page.screenshot({ path: shotDashLight, fullPage: false });
    screenshots.push({ file: shotDashLight, desc: 'Tableau de bord Opale v0.5 thème clair' });

    // Switch back to dark theme
    await page.evaluate(async () => {
      const { app } = await import('/js/core.js');
      await app.settings_ui.change({ theme: 'dark' });
    });
    await page.waitForFunction(() => document.documentElement.dataset.theme !== 'light');

    // Open Quick Guide via `?` key
    await page.locator('.dashboard-title').click();
    await page.keyboard.press('Shift+?');
    await page.waitForSelector('.guide-card');
    assert.ok((await page.locator('.guide-card').count()) >= 8, 'Quick guide should list all feature cards');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.guide-card'));
    console.log('PASS 1: Nouvel onglet léger, Dashboard accessible (sombre/clair), bandeau Bien démarrer, widgets, Guide ?');

    // ------------------------------------------------------------------ 2. Command Palette Ctrl+K + Universal Search
    await page.keyboard.press('Control+k');
    await page.waitForSelector('.modal-universal-palette');
    const paletteInput = page.locator('.modal-universal-palette input');

    // Test pills `>`, `/`, `:`
    await page.locator('.palette-pill', { hasText: '> Commandes' }).click();
    assert.equal(await paletteInput.inputValue(), '>');
    await page.waitForFunction(() => document.querySelectorAll('.palette-item').length > 5);

    await page.locator('.palette-pill', { hasText: '/ Workspaces' }).click();
    assert.equal(await paletteInput.inputValue(), '/');
    await page.waitForFunction(() => [...document.querySelectorAll('.palette-item')].some((el) => el.textContent.includes('Défaut')));

    await page.locator('.palette-pill', { hasText: ': IA' }).click();
    assert.equal(await paletteInput.inputValue(), ':');
    await page.waitForFunction(() => [...document.querySelectorAll('.palette-item')].some((el) => el.textContent.includes('Résumer')));

    // Unified search & launch action (`Tout` mode -> open `Projet 3D`)
    await page.locator('.palette-pill', { hasText: 'Tout' }).click();
    await paletteInput.fill('Projet 3D');
    await page.waitForFunction(() => document.querySelector('.palette-item.active')?.textContent?.includes('Projet 3D'));
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !!document.querySelector('.view.note-view'));

    // Universal search in left sidebar: note keyword + board (.canvas) keyword
    await page.locator('.sidebar.left .sidebar-tab[aria-label*="Rechercher"]').click();
    await page.waitForSelector('.universal-search .us-input');
    const usInput = page.locator('.universal-search .us-input');

    await usInput.fill('ALPHA_NOTE_KEYWORD');
    await usInput.press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('.us-group')].some((g) => g.textContent.includes('Notes') && g.textContent.includes('Projet 3D')));

    await usInput.fill('BETA_BOARD_KEYWORD');
    await usInput.press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('.us-group')].some((g) => g.textContent.includes('Moodboards') && g.textContent.includes('Inspiration')));
    console.log('PASS 2: Palette Ctrl+K (>, /, :, action) + Recherche universelle (note .md + moodboard .canvas)');

    // ------------------------------------------------------------------ 3. Multi-view Split Panes (3 panes: Note + Board + Web) + Resize + Workspaces
    await page.evaluate(async () => {
      const { app } = await import('/js/core.js');
      app.workspace.openPath('Projet 3D.md');
    });
    await page.waitForFunction(() => !!document.querySelector('.note-view .note-body'));

    // Verify Ctrl+K opens Universal Palette even when a note is focused
    await page.locator('.note-view .inline-title').click();
    await page.keyboard.press('Control+k');
    await page.waitForSelector('.modal-universal-palette');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.modal-universal-palette'));

    // Split right -> open Moodboard
    await page.locator('.pane-group').first().locator('button[title="Scinder à droite"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.pane-group').length === 2);
    await page.evaluate(async () => {
      const { app } = await import('/js/core.js');
      app.workspace.openPath('Inspiration.canvas');
    });
    await page.waitForSelector('.board-stage');

    // Split 3rd pane -> Web Pane
    await page.evaluate(async () => {
      const { app } = await import('/js/core.js');
      app.workspace.openWeb('https://example.com/figma-demo', 'Figma', { split: 'col' });
    });
    await page.waitForFunction(() => document.querySelectorAll('.pane-group').length === 3);
    await page.waitForSelector('.web-pane-view .web-pane-frame');

    // Resize via .pane-resizer drag
    const resizer = page.locator('.pane-resizer.is-row').first();
    const rBox = await resizer.boundingBox();
    const beforeWidth = await page.locator('.pane-group').first().evaluate((el) => el.getBoundingClientRect().width);
    await page.mouse.move(rBox.x + rBox.width / 2, rBox.y + rBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rBox.x + rBox.width / 2 + 80, rBox.y + rBox.height / 2, { steps: 6 });
    await page.mouse.up();
    const afterWidth = await page.locator('.pane-group').first().evaluate((el) => el.getBoundingClientRect().width);
    assert.ok(afterWidth > beforeWidth + 20, `Expected pane width to increase (${beforeWidth} -> ${afterWidth})`);

    const shotSplit = path.join(ARTIFACT_DIR, 'v05-split-panes.png');
    await page.screenshot({ path: shotSplit, fullPage: false });
    screenshots.push({ file: shotSplit, desc: 'Multi-vues 3 volets Note Moodboard Web' });

    // Save current workspace, create/switch to Création 3D, then switch back to Défaut
    await page.evaluate(async () => {
      const { app } = await import('/js/core.js');
      await app.workspaces.saveCurrent();
    });
    await page.locator('.workspace-pill').click();
    await page.getByRole('menuitem', { name: 'Nouveau : Création 3D' }).click();
    await page.waitForFunction(() => document.querySelector('.workspace-pill-label')?.textContent?.includes('Création 3D'));
    await page.locator('.workspace-pill').click();
    await page.getByRole('menuitem', { name: 'Défaut' }).click();
    await page.waitForFunction(() => document.querySelector('.workspace-pill-label')?.textContent === 'Défaut');
    await page.waitForFunction(() => document.querySelectorAll('.pane-group').length === 3);
    console.log('PASS 3: Multi-vues 3 volets (Note + Moodboard + Web), redimensionnement, bascule Workspaces');

    // ------------------------------------------------------------------ 4. Floating Windows Direct URL Modes
    // 4a. PureRef floating window
    const purerefPage = await context.newPage();
    attachErrorCollectors(purerefPage, 'pureref', collectors);
    await purerefPage.goto(`${baseUrl}/?window=pureref&path=${encodeURIComponent('Inspiration.canvas')}`);
    await purerefPage.waitForSelector('.pureref-shell .board-stage');
    await purerefPage.waitForSelector('.pureref-shell .b-el');
    await purerefPage.waitForSelector('.pureref-topbar');

    // Test opacity, transparent bg, grayscale, mirror H, topmost, click-through badge + Ctrl+Alt+T unlock
    const opacitySlider = purerefPage.locator('input[aria-label="Opacité de la fenêtre"]');
    await opacitySlider.fill('75');
    await opacitySlider.dispatchEvent('input');
    assert.equal(await purerefPage.locator('.pureref-opacity span').textContent(), '75 %');
    assert.equal(await purerefPage.locator('.pureref-shell').evaluate((el) => el.style.opacity), '0.75');

    await purerefPage.locator('button[title="Fond transparent"]').click();
    assert.ok(await purerefPage.locator('.pureref-shell.is-transparent-bg').count() === 1);

    await purerefPage.locator('button[title*="Niveaux de gris"]').click();
    assert.ok(await purerefPage.locator('.pureref-stage-host.is-grayscale').count() === 1);

    await purerefPage.locator('button[title="Miroir horizontal"]').click();
    assert.ok(await purerefPage.locator('.pureref-stage-host.is-flip-h').count() === 1);

    const btnTopmost = purerefPage.locator('button[title*="Toujours au premier plan"]');
    const wasTopmost = await btnTopmost.getAttribute('aria-pressed');
    await btnTopmost.click();
    assert.notEqual(await btnTopmost.getAttribute('aria-pressed'), wasTopmost);

    await purerefPage.locator('button[title*="Laisser passer les clics"]').click();
    await purerefPage.waitForSelector('.pureref-clickthrough-badge:not([hidden])');
    await purerefPage.locator('.pureref-clickthrough-badge').click();
    await purerefPage.waitForFunction(() => document.querySelector('.pureref-clickthrough-badge')?.hidden === true);

    await purerefPage.locator('button[title*="Laisser passer les clics"]').click();
    await purerefPage.waitForSelector('.pureref-clickthrough-badge:not([hidden])');
    await purerefPage.keyboard.press('Control+Alt+t');
    await purerefPage.waitForFunction(() => document.querySelector('.pureref-clickthrough-badge')?.hidden === true);

    // Reset visual transforms for clean screenshot with topbar hovered
    await opacitySlider.fill('100');
    await opacitySlider.dispatchEvent('input');
    await purerefPage.locator('button[title*="Niveaux de gris"]').click();
    await purerefPage.locator('button[title="Miroir horizontal"]').click();
    await purerefPage.locator('button[title="Fond transparent"]').click();
    await purerefPage.locator('.pureref-hover-zone').hover();
    await purerefPage.waitForFunction(() => getComputedStyle(document.querySelector('.pureref-topbar')).opacity !== '0' || document.querySelector('.pureref-topbar').getBoundingClientRect().height > 0);

    const shotPureref = path.join(ARTIFACT_DIR, 'v05-pureref-floating.png');
    await purerefPage.screenshot({ path: shotPureref, fullPage: false });
    screenshots.push({ file: shotPureref, desc: 'Mode PureRef flottant sans bordure' });
    await purerefPage.close();

    // 4b. Sticky floating note (`/?window=sticky&path=...`)
    const createdSticky = await page.evaluate(async () => {
      const { api } = await import('/js/core.js');
      return api('/api/floating-notes', {
        method: 'POST',
        body: { title: 'Post-it QA', color: 'yellow', content: '- [ ] Vérifier rendu\nNote initiale' },
      });
    });
    const stickyPage = await context.newPage();
    attachErrorCollectors(stickyPage, 'sticky', collectors);
    await stickyPage.goto(`${baseUrl}/?window=sticky&path=${encodeURIComponent(createdSticky.path)}`);
    await stickyPage.waitForSelector('.fn-window');
    await stickyPage.locator('.fn-swatch[data-color="mint"]').click();
    await stickyPage.locator('.fn-editor').fill('- [x] Vérifier rendu\nContenu mis à jour automatiquement');
    await stickyPage.waitForFunction(() => document.querySelector('.fn-footer span')?.textContent === 'Enregistré');
    const savedStickyDisk = fs.readFileSync(path.join(vault, createdSticky.path), 'utf8');
    assert.ok(savedStickyDisk.includes('color: mint') && savedStickyDisk.includes('Contenu mis à jour automatiquement'));
    await stickyPage.close();

    // 4c. Drop Zone (`/?window=dropzone`)
    const dropzonePage = await context.newPage();
    attachErrorCollectors(dropzonePage, 'dropzone', collectors);
    await dropzonePage.goto(`${baseUrl}/?window=dropzone`);
    await dropzonePage.waitForSelector('.ct-floating-dropzone');
    const dzInput = dropzonePage.locator('input[aria-label="Capture rapide"]');
    await dzInput.fill('Idée capturée via DropZone');
    await dzInput.press('Enter');
    await dropzonePage.waitForSelector('.ct-inbox-row');
    await dropzonePage.locator('.ct-inbox-row button[title="Archiver"]').first().click();
    await dropzonePage.waitForFunction(() => !document.querySelector('.ct-inbox-row'));
    await dropzonePage.close();

    // 4d. Floating Widget (`/?window=widget&type=tasks`)
    const widgetPage = await context.newPage();
    attachErrorCollectors(widgetPage, 'widget-tasks', collectors);
    await widgetPage.goto(`${baseUrl}/?window=widget&type=tasks`);
    await widgetPage.waitForSelector('.widget-window');
    await widgetPage.waitForFunction(() => document.body.innerText.includes('Modéliser personnage v0.5'));
    await widgetPage.close();
    console.log('PASS 4: Fenêtres flottantes URL directe (pureref, sticky, dropzone, widget=tasks)');

    // ------------------------------------------------------------------ 5. History & Diff + Restore, Quick Access, Clipboard, Color Picker, AI Assistant
    // 5a. History & Diff + Restore
    await page.evaluate(async () => {
      const { api } = await import('/js/core.js');
      await api('/api/note', { method: 'PUT', body: { path: 'Projet 3D.md', content: '# Projet 3D\n\nVersion 1 archivée\n' } });
    });
    new HistoryStore().capture(server.vault, 'Projet 3D.md', '# Projet 3D\n\nVersion 1 archivée\n', { reason: 'manual', force: true });
    await page.evaluate(async () => {
      const { api } = await import('/js/core.js');
      await api('/api/note', { method: 'PUT', body: { path: 'Projet 3D.md', content: '# Projet 3D\n\nVersion 2 courante modifiée\n' } });
    });
    assert.ok(fs.readFileSync(path.join(vault, 'Projet 3D.md'), 'utf8').includes('Version 2 courante modifiée'));
    await page.evaluate(async () => {
      const { app } = await import('/js/core.js');
      app.history.openModal('Projet 3D.md');
    });
    await page.waitForSelector('.ct-history .ct-timeline-item');
    await page.waitForFunction(() => document.querySelectorAll('.ct-timeline-item').length >= 2);
    await page.waitForSelector('.ct-diff-line');
    await page.locator('.ct-timeline-item').first().getByRole('button', { name: 'Restaurer' }).click();
    await page.getByRole('dialog', { name: 'Restaurer cette version' }).getByRole('button', { name: 'Restaurer', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.ct-timeline-item').length >= 3);
    await page.locator('.modal[aria-label^="Historique"] .modal-header button[aria-label="Fermer"]').click();
    await page.waitForFunction(() => !document.querySelector('.modal[aria-label^="Historique"]'));

    const restoredDisk = fs.readFileSync(path.join(vault, 'Projet 3D.md'), 'utf8');
    assert.ok(restoredDisk.includes('Version 1 archivée'), `Expected Version 1 archivée on disk, got: ${restoredDisk}`);
    assert.ok(!restoredDisk.includes('Version 2 courante modifiée'), 'Expected Version 2 to be replaced on disk');
    await page.waitForFunction(() => {
      const el = document.querySelector('.note-view .note-body');
      return !!el && el.textContent.includes('Version 1 archivée') && !el.textContent.includes('Version 2 courante modifiée');
    });

    // 5b. Quick Access (add + display)
    await page.locator('.sidebar.left .sidebar-tab[aria-label="Accès rapide"]').click();
    await page.waitForSelector('.ct-quick-access');
    await page.locator('.ct-quick-access button[title="Ajouter un raccourci"]').click();
    await page.locator('input[aria-label="Nom du raccourci"]').fill('Documentation Blender');
    await page.locator('select[aria-label="Type de cible"]').selectOption('url');
    await page.locator('input[aria-label="Cible"]').fill('https://docs.blender.org');
    await page.getByRole('dialog').getByRole('button', { name: 'Ajouter', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.ct-qa-list')?.innerText.includes('Documentation Blender'));

    // 5c. Clipboard (add + pin)
    await page.evaluate(async () => {
      const { app } = await import('/js/core.js');
      await app.clipboard.captureText('#FF5500', 'Test QA');
      app.clipboard.openModal();
    });
    await page.waitForSelector('.ct-clipboard .ct-clip-card');
    await page.locator('.ct-clip-card button[title="Épingler"]').first().click();
    await page.waitForSelector('.ct-clip-card.pinned');
    await page.locator('.ct-chip-btn', { hasText: 'Épinglés' }).click();
    assert.ok((await page.locator('.ct-clip-card.pinned').count()) >= 1);
    await page.keyboard.press('Escape');

    // 5d. Color Picker & Palettes (conversion + save + export)
    await page.evaluate(async () => {
      const { app } = await import('/js/core.js');
      app.colorPicker.open();
    });
    await page.waitForSelector('.ct-color-picker');
    const hexInput = page.locator('input[aria-label="Code couleur"]');
    await hexInput.fill('#3B82F6');
    await hexInput.dispatchEvent('change');
    await page.waitForFunction(() => document.querySelector('.ct-cp-formats')?.innerText.includes('rgb(59, 130, 246)'));
    assert.ok(await page.locator('.ct-cp-formats').innerText().then((t) => t.includes('oklch(') && t.includes('hsl(')));

    await page.locator('.ct-color-picker').getByRole('button', { name: '+ Palette' }).click();
    await page.locator('.ct-color-picker').getByRole('button', { name: 'Enregistrer la palette' }).click();
    await page.locator('.modal').last().locator('input').fill('Palette Bleu QA');
    await page.locator('.modal').last().getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.ct-cp-palettes')?.innerText.includes('Palette Bleu QA'));

    const [gplDownload] = await Promise.all([
      page.waitForEvent('download'),
      (async () => {
        await page.locator('.ct-palette-card').first().getByRole('button', { name: 'Exporter ▾' }).click();
        await page.getByRole('menuitem', { name: /Télécharger \.gpl/ }).click();
      })(),
    ]);
    assert.ok(gplDownload.suggestedFilename().endsWith('.gpl'));
    await page.keyboard.press('Escape');

    // 5e. AI Assistant panel (context badge + empty state + mock provider)
    await page.route('**/api/ai/providers', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ configured: [], allProvidersCount: 0 }),
      });
    });
    await page.evaluate(async () => {
      const { app } = await import('/js/core.js');
      app.workspace.openPath('Projet 3D.md');
    });
    await page.locator('.sidebar.right .sidebar-tab[aria-label="Assistant IA"]').click();
    await page.waitForSelector('.assistant-panel');
    await page.locator('.assistant-panel button[title="Actualiser les modèles IA"]').click();
    await page.waitForFunction(() => document.querySelector('.assistant-context-badge')?.textContent?.includes('Projet 3D'));
    await page.waitForSelector('.assistant-empty:not([hidden])');

    // Mock configured provider & verify selector + quick action readiness
    await page.unroute('**/api/ai/providers');
    await page.route('**/api/ai/providers', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          configured: [{ id: 'mock', label: 'Mock AI', models: [{ id: 'mock-1', label: 'Mock 1' }] }],
          allProvidersCount: 1,
        }),
      });
    });
    await page.locator('.assistant-panel button[title="Actualiser les modèles IA"]').click();
    await page.waitForSelector('.assistant-model-bar:not([hidden])');
    assert.ok((await page.locator('.assistant-chip').count()) >= 6);

    let aiRequest = null;
    await page.route('**/api/ai/run', async (route) => {
      aiRequest = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ text: 'XYZ', provider: 'mock', model: 'mock-1', action: 'custom', runId: aiRequest.runId }),
      });
    });

    // Select a substring inside the second duplicate occurrence. Replacing it
    // must keep the first occurrence and the unselected letters of the second.
    await page.evaluate(() => {
      const root = document.querySelector('.note-view .rich-note');
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const hits = [];
      let node;
      while ((node = walker.nextNode())) {
        let at = node.nodeValue.indexOf('CIBLE');
        while (at >= 0) { hits.push({ node, at }); at = node.nodeValue.indexOf('CIBLE', at + 1); }
      }
      if (hits.length !== 2) throw new Error(`Expected two CIBLE occurrences, got ${hits.length}`);
      const target = hits[1];
      const range = document.createRange();
      range.setStart(target.node, target.at + 1);
      range.setEnd(target.node, target.at + 4);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await page.waitForFunction(() => document.querySelector('.assistant-context-badge')?.textContent?.includes('Sélection'));
    await page.locator('.assistant-prompt').fill('Remplace cette sélection précisément.');
    await page.locator('.assistant-prompt').press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('.assistant-message.is-assistant')].some((el) => el.textContent.includes('XYZ')));
    assert.ok(aiRequest?.context?.text.includes('IBL'), 'Assistant should receive the selected substring, not the whole word');
    await page.getByRole('button', { name: 'Remplacer la sélection', exact: true }).click();
    await page.getByRole('button', { name: 'Remplacer', exact: true }).last().click();
    await page.waitForFunction(async () => {
      const response = await fetch('/api/note?path=Projet%203D.md');
      const data = await response.json();
      return data.content.includes('Première occurrence CIBLE. Deuxième occurrence CXYZE.');
    });

    // Changing the active note updates the context badge but leaves the chat.
    const savedChatId = await page.locator('.assistant-session-select').inputValue();
    await page.evaluate(async () => {
      const { app } = await import('/js/core.js');
      app.workspace.openPath('Notes/Architecture.md', { newTab: true });
    });
    await page.waitForFunction(() => document.querySelector('.assistant-context-badge')?.textContent?.includes('Architecture'));
    assert.ok(await page.locator('.assistant-message.is-assistant').innerText().then((text) => text.includes('XYZ')));
    await page.locator('.assistant-session-row button[title="Nouvelle conversation"]').click();
    assert.equal(await page.locator('.assistant-message.is-assistant').count(), 0, 'New chat should start empty');
    await page.locator('.assistant-session-select').selectOption(savedChatId);
    assert.ok(await page.locator('.assistant-message.is-assistant').innerText().then((text) => text.includes('XYZ')));

    console.log('PASS 5: Historique & Diff, Accès rapide, Presse-papiers, Pipette, IA conversationnelle et sélection exacte');

    assert.deepEqual(consoleErrors, [], `Console errors found: ${consoleErrors.join(' | ')}`);
    assert.deepEqual(pageErrors, [], `Page errors found: ${pageErrors.join(' | ')}`);
    assert.deepEqual(requestFailures, [], `Request failures found: ${requestFailures.join(' | ')}`);
    assert.deepEqual(httpErrors, [], `HTTP >=400 errors found: ${httpErrors.join(' | ')}`);
    console.log('PASS ALL: 0 console.error, 0 pageerror, 0 requestfailed, 0 HTTP >=400');
    for (const s of screenshots) {
      console.log(`Screenshot: ${s.file} | ${s.desc}`);
    }
  } finally {
    if (browser) await browser.close();
    await server.close();
    fs.rmSync(temp, { recursive: true, force: true });
    if (!SCREENSHOT_DIR) fs.rmSync(ARTIFACT_DIR, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
