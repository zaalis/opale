'use strict';
const { VaultError } = require('./vault');
const media = require('./miro-media');

function figmaKey(value) {
  let url; try { url = new URL(String(value || '').trim()); } catch { throw new VaultError('Collez un lien Figma valide.', 400, 'figma-link'); }
  const match = url.protocol === 'https:' && ['figma.com', 'www.figma.com'].includes(url.hostname) && /^\/(?:file|design|board)\/([A-Za-z0-9]+)(?:\/|$)/.exec(url.pathname);
  if (!match || url.username || url.password) throw new VaultError('Collez un lien de fichier provenant de figma.com.', 400, 'figma-link');
  return match[1];
}

async function importFigmaPreview(vault, link, token, guard = () => true, options = {}) {
  const key = figmaKey(link);
  if (!token || typeof token !== 'string' || token.length > 4096 || /\s/.test(token)) throw new VaultError('Renseignez un jeton Figma personnel avec accès en lecture.', 400, 'figma-token');
  let res;
  try { res = await (options.fetch || fetch)(`https://api.figma.com/v1/files/${encodeURIComponent(key)}?depth=1`, { headers: options.oauth ? { Authorization: `Bearer ${token}` } : { 'X-Figma-Token': token }, redirect: 'error', signal: AbortSignal.timeout(30000) }); }
  catch { throw new VaultError('Figma est injoignable. Réessayez.', 503, 'figma-offline'); }
  if (!res.ok) throw new VaultError(`Figma refuse l’accès au fichier (HTTP ${res.status}). Vérifiez le jeton et les permissions du fichier.`, res.status === 429 ? 429 : 403, 'figma-access');
  const data = await res.json();
  if (typeof data.thumbnailUrl !== 'string') throw new VaultError('Figma ne fournit pas d’aperçu pour ce fichier.', 502, 'figma-preview');
  const bytes = await (options.download || media.download)(data.thumbnailUrl);
  const ext = media.imageExtension(bytes);
  if (!ext) throw new VaultError('L’aperçu Figma n’est pas une image reconnue.', 502, 'figma-preview');
  if (!guard()) throw new VaultError('Le coffre a changé pendant l’import. Réessayez.', 409, 'figma-vault');
  let name = String(data.name || 'Fichier Figma').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 70) || 'Fichier Figma';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = `Figma ${name}`;
  const target = vault.uniquePath('Imports Figma', name, ext);
  vault.writeBinary(target, bytes);
  return { path: target, title: data.name || name };
}
module.exports = { figmaKey, importFigmaPreview };
