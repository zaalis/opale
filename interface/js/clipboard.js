// Opale — smart clipboard history UI with type filters, pinning, 1-click
// copy, and insertion into the active note or moodboard.
import { api, app, bus, confirmDialog, debounce, h, icon, iconButton, Meta, openModal, reportError, toast } from './core.js';
import { isRemote } from './remote.js';

const TYPE_LABELS = {
  all: 'Tout',
  pinned: 'Épinglés',
  color: 'Couleurs',
  link: 'Liens',
  code: 'Code',
  image: 'Images',
  text: 'Texte',
};

function clampByte(n) {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((c) => clampByte(c).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function linearToSrgbByte(c) {
  const clamped = Math.max(0, Math.min(1, c));
  const v = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * (clamped ** (1 / 2.4)) - 0.055;
  return clampByte(v * 255);
}

function normalizeBoardColor(raw) {
  const s = String(raw || '').trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
  if (hex) {
    let val = hex[1];
    if (val.length === 3) val = val.split('').map((c) => c + c).join('');
    return `#${val.toUpperCase()}`;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s);
  if (rgb) return rgbToHex(Number(rgb[1]), Number(rgb[2]), Number(rgb[3]));
  const hsl = /^hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%/i.exec(s);
  if (hsl) {
    const h = (((Number(hsl[1]) % 360) + 360) % 360) / 360;
    const sat = Math.max(0, Math.min(100, Number(hsl[2]))) / 100;
    const l = Math.max(0, Math.min(100, Number(hsl[3]))) / 100;
    const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat;
    const p = 2 * l - q;
    const hue2rgb = (t) => {
      const nt = (t + 1) % 1;
      if (nt < 1 / 6) return p + (q - p) * 6 * nt;
      if (nt < 1 / 2) return q;
      if (nt < 2 / 3) return p + (q - p) * (2 / 3 - nt) * 6;
      return p;
    };
    return rgbToHex(hue2rgb(h + 1 / 3) * 255, hue2rgb(h) * 255, hue2rgb(h - 1 / 3) * 255);
  }
  const oklch = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?/i.exec(s);
  if (oklch) {
    const L = oklch[2] === '%' ? Number(oklch[1]) / 100 : Number(oklch[1]);
    const C = Number(oklch[3]);
    const H = (Number(oklch[4]) * Math.PI) / 180;
    const a = C * Math.cos(H);
    const b = C * Math.sin(H);
    const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
    const l = l_ ** 3;
    const m = m_ ** 3;
    const sv = s_ ** 3;
    const rLin = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * sv;
    const gLin = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * sv;
    const bLin = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * sv;
    return rgbToHex(linearToSrgbByte(rLin), linearToSrgbByte(gLin), linearToSrgbByte(bLin));
  }
  return '#FEF08A';
}

function readableOnHex(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#111827';
  const r = parseInt(m[1].slice(0, 2), 16) / 255;
  const g = parseInt(m[1].slice(2, 4), 16) / 255;
  const b = parseInt(m[1].slice(4, 6), 16) / 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.45 ? '#111827' : '#FFFFFF';
}

function formatTime(ts) {
  if (!ts) return '';
  return new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short' }).format(new Date(ts));
}

async function copyItemToSystem(item) {
  try {
    if (item.type === 'image') {
      const response = await fetch(`/api/clipboard/image?id=${encodeURIComponent(item.id)}`);
      if (!response.ok) throw new Error('Image introuvable dans le presse-papiers.');
      const blob = await response.blob();
      if (window.ClipboardItem && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]);
        toast('Image copiée dans le presse-papiers.');
        return;
      }
      throw new Error('Copie d’image directe non prise en charge.');
    }
    await navigator.clipboard.writeText(item.text || '');
    toast('Copié dans le presse-papiers.');
  } catch (error) {
    reportError(error);
  }
}

