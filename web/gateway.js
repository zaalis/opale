'use strict';

// Opale web — a password-protected door in front of the ordinary Opale server.
// Opale itself keeps listening on 127.0.0.1 only; this gateway checks the
// password, then relays the few requests a browser is allowed to make.
const http = require('http');
const crypto = require('crypto');
const { promisify } = require('util');

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const MIN_PASSWORD = 12;
const SESSION_MS = 7 * 24 * 3600 * 1000;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES_PER_IP = 5;
const MAX_FAILURES_TOTAL = 50;

// Everything not listed here is refused. What is left out on purpose: opening
// any folder of the host machine, account connections, API keys, the assistant
// token, updates, and anything that starts a program on the server.
const ALLOWED_API = new Set([
  'GET /api/ping', 'GET /api/events', 'GET /api/state', 'GET /api/index',
  'GET /api/note', 'PUT /api/note', 'POST /api/note', 'POST /api/folder', 'POST /api/rename', 'POST /api/delete',
  'GET /api/file', 'PUT /api/file', 'GET /api/search', 'GET /api/backlinks', 'GET /api/templates',
  'POST /api/daily', 'POST /api/template', 'PUT /api/settings', 'PUT /api/workspace', 'PUT /api/bookmarks', 'POST /api/active',
  'GET /api/link-icon', 'POST /api/image-from-url', 'POST /api/pureref/import', 'POST /api/pureref/export',
  'GET /api/drive', 'POST /api/drive/sync', 'POST /api/drive/resolve', 'PUT /api/drive/enabled',
  // Read-only status & safe vault views the interface asks for.
  'GET /api/update', 'GET /api/collab', 'GET /api/design', 'GET /api/design/templates', 'GET /api/miro', 'GET /api/figma',
  'GET /api/workspaces', 'GET /api/dashboard', 'GET /api/palettes', 'GET /api/palettes/export',
  'GET /api/history', 'GET /api/history/version', 'GET /api/history/diff', 'GET /api/trash',
  'GET /api/inbox',
]);

async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw new Error(`Le mot de passe doit contenir au moins ${MIN_PASSWORD} caractères.`);
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password.normalize('NFKC'), salt, 32, SCRYPT);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

async function checkPassword(password, stored) {
  const expected = Buffer.from(stored.hash, 'hex');
  const actual = await scrypt(String(password).normalize('NFKC'), Buffer.from(stored.salt, 'hex'), expected.length, SCRYPT);
  return crypto.timingSafeEqual(actual, expected);
}

