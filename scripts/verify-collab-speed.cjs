'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'opale-live-check-'));
const children = [];
async function start(name, email) {
  const vault = path.join(temp, name, 'vault'); fs.mkdirSync(vault, { recursive: true });
  const executable = process.env.OPALE_TEST_SERVER || process.execPath;
  const args = process.env.OPALE_TEST_SERVER ? [] : [path.resolve('server.js')];
  const child = spawn(executable, [...args, '--port', '0', '--vault', vault], { windowsHide: true, env: { ...process.env, OPALE_HOME: path.join(temp, name, 'home'), OPALE_FAKE_DRIVE: path.join(temp, 'drive'), OPALE_FAKE_EMAIL: email, OPALE_KEY_PROTECTION: 'none', OPALE_COLLAB_POLL_MS: '200' } });
  children.push(child);
  return new Promise((resolve, reject) => {
    let output = ''; const timer = setTimeout(() => reject(new Error('Server startup timeout')), 15000);
    child.on('error', reject); child.stderr.on('data', chunk => process.stderr.write(chunk));
    child.stdout.on('data', chunk => { output += chunk; const hit = /http:\/\/127\.0\.0\.1:(\d+)/.exec(output); if (hit) { clearTimeout(timer); resolve(`http://127.0.0.1:${hit[1]}`); } });
  });
}
(async () => {
  let browser;
  try {
    const [aUrl, bUrl] = await Promise.all([start('alice', 'alice@example.test'), start('bob', 'bob@example.test')]);
    browser = await chromium.launch({ headless: true, channel: 'chrome' });
    const ca = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read','clipboard-write'] }), cb = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read','clipboard-write'] });
    const a = await ca.newPage(), b = await cb.newPage();
    const errors = []; for (const page of [a, b]) { page.setDefaultTimeout(12000); page.on('pageerror', e => errors.push(e.message)); }
    await Promise.all([a.goto(aUrl), b.goto(bUrl)]);
    for (const page of [a, b]) await page.waitForSelector('.tabs');
    const invitation = await a.evaluate(async () => {
      const { app, api } = await import('/js/core.js'); window.app = app; window.api = api;
      const created = await api('/api/collab/create', { method: 'POST', body: { name: 'Temps réel' } });
      await app.collab.load(); window.project = await app.collab.open(created.projectId);
      return api('/api/collab/invite', { method: 'POST', body: { project: project.id, email: 'bob@example.test', role: 'editor' } });
    });
    await b.evaluate(async code => {
      const { app, api } = await import('/js/core.js'); window.app = app; window.api = api;
      const joined = await api('/api/collab/join', { method: 'POST', body: { code } });
      await app.collab.load(); window.project = await app.collab.open(joined.projectId);
    }, invitation.code);
    await Promise.all([a.waitForFunction(() => project.session.connected().length === 1, null, { timeout: 30000 }), b.waitForFunction(() => project.session.connected().length === 1, null, { timeout: 30000 })]);
    for (const page of [a, b]) await page.waitForFunction(() => [...project.mesh.links.values()][0]?.presenceChannel?.readyState === 'open');
    console.log('PASS authenticated WebRTC between two independent Opale servers');
    const board = await a.evaluate(async () => {
      const id = project.createFile('board', 'Rapide');
      app.workspace.openPath(project.pathOf(project.file(id)));
      return id;
    });
    await b.waitForFunction(id => project.file(id), board);
    await b.evaluate(id => app.workspace.openPath(project.pathOf(project.file(id))), board);
    for (const page of [a,b]) await page.waitForFunction(() => app.workspace.activeView?.loaded && app.workspace.activeView.type === 'board');
    fs.writeFileSync(path.join(temp, 'drive', 'offline-all'), '');
    const stage = await a.locator('.board-stage').boundingBox();
    await b.evaluate(() => {
      const v = app.workspace.activeView;
      const rect = v.stageRect();
      v.setCamera(rect.width / 2 + 30, rect.height / 2 + 20, .8);
    });
    const pointerAt = async (x, y) => {
      const position = await a.evaluate(({ x, y }) => app.workspace.activeView.toWorld(x, y), { x, y });
      const started = Date.now();
      await a.mouse.move(x, y);
      await b.waitForFunction(({ x, y }) => {
        const v = app.workspace.activeView;
        const node = document.querySelector('.collab-board-layer .collab-pointer');
        if (!node) return false;
        const expectedX = v.camera.x + x * v.camera.k;
        const expectedY = v.camera.y + y * v.camera.k;
        const actual = new DOMMatrix(getComputedStyle(node).transform);
        return Math.abs(actual.e - expectedX) < 1 && Math.abs(actual.f - expectedY) < 1;
      }, position).catch(async error => {
        console.log('Pointer debug:', position, await a.evaluate(() => ({ pointer: app.workspace.activeView.pointer, presence: project.ownPresence })),
          await b.evaluate(() => ({ camera: app.workspace.activeView.camera, presence: project.participants(), pointer: document.querySelector('.collab-board-layer .collab-pointer')?.outerHTML })));
        throw error;
      });
      return Date.now() - started;
    };
    const pointerTimes = [await pointerAt(stage.x + 260, stage.y + 180)];
    await b.evaluate(() => {
      window.firstPointer = document.querySelector('.collab-board-layer .collab-pointer');
      window.firstFace = document.querySelector('.collab-faces .collab-face');
    });
    pointerTimes.push(await pointerAt(stage.x + 360, stage.y + 260), await pointerAt(stage.x + 440, stage.y + 300));
    assert.equal(await b.evaluate(() => firstPointer.isConnected && firstFace.isConnected && !!firstPointer.textContent), true);
    await a.mouse.move(stage.x + 300, stage.y - 20);
    await b.locator('.collab-board-layer .collab-pointer').waitFor({ state: 'detached' });
    await pointerAt(stage.x + 260, stage.y + 180);
    const boardTab = await a.evaluate(() => { const id = app.workspace.activeId; app.workspace.newTab(); return id; });
    await b.locator('.collab-board-layer .collab-pointer').waitFor({ state: 'detached' });
    await a.evaluate(id => app.workspace.activate(id), boardTab);
    console.log(`PASS stable remote cursor and avatar at different zoom; 3 moves rendered in ${pointerTimes.join(', ')} ms; cursor clears on exit and tab switch`);
    const cameras = await Promise.all([a, b].map(page => page.evaluate(() => app.workspace.activeView.camera)));
    await b.evaluate(async () => {
      const { follow } = await import('/js/collab/presence.js');
      follow.start(project, project.participants()[0]);
    });
    await a.evaluate(() => {
      const v = app.workspace.activeView, r = v.stageRect();
      v.zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1e-8);
    });
    await b.waitForFunction(() => app.workspace.activeView.camera.k === 1e-8);
    await b.evaluate(async () => (await import('/js/collab/presence.js')).follow.stop());
    await Promise.all([a, b].map((page, i) => page.evaluate(({ x, y, k }) => app.workspace.activeView.setCamera(x, y, k), cameras[i])));
    console.log('PASS following a collaborator preserves a zoom of 0.000001%');
    await a.evaluate(() => { const view = app.workspace.activeView; const el = window.OpaleBoard.create('text', { x: 100, y: 100, data: { text: 'Début' } }); view.change(() => view.add(el)); window.textId = el.id; });
    await b.waitForFunction(() => app.workspace.activeView.doc.elements.some(el => el.kind === 'text'));
    await a.evaluate(() => { const v = app.workspace.activeView; v.editField(v.byId.get(window.textId), 'text'); });
    const started = Date.now();
    await a.locator('.b-editor').fill('Bonjour en direct');
    await b.waitForFunction(() => app.workspace.activeView.doc.elements.some(el => el.data.text === 'Bonjour en direct'));
    console.log(`PASS typed text delivered without Drive in ${Date.now() - started} ms`);
    // A frame repaint must preserve the live textarea and its typed value.
    await a.evaluate(() => { const v = app.workspace.activeView; v.redrawAll(); v.paint(); });
    assert.equal(await a.locator('.b-editor').inputValue(), 'Bonjour en direct');
    await a.mouse.click(stage.x + stage.width - 80, stage.y + 200);
    await a.waitForFunction(() => !app.workspace.activeView.editing && !app.workspace.activeView.selection.size);
    await a.locator('.b-editor').waitFor({ state: 'detached' });
    await a.mouse.dblclick(stage.x + stage.width - 90, stage.y + 250);
    assert.equal(await a.evaluate(() => app.workspace.activeView.doc.elements.filter(el => el.kind === 'text').length), 1);
    await a.locator('.board-stage').focus();
    const focusStyle = await a.locator('.board-stage').evaluate(el => ({ outline: getComputedStyle(el).outlineStyle, shadow: getComputedStyle(el).boxShadow }));
    assert.equal(focusStyle.outline, 'none'); assert.equal(focusStyle.shadow, 'none');
    console.log('PASS editor survives repaint; click-away removes selection; blank double-click creates no text; no canvas focus ring');
    // Explicit text creation, then leaving it empty, must leave no placeholder.
    await a.evaluate(() => app.workspace.activeView.input.setTool('text'));
    await a.mouse.click(stage.x + stage.width - 120, stage.y + 330);
    await a.locator('.b-editor').waitFor();
    await a.mouse.click(stage.x + stage.width - 90, stage.y + 410);
    await a.locator('.b-editor').waitFor({ state: 'detached' });
    assert.equal(await a.evaluate(() => app.workspace.activeView.doc.elements.filter(el => el.kind === 'text').length), 1);
    console.log('PASS leaving a new empty text block removes the placeholder');
    const mixed = await a.evaluate(() => {
      const v = app.workspace.activeView;
      const rect = v.stageRect();
      const { x, y } = v.toWorld(rect.left + 230, rect.top + 230);
      const frame = window.OpaleBoard.create('frame', { x, y, w: 180, h: 150, data: { title: 'Cadre test' } });
      const text = window.OpaleBoard.create('text', { x: x + 210, y, data: { text: 'Texte test' } });
      v.change(() => { v.add(frame); v.add(text); });
      return { ids: [frame.id, text.id], x };
    });
    const frameTitle = a.locator(`[data-id="${mixed.ids[0]}"] .b-frame-title`);
    const textNode = a.locator(`[data-id="${mixed.ids[1]}"] .b-body`);
    await frameTitle.click();
    await textNode.click({ modifiers: ['Shift'], position: { x: 20, y: 14 } });
    assert.deepEqual(await a.evaluate(() => [...app.workspace.activeView.selection]), mixed.ids);
    const drag = await textNode.boundingBox();
    await a.mouse.move(drag.x + 20, drag.y + 14);
    await a.mouse.down();
    await a.mouse.move(drag.x + 65, drag.y + 55, { steps: 6 });
    await a.mouse.up();
    assert.deepEqual(await a.evaluate(() => [...app.workspace.activeView.selection]), mixed.ids);
    await b.waitForFunction(({ ids: [frame, text], x }) => app.workspace.activeView.byId.get(frame)?.x > x + 30 && app.workspace.activeView.byId.get(text)?.x > x + 240, mixed);
    console.log('PASS Shift+click selects a frame title and a text block together; both stay selected and move on the other board');
    await a.route('**/api/file?name=*', async route => { await new Promise(resolve => setTimeout(resolve, 400)); await route.continue(); });
    const preview = await a.evaluate(() => {
      const v = app.workspace.activeView;
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
      const ctx = canvas.getContext('2d'), pixels = ctx.createImageData(256, 256);
      for (let i = 0; i < pixels.data.length; i += 4) { pixels.data[i] = i % 251; pixels.data[i+1] = Math.random() * 255; pixels.data[i+2] = i % 123; pixels.data[i+3] = 255; }
      ctx.putImageData(pixels, 0, 0);
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
      window.dropPromise = v.ui.dropFiles([new File([bytes], 'instant.png', { type: 'image/png' })], { x: 450, y: 160 });
      return { visible: !!document.querySelector('.board-import-preview'), size: bytes.length };
    });
    assert.equal(preview.visible, true); assert.ok(preview.size > 24 * 1024);
    const previewNode = a.locator('.board-import-preview:not(.media-loading)');
    await previewNode.waitFor();
    assert.equal(await previewNode.evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
    await a.evaluate(() => window.dropPromise);
    await b.waitForFunction(() => [...document.querySelectorAll('.b-image img')].some(img => img.complete && img.naturalWidth === 256), null, { timeout: 15000 });
    assert.equal(fs.readdirSync(path.join(temp, 'drive', 'files')).map(f => JSON.parse(fs.readFileSync(path.join(temp, 'drive', 'files', f)))).filter(f => f.appProperties?.opaleKind === 'attachment' || f.props?.opaleKind === 'attachment').length, 0);
    console.log(`PASS immediate drop preview and multi-chunk peer image (${preview.size} bytes) while Drive is offline`);
    await a.unroute('**/api/file?name=*');
    const batchStarted = Date.now();
    await a.evaluate(ids => {
      const stage = app.workspace.activeView.stage;
      const rect = stage.getBoundingClientRect();
      const transfer = new DataTransfer();
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 512;
      const ctx = canvas.getContext('2d');
      for (let i = 0; i < 6; i++) {
        const pixels = ctx.createImageData(512, 512);
        for (let offset = 0; offset < pixels.data.length; offset += 4) {
          pixels.data[offset] = (offset + i) % 251;
          pixels.data[offset + 1] = Math.random() * 255;
          pixels.data[offset + 2] = i * 42;
          pixels.data[offset + 3] = 255;
        }
        ctx.putImageData(pixels, 0, 0);
        const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
        transfer.items.add(new File([bytes], `lot-${i}.png`, { type: 'image/png' }));
      }
      stage.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: rect.left + 550, clientY: rect.top + 320 }));
      app.workspace.activeView.select(ids);
    }, mixed.ids);
    const batchPointers = [];
    for (const [x, y] of [[420, 300], [450, 320], [480, 340]]) {
      batchPointers.push(await pointerAt(stage.x + x, stage.y + y));
    }
    await b.waitForFunction(() => [...document.querySelectorAll('.b-image img')].filter(img => img.alt.startsWith('lot-') && img.complete && img.naturalWidth === 512).length === 6, null, { timeout: 6000 });
    console.log(`PASS all 6 simultaneous image drops rendered with Drive offline in ${Date.now() - batchStarted} ms; cursor updates in ${batchPointers.join(', ')} ms during the transfer`);
    assert.equal(await b.evaluate(() => {
      const batch = app.workspace.activeView.doc.elements.filter(el => /\/lot-\d+\.png$/.test(el.data.file || ''));
      return batch.length === 6 && batch.every((el, i) => batch.slice(i + 1).every(other => !window.OpaleBoard.intersects(el, other)));
    }), true);
    assert.deepEqual(await a.evaluate(() => [...app.workspace.activeView.selection]), mixed.ids);
    assert.deepEqual(await b.evaluate(async () => Promise.all([...document.querySelectorAll('.b-image img')]
      .filter(img => img.alt.startsWith('lot-')).map(async img => (await fetch(img.src + '&cacheOnly=1')).status))), Array(6).fill(200));
    const imageId = await a.evaluate(() => app.workspace.activeView.doc.elements.find(el => el.kind === 'image' && el.data.file?.endsWith('/instant.png')).id);
    for (const page of [a, b]) {
      const image = page.locator(`[data-id="${imageId}"] .b-image`);
      assert.deepEqual(await image.evaluate(node => {
        const style = getComputedStyle(node);
        return [style.backgroundColor, style.borderTopWidth];
      }), ['rgba(0, 0, 0, 0)', '0px']);
    }
    const imageStart = await a.evaluate(id => app.workspace.activeView.byId.get(id).x, imageId);
    await b.waitForFunction(({id,x}) => app.workspace.activeView.byId.get(id)?.x === x, {id:imageId,x:imageStart});
    await a.evaluate(id => { const v = app.workspace.activeView, el = v.byId.get(id); v.history.begin('move'); v.history.capture(el); el.x += 80; el.w += 40; v.sync([id]); }, imageId);
    await b.waitForFunction(id => app.workspace.activeView.nodes.get(id)?.style.transform.includes('scale('), imageId);
    assert.equal(await b.evaluate(id => app.workspace.activeView.byId.get(id).x, imageId), imageStart);
    await a.evaluate(() => { const v = app.workspace.activeView; v.history.commit(); v.markDirty(); v.sync(); });
    await b.waitForFunction(({id,x}) => app.workspace.activeView.byId.get(id).x === x+80 && !app.workspace.activeView.nodes.get(id)?.style.transform.includes('scale('), {id:imageId,x:imageStart});
    console.log('PASS remote image moves/resizes live before the final transaction is committed');
    // The pending skeleton is visible for an image whose bytes have not arrived.
    await b.evaluate(() => { const v = app.workspace.activeView; const missing = `@shared/${project.id}/assets/sha256-${'a'.repeat(64)}/pending.png`; v.change(() => v.add(window.OpaleBoard.create('image', { x: 800, y: 200, data: { file: missing } }))); });
    const pending = b.locator('.b-image.media-loading').filter({ has: b.locator('img[alt="pending.png"]') });
    await pending.waitFor();
    assert.equal(await pending.evaluate(el => getComputedStyle(el).animationName), 'media-shimmer');
    await b.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await pending.evaluate(el => getComputedStyle(el).animationName), 'none');
    console.log('PASS shimmer skeleton and reduced-motion support');
    const txtPath = await a.evaluate(async () => {
      const result = await api(`/api/file?name=lecture.txt&source=${encodeURIComponent(app.workspace.activeView.path)}`, { method: 'PUT', body: new File(['Bonjour <script>window.injected=true</script> éà'], 'lecture.txt', { type: 'text/plain' }), raw: true });
      app.workspace.openPath(result.path, { newTab: true }); return result.path;
    });
    await a.waitForFunction(() => document.querySelector('.file-text')?.textContent.includes('éà'));
    assert.equal(await a.evaluate(() => window.injected), undefined);
    assert.ok((await a.locator('.file-text').textContent()).includes('<script>'));
    console.log('PASS shared .txt opens as literal UTF-8 text without executing HTML');
    const noteId = await a.evaluate(() => {
      const id = project.createFile('note', 'Titre ensemble', '', 'Corps de la note.\n');
      app.workspace.openPath(project.pathOf(project.file(id)), { mode: 'rich' });
      return id;
    });
    await b.waitForFunction(id => !!project.file(id), noteId);
    await b.evaluate(id => app.workspace.openPath(project.pathOf(project.file(id)), { newTab: true, mode: 'rich' }), noteId);
    const output = path.resolve(process.env.OPALE_TEST_OUTPUT || 'artifacts'); fs.mkdirSync(output, { recursive: true });
    for (const [page, mode] of [[a, 'rich'], [b, 'reading']]) {
      await page.waitForFunction(() => app.workspace.activeNote?.loaded);
      await page.evaluate(mode => app.workspace.activeNote.setMode(mode), mode);
      const points = await page.evaluate(() => {
        const v = app.workspace.activeNote;
        function edge(node, first) {
          const range = document.createRange();
          range.selectNodeContents(node);
          const r = range.getBoundingClientRect();
          return { x: first ? r.left + .1 : r.right - .1, y: (r.top + r.bottom) / 2 };
        }
        return [edge(v.titleEl, true), edge(v.body.querySelector('p'), false)];
      });
      for (const [start, end] of [points, [...points].reverse()]) {
        await page.evaluate(() => getSelection().removeAllRanges());
        await page.mouse.move(start.x, start.y);
        await page.mouse.down();
        await page.mouse.move(end.x, end.y, { steps: 12 });
        await page.mouse.up();
        await page.waitForFunction(() => /Titre ensemble\s+Corps de la note\./.test(getSelection().toString()), null, { timeout: 2000 }).catch(async error => {
          console.log('Selection debug:', mode, start, end, await page.evaluate(() => {
            const s = getSelection();
            return [s.toString(), s.anchorNode?.textContent, s.focusNode?.textContent, document.activeElement.className];
          }));
          throw error;
        });
        await page.keyboard.press('Control+c');
        const copied = await page.evaluate(() => navigator.clipboard.readText());
        assert.match(copied, /Titre ensemble\s+Corps de la note\./, mode);
      }
    }
    await a.screenshot({ path: path.join(output, 'note-selection-apres.png') });
    const title = a.locator('.note-view:visible .inline-title');
    await title.fill('Titre renommé');
    await title.press('Enter');
    await b.waitForFunction(() => app.workspace.activeNote.titleEl.textContent === 'Titre renommé');
    console.log('PASS mouse selects and copies note title and body in both directions in rich and reading modes; title rename still syncs');
    fs.rmSync(path.join(temp, 'drive', 'offline-all'));
    // Preserve a reproducible screenshot outside the disposable test profile.
    for (const page of [a, b]) {
      await page.evaluate(() => app.workspace.openPath(project.pathOf(project.files().find(file => file.kind === 'board'))));
      await page.waitForFunction(() => app.workspace.activeView?.type === 'board' && app.workspace.activeView.loaded);
    }
    await b.evaluate(() => {
      const v = app.workspace.activeView;
      v.change(() => v.remove(v.doc.elements.filter(el => el.data.file?.endsWith('/pending.png')).map(el => el.id)));
    });
    await a.waitForFunction(() => !app.workspace.activeView.doc.elements.some(el => el.data.file?.endsWith('/pending.png')));
    for (const page of [a, b]) await page.evaluate(() => app.workspace.activeView.zoomToFit(false));
    const view = await a.locator('.board-stage:visible').boundingBox();
    await pointerAt(view.x + view.width / 2, view.y + view.height / 2 - 60);
    await b.screenshot({ path: path.join(output, 'collab-loading-check.png') });
    await expectDriveAttachments(7);
    assert.deepEqual(errors, []);
    console.log('PASS no browser JavaScript errors');
  } finally {
    if (browser) await browser.close();
    await Promise.all(children.map(child => new Promise(resolve => { if (child.exitCode !== null) return resolve(); child.once('exit', resolve); child.kill(); })));
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

async function expectDriveAttachments(count) {
  const metadata = path.join(temp, 'drive', 'files');
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const assets = fs.readdirSync(metadata).filter(file => file.endsWith('.json')).map(file => JSON.parse(fs.readFileSync(path.join(metadata, file))));
    if (assets.filter(file => file.props?.opaleKind === 'attachment' && file.name.endsWith('.png')).length === count) {
      console.log(`PASS all ${count} images persisted to simulated Drive after recovery`);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.fail(`Expected ${count} image uploads after Drive recovery`);
}