async function insertItemIntoActiveView(item) {
  const view = app.workspace?.activeView;
  if (!view) {
    toast('Ouvrez une note ou un moodboard pour insérer cet élément.');
    return;
  }

  try {
    if (view.type === 'note') {
      if (view.project?.readOnly) { toast('Cette note est en lecture seule.', { kind: 'error' }); return; }
      if (view.mode === 'reading') view.setMode(view.editMode || 'live');
      if (item.type === 'image') {
        const res = await fetch(`/api/clipboard/image?id=${encodeURIComponent(item.id)}`);
        if (!res.ok) throw new Error('Image introuvable dans le presse-papiers.');
        const blob = await res.blob();
        const ext = (item.mime || 'image/png').split('/')[1]?.replace('jpeg', 'jpg') || 'png';
        const up = await api(`/api/file?name=${encodeURIComponent(`Presse-papiers.${ext}`)}&source=${encodeURIComponent(view.path)}`, {
          method: 'PUT',
          raw: true,
          body: blob,
        });
        await app.workspace?.waitFor?.(up.path);
        await view.insertAttachments([up.path]);
        toast('Image insérée dans la note.');
        return;
      }
      const text = item.type === 'code' && !item.text.trim().startsWith('```')
        ? `\n\`\`\`\n${item.text}\n\`\`\`\n`
        : item.text;
      view.insertText(text);
      toast('Inséré dans la note.');
      return;
    }

    if (view.type === 'board' && window.OpaleBoard) {
      if (view.readOnly) { toast('Ce moodboard est en lecture seule.', { kind: 'error' }); return; }
      const Board = window.OpaleBoard;
      const center = view.viewCenter ? view.viewCenter() : { x: 100, y: 100 };
      let el;
      if (item.type === 'image') {
        const res = await fetch(`/api/clipboard/image?id=${encodeURIComponent(item.id)}`);
        if (!res.ok) throw new Error('Image introuvable dans le presse-papiers.');
        const blob = await res.blob();
        const ext = (item.mime || 'image/png').split('/')[1]?.replace('jpeg', 'jpg') || 'png';
        const up = await api(`/api/file?name=${encodeURIComponent(`Presse-papiers.${ext}`)}&source=${encodeURIComponent(view.path)}`, {
          method: 'PUT',
          raw: true,
          body: blob,
        });
        await app.workspace?.waitFor?.(up.path);
        el = Board.create('image', { x: center.x - 160, y: center.y - 120, data: { file: up.path, alt: item.preview || '' } });
      } else if (item.type === 'color') {
        const fill = normalizeBoardColor(item.text);
        el = Board.create('sticky', { x: center.x - 90, y: center.y - 90, w: 180, h: 180, style: { fill, color: readableOnHex(fill) }, data: { text: item.text.trim() } });
      } else if (item.type === 'link') {
        el = Board.create('link', { x: center.x - 160, y: center.y - 48, data: { url: item.text.trim(), title: item.text.trim() } });
      } else if (item.type === 'code') {
        el = Board.create('code', { x: center.x - 230, y: center.y - 110, data: { code: item.text, lang: 'js' } });
      } else {
        el = Board.create('sticky', { x: center.x - 100, y: center.y - 100, data: { text: item.text } });
      }
      view.ui?.addElements?.([el]);
      toast('Ajouté au moodboard.');
      return;
    }

    toast('La vue active ne permet pas l’insertion directe.');
  } catch (error) {
    reportError(error);
  }
}

