// Build-machine check of the macOS shell: run inside the real app (a build made
// with OPALE_SWIFT_FLAGS="-D SELFTEST"), through the same bridge as the interface.
const { api } = await import(`${location.origin}/js/core.js`);
const { nativeBridge } = await import(`${location.origin}/js/native-bridge.js`);
const { openPureRefWindow } = await import(`${location.origin}/js/pureref-window.js`);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = {};
const check = async (name, task) => {
  try { results[name] = (await task()) ? 'ok' : 'FAIL'; }
  catch (error) { results[name] = `FAIL ${error.message}`; }
};

await check('vault', async () => {
  await api('/api/vault/create', { method: 'POST', body: { name: 'Essai', parent: `/private/tmp/opale-selftest-${Date.now()}` } });
  const doc = window.OpaleBoard.emptyDoc();
  doc.elements.push(window.OpaleBoard.create('sticky', { x: 0, y: 0, data: { text: 'Essai macOS' } }));
  await api('/api/note', { method: 'POST', body: { folder: '', name: 'Moodboard', ext: 'canvas', content: window.OpaleBoard.serialize(doc) } });
  return true;
});
await check('hello', async () => {
  const capabilities = await nativeBridge.init();
  return nativeBridge.isNative && capabilities.windows && capabilities.screenPicker && capabilities.webPanel;
});
const id = 'pureref:Moodboard.canvas';
const find = async () => (await nativeBridge.listWindows()).find((w) => w.id === id);
await check('open', async () => {
  await openPureRefWindow('Moodboard.canvas');
  await pause(5000);
  const window_ = await find();
  return window_?.frameless && window_.topmost && window_.w >= 240;
});
await check('update', async () => {
  await nativeBridge.updateWindow(id, { opacity: 0.8, topmost: false, clickThrough: true, unlockRegion: { x: 0.4, y: 0.4, width: 0.2, height: 0.2 } });
  const changed = await find();
  await nativeBridge.unlockAllClickThrough();
  const unlocked = await find();
  await nativeBridge.updateWindow(id, { opacity: 1, topmost: true });
  return changed.clickThrough && !changed.topmost && Math.abs(changed.opacity - 0.8) < 0.01 && !unlocked.clickThrough;
});
await check('move', async () => {
  await nativeBridge.updateWindow(id, { x: 80, y: 90, w: 700, h: 500 });
  const moved = await find();
  return moved.w === 700 && moved.h === 500;
});
await check('clipboard', async () => (await nativeBridge.request('clipboard:monitor', { enabled: true })).ok);
await check('shellBlocked', async () => !(await nativeBridge.request('shell:open', { target: '/bin/ls' })).ok);
await check('webPanel', async () => {
  const opened = await nativeBridge.request('webpanel:open', { url: 'https://example.com', x: 10, y: 10, w: 300, h: 200 });
  const refused = await nativeBridge.request('webpanel:navigate', { url: 'http://example.com' });
  await nativeBridge.request('webpanel:close');
  return opened.ok && !refused.ok;
});
return results;
