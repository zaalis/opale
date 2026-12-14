'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opale-web-'));
process.env.OPALE_HOME = path.join(root, 'home');
const vault = path.join(root, 'coffre');
fs.mkdirSync(vault);
fs.writeFileSync(path.join(vault, 'Bonjour.md'), '# Bonjour\n');

const { createOpale } = require('../server.js');
const { createGateway, hashPassword } = require('../web/gateway.js');

const secret = crypto.randomBytes(18).toString('base64url');

function call(port, method, url, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('version web : mot de passe, relais et restrictions', async (t) => {
  const app = createOpale({ port: 0, vaultPath: vault, watch: false });
  await app.listen();
  const server = createGateway({ opale: app, password: await hashPassword(secret) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(async () => {
    server.closeAllConnections(); server.close(); await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const form = { 'Content-Type': 'application/x-www-form-urlencoded' };
  const login = (password) => call(port, 'POST', '/web/login', { headers: form, body: new URLSearchParams({ password }).toString() });

  await t.test('sans session, rien ne passe', async () => {
    assert.strictEqual((await call(port, 'GET', '/api/note?path=Bonjour.md')).status, 401);
    const home = await call(port, 'GET', '/');
    assert.match(home.text, /Mot de passe/);
    assert.strictEqual(home.headers['set-cookie'], undefined);
  });

  let cookie;
  await t.test('le bon mot de passe ouvre le coffre', async () => {
    assert.strictEqual((await login('mauvais')).status, 401);
    const ok = await login(secret);
    assert.strictEqual(ok.status, 303);
    assert.match(ok.headers['set-cookie'][0], /HttpOnly; SameSite=Strict/);
    cookie = ok.headers['set-cookie'][0].split(';')[0];
    const note = await call(port, 'GET', '/api/note?path=Bonjour.md', { headers: { cookie } });
    assert.strictEqual(note.status, 200);
    assert.match(note.text, /Bonjour/);
  });

  await t.test('l’interface se charge sans divulguer le jeton interne', async () => {
    const home = await call(port, 'GET', '/', { headers: { cookie } });
    assert.strictEqual(home.status, 200);
    assert.strictEqual(home.headers['set-cookie'], undefined);
    assert.ok(!home.text.includes(app.uiToken));
  });

  let vaultSessionId;
  await t.test('le client récupère l’identifiant de session du coffre', async () => {
    const state = await call(port, 'GET', '/api/state', { headers: { cookie } });
    assert.strictEqual(state.status, 200);
    vaultSessionId = JSON.parse(state.text).vaultSessionId;
    assert.ok(vaultSessionId);
  });

  await t.test('on peut écrire une note', async () => {
    const saved = await call(port, 'PUT', '/api/note', {
      headers: { cookie, 'X-Opale': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'Web.md', content: 'depuis le web', vaultSessionId }),
    });
    assert.strictEqual(saved.status, 200);
    assert.strictEqual(fs.readFileSync(path.join(vault, 'Web.md'), 'utf8'), 'depuis le web');
  });

  await t.test('les fonctions sensibles sont fermées', async () => {
    const headers = { cookie, 'X-Opale': '1' };
    for (const [method, url] of [['GET', '/api/connection'], ['POST', '/api/vault/open'], ['POST', '/api/reveal'], ['POST', '/api/update/apply'], ['PUT', '/api/design/connection'], ['GET', '/api/%63onnection']]) {
      assert.strictEqual((await call(port, method, url, { headers })).status, 403, `${method} ${url}`);
    }
    assert.strictEqual((await call(port, 'POST', '/mcp', { headers })).status, 404);
  });

  await t.test('un autre site ne peut pas écrire à votre place', async () => {
    const forged = await call(port, 'POST', '/api/delete', { headers: { cookie, 'X-Opale': '1', origin: 'https://pirate.example' }, body: '{"path":"Bonjour.md"}' });
    assert.strictEqual(forged.status, 403);
    assert.ok(fs.existsSync(path.join(vault, 'Bonjour.md')));
  });

  await t.test('les routes coffre sûres en lecture sont ouvertes et les routes PC-only restent fermées', async () => {
    const headers = { cookie, 'X-Opale': '1' };
    for (const url of ['/api/workspaces', '/api/dashboard', '/api/palettes', '/api/history?path=Bonjour.md', '/api/trash', '/api/inbox']) {
      assert.strictEqual((await call(port, 'GET', url, { headers })).status, 200, `GET ${url}`);
    }
    for (const [method, url] of [
      ['GET', '/api/quick-access'],
      ['GET', '/api/windows'],
      ['GET', '/api/floating-notes'],
      ['GET', '/api/clipboard'],
      ['GET', '/api/ai/providers'],
      ['POST', '/api/ai/run'],
      ['POST', '/api/history/restore'],
      ['POST', '/api/trash/restore'],
      ['PUT', '/api/workspaces'],
      ['PUT', '/api/dashboard'],
    ]) {
      assert.strictEqual((await call(port, method, url, { headers })).status, 403, `${method} ${url}`);
    }
  });

  await t.test('la déconnexion invalide la session', async () => {
    assert.strictEqual((await call(port, 'POST', '/web/logout', { headers: { cookie } })).status, 303);
    assert.strictEqual((await call(port, 'GET', '/api/state', { headers: { cookie } })).status, 401);
  });

  await t.test('les essais répétés sont bloqués, même avec le bon mot de passe ensuite', async () => {
    for (let i = 0; i < 5; i++) assert.strictEqual((await login('mauvais')).status, 401);
    assert.strictEqual((await login(secret)).status, 429);
  });

  await t.test('mode appareil QR (key) : IGNORED_FOR_DEVICES protège workspace et active', async () => {
    const devKey = crypto.randomBytes(16).toString('hex');
    const devGateway = createGateway({ opale: app, key: devKey, lan: true });
    await new Promise((resolve) => devGateway.listen(0, '127.0.0.1', resolve));
    const devPort = devGateway.address().port;
    try {
      const connect = await call(devPort, 'GET', `/connect/${devKey}`);
      assert.strictEqual(connect.status, 303);
      const devCookie = connect.headers['set-cookie'][0].split(';')[0];
      const headers = { cookie: devCookie, 'X-Opale': '1', 'Content-Type': 'application/json' };
      const wsRes = await call(devPort, 'PUT', '/api/workspace', { headers, body: JSON.stringify({ hijacked: true }) });
      assert.strictEqual(wsRes.status, 200);
      assert.deepStrictEqual(JSON.parse(wsRes.text), { ok: true });
      assert.deepStrictEqual(app.vault.workspace(), {});

      const actRes = await call(devPort, 'POST', '/api/active', { headers, body: JSON.stringify({ path: 'Web.md' }) });
      assert.strictEqual(actRes.status, 200);
      assert.strictEqual(app.state.activeNote, '');
    } finally {
      devGateway.closeAllConnections();
      devGateway.close();
    }
  });
});
