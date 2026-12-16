import { h, promptText, reportError, toast } from './core.js';
import { colorPickerUi } from './color-picker.js';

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

export async function saveAsPalette(colors, defaultName = 'Palette extraite') {
  const hexList = (colors || []).map((c) => (typeof c === 'string' ? c : c?.hex)).filter(Boolean);
  if (!hexList.length) {
    toast('Aucune couleur à enregistrer.', { kind: 'error' });
    return null;
  }
  const name = await promptText({
    title: 'Enregistrer comme palette',
    label: 'Nom de la palette',
    value: defaultName,
    confirm: 'Enregistrer',
  });
  if (!name) return null;
  try {
    return await colorPickerUi.savePaletteFromColors(name, hexList);
  } catch (error) {
    reportError(error);
    return null;
  }
}

export function savePaletteButton(colors, defaultName = 'Palette extraite') {
  return h('button.btn.small', {
    type: 'button',
    onClick: () => saveAsPalette(colors, defaultName),
  }, 'Enregistrer comme palette');
}
