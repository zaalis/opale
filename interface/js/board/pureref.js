import { api, app, fileUrl, h, Meta, openModal, toast } from '../core.js';
import { uploadFile } from '../editing.js';

const Board = window.OpaleBoard;
const limit = 40 * 1024 * 1024;
const mime = 'application/octet-stream';
export const isPureRef = name => /\.pur$/i.test(name);

export async function importPureRef(ui, file, at, options) {
  const { view } = ui;
  if (file.size > limit) throw new Error('Le fichier PureRef dépasse 40 Mo.');
  const scene = await api('/api/pureref/import', { method: 'POST', body: file, raw: true });
  if (!scene.elements.length) throw new Error('Ce fichier PureRef ne contient aucune image intégrée ni texte pris en charge.');
  const center = Board.union(scene.elements);
  const paths = new Map();
  const elements = [];
  for (const { asset, name, text, color, opacity, ...shape } of scene.elements) {
    if (view.readOnly || !view.el.isConnected) return false;
    shape.x += at.x - center.x - center.w/2;
    shape.y += at.y - center.y - center.h/2;
    if (asset === undefined) {
      const textColor = /^#[0-9a-f]{8}$/i.test(color) ? '#' + color.slice(3) : color;
      elements.push(Board.create('text', { ...shape, data: { text }, style: { color: textColor || '' } }));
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

async function imageAsPng(el) {
  const img = new Image();
  img.src = fileUrl(el.data.file);
  try { await img.decode(); }
  catch { throw new Error(`Impossible de lire l’image « ${Meta.baseName(el.data.file)} ».`); }
  const ratio = Math.min(el.w / img.naturalWidth, el.h / img.naturalHeight);
  const scale = Math.min(1, 4096 * ratio / Math.max(el.w, el.h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(el.w / ratio * scale));
  canvas.height = Math.max(1, Math.round(el.h / ratio * scale));
  const width = img.naturalWidth * scale, height = img.naturalHeight * scale;
  canvas.getContext('2d').drawImage(img, (canvas.width - width)/2, (canvas.height - height)/2, width, height);
  return canvas.toDataURL('image/png').split(',')[1];
}

export function openPureRefExport(view) {
  if (view.editing) view.finishEdit(true);
  const visible = view.doc.elements.filter(el => view.layer(el.layer)?.visible !== false);
  const supported = visible.filter(el => el.kind === 'image' && el.data.file ||
    el.kind === 'text' && el.data.text || el.kind === 'sticky' && el.data.text && !view.doc.settings.privateMode);
  if (!supported.length) return toast('Aucune image ni texte visible à exporter vers PureRef.', { kind: 'error' });
  const order = new Map(view.doc.layers.map((layer, index) => [layer.id, index]));
  supported.sort((a, b) => (order.get(a.layer) ?? 0) - (order.get(b.layer) ?? 0));
  const name = (Meta.stem(view.path).replace(/[<>:"|?*\\/\x00-\x1f]/g, '-').replace(/[. ]+$/, '') || 'Moodboard') + '.pur';
  const status = h('p', { role: 'status' });
  const save = h('button.btn.primary', { type: 'button', onClick: async () => {
    save.disabled = true;
    try {
      let handle;
      if (typeof window.showSaveFilePicker === 'function' && !window.chrome?.webview) {
        handle = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'Scène PureRef', accept: { [mime]: ['.pur'] } }] });
      }
      status.textContent = 'Préparation de la scène…';
      const elements = [];
      let size = 0;
      for (const el of supported) {
        const { x, y, w, h, rotation, locked } = el;
        const shape = { x, y, w, h, rotation, locked };
        const data = el.kind === 'image'
          ? { name: Meta.stem(el.data.file), png: await imageAsPng(el), opacity: el.style.opacity }
          : { text: el.data.text, color: el.style.color };
        const element = { ...shape, ...data };
        size += new Blob([JSON.stringify(element)]).size + 1;
        if (size > limit - 100) throw new Error('L’export PureRef dépasse 40 Mo. Réduisez le nombre ou la taille des images.');
        elements.push(element);
      }
      const response = await fetch('/api/pureref/export', { method: 'POST', headers: { 'X-Opale': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ elements }) });
      if (!response.ok) throw new Error((await response.json()).error || 'Échec de l’export PureRef.');
      const blob = await response.blob();
      if (handle) {
        const output = await handle.createWritable();
        try { await output.write(blob); await output.close(); }
        catch (error) { await output.abort().catch(() => {}); throw error; }
      } else {
        const url = URL.createObjectURL(blob);
        h('a', { href: url, download: name }).click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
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
    body: h('div.form', h('p', `${supported.length} image(s) et texte(s) dans ${name}.`),
      omitted ? h('p', `${omitted} autre(s) élément(s) du moodboard seront ignorés.`) : null,
      h('p', 'Les images restent séparées. Les textes sont exportés sans leur mise en forme Opale.'), status),
    footer: [save],
  });
}
