'use strict';

// « Connecter un appareil » : opens Opale to the home network for the phones
// and tablets that scan the QR code, until the user stops it.
const os = require('os');
const crypto = require('crypto');
const { createGateway } = require('../web/gateway.js');
const QRCode = require('./vendor/qrcode/core/qrcode.js');

const DEFAULT_PORT = 27186;
// Adapters that a phone can never reach.
const VIRTUAL = /vethernet|vmware|virtualbox|vbox|wsl|docker|hyper-v|loopback|bluetooth|proton|wireguard|openvpn|\btun\d|\btap/i;

// Addresses a phone may use, the most likely one first.
function reachableAddresses(interfaces = os.networkInterfaces()) {
  const found = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const { address, family, internal } of entries || []) {
      if (internal || (family !== 'IPv4' && family !== 4)) continue;
      const [a, b] = address.split('.').map(Number);
      const tailscale = a === 100 && b >= 64 && b <= 127;
      const home = (a === 192 && b === 168) || a === 10 || (a === 172 && b >= 16 && b <= 31);
      if (!tailscale && (!home || VIRTUAL.test(name))) continue;
      const wifi = /wi-?fi|wlan|wireless/i.test(name);
      const rank = tailscale ? 3 : (a === 192 ? 0 : 1) + (wifi ? 0 : 0.5);
      found.push({ address, rank, label: tailscale ? 'Partout (Tailscale)' : `Même réseau (${name})` });
    }
  }
  return found.sort((x, y) => x.rank - y.rank).map(({ address, label }) => ({ address, label }));
}

function qrSvg(text) {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const size = modules.size; const quiet = 4; let d = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (modules.get(y, x)) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
  const full = size + quiet * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges" role="img" aria-label="QR code de connexion"><rect width="${full}" height="${full}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

class PhoneShare {
  /**
   * @param {{port:number, uiToken:string}} opale  the local server being shared
   * @param {(state:{active:boolean, devices:number}) => void} onChange
   */
  constructor(opale, onChange = () => {}, options = {}) {
    this.opale = opale;
    this.onChange = onChange;
    this.port = options.port !== undefined ? options.port : DEFAULT_PORT;
    this.host = options.host || '0.0.0.0';
    this.addresses = options.addresses || (() => reachableAddresses());
    this.server = null; this.key = ''; this.starting = null; this.last = '';
  }

  // Safe to send to every window, connected devices included: no secret here.
  summary() { return { active: !!this.server, devices: this.server ? this.server.devices() : 0 }; }

  // For the computer's own window only: contains the links.
  status() {
    const summary = this.summary();
    if (!this.server) return { ...summary, links: [] };
    const { port } = this.server.address();
    return { ...summary, links: this.addresses().map(({ address, label }) => {
      const url = `http://${address}:${port}/connect/${this.key}`;
      return { label, url, svg: qrSvg(url) };
    }) };
  }

  changed() {
    const summary = this.summary(); const signature = JSON.stringify(summary);
    if (signature === this.last) return;
    this.last = signature;
    this.onChange(summary);
  }

  async start() {
    if (this.server) return this.status();
    if (!this.starting) this.starting = this._start().finally(() => { this.starting = null; });
    await this.starting;
    return this.status();
  }

  async _start() {
    if (!this.addresses().length) {
      const error = new Error('Aucun réseau trouvé. Connectez cet ordinateur au Wi-Fi ou au câble réseau, puis réessayez.');
      error.code = 'no-network';
      throw error;
    }
    this.key = crypto.randomBytes(16).toString('hex');
    const server = createGateway({ opale: this.opale, key: this.key, lan: true, onDevices: () => { if (this.server === server) this.changed(); } });
    const listen = (port) => new Promise((resolve, reject) => {
      const onError = (error) => { server.removeListener('listening', onListening); reject(error); };
      const onListening = () => { server.removeListener('error', onError); resolve(); };
      server.once('error', onError); server.once('listening', onListening);
      server.listen(port, this.host);
    });
    try { await listen(this.port); }
    catch (error) { if (error.code !== 'EADDRINUSE') throw error; await listen(0); }
    this.server = server;
    this.changed();
  }

  async stop() {
    if (this.starting) await this.starting.catch(() => {});
    const server = this.server;
    if (!server) return this.status();
    this.server = null; this.key = '';
    await new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
    this.changed();
    return this.status();
  }
}

module.exports = { PhoneShare, reachableAddresses, qrSvg };
