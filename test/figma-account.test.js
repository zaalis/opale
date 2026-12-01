'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FigmaAccount } = require('../lib/figma-account');
test('Figma OAuth uses PKCE and rejects mismatched or replayed responses', async () => {
  let stored = {}; let sent;
  const account = new FigmaAccount({ storage: { load: () => ({}), save: (_, data) => { stored = data; } }, fetch: async (url, options) => { sent = { url, body: JSON.parse(options.body) }; return Response.json({ access_token: 'access', refresh_token: 'refresh', expires_in: 300 }); } });
  const url = new URL(account.beginAuth(27184));
  assert.equal(url.searchParams.get('scope'), 'file_content:read');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  const state = url.searchParams.get('state');
  await assert.rejects(account.finishAuth({ state: 'é'.repeat(state.length), code: 'x' }), /correspond/);
  await account.finishAuth({ state, code: 'x' });
  assert.equal(sent.url, 'https://opale-auth.boquelbryan6.workers.dev/figma/token');
  assert.ok(sent.body.code_verifier); assert.equal(stored.accessToken, 'access');
  assert.doesNotMatch(JSON.stringify(account.info()), /access|refresh/);
  await assert.rejects(account.finishAuth({ state, code: 'x' }), /expiré/);
  account.disconnect(); assert.equal(account.info().connected, false);
});
