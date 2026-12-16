import { api, app, fileUrl, h, Meta, openModal, toast } from '../core.js';
import { uploadFile } from '../editing.js';
import { annotationNotes, hasNote, noteFor } from './pureref-notes.js';

const Board = window.OpaleBoard;
const limit = 300 * 1024 * 1024;              // import
const exportLimit = 1536 * 1024 * 1024;       // export, sent as raw bytes
const mime = 'application/octet-stream';
export const isPureRef = name => /\.pur$/i.test(name);

export async function importPureRef(ui, file, at, options) {
  const { view } = ui;
  if (file.size > limit) throw new Error('Le fichier PureRef dépasse 300 Mo.');
  const scene = await api('/api/pureref/import', { method: 'POST', body: file, raw: true });
  if (!scene.elements.length) throw new Error('Ce fichier PureRef ne contient aucune image intégrée ni texte pris en charge.');
  const center = Board.union(scene.elements);
  const paths = new Map();
  const elements = [];
  for (const { asset, name, text, color, opacity, fontSize, ...shape } of scene.elements) {
    if (view.readOnly || !view.el.isConnected) return false;
    shape.x += at.x - center.x - center.w/2;
    shape.y += at.y - center.y - center.h/2;
    if (asset === undefined) {
      const textColor = /^#[0-9a-f]{8}$/i.test(color) ? '#' + color.slice(3) : color;
      elements.push(Board.create('text', { ...shape, data: { text }, style: { color: textColor || '', ...(fontSize ? { fontSize } : {}) } }));
      continue;
    }
    if (!paths.has(asset)) {
      const { bytes, ext } = scene.assets[asset];
      const imageName = (name || Meta.stem(file.name)).replace(/[<>:"|?*\\/\x00-\x1f]/g, '-').slice(0, 96);
      const data = Uint8Array.from(atob(bytes), char => char.charCodeAt(0));
      const path = await uploadFile(new File([data], `${imageName}.${ext}`), view.path);
      await app.workspace.waitFor(path);
      paths.set(asset, path);
    }
    elements.push(Board.create('image', { ...shape, style: { radius: 0, opacity: opacity ?? 1 }, data: { file: paths.get(asset), alt: name || '' } }));
  }
  if (view.readOnly || !view.el.isConnected) return false;
  ui.addElements(elements, options);
  const details = [];
  if (scene.skipped) details.push(`${scene.skipped} élément(s) ignoré(s)`);
  if (scene.simplified) details.push(`${scene.simplified} image(s) avec transformations simplifiées`);
  toast(`PureRef : ${elements.length} élément(s) importé(s)${details.length ? ' · ' + details.join(' · ') : ''}.`, { duration: 7500 });
  return true;
}

// EXIF rotation of a JPEG (1 = stored the way it is shown).
function jpegOrientation(bytes) {
  const view = new DataView(bytes.buffer);
  for (let pos = 2; pos + 4 < bytes.length && bytes[pos] === 0xff;) {
    const marker = bytes[pos + 1];
    const size = view.getUint16(pos + 2);
    if (marker === 0xe1 && view.getUint32(pos + 4) === 0x45786966) {
      const tiff = pos + 10;
      const little = view.getUint16(tiff) === 0x4949;
      const directory = tiff + view.getUint32(tiff + 4, little);
      const count = view.getUint16(directory, little);
      for (let i = 0; i < count; i++) {
        const entry = directory + 2 + i * 12;
        if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little);
      }
      return 1;
    }
    if (marker === 0xda) break;
    pos += 2 + size;
  }
  return 1;
}

/**
 * The bytes to embed for an image element. PNG and JPEG files go in untouched
 * (no quality loss, no size blow-up); anything else is redrawn.
 */
async function imageFile(el) {
  const unreadable = () => new Error(`Impossible de lire l’image « ${Meta.baseName(el.data.file)} ».`);
  const response = await fetch(fileUrl(el.data.file));
  if (!response.ok) throw unreadable();
  const blob = await response.blob();
  const head = new Uint8Array(await blob.slice(0, 256 * 1024).arrayBuffer());
  const png = head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
  const jpeg = head[0] === 0xff && head[1] === 0xd8;
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    try { await img.decode(); } catch { throw unreadable(); }
    const nw = img.naturalWidth || el.w, nh = img.naturalHeight || el.h;
    const sameShape = Math.abs((el.w / el.h) / (nw / nh) - 1) < 0.01;
    let upright = true;
    try { upright = !jpeg || jpegOrientation(head) === 1; } catch { upright = false; }
    if ((png || jpeg) && upright && sameShape && nw <= 16384 && nh <= 16384) return blob;
    const ratio = Math.min(el.w / nw, el.h / nh);
    const scale = Math.min(1, 8192 * ratio / Math.max(el.w, el.h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(el.w / ratio * scale));
    canvas.height = Math.max(1, Math.round(el.h / ratio * scale));
    const width = nw * scale, height = nh * scale;
    canvas.getContext('2d').drawImage(img, (canvas.width - width)/2, (canvas.height - height)/2, width, height);
    const type = jpeg && sameShape ? 'image/jpeg' : 'image/png';
    const redrawn = await new Promise(resolve => canvas.toBlob(resolve, type, 0.95));
    if (!redrawn) throw unreadable();
    return redrawn;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Moodboard elements PureRef can show: images and everything that carries text. */
function exportable(view) {
  const visible = view.doc.elements.filter(el => view.layer(el.layer)?.visible !== false);
  const supported = visible.filter(el => (el.kind === 'image' ? !!el.data.file : hasNote(el, view)));
  const order = new Map(view.doc.layers.map((layer, index) => [layer.id, index]));
  supported.sort((a, b) => (order.get(a.layer) ?? 0) - (order.get(b.layer) ?? 0));
  return { visible, supported };
}

/** The export request: a JSON list of elements followed by the image files. */
export async function buildPureRefRequest(view, supported = exportable(view).supported, progress = () => {}) {
  const elements = [];
  const blobs = [];
  const seen = new Map();
  let size = 0;
  for (const [index, el] of supported.entries()) {
    progress(index + 1, supported.length);
    const { x, y, w, h, rotation, locked } = el;
    const box = { x, y, w, h, rotation, locked };
    if (el.kind !== 'image') {
      const note = await noteFor(el, view, box);
      if (note) elements.push(note);
      continue;
    }
    const key = `${el.data.file}|${(w / h).toFixed(3)}`;
    if (!seen.has(key)) {
      const blob = await imageFile(el);
      size += blob.size;
      if (size > exportLimit) throw new Error('Les images de ce moodboard dépassent 1,5 Go : exportez-le en deux fois.');
      seen.set(key, blobs.push(blob) - 1);
    }
    elements.push({ ...box, name: Meta.stem(el.data.file), blob: seen.get(key), opacity: el.style.opacity });
    elements.push(...annotationNotes(el));
  }
  const header = new TextEncoder().encode(JSON.stringify({ elements, sizes: blobs.map(blob => blob.size) }));
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, header.length, true);
  return new Blob([length, header, ...blobs], { type: mime });
}

export function openPureRefExport(view) {
  if (view.editing) view.finishEdit(true);
  const { visible, supported } = exportable(view);
  if (!supported.length) return toast('Aucune image ni texte visible à exporter vers PureRef.', { kind: 'error' });
  const name = (Meta.stem(view.path).replace(/[<>:"|?*\\/\x00-\x1f]/g, '-').replace(/[. ]+$/, '') || 'Moodboard') + '.pur';
  const status = h('p', { role: 'status' });
  const save = h('button.btn.primary', { type: 'button', onClick: async () => {
    save.disabled = true;
    try {
      let handle;
      if (typeof window.showSaveFilePicker === 'function' && !window.chrome?.webview) {
        handle = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'Scène PureRef', accept: { [mime]: ['.pur'] } }] });
      }
      const body = await buildPureRefRequest(view, supported, (done, total) => { status.textContent = `Préparation de la scène… ${done}/${total}`; });
      status.textContent = 'Écriture du fichier .pur…';
      const response = await fetch('/api/pureref/export', { method: 'POST', headers: { 'X-Opale': '1', 'Content-Type': mime }, body });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Échec de l’export PureRef.');
      const blob = await response.blob();
      if (handle) {
        const output = await handle.createWritable();
        try { await output.write(blob); await output.close(); }
        catch (error) { await output.abort().catch(() => {}); throw error; }
      } else {
        const url = URL.createObjectURL(blob);
        h('a', { href: url, download: name }).click();
        setTimeout(() => URL.revokeObjectURL(url), 120000);
      }
      modal.close();
      toast(`Scène PureRef exportée : ${name}`);
    } catch (error) {
      status.textContent = error.name === 'AbortError' ? '' : error.message;
    } finally { save.disabled = false; }
  } }, 'Enregistrer sous…');
  const omitted = visible.length - supported.length;
  const modal = openModal({
    title: 'Exporter vers PureRef',
    body: h('div.form', h('p', `${supported.length} image(s), note(s) et texte(s) dans ${name}.`),
      omitted ? h('p', `${omitted} élément(s) sans texte (flèches, dessins, autocollants…) seront ignorés.`) : null,
      h('p', 'Les images gardent leur qualité d’origine. Les notes gardent leurs couleurs, leur taille et leurs retours à la ligne.'), status),
    footer: [save],
  });
}
