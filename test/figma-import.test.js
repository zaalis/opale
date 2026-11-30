'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { figmaKey, importFigmaPreview } = require('../lib/figma-import');
const { Vault } = require('../lib/vault');

test('Figma preview checks the URL, uses the token only for Figma and saves a real image', async () => {
  const link = 'https://www.figma.com/design/abc123/My-Design';
  assert.equal(figmaKey(link), 'abc123');
  assert.throws(() => figmaKey('https://evil.example/design/abc123/x'), /figma.com/);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opale-figma-'));
  const vault = new Vault(root);
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const options = { fetch: async (url, init) => { assert.equal(new URL(url).hostname, 'api.figma.com'); assert.equal(init.headers['X-Figma-Token'], 'test-token'); return Response.json({ name: 'Ma maquette', thumbnailUrl: 'https://cdn.example/preview' }); }, download: async url => { assert.equal(url, 'https://cdn.example/preview'); return png; } };
  try {
    const result = await importFigmaPreview(vault, link, 'test-token', () => true, options);
    assert.deepEqual(fs.readFileSync(vault.abs(result.path)), png);
    await assert.rejects(importFigmaPreview(vault, link, 'test-token', () => false, options), /coffre a changé/);
    await assert.rejects(importFigmaPreview(vault, link, '', () => true, options), /jeton Figma/);
  } finally { vault.close(); fs.rmSync(root, { recursive: true, force: true }); }
});
