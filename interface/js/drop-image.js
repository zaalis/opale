// Chrome may provide an image file, or only HTML and a URL.
export function droppedImageUrl(transfer) {
  if (!transfer) return '';
  const uri = (transfer.getData('text/uri-list') || '').split(/\r?\n/).find((line) => line && !line.startsWith('#')) || '';
  const plain = transfer.getData('text/plain').trim();
  const pinImage = [uri, plain].find((url) => /^https:\/\/i\.pinimg\.com\/[\w/%.-]+\.(?:png|jpe?g|gif|webp)(?:[?#][^\s]*)?$/i.test(url));
  if (pinImage) return pinImage;
  const html = transfer.getData('text/html');
  if (html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const src = doc.querySelector('img[src]')?.getAttribute('src') || '';
    if (/^https:\/\//i.test(src)) return src;
  }
  return /^https:\/\//i.test(uri) && /\.(png|jpe?g|gif|webp)(?:[?#]|$)/i.test(uri) ? uri : '';
}
export function mayDropImage(transfer) {
  const types = [...(transfer?.types || [])];
  return types.includes('Files') || types.includes('text/html') || types.includes('text/uri-list');
}
