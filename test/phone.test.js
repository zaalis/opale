'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opale-phone-'));
process.env.OPALE_HOME = path.join(root, 'home');
const vault = path.join(root, 'coffre');
fs.mkdirSync(vault);
fs.writeFileSync(path.join(vault, 'Bonjour.md'), '# Bonjour\n');

const { createOpale } = require('../server.js');
const { reachableAddresses } = require('../lib/phone.js');

function call(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers, agent: false }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('les adresses proposées sont celles qu’un téléphone peut joindre', () => {
  const ip = (address) => [{ address, family: 'IPv4', internal: false }];
  const list = reachableAddresses({
    'VMware Network Adapter VMnet8': ip('192.168.80.1'), 'vEthernet (WSL)': ip('172.20.0.1'), Ethernet: ip('192.168.1.30'),
    'Wi-Fi': ip('192.168.1.20'), Tailscale: ip('100.101.102.103'), Public: ip('8.8.8.8'),
    Loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
  });
  assert.deepStrictEqual(list.map((item) => item.address), ['192.168.1.20', '192.168.1.30', '100.101.102.103']);
});

test('connecter un appareil par QR code', async (t) => {
  const app = createOpale({ port: 0, vaultPath: vault, watch: false, phone: { port: 0, host: '127.0.0.1', addresses: () => [{ address: '127.0.0.1', label: 'Test' }] } });
  await app.listen();
  t.after(async () => { await app.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const computer = { Authorization: `Bearer ${app.token}` };
  const local = `http://127.0.0.1:${app.port}`;
  const share = async (action) => JSON.parse((await call(`${local}/api/phone${action}`, { method: action ? 'POST' : 'GET', headers: computer })).text);

  assert.strictEqual((await share('')).active, false);
  const started = await share('/start');
  assert.strictEqual(started.active, true);
  const link = started.links[0];
  assert.match(link.url, /^http:\/\/127\.0\.0\.1:\d+\/connect\/[a-f0-9]{32}$/);
  assert.match(link.svg, /^<svg /);
  const shared = new URL(link.url).origin;

  await t.test('sans le QR code, rien ne passe', async () => {
    assert.strictEqual((await call(`${shared}/api/state`)).status, 401);
    assert.strictEqual((await call(`${shared}/connect/${'0'.repeat(32)}`)).status, 403);
    assert.match((await call(`${shared}/`)).text, /scannez le QR code/);
  });

  let cookie;
  await t.test('le lien du QR code ouvre le coffre', async () => {
    const scanned = await call(link.url);
    assert.strictEqual(scanned.status, 303);
    assert.doesNotMatch(scanned.headers['set-cookie'][0], /Secure/);
    cookie = scanned.headers['set-cookie'][0].split(';')[0];
    assert.match((await call(`${shared}/api/note?path=Bonjour.md`, { headers: { cookie } })).text, /Bonjour/);
  });

  await t.test('l’appareil ne peut pas gérer le partage', async () => {
    assert.strictEqual((await call(`${shared}/api/phone`, { headers: { cookie } })).status, 403);
    assert.strictEqual((await call(`${shared}/api/phone/stop`, { method: 'POST', headers: { cookie, 'X-Opale': '1' } })).status, 403);
  });

  await t.test('l’appareil ne remplace pas les onglets de l’ordinateur', async () => {
    const before = JSON.stringify(app.vault.workspace());
    const reply = await call(`${shared}/api/workspace`, { method: 'PUT', headers: { cookie, 'X-Opale': '1', 'Content-Type': 'application/json' }, body: '{"tabs":[]}' });
    assert.strictEqual(reply.status, 200);
    assert.strictEqual(JSON.stringify(app.vault.workspace()), before);
  });

  await t.test('l’ordinateur voit l’appareil connecté', async () => {
    const stream = await new Promise((resolve) => { const req = http.get(`${shared}/api/events`, { headers: { cookie }, agent: false }, () => resolve(req)); req.on('error', () => {}); });
    assert.strictEqual((await share('')).devices, 1);
    stream.destroy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.strictEqual((await share('')).devices, 0);
  });

  await t.test('arrêter le partage coupe tout ; l’ancien lien ne marche plus', async () => {
    assert.strictEqual((await share('/stop')).active, false);
    await assert.rejects(call(`${shared}/api/state`, { headers: { cookie } }));
    const again = (await share('/start')).links[0];
    assert.notStrictEqual(new URL(again.url).pathname, new URL(link.url).pathname);
    const origin = new URL(again.url).origin;
    assert.strictEqual((await call(`${origin}/api/state`, { headers: { cookie } })).status, 401);
    await share('/stop');
  });
});
