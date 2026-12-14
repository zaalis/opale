#!/usr/bin/env node
'use strict';

//   node web/index.js password   choose the web password
//   node web/index.js setup      connect Google Drive and fetch the vault (on this machine only)
//   node web/index.js            start the password-protected web version
const os = require('os');
const path = require('path');
const readline = require('readline');

// The web version has its own settings folder, so it never disturbs the
// desktop application installed on the same machine.
const HOME = path.resolve(process.env.OPALE_WEB_HOME || path.join(os.homedir(), '.opale-web'));
process.env.OPALE_HOME = HOME;

const appdata = require('../lib/appdata.js');
const { createOpale } = require('../server.js');
const { createGateway, hashPassword, MIN_PASSWORD } = require('./gateway.js');

const SECRET_FILE = path.join(HOME, 'web.json');

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl.question(question, (answer) => { rl.close(); process.stdout.write('\n'); resolve(answer); });
    rl._writeToOutput = () => {}; // keep the password off the screen
  });
}

async function choosePassword() {
  if (!process.stdin.isTTY) throw new Error('Lancez cette commande dans un terminal.');
  const first = await askHidden(`Nouveau mot de passe (${MIN_PASSWORD} caractères minimum) : `);
  const second = await askHidden('Encore une fois : ');
  if (first !== second) throw new Error('Les deux saisies sont différentes.');
  appdata.writeJson(SECRET_FILE, await hashPassword(first));
  console.log(`Mot de passe enregistré (chiffré) dans ${SECRET_FILE}. Redémarrez la version web s’il tournait.`);
}

async function setup() {
  const app = createOpale({ port: Number(process.env.OPALE_SETUP_PORT) || 27190 });
  const port = await app.listen();
  console.log(`Configuration : ouvrez http://127.0.0.1:${port} sur cette machine.
  1. Paramètres → Intégrations → Google Drive → se connecter.
  2. Écran des coffres → « Récupérer un coffre depuis Drive ».
  3. Attendez la fin de la synchronisation, puis Ctrl+C.`);
  process.on('SIGINT', () => app.close().finally(() => process.exit(0)));
}

async function serve() {
  const password = appdata.readJson(SECRET_FILE, null);
  if (!password || !password.hash) throw new Error('Aucun mot de passe. Lancez d’abord : node web/index.js password');
  const app = createOpale({ port: 0, vaultPath: process.env.OPALE_WEB_VAULT });
  await app.listen();
  if (!app.vault) { await app.close(); throw new Error('Aucun coffre. Lancez d’abord : node web/index.js setup'); }
  const server = createGateway({ opale: app, password, trustProxy: process.env.OPALE_WEB_TRUST_PROXY === '1' });
  const port = Number(process.env.OPALE_WEB_PORT) || 8787;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  console.log(`Opale web : http://127.0.0.1:${port}  (coffre « ${app.vault.name} »)`);
  const stop = () => { server.closeAllConnections(); server.close(); app.close().finally(() => process.exit(0)); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}

const command = process.argv[2];
const run = command === 'password' ? choosePassword : command === 'setup' ? setup : command ? null : serve;
if (!run) { console.error('Commandes : password, setup, ou aucune pour démarrer.'); process.exit(1); }
run().catch((error) => { console.error(error.message || error); process.exit(1); });
