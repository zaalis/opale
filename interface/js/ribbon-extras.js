import { app, h, openModal, reportError } from './core.js';
import { uploadFile } from './editing.js';

// The drawing is saved as an ordinary image attachment in the note's vault.
export function drawInNote(view) {
  const canvas = h('canvas.ribbon-canvas', { width: 900, height: 460, 'aria-label': 'Zone de dessin' });
  const context = canvas.getContext('2d');
  const color = h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(app.settings.accent || '') ? app.settings.accent : '#fbbf24', 'aria-label': 'Couleur du crayon' });
  const width = h('input', { type: 'range', min: 1, max: 24, value: 4, 'aria-label': 'Épaisseur du crayon' });
  let drawing = false, dirty = false;
  const point = event => { const r = canvas.getBoundingClientRect(); return [(event.clientX-r.left)*canvas.width/r.width, (event.clientY-r.top)*canvas.height/r.height]; };
  canvas.addEventListener('pointerdown', event => { if (event.button !== 0) return; drawing = true; dirty = true; canvas.setPointerCapture(event.pointerId); const [x,y] = point(event); context.beginPath(); context.moveTo(x,y); });
  canvas.addEventListener('pointermove', event => { if (!drawing) return; const [x,y] = point(event); context.strokeStyle = color.value; context.lineWidth = Number(width.value); context.lineCap = 'round'; context.lineJoin = 'round'; context.lineTo(x,y); context.stroke(); });
  for (const name of ['pointerup','pointercancel','lostpointercapture']) canvas.addEventListener(name, () => { drawing = false; });
  const clear = h('button.btn', { type: 'button', onClick: () => { context.clearRect(0,0,canvas.width,canvas.height); dirty = false; } }, 'Effacer');
  const insert = h('button.btn.primary', { type: 'button', onClick: () => {
    if (!dirty) return;
    insert.disabled = true;
    canvas.toBlob(async blob => {
      try {
        if (!blob) throw Error('Impossible de créer le dessin.');
        const file = new File([blob], `Dessin-${Date.now()}.png`, { type: 'image/png' });
        const path = await uploadFile(file, view.path);
        await view.insertAttachments([path], { files: [file] });
        modal.close();
      } catch (error) { insert.disabled = false; reportError(error); }
    }, 'image/png');
  } }, 'Insérer dans la note');
  const modal = openModal({ title: 'Dessiner', body: h('div.ribbon-draw', h('div.ribbon-draw-controls', h('label', 'Couleur ', color), h('label', 'Épaisseur ', width)), canvas), footer: [clear, insert] });
}

// CSV import deliberately supports quoted fields and line breaks; preview and
// export never send messages or change the source note.
export function parseRecipients(text) {
  text = text.replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/,1)[0];
  const separator = (first.match(/;/g)||[]).length > (first.match(/,/g)||[]).length ? ';' : ',';
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i=0; i<text.length; i++) {
    const c=text[i];
    if (c==='"') { if (quoted && text[i+1]==='"') { cell+='"'; i++; } else quoted=!quoted; }
    else if (!quoted && c===separator) { row.push(cell); cell=''; }
    else if (!quoted && (c==='\n' || c==='\r')) { if (c==='\r' && text[i+1]==='\n') i++; row.push(cell); if (row.some(value => value.trim())) rows.push(row); row=[]; cell=''; }
    else cell+=c;
  }
  if (quoted) throw Error('Le fichier CSV contient une cellule entre guillemets non refermée.');
  row.push(cell); if (row.some(value => value.trim())) rows.push(row);
  const headers=(rows.shift()||[]).map(value=>value.trim());
  if (!headers.length || headers.some(value=>!value) || new Set(headers).size!==headers.length) throw Error('La première ligne doit contenir des noms de colonnes uniques.');
  return rows.map(row => Object.fromEntries(headers.map((key,i)=>[key,row[i] || ''])));
}

export function mailMerge(view) {
  const input=h('input', { type:'file', accept:'.csv,text/csv', 'aria-label':'Fichier CSV des destinataires' });
  const status=h('p', 'Choisissez un CSV. Utilisez {{NomDeColonne}} dans la note.');
  const preview=h('pre.ribbon-merge-preview'); let output='';
  input.addEventListener('change', async () => {
    try {
      if (!input.files.length) return;
      const recipients=parseRecipients(await input.files[0].text());
      if (!recipients.length) throw Error('Le fichier ne contient aucun destinataire.');
      const template=view.content;
      output=recipients.map(row=>template.replace(/\\?\{\\?\{\s*([^{}\\]+?)\s*\\?\}\\?\}/g, (original,key)=>Object.hasOwn(row,key) ? row[key] : original)).join('\n\n---\n\n');
      preview.textContent=output.slice(0,5000); status.textContent=`${recipients.length} document(s) préparé(s). Vérifiez les champs et l’aperçu avant d’exporter.`; download.disabled=false;
    } catch (error) { output=''; preview.textContent=''; status.textContent=error.message; download.disabled=true; }
  });
  const download=h('button.btn.primary',{type:'button',disabled:true,onClick:()=>{ const url=URL.createObjectURL(new Blob([output],{type:'text/markdown;charset=utf-8'})); const a=h('a',{href:url,download:'publipostage.md'}); a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000); }},'Exporter les documents');
  openModal({title:'Publipostage depuis un CSV',body:h('div.ribbon-merge',input,status,preview),footer:[download]});
}
