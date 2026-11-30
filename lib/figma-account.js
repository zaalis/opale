'use strict';
const crypto = require('crypto');
const path = require('path');
const appdata = require('./appdata');
const storage = require('./miro-credentials');
const { VaultError } = require('./vault');
const RELAY = 'https://opale-auth.boquelbryan6.workers.dev';
const CLIENT_ID = 'wv20eeXwS9AGCk3pJmZ77O';
const REDIRECT = `${RELAY}/figma/callback`;
class FigmaAccount {
  constructor(options = {}) {
    this.store = options.storage || storage; this.fetch = options.fetch || fetch;
    this.file = options.file || path.join(appdata.homeDir(), 'figma.json');
    try { this.data = this.store.load(this.file); } catch { this.data = {}; }
    this.pending = null; this.refreshing = null; this.generation = 0; this.lastError = '';
  }
  info() { return { connected: !!this.data.accessToken, pending: !!this.pending && Date.now() - this.pending.at < 900000, error: this.lastError }; }
  beginAuth(port) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new VaultError('Port local Figma invalide.', 400, 'figma-port');
    const state = `${crypto.randomBytes(32).toString('hex')}.${port}`;
    const verifier = crypto.randomBytes(48).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    this.pending = { state, verifier, at: Date.now(), generation: this.generation }; this.lastError = '';
    return `https://www.figma.com/oauth?${new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: REDIRECT, scope: 'file_content:read', state, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256' })}`;
  }
  async finishAuth(query) {
    const pending = this.pending; const state = String(query.state || '');
    if (!pending || Date.now() - pending.at > 900000) throw new VaultError('La connexion Figma a expiré. Réessayez.', 400, 'figma-expired');
    if (!/^[a-f0-9]{64}\.\d{1,5}$/.test(state) || state.length !== pending.state.length || !crypto.timingSafeEqual(Buffer.from(state), Buffer.from(pending.state))) throw new VaultError('La réponse Figma ne correspond pas à votre demande.', 400, 'figma-state');
    this.pending = null;
    if (!query.code || typeof query.code !== 'string') throw new VaultError('Figma n’a pas fourni de code de connexion.', 400, 'figma-code');
    const tokens = await this.token({ grant_type: 'authorization_code', code: query.code, code_verifier: pending.verifier });
    if (pending.generation !== this.generation) throw new VaultError('La connexion Figma a changé.', 409, 'figma-changed');
    this.saveTokens(tokens); this.generation++; this.lastError = ''; return this.info();
  }
  async token(body) {
    let response; try { response = await this.fetch(`${RELAY}/figma/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(30000) }); }
    catch { throw new VaultError('Le service de connexion Figma est injoignable.', 503, 'figma-offline'); }
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || typeof data.access_token !== 'string' || !data.access_token) throw new VaultError('Connexion Figma refusée ou service non configuré. Réessayez.', 401, 'figma-auth');
    return data;
  }
  saveTokens(tokens) {
    const expires = Number(tokens.expires_in || 0);
    if (!Number.isFinite(expires) || expires < 0) throw new VaultError('Durée de connexion Figma invalide.', 502, 'figma-data');
    const next = { accessToken: tokens.access_token, refreshToken: tokens.refresh_token || this.data.refreshToken || '', until: expires ? Date.now() + expires * 1000 - 60000 : 0 };
    this.store.save(this.file, next); this.data = next;
  }
  async accessToken() {
    if (!this.data.accessToken) throw new VaultError('Connectez votre compte Figma.', 401, 'figma-auth');
    if (!this.data.until || Date.now() < this.data.until) return this.data.accessToken;
    if (!this.data.refreshToken) throw new VaultError('La connexion Figma a expiré. Reconnectez-vous.', 401, 'figma-auth');
    if (!this.refreshing) { const generation = this.generation; this.refreshing = this.token({ grant_type: 'refresh_token', refresh_token: this.data.refreshToken }).then(tokens => { if (generation !== this.generation) throw new VaultError('Connexion Figma modifiée.', 409, 'figma-changed'); this.saveTokens(tokens); return this.data.accessToken; }).finally(() => { this.refreshing = null; }); }
    return this.refreshing;
  }
  disconnect() { this.store.save(this.file, {}); this.data = {}; this.pending = null; this.generation++; return this.info(); }
}
module.exports = { FigmaAccount };
