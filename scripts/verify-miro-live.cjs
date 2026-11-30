'use strict';
// One-off interactive smoke test. Tokens remain in memory and imported data is temporary.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MiroAccount, MiroService } = require('../lib/miro');
const { Vault } = require('../lib/vault');
const account = new MiroAccount({ officialEnabled: true, storage: { load: () => ({}), save: () => {} } });
const service = new MiroService(account);
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname !== '/oauth/miro') { res.writeHead(404).end(); return; }
  try {
    await account.finishAuth(Object.fromEntries(url.searchParams));
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Connexion Miro réussie. Vous pouvez fermer cet onglet.');
    const boards = await service.boards('');
    console.log('CONNECTED', JSON.stringify({ teamId: account.data.teamId, boards: boards.data.map(({id, name}) => ({id, name})), more: !!boards.cursor }));
    const board = boards.data[0];
    if (board) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opale-miro-live-'));
      const vault = new Vault(root);
      try { const result = await service.importBoard(vault, board.id, () => true, () => {}); console.log('IMPORT', JSON.stringify({ elements: result.elements, images: result.images, warnings: result.warnings.length })); }
      finally { vault.close(); fs.rmSync(root, { recursive: true, force: true }); }
    }
  } catch (e) {
    if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Connexion impossible. Revenez dans Opale.');
    console.error('ERROR', e.message);
  } finally { server.close(); }
});
server.listen(0, '127.0.0.1', () => {
  console.log('AUTHORIZE', account.beginAuth(`http://127.0.0.1:${server.address().port}/oauth/miro`));
});
setTimeout(() => { console.error('TIMEOUT'); server.close(); }, 300000).unref();