export const clipboardUi = {
  _mounted: new Set(),
  _initialized: false,

  init() {
    app.clipboard = this;
    if (this._initialized) return this;
    this._initialized = true;
    if (isRemote) return this;

    // Capture copies made inside Opale directly.
    document.addEventListener('copy', () => {
      const sel = window.getSelection()?.toString() || '';
      if (sel.trim()) this.captureText(sel, 'Opale').catch(() => {});
    });

    // Listen to native Windows clipboard monitor if nativeBridge is present.
    app.nativeBridge?.on?.('clipboard:update', (payload) => {
      if (payload?.kind === 'text' && payload.text) {
        this.captureText(payload.text, 'Système').catch(() => {});
      }
    });

    bus.on('clipboard-changed', () => this.refreshAll());
    return this;
  },

  async captureText(text, source = '') {
    if (!String(text || '').trim()) return null;
    const res = await api('/api/clipboard', { method: 'POST', body: { text, source } });
    this.refreshAll();
    return res.item;
  },

  async captureImageBlob(blob, meta = {}) {
    if (!blob) return null;
    const res = await api(`/api/clipboard?source=${encodeURIComponent(meta.source || '')}&name=${encodeURIComponent(meta.name || '')}`, {
      method: 'POST',
      raw: true,
      body: blob,
    });
    this.refreshAll();
    return res.item;
  },

  refreshAll() {
    for (const entry of [...this._mounted]) {
      if (!entry.el.isConnected) {
        this._mounted.delete(entry);
        continue;
      }
      entry.reload();
    }
  },

  renderInto(container) {
    let filter = 'all';
    let query = '';
    let reloadTicket = 0;

    const root = h('div.ct-clipboard');
    const scheduleReload = debounce(() => reload(), 180);
    const searchInput = h('input.text-input.small', {
      type: 'search',
      placeholder: 'Filtrer le presse-papiers…',
      'aria-label': 'Filtrer le presse-papiers',
      onInput: () => { query = searchInput.value; scheduleReload(); },
    });

    const addFromSystemBtn = h('button.btn.small', {
      type: 'button',
      title: 'Lire le presse-papiers système',
      onClick: async () => {
        try {
          const text = await navigator.clipboard.readText();
          if (!text.trim()) { toast('Le presse-papiers texte est vide.'); return; }
          await this.captureText(text, 'Presse-papiers');
          toast('Capturé depuis le presse-papiers.');
        } catch {
          toast('Autorisez la lecture du presse-papiers ou collez avec Ctrl+V.', { kind: 'error' });
        }
      },
    }, 'Capturer');

    const clearBtn = iconButton('trash', 'Vider les éléments non épinglés', async () => {
      const ok = await confirmDialog({
        title: 'Vider le presse-papiers',
        message: 'Supprimer tous les éléments non épinglés de l’historique du presse-papiers ?',
        confirm: 'Vider',
        danger: true,
      });
      if (!ok) return;
      try {
        await api('/api/clipboard/clear', { method: 'POST', body: { includePinned: false } });
        reload();
      } catch (error) { reportError(error); }
    });

    const filtersBar = h('div.ct-filter-chips');
    const listEl = h('div.ct-clipboard-list');

    const drawFilters = () => {
      filtersBar.replaceChildren(...Object.entries(TYPE_LABELS).map(([key, label]) =>
        h(`button.ct-chip-btn${filter === key ? '.active' : ''}`, {
          type: 'button',
          onClick: () => { filter = key; drawFilters(); reload(); },
        }, label)));
    };

    const reload = async () => {
      if (isRemote) {
        listEl.replaceChildren(h('div.ct-empty', 'Presse-papiers intelligent disponible uniquement sur l’ordinateur.'));
        return;
      }
      const ticket = ++reloadTicket;
      const params = new URLSearchParams();
      if (filter === 'pinned') params.set('pinned', '1');
      else if (filter !== 'all') params.set('type', filter);
      if (query.trim()) params.set('q', query.trim());

      let items = [];
      try {
        items = (await api(`/api/clipboard?${params.toString()}`)).items || [];
      } catch (error) {
        if (ticket !== reloadTicket) return;
        if (error?.status === 403 || error?.code === 'web-disabled') {
          listEl.replaceChildren(h('div.ct-empty', 'Presse-papiers intelligent disponible uniquement sur l’ordinateur.'));
          return;
        }
        listEl.replaceChildren(h('div.ct-error', error.message));
        return;
      }
      if (ticket !== reloadTicket) return;

      if (!items.length) {
        listEl.replaceChildren(h('div.ct-empty', 'Aucun élément dans l’historique du presse-papiers.'));
        return;
      }

      listEl.replaceChildren(...items.map((item) => {
        const swatch = item.type === 'color'
          ? h('span.ct-color-swatch', { style: { background: item.text.trim() }, title: item.text.trim() })
          : null;
        const preview = item.type === 'image'
          ? h('div.ct-clip-img-wrap', h('img.ct-clip-img', { src: `/api/clipboard/image?id=${encodeURIComponent(item.id)}`, alt: item.preview || 'Image' }))
          : h(`div.ct-clip-preview.type-${item.type}`, swatch, h('span', item.preview || item.text));

        return h(`div.ct-clip-card${item.pinned ? '.pinned' : ''}`,
          h('div.ct-clip-head',
            h('span.ct-chip', TYPE_LABELS[item.type] || item.type),
            item.source ? h('span.ct-clip-source', item.source) : null,
            h('span.ct-clip-time', formatTime(item.ts))),
          preview,
          h('div.ct-clip-actions',
            iconButton('copy', 'Copier en un clic', () => copyItemToSystem(item)),
            h('button.btn.small', { type: 'button', onClick: () => insertItemIntoActiveView(item) }, 'Insérer'),
            iconButton('pin', item.pinned ? 'Désépingler' : 'Épingler', async () => {
              try {
                await api('/api/clipboard/pin', { method: 'PUT', body: { id: item.id, pinned: !item.pinned } });
                reload();
              } catch (error) { reportError(error); }
            }, item.pinned ? '.active' : ''),
            iconButton('trash', 'Supprimer', async () => {
              try {
                await api(`/api/clipboard?id=${encodeURIComponent(item.id)}`, { method: 'DELETE' });
                reload();
              } catch (error) { reportError(error); }
            })));
      }));
    };

    // Allow pasting directly when focused inside the clipboard widget.
    root.addEventListener('paste', async (event) => {
      if (event.target.closest('input, textarea')) return;
      const files = [...(event.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) {
        event.preventDefault();
        for (const f of files) await this.captureImageBlob(f, { source: 'Collage', name: f.name }).catch(reportError);
        return;
      }
      const text = event.clipboardData?.getData('text/plain') || '';
      if (text.trim()) {
        event.preventDefault();
        await this.captureText(text, 'Collage').catch(reportError);
      }
    });

    root.append(h('div.ct-toolbar', searchInput, addFromSystemBtn, clearBtn), filtersBar, listEl);
    container.replaceChildren(root);
    drawFilters();
    reload();

    const handle = { el: root, reload };
    this._mounted.add(handle);
    return handle;
  },

  openModal() {
    const body = h('div.ct-modal-host');
    this.renderInto(body);
    return openModal({
      title: 'Presse-papiers intelligent',
      className: 'ct-modal-wide',
      body,
    });
  },
};
