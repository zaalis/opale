'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { documentId, importGoogleDoc } = require('../lib/google-doc-import');
const { Vault } = require('../lib/vault');

test('Google Docs import validates links and creates independent text notes', async () => {
  const id = 'abcDEF123456789';
  assert.equal(documentId(`https://docs.google.com/document/d/${id}/edit`), id);
  assert.throws(() => documentId(`https://example.com/document/d/${id}/edit`), /docs.google.com/);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opale-docs-'));
  const vault = new Vault(root);
  const urls = [];
  const account = { connected: true, request: async url => { urls.push(url); return url.includes('/export?') ? new Response('Texte importé') : Response.json({ id, name: 'Ma note', mimeType: 'application/vnd.google-apps.document' }); } };
  try {
    const result = await importGoogleDoc(account, vault, id);
    assert.equal(vault.read(result.path).content, 'Texte importé');
    assert.notEqual((await importGoogleDoc(account, vault, id)).path, result.path);
    await assert.rejects(importGoogleDoc(account, vault, id, () => false), /coffre a changé/);
    assert.ok(urls.every(url => new URL(url).hostname === 'www.googleapis.com'));
    await assert.rejects(importGoogleDoc({ connected: false }, vault, id), /Connectez/);
  } finally { vault.close(); fs.rmSync(root, { recursive: true, force: true }); }
});
