'use strict';
const { VaultError } = require('./vault');
const API = 'https://www.googleapis.com/drive/v3/files/';

function documentId(value) {
  const raw = String(value || '').trim();
  if (/^[A-Za-z0-9_-]{10,200}$/.test(raw)) return raw;
  let url;
  try { url = new URL(raw); } catch { throw new VaultError('Collez un lien Google Docs valide.', 400, 'google-doc-link'); }
  const match = url.protocol === 'https:' && url.hostname === 'docs.google.com' && /^\/document\/d\/([A-Za-z0-9_-]{10,200})(?:\/|$)/.exec(url.pathname);
  if (!match || url.username || url.password) throw new VaultError('Collez un lien de document provenant de docs.google.com.', 400, 'google-doc-link');
  return match[1];
}

async function importGoogleDoc(account, vault, link, guard = () => true) {
  if (!account.connected) throw new VaultError('Connectez votre compte Google dans Paramètres → Intégrations.', 401, 'google-auth');
  const id = documentId(link);
  const base = `${API}${encodeURIComponent(id)}`;
  const info = await (await account.request(`${base}?fields=id,name,mimeType`)).json();
  if (info.id !== id || info.mimeType !== 'application/vnd.google-apps.document') throw new VaultError('Ce fichier n’est pas un document Google Docs accessible.', 400, 'google-doc-type');
  const response = await account.request(`${base}/export?mimeType=text%2Fplain`);
  if (Number(response.headers.get('content-length') || 0) > 10 * 1024 * 1024) throw new VaultError('Ce document dépasse la limite de 10 Mo.', 413, 'google-doc-size');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 10 * 1024 * 1024) throw new VaultError('Ce document dépasse la limite de 10 Mo.', 413, 'google-doc-size');
  if (!guard()) throw new VaultError('Le coffre a changé pendant l’import. Réessayez.', 409, 'google-doc-vault');
  let name = String(info.name || 'Document Google').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 70) || 'Document Google';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = `Google ${name}`;
  const target = vault.uniquePath('Imports Google Docs', name, 'md');
  vault.write(target, bytes.toString('utf8'), { createOnly: true });
  return { path: target, title: info.name || name };
}
module.exports = { documentId, importGoogleDoc };
