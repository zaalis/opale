import { toast } from './core.js';

export const Chromatic = window.OpaleChromatic;

export async function colorsFromImage(image) {
  if (!image) throw new Error('L’image est indisponible.');
  const src = image.currentSrc || image.src;
  if (!src) throw new Error('L’image est indisponible.');
  const remote = /^https?:/.test(src) && new URL(src).origin !== location.origin;
  let sample = image;
  if (remote || !image.complete || !image.naturalWidth) {
    // Force an eager load for lazy images and require CORS for remote sources.
    sample = new Image();
    if (remote) sample.crossOrigin = 'anonymous';
    await new Promise((resolve, reject) => {
      sample.onload = resolve;
      sample.onerror = () => reject(new Error('Impossible de lire l’image. Importez-la dans le coffre si elle vient d’un site externe.'));
      sample.src = src;
    });
  }
  const scale = Math.min(1, 144 / Math.max(sample.naturalWidth, sample.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sample.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(sample.naturalHeight * scale));
  const ctx = canvas.getContext('2d');
  ctx.drawImage(sample, 0, 0, canvas.width, canvas.height);
  const colors = Chromatic.extract(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
  if (!colors.length) throw new Error('Cette image ne contient aucun pixel visible.');
  return colors;
}

export async function copyColors(colors) {
  try {
    await navigator.clipboard.writeText(Chromatic.summary(colors));
    toast('Couleurs copiées.');
  } catch { toast('Impossible de copier les couleurs.', { kind: 'error' }); }
}