function loginPage(message = '') {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Opale — Connexion</title>
<style>
*{box-sizing:border-box}body{font:16px system-ui,sans-serif;background:#16161a;color:#e7e7ea;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px}
form{width:100%;max-width:360px;padding:32px;border:1px solid #2c2c33;border-radius:12px;background:#1d1d22}
h1{font-size:22px;margin:0 0 20px;color:#fbbf24}label{display:block;margin-bottom:8px;color:#b9b9c2}
input,button{width:100%;font:inherit;padding:11px 12px;border-radius:8px}
input{border:1px solid #3a3a43;background:#16161a;color:inherit;margin-bottom:16px}
button{border:0;background:#fbbf24;color:#16161a;font-weight:600;cursor:pointer}
input:focus-visible,button:focus-visible{outline:2px solid #fbbf24;outline-offset:2px}
p{margin:0 0 16px;color:#f87171;line-height:1.45}
</style></head><body><form method="post" action="/web/login"><h1>Opale</h1>${message ? `<p role="alert">${message}</p>` : ''}
<label for="password">Mot de passe</label><input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
<button type="submit">Ouvrir mon coffre</button></form></body></html>`;
}

const LOGOUT_PAGE = '<!doctype html><meta charset="utf-8"><title>Opale — Déconnexion</title><body style="font:16px system-ui;background:#16161a;color:#e7e7ea;display:grid;place-items:center;min-height:100vh"><form method="post" action="/web/logout"><button style="font:inherit;padding:12px 24px">Me déconnecter</button></form>';

const SCAN_PAGE = '<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Opale</title><body style="font:16px system-ui;background:#16161a;color:#e7e7ea;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;text-align:center"><main style="max-width:340px"><h1 style="color:#fbbf24;font-size:22px">Appareil non connecté</h1><p style="line-height:1.55;color:#b9b9c2">Sur votre ordinateur, cliquez sur l’icône téléphone d’Opale, puis scannez le QR code.</p></main>';
// What a connected phone must not overwrite: the tabs and panels of the computer.
const IGNORED_FOR_DEVICES = new Set(['PUT /api/workspace', 'POST /api/active']);

/**
 * @param {object} options
 * @param {{port:number, uiToken:string}} options.opale   the running inner server
 * @param {{salt:string, hash:string}} [options.password]  from hashPassword()
 * @param {string} [options.key]   instead of a password: the secret inside the QR code
 * @param {boolean} [options.lan]  served over plain http on the home network
 * @param {() => void} [options.onDevices]  a device arrived or left
 * @param {boolean} [options.trustProxy]  read the visitor address from the proxy's header
 */
function createGateway({ opale, password, key, lan = false, onDevices = () => {}, trustProxy = false, now = Date.now }) {
  const sessions = new Map(); // token -> { expires, streams }
  const failures = new Map(); // address -> { count, since }
  let total = { count: 0, since: 0 };

  const isLoopbackHost = (host) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host || '');
  // Over the internet the cookie is HTTPS-only; plain http works on this PC and,
  // for devices paired by QR code, on the home network.
  const plain = (req) => lan || isLoopbackHost(req.headers.host);
  const cookieName = (req) => (lan ? 'opale_device' : plain(req) ? 'opale_web' : '__Host-opale_web');
  // A link scanned from a camera app is a cross-site navigation: Lax lets the
  // cookie follow the redirect that comes right after it.
  const cookie = (req, value, maxAge) => `${cookieName(req)}=${value}; HttpOnly; SameSite=${key ? 'Lax' : 'Strict'}; Path=/; Max-Age=${maxAge}${plain(req) ? '' : '; Secure'}`;
  const openSession = () => {
    for (const [token, session] of sessions) if (session.expires < now()) endSession(token);
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, { expires: now() + SESSION_MS, streams: new Set(), live: new Set() });
    return token;
  };

  function currentSession(req) {
    const found = new RegExp(`(?:^|;\\s*)${cookieName(req)}=([a-f0-9]{64})(?:;|$)`).exec(String(req.headers.cookie || ''));
    if (!found) return null;
    const session = sessions.get(found[1]);
    if (!session) return null;
    if (session.expires < now()) { endSession(found[1]); return null; }
    return { token: found[1], ...session };
  }
  function endSession(token) {
    const session = sessions.get(token);
    if (!session) return;
    sessions.delete(token);
    for (const res of session.streams) res.destroy();
    onDevices();
  }

  function sameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try { return new URL(origin).host === String(req.headers.host || '').toLowerCase(); } catch { return false; }
  }

  function address(req) {
    if (trustProxy) {
      const forwarded = req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
      if (forwarded) return String(forwarded);
    }
    return req.socket.remoteAddress || '';
  }
  // Counted before the password is checked, so parallel guesses cannot slip by.
  function takeAttempt(ip) {
    const time = now();
    if (time - total.since > WINDOW_MS) total = { count: 0, since: time };
    for (const [key, entry] of failures) if (time - entry.since > WINDOW_MS) failures.delete(key);
    const entry = failures.get(ip) || { count: 0, since: time };
    if (entry.count >= MAX_FAILURES_PER_IP || total.count >= MAX_FAILURES_TOTAL) return false;
    entry.count++; total.count++; failures.set(ip, entry);
    return true;
  }

  function page(res, status, html, headers = {}) {
    res.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'", ...headers,
    });
    res.end(html);
  }
  function json(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }
  function redirect(res, location, headers = {}) { res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', ...headers }); res.end(); }

  function readForm(req) {
    return new Promise((resolve, reject) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; if (body.length > 4096) { reject(new Error('too large')); req.destroy(); } });
      req.on('end', () => resolve(new URLSearchParams(body)));
      req.on('error', reject);
    });
  }

  async function login(req, res) {
    if (!sameOrigin(req)) return page(res, 403, loginPage('Origine refusée.'));
    const form = await readForm(req);
    const ip = address(req);
    if (!takeAttempt(ip)) return page(res, 429, loginPage('Trop d’essais. Réessayez dans 15 minutes.'), { 'Retry-After': '900' });
    if (!(await checkPassword(form.get('password') || '', password))) return page(res, 401, loginPage('Mot de passe incorrect.'));
    const entry = failures.get(ip);
    if (entry) { total.count = Math.max(0, total.count - entry.count); failures.delete(ip); }
    const token = openSession();
    return redirect(res, '/', { 'Set-Cookie': cookie(req, token, SESSION_MS / 1000) });
  }

  function relay(req, res, url, session) {
    const headers = {};
    for (const name of ['accept', 'content-type', 'content-length', 'range', 'if-modified-since', 'if-none-match', 'x-opale']) {
      if (req.headers[name] !== undefined) headers[name] = req.headers[name];
    }
    headers.host = `127.0.0.1:${opale.port}`;
    headers.cookie = `opale_ui=${opale.uiToken}`;
    const upstream = http.request({ host: '127.0.0.1', port: opale.port, method: req.method, path: url.pathname + url.search, headers }, (reply) => {
      const out = { ...reply.headers };
      delete out['set-cookie']; // the inner token never reaches the browser
      res.writeHead(reply.statusCode, out);
      reply.pipe(res);
    });
    upstream.on('error', () => { if (!res.headersSent) json(res, 502, { error: 'Opale ne répond pas.' }); else res.destroy(); });
    session.streams.add(res);
    // An open event stream means a page is on screen on that device.
    const listening = url.pathname === '/api/events';
    if (listening) { session.live.add(res); onDevices(); }
    res.on('close', () => {
      session.streams.delete(res); upstream.destroy();
      if (listening) { session.live.delete(res); onDevices(); }
    });
    req.pipe(upstream);
  }

  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    if (!plain(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    if (!String(req.url).startsWith('/')) return json(res, 400, { error: 'Requête refusée.' });
    const url = new URL(`http://gateway${req.url}`);
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch { return json(res, 400, { error: 'Adresse invalide.' }); }

    if (key && pathname.startsWith('/connect/')) {
      const given = Buffer.from(pathname.slice('/connect/'.length)); const wanted = Buffer.from(key);
      if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) return page(res, 403, SCAN_PAGE);
      // Scanning again from the same device reuses its session.
      const token = currentSession(req)?.token || openSession();
      return redirect(res, '/', { 'Set-Cookie': cookie(req, token, SESSION_MS / 1000), 'Referrer-Policy': 'no-referrer' });
    }
    if (!key && pathname === '/web/login') return req.method === 'POST' ? login(req, res) : page(res, 200, loginPage());

    const session = currentSession(req);
    if (!session) {
      if (pathname.startsWith('/api/')) return json(res, 401, { error: 'Session expirée : rechargez la page.', code: 'unauthorized' });
      return req.method === 'GET' ? page(res, 200, key ? SCAN_PAGE : loginPage()) : json(res, 401, { error: 'Authentification requise.' });
    }

    if (pathname === '/web/logout') {
      if (req.method !== 'POST') return page(res, 200, LOGOUT_PAGE);
      if (!sameOrigin(req)) return json(res, 403, { error: 'Origine refusée.' });
      endSession(session.token);
      return redirect(res, '/web/login', { 'Set-Cookie': cookie(req, '', 0) });
    }

    const reading = req.method === 'GET' || req.method === 'HEAD';
    if (!reading && !sameOrigin(req)) return json(res, 403, { error: 'Origine refusée.' });
    if (key && IGNORED_FOR_DEVICES.has(`${req.method} ${pathname}`)) { req.resume(); return json(res, 200, { ok: true }); }
    if (pathname.startsWith('/api/')) {
      if (!ALLOWED_API.has(`${req.method} ${pathname}`)) return json(res, 403, { error: 'Indisponible dans la version web : faites-le depuis l’application sur ordinateur.', code: 'web-disabled' });
    } else if (!reading || pathname === '/mcp' || pathname.startsWith('/oauth/')) {
      return json(res, 404, { error: 'Introuvable.' });
    }
    return relay(req, res, url, session);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) json(res, 500, { error: 'Erreur interne.' }); else res.destroy(); });
  });
  server.devices = () => [...sessions.values()].filter((session) => session.live.size).length;
  return server;
}

module.exports = { createGateway, hashPassword, checkPassword, MIN_PASSWORD, ALLOWED_API };
