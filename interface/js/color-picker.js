// Opale — Screen Color Picker, HEX/RGB/HSL/OKLCH converter, WCAG contrast
// checker, palette builder, exporters (CSS, Tailwind, JSON, GPL, ASE), and
// moodboard swatch insertion.
import { api, app, bus, confirmDialog, h, icon, iconButton, openModal, promptText, reportError, showMenu, toast } from './core.js';

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const roundTo = (v, d = 2) => Math.round(v * (10 ** d)) / (10 ** d);

function parseHexOrColor(input) {
  const s = String(input || '').trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
  if (hex) {
    let raw = hex[1];
    if (raw.length === 3) raw = raw.split('').map((c) => c + c).join('');
    return {
      r: parseInt(raw.slice(0, 2), 16),
      g: parseInt(raw.slice(2, 4), 16),
      b: parseInt(raw.slice(4, 6), 16),
    };
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s);
  if (rgb) return { r: clamp(Number(rgb[1]), 0, 255), g: clamp(Number(rgb[2]), 0, 255), b: clamp(Number(rgb[3]), 0, 255) };
  return null;
}

function rgbToHex({ r, g, b }) {
  return '#' + [r, g, b].map((c) => clamp(Math.round(c), 0, 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function rgbToHsl({ r, g, b }) {
  const rn = r / 255; const gn = g / 255; const bn = b / 255;
  const max = Math.max(rn, gn, bn); const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: Math.round(l * 100) };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === rn ? (gn - bn) / d + (gn < bn ? 6 : 0) : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
  return { h: Math.round((h / 6) * 360) % 360, s: Math.round(s * 100), l: Math.round(l * 100) };
}

function srgbToLinear(c) {
  const v = clamp(c, 0, 255) / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function rgbToOklch({ r, g, b }) {
  const rl = srgbToLinear(r); const gl = srgbToLinear(g); const bl = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl);
  const m = Math.cbrt(0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl);
  const s = Math.cbrt(0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl);
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const bVal = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  const C = Math.hypot(a, bVal);
  let H = (Math.atan2(bVal, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  return { l: roundTo(L * 100, 1), c: roundTo(C, 3), h: C < 1e-5 ? 0 : roundTo(H, 1) };
}

function luminance(rgb) {
  return 0.2126 * srgbToLinear(rgb.r) + 0.7152 * srgbToLinear(rgb.g) + 0.0722 * srgbToLinear(rgb.b);
}

function wcagContrast(rgbA, rgbB) {
  const l1 = luminance(rgbA);
  const l2 = luminance(rgbB);
  const ratio = roundTo((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05), 2);
  return { ratio, aa: ratio >= 4.5, aaLarge: ratio >= 3, aaa: ratio >= 7 };
}

function readableOn(rgb) {
  return luminance(rgb) > 0.35 ? '#111827' : '#FFFFFF';
}

async function copyText(text, label = 'Copié') {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${label} : ${text}`);
  } catch (error) {
    reportError(error);
  }
}

function sendSwatchesToBoard(palette) {
  const view = app.workspace?.activeView;
  if (!view || view.type !== 'board' || !window.OpaleBoard) {
    toast('Ouvrez un moodboard pour y envoyer le nuancier.');
    return false;
  }
  if (view.readOnly) {
    toast('Ce moodboard est en lecture seule.', { kind: 'error' });
    return false;
  }
  const Board = window.OpaleBoard;
  const colors = (palette?.colors || []).map((c) => (typeof c === 'string' ? { hex: c, name: c } : c)).filter((c) => c.hex);
  if (!colors.length) return false;

  const center = view.viewCenter ? view.viewCenter() : { x: 100, y: 100 };
  const swatchW = 130;
  const swatchH = 96;
  const gap = 14;
  const startX = center.x - ((colors.length * (swatchW + gap) - gap) / 2);
  const startY = center.y - swatchH / 2;
  const groupId = Board.newId();

  const elements = colors.map((c, idx) => {
    const rgb = parseHexOrColor(c.hex) || { r: 128, g: 128, b: 128 };
    const fg = readableOn(rgb);
    return Board.create('shape', {
      x: startX + idx * (swatchW + gap),
      y: startY,
      w: swatchW,
      h: swatchH,
      group: groupId,
      style: {
        fill: c.hex,
        stroke: fg === '#FFFFFF' ? 'rgba(255,255,255,0.28)' : 'rgba(0,0,0,0.2)',
        strokeWidth: 1,
        color: fg,
        fontSize: 13,
      },
      data: {
        shape: 'rect',
        text: c.name && c.name !== c.hex ? `${c.name}\n${c.hex}` : c.hex,
      },
    });
  });

  view.ui?.addElements?.(elements);
  toast(`Nuancier « ${palette.name || 'Palette'} » ajouté au moodboard.`);
  return true;
}

export const colorPickerUi = {
  _mounted: new Set(),
  currentHex: '#FBBF24',
  workingColors: [],
  _modal: null,
  _pickerController: null,

  init() {
    app.colorPicker = this;
    if (!this._bound) {
      this._bound = true;
      app.nativeBridge?.on?.('hotkey:triggered', (payload) => {
        if (payload?.action === 'color:pick') this.pickFromScreen().catch(reportError);
      });
    }
    return this;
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

  /**
   * Turns the button that started the capture into a red « Annuler » button.
   * Returns the function that puts it back.
   */
  _armCancelButton(button) {
    if (!button?.isConnected) return () => {};
    const content = [...button.childNodes];
    const { title } = button;
    const label = button.getAttribute('aria-label');
    button.style.minWidth = `${Math.ceil(button.getBoundingClientRect().width)}px`;
    button.replaceChildren(h('span', { html: icon('x', 14) }), 'Annuler');
    button.title = 'Annuler la pipette';
    button.setAttribute('aria-label', button.title);
    button.classList.add('is-cancel');
    return () => {
      button.replaceChildren(...content);
      button.title = title;
      if (label === null) button.removeAttribute('aria-label');
      else button.setAttribute('aria-label', label);
      button.classList.remove('is-cancel');
      button.style.minWidth = '';
    };
  },

  /** Where that button sits, as fractions of the viewport, for the native overlay. */
  _cancelRect(button) {
    if (!button?.isConnected) return null;
    const r = button.getBoundingClientRect();
    const width = window.innerWidth || 1;
    const height = window.innerHeight || 1;
    if (!r.width || !r.height || r.bottom <= 0 || r.right <= 0 || r.top >= height || r.left >= width) return null;
    return { x: r.left / width, y: r.top / height, width: r.width / width, height: r.height / height };
  },

  _visiblePickButton() {
    for (const entry of [...this._mounted]) {
      if (!entry.el.isConnected) { this._mounted.delete(entry); continue; }
      if (entry.pickButton) return entry.pickButton;
    }
    return null;
  },

  cancelPick() {
    this._pickerController?.abort();
  },

  async pickFromScreen(trigger = null) {
    if (this._pickerController) { this.cancelPick(); return null; }
    const controller = new AbortController();
    this._pickerController = controller;
    const button = trigger || this._visiblePickButton();
    const restoreButton = this._armCancelButton(button);
    let hex = '';
    try {
      const nativePicker = app.nativeBridge?.isNative && app.nativeBridge?.capabilities?.screenPicker;
      const bridgePicker = typeof app.nativeBridge?.pickScreenColor === 'function' && (nativePicker || typeof window.EyeDropper === 'function');
      if (bridgePicker) {
        const res = await app.nativeBridge.pickScreenColor({ signal: controller.signal, cancelRect: this._cancelRect(button) });
        if (!res || res.ok === false || !res.hex) return null;
        hex = res.hex;
      } else if (typeof window.EyeDropper === 'function') {
        const dropper = new window.EyeDropper();
        const res = await dropper.open({ signal: controller.signal });
        hex = res?.sRGBHex || '';
      } else {
        toast('Pipette écran native indisponible dans ce navigateur : utilisez le sélecteur de couleur.');
        this.open();
        return null;
      }
    } catch (error) {
      if (error?.name === 'AbortError' || controller.signal.aborted) return null;
      if (typeof window.EyeDropper !== 'function') throw error;
      try {
        const dropper = new window.EyeDropper();
        const res = await dropper.open({ signal: controller.signal });
        hex = res?.sRGBHex || '';
      } catch (pickerError) {
        if (pickerError?.name !== 'AbortError' && !controller.signal.aborted) throw pickerError;
        return null;
      }
    } finally {
      if (this._pickerController === controller) this._pickerController = null;
      restoreButton();
    }

    if (!hex) return null;
    this.currentHex = hex.toUpperCase();
    try {
      await api('/api/palettes/history', { method: 'POST', body: { hex: this.currentHex } });
      bus.emit('palettes');
    } catch {}
    await navigator.clipboard?.writeText?.(this.currentHex).catch(() => {});
    toast(`Couleur capturée : ${this.currentHex}`);
    this.refreshAll();
    return this.currentHex;
  },

  async savePaletteFromColors(name, hexList) {
    const cleanName = String(name || '').trim() || 'Nouvelle palette';
    const colors = (hexList || []).map((item, idx) =>
      typeof item === 'string' ? { hex: item, name: `Couleur ${idx + 1}` } : item);
    if (!colors.length) throw new Error('Ajoutez au moins une couleur.');
    const res = await api('/api/palettes', { method: 'POST', body: { name: cleanName, colors } });
    toast(`Palette « ${res.palette.name} » enregistrée.`);
    this.refreshAll();
    bus.emit('palettes');
    return res.palette;
  },

  async exportPalette(palette, format) {
    try {
      if (format === 'ase' || format === 'gpl') {
        const url = `/api/palettes/export?id=${encodeURIComponent(palette.id)}&format=${encodeURIComponent(format)}&download=1`;
        const response = await fetch(url);
        if (!response.ok) {
          const err = await response.json().catch(() => ({}));
          throw new Error(err.error || `Export impossible (${response.status})`);
        }
        const blob = await response.blob();
        const blobUrl = URL.createObjectURL(blob);
        const link = h('a', {
          href: blobUrl,
          download: `${palette.name || 'palette'}.${format}`,
        });
        document.body.append(link);
        link.click();
        setTimeout(() => { link.remove(); URL.revokeObjectURL(blobUrl); }, 1000);
        toast(`Export ${format.toUpperCase()} téléchargé.`);
        return;
      }
      const res = await api(`/api/palettes/export?id=${encodeURIComponent(palette.id)}&format=${encodeURIComponent(format)}`);
      await copyText(res.content || '', `Export ${format.toUpperCase()} copié`);
    } catch (error) {
      reportError(error);
    }
  },

  renderInto(container) {
    const root = h('div.ct-color-picker');
    let contrastBgHex = '#131218';
    let state = { history: [], palettes: [] };

    const previewBox = h('div.ct-cp-preview');
    const nativeColorInput = h('input.ct-cp-native', {
      type: 'color',
      value: this.currentHex,
      'aria-label': 'Sélecteur de couleur',
      onInput: () => {
        this.currentHex = nativeColorInput.value.toUpperCase();
        updateCurrentDisplay();
      },
      onChange: async () => {
        try { await api('/api/palettes/history', { method: 'POST', body: { hex: this.currentHex } }); bus.emit('palettes'); reload(); } catch {}
      },
    });
    const hexInput = h('input.text-input.small', {
      type: 'text',
      value: this.currentHex,
      placeholder: '#RRGGBB',
      'aria-label': 'Code couleur',
      onChange: async () => {
        const rgb = parseHexOrColor(hexInput.value);
        if (!rgb) { toast('Code couleur non reconnu.', { kind: 'error' }); return; }
        this.currentHex = rgbToHex(rgb);
        updateCurrentDisplay();
        try { await api('/api/palettes/history', { method: 'POST', body: { hex: this.currentHex } }); bus.emit('palettes'); reload(); } catch {}
      },
    });

    const pickBtn = h('button.btn.small.primary', {
      type: 'button',
      onClick: () => this.pickFromScreen(pickBtn).catch(reportError),
    }, h('span', { html: icon('locate', 14) }), 'Pipette écran');

    const addWorkingBtn = h('button.btn.small', {
      type: 'button',
      onClick: () => {
        if (!this.workingColors.includes(this.currentHex)) {
          this.workingColors.push(this.currentHex);
          drawWorking();
        }
      },
    }, '+ Palette');

    const formatsEl = h('div.ct-cp-formats');
    const wcagEl = h('div.ct-cp-wcag');
    const historyEl = h('div.ct-cp-swatches');
    const workingEl = h('div.ct-cp-working');
    const palettesEl = h('div.ct-cp-palettes');

    const updateCurrentDisplay = () => {
      const rgb = parseHexOrColor(this.currentHex) || { r: 251, g: 191, b: 36 };
      const hex = rgbToHex(rgb);
      const hsl = rgbToHsl(rgb);
      const oklch = rgbToOklch(rgb);

      nativeColorInput.value = hex;
      hexInput.value = hex;
      previewBox.style.background = hex;
      previewBox.style.color = readableOn(rgb);
      previewBox.textContent = hex;

      const formats = [
        ['HEX', hex],
        ['RGB', `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`],
        ['HSL', `hsl(${hsl.h}, ${hsl.s}%, ${hsl.l}%)`],
        ['OKLCH', `oklch(${oklch.l}% ${oklch.c} ${oklch.h})`],
      ];
      formatsEl.replaceChildren(...formats.map(([label, value]) =>
        h('button.ct-cp-format-row', { type: 'button', title: 'Copier', onClick: () => copyText(value, label) },
          h('span.ct-cp-format-label', label),
          h('code.ct-cp-format-val', value),
          h('span.ct-cp-format-copy', { html: icon('copy', 13) }))));

      const bgRgb = parseHexOrColor(contrastBgHex) || { r: 19, g: 18, b: 24 };
      const onWhite = wcagContrast(rgb, { r: 255, g: 255, b: 255 });
      const onBlack = wcagContrast(rgb, { r: 0, g: 0, b: 0 });
      const onCustom = wcagContrast(rgb, bgRgb);

      const badge = (label, ok) => h(`span.ct-wcag-badge.${ok ? 'ok' : 'fail'}`, `${label} ${ok ? '✓' : '✕'}`);
      wcagEl.replaceChildren(
        h('div.ct-section-title', 'Contraste WCAG'),
        h('div.ct-wcag-row',
          h('span.ct-wcag-sample', { style: { background: '#FFFFFF', color: hex } }, 'Aa'),
          h('span.ct-wcag-ratio', `Blanc : ${onWhite.ratio}:1`),
          badge('AA', onWhite.aa),
          badge('AAA', onWhite.aaa)),
        h('div.ct-wcag-row',
          h('span.ct-wcag-sample', { style: { background: '#000000', color: hex } }, 'Aa'),
          h('span.ct-wcag-ratio', `Noir : ${onBlack.ratio}:1`),
          badge('AA', onBlack.aa),
          badge('AAA', onBlack.aaa)),
        h('div.ct-wcag-row',
          h('input', {
            type: 'color',
            value: contrastBgHex,
            'aria-label': 'Couleur de fond de test WCAG',
            onInput: (e) => { contrastBgHex = e.target.value.toUpperCase(); updateCurrentDisplay(); },
          }),
          h('span.ct-wcag-ratio', `Fond : ${onCustom.ratio}:1`),
          badge('AA', onCustom.aa),
          badge('Large', onCustom.aaLarge)));
    };

    const drawWorking = () => {
      if (!this.workingColors.length) {
        workingEl.replaceChildren(h('div.ct-hint', 'Cliquez sur « + Palette » pour composer un nuancier.'));
        return;
      }
      workingEl.replaceChildren(
        h('div.ct-cp-swatches', ...this.workingColors.map((hex, i) =>
          h('button.ct-swatch-chip', {
            type: 'button',
            style: { background: hex },
            title: `${hex} (clic pour retirer)`,
            onClick: () => { this.workingColors.splice(i, 1); drawWorking(); },
          }))),
        h('div.ct-toolbar',
          h('button.btn.small.primary', {
            type: 'button',
            onClick: async () => {
              const name = await promptText({ title: 'Enregistrer la palette', label: 'Nom de la palette', placeholder: 'Ex. UI Sombre, Personnage…', confirm: 'Enregistrer' });
              if (!name) return;
              try {
                await this.savePaletteFromColors(name, this.workingColors);
                this.workingColors = [];
                drawWorking();
              } catch (error) { reportError(error); }
            },
          }, 'Enregistrer la palette'),
          h('button.btn.small', {
            type: 'button',
            onClick: () => sendSwatchesToBoard({ name: 'Nuancier', colors: this.workingColors }),
          }, 'Envoyer au moodboard')));
    };

    const drawPalettes = () => {
      if (!state.history.length) {
        historyEl.replaceChildren(h('span.ct-hint', 'Aucune couleur récente.'));
      } else {
        historyEl.replaceChildren(...state.history.map((item) =>
          h('button.ct-swatch-chip', {
            type: 'button',
            style: { background: item.hex },
            title: `${item.hex} (clic = sélectionner, Shift+clic = ajouter à la palette)`,
            onClick: (e) => {
              this.currentHex = item.hex;
              updateCurrentDisplay();
              if (e.shiftKey && !this.workingColors.includes(item.hex)) {
                this.workingColors.push(item.hex);
                drawWorking();
              }
            },
          })));
      }

      if (!state.palettes.length) {
        palettesEl.replaceChildren(h('div.ct-empty', 'Aucune palette enregistrée dans ce coffre.'));
        return;
      }

      palettesEl.replaceChildren(...state.palettes.map((palette) =>
        h('div.ct-palette-card',
          h('div.ct-palette-head',
            h('strong.ct-palette-name', palette.name),
            h('div.ct-palette-actions',
              h('button.btn.small', { type: 'button', onClick: () => sendSwatchesToBoard(palette) }, 'Moodboard'),
              h('button.btn.small', {
                type: 'button',
                onClick: (e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  showMenu(rect.left, rect.bottom, [
                    { label: 'Copier CSS (:root)', icon: 'code', run: () => this.exportPalette(palette, 'css') },
                    { label: 'Copier Tailwind', icon: 'code', run: () => this.exportPalette(palette, 'tailwind') },
                    { label: 'Copier JSON', icon: 'copy', run: () => this.exportPalette(palette, 'json') },
                    'separator',
                    { label: 'Télécharger .gpl (GIMP / Blender)', icon: 'download', run: () => this.exportPalette(palette, 'gpl') },
                    { label: 'Télécharger .ase (Adobe)', icon: 'download', run: () => this.exportPalette(palette, 'ase') },
                  ], e.currentTarget);
                },
              }, 'Exporter ▾'),
              iconButton('trash', 'Supprimer la palette', async () => {
                const ok = await confirmDialog({ title: 'Supprimer la palette', message: `Supprimer « ${palette.name} » ?`, confirm: 'Supprimer', danger: true });
                if (!ok) return;
                try {
                  await api(`/api/palettes?id=${encodeURIComponent(palette.id)}`, { method: 'DELETE' });
                  bus.emit('palettes');
                  reload();
                } catch (error) { reportError(error); }
              }))),
          h('div.ct-palette-strip', ...(palette.colors || []).map((c) =>
            h('button.ct-palette-cell', {
              type: 'button',
              style: { background: c.hex, color: readableOn(parseHexOrColor(c.hex) || { r: 0, g: 0, b: 0 }) },
              title: `${c.name || c.hex} — cliquer pour copier`,
              onClick: () => {
                this.currentHex = c.hex;
                updateCurrentDisplay();
                copyText(c.hex, 'Couleur copiée');
              },
            }, c.hex))))));
    };

    const reload = async () => {
      try {
        state = await api('/api/palettes');
      } catch {
        state = { history: [], palettes: [] };
      }
      drawPalettes();
    };

    root.append(
      h('div.ct-cp-top', previewBox, h('div.ct-cp-controls',
        h('div.ct-toolbar', nativeColorInput, hexInput, pickBtn, addWorkingBtn),
        formatsEl)),
      wcagEl,
      h('div.ct-section-title', 'Couleurs récentes'),
      historyEl,
      h('div.ct-section-title', 'Palette en cours'),
      workingEl,
      h('div.ct-section-title', 'Palettes du coffre'),
      palettesEl);

    container.replaceChildren(root);
    updateCurrentDisplay();
    drawWorking();
    reload();

    const handle = { el: root, reload, pickButton: pickBtn };
    this._mounted.add(handle);
    return handle;
  },

  open() {
    const body = h('div.ct-modal-host');
    this.renderInto(body);
    this._modal = openModal({
      title: 'Color Picker & Palettes',
      className: 'ct-modal-wide',
      body,
      onClose: () => { this._modal = null; },
    });
    return this._modal;
  },
};
