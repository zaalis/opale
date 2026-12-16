'use strict';

// Opale — color conversions (HEX / RGB / HSL / OKLCH), WCAG contrast,
// palette persistence (.opale/palettes.json), and exporters (CSS, Tailwind,
// JSON, GPL, binary ASE).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { VaultError, CONFIG_DIR } = require('./vault.js');

const MAX_HISTORY = 40;

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const roundTo = (v, decimals = 2) => {
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
};

function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), `.~${crypto.randomBytes(6).toString('hex')}.tmp`);
  fs.writeFileSync(temp, data);
  try {
    fs.renameSync(temp, file);
  } catch {
    try { fs.writeFileSync(file, data); } finally { fs.rmSync(temp, { force: true }); }
  }
}

function rgbToHex(r, g, b) {
  const hex = [r, g, b].map((c) => clamp(Math.round(c), 0, 255).toString(16).padStart(2, '0')).join('');
  return `#${hex.toUpperCase()}`;
}

function rgbToHsl(r, g, b) {
  const rn = clamp(r, 0, 255) / 255;
  const gn = clamp(g, 0, 255) / 255;
  const bn = clamp(b, 0, 255) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: Math.round(l * 100) };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return {
    h: Math.round(h * 360) % 360,
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

function hslToRgb(h, s, l) {
  const hn = (((Number(h) % 360) + 360) % 360) / 360;
  const sn = clamp(Number(s), 0, 100) / 100;
  const ln = clamp(Number(l), 0, 100) / 100;
  if (sn === 0) {
    const v = Math.round(ln * 255);
    return { r: v, g: v, b: v };
  }
  const hue2rgb = (p, q, t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
  const p = 2 * ln - q;
  return {
    r: Math.round(hue2rgb(p, q, hn + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, hn) * 255),
    b: Math.round(hue2rgb(p, q, hn - 1 / 3) * 255),
  };
}

function srgbToLinear(c) {
  const v = clamp(c, 0, 255) / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(v) {
  const c = clamp(v, 0, 1);
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * (c ** (1 / 2.4)) - 0.055;
  return Math.round(clamp(s, 0, 1) * 255);
}

function rgbToOklch(r, g, b) {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl);
  const m = Math.cbrt(0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl);
  const s = Math.cbrt(0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl);

  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const bVal = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;

  const C = Math.hypot(a, bVal);
  let H = (Math.atan2(bVal, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  return {
    l: roundTo(L, 4),
    c: roundTo(C, 4),
    h: C < 1e-5 ? 0 : roundTo(H, 1),
  };
}

function oklchToRgb(L, C, H) {
  const lVal = Number(L);
  const cVal = Math.max(0, Number(C));
  const hRad = (Number(H || 0) * Math.PI) / 180;
  const a = cVal * Math.cos(hRad);
  const b = cVal * Math.sin(hRad);

  const l_ = lVal + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = lVal - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = lVal - 0.0894841775 * a - 1.2914855480 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const rl = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const gl = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bl = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;

  return {
    r: linearToSrgb(rl),
    g: linearToSrgb(gl),
    b: linearToSrgb(bl),
  };
}

function parseColor(input) {
  if (input && typeof input === 'object' && Number.isFinite(input.r) && Number.isFinite(input.g) && Number.isFinite(input.b)) {
    return { r: clamp(Math.round(input.r), 0, 255), g: clamp(Math.round(input.g), 0, 255), b: clamp(Math.round(input.b), 0, 255) };
  }
  const text = String(input == null ? '' : input).trim();
  if (!text) throw new VaultError('Couleur invalide.');

  // HEX (#RGB, #RGBA, #RRGGBB, #RRGGBBAA)
  const hexMatch = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text);
  if (hexMatch) {
    let raw = hexMatch[1];
    if (raw.length === 3 || raw.length === 4) {
      raw = raw.slice(0, 3).split('').map((c) => c + c).join('');
    } else {
      raw = raw.slice(0, 6);
    }
    return {
      r: parseInt(raw.slice(0, 2), 16),
      g: parseInt(raw.slice(2, 4), 16),
      b: parseInt(raw.slice(4, 6), 16),
    };
  }

  // rgb(r, g, b) / rgba(...)
  const rgbMatch = /^rgba?\(\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)(?:\s*[,/]\s*[0-9.%]+)?\s*\)$/i.exec(text);
  if (rgbMatch) {
    return {
      r: clamp(Math.round(Number(rgbMatch[1])), 0, 255),
      g: clamp(Math.round(Number(rgbMatch[2])), 0, 255),
      b: clamp(Math.round(Number(rgbMatch[3])), 0, 255),
    };
  }

  // hsl(h, s%, l%)
  const hslMatch = /^hsla?\(\s*([-0-9.]+)(?:deg)?\s*[,\s]\s*([0-9.]+)%\s*[,\s]\s*([0-9.]+)%(?:\s*[,/]\s*[0-9.%]+)?\s*\)$/i.exec(text);
  if (hslMatch) {
    return hslToRgb(Number(hslMatch[1]), Number(hslMatch[2]), Number(hslMatch[3]));
  }

  // oklch(L C H) — L can be 0..1 or 0..100%
  const oklchMatch = /^oklch\(\s*([0-9.]+%?)\s+([0-9.]+)\s+([-0-9.]+)(?:deg)?(?:\s*\/\s*[0-9.%]+)?\s*\)$/i.exec(text);
  if (oklchMatch) {
    const lRaw = oklchMatch[1];
    const L = lRaw.endsWith('%') ? Number(lRaw.slice(0, -1)) / 100 : Number(lRaw);
    return oklchToRgb(L, Number(oklchMatch[2]), Number(oklchMatch[3]));
  }

  throw new VaultError(`Format de couleur non reconnu : « ${text} ».`);
}

function convertColor(input) {
  const rgb = parseColor(input);
  const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
  const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const oklch = rgbToOklch(rgb.r, rgb.g, rgb.b);
  return {
    hex,
    rgb,
    hsl,
    oklch,
    css: {
      hex,
      rgb: `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`,
      hsl: `hsl(${hsl.h}, ${hsl.s}%, ${hsl.l}%)`,
      oklch: `oklch(${roundTo(oklch.l * 100, 1)}% ${roundTo(oklch.c, 3)} ${roundTo(oklch.h, 1)})`,
    },
  };
}

function relativeLuminance(input) {
  const { r, g, b } = parseColor(input);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function contrastRatio(colorA, colorB) {
  const l1 = relativeLuminance(colorA);
  const l2 = relativeLuminance(colorB);
  const bright = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  const ratio = roundTo((bright + 0.05) / (dark + 0.05), 2);
  return {
    ratio,
    aa: ratio >= 4.5,
    aaLarge: ratio >= 3,
    aaa: ratio >= 7,
    aaaLarge: ratio >= 4.5,
  };
}

function slugify(name, fallback = 'palette') {
  const s = String(name || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || fallback;
}

function normalizePaletteColors(colors) {
  if (!Array.isArray(colors)) return [];
  const out = [];
  for (let i = 0; i < colors.length; i++) {
    const item = colors[i];
    const raw = typeof item === 'string' ? item : item?.hex || item?.color || '';
    if (!raw) continue;
    const rgb = parseColor(raw);
    const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
    const name = typeof item === 'object' && item?.name ? String(item.name).trim() : `Couleur ${out.length + 1}`;
    out.push({ hex, name, rgb });
  }
  return out;
}

function encodeAse(paletteName, colors) {
  // Adobe Swatch Exchange (ASEF) v1.0
  // Header: 'ASEF' (4) + major uint16 (1) + minor uint16 (0) + blockCount uint32
  const blocks = [];
  for (const entry of colors) {
    const label = String(entry.name || entry.hex);
    const nameBuf = Buffer.alloc((label.length + 1) * 2);
    for (let i = 0; i < label.length; i++) {
      nameBuf.writeUInt16BE(label.charCodeAt(i), i * 2);
    }
    nameBuf.writeUInt16BE(0, label.length * 2);

    const bodyLen = 2 + nameBuf.length + 4 + 12 + 2;
    const block = Buffer.alloc(6 + bodyLen);
    let offset = 0;
    block.writeUInt16BE(0x0001, offset); offset += 2; // Color entry
    block.writeUInt32BE(bodyLen, offset); offset += 4;
    block.writeUInt16BE(label.length + 1, offset); offset += 2;
    nameBuf.copy(block, offset); offset += nameBuf.length;
    block.write('RGB ', offset, 4, 'ascii'); offset += 4;
    block.writeFloatBE(entry.rgb.r / 255, offset); offset += 4;
    block.writeFloatBE(entry.rgb.g / 255, offset); offset += 4;
    block.writeFloatBE(entry.rgb.b / 255, offset); offset += 4;
    block.writeUInt16BE(2, offset); // 2 = Normal color
    blocks.push(block);
  }

  const header = Buffer.alloc(12);
  header.write('ASEF', 0, 4, 'ascii');
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(0, 6);
  header.writeUInt32BE(blocks.length, 8);
  return Buffer.concat([header, ...blocks]);
}

function exportPalette(palette, format) {
  const fmt = String(format || 'css').toLowerCase().trim();
  const name = String(palette?.name || 'Palette').trim() || 'Palette';
  const slug = slugify(name);
  const colors = normalizePaletteColors(palette?.colors || []);

  if (fmt === 'css') {
    const lines = colors.map((c, i) => `  --${slug}-${i + 1}: ${c.hex}; /* ${c.name} */`);
    return {
      format: 'css',
      filename: `${slug}.css`,
      mime: 'text/css; charset=utf-8',
      content: `:root {\n${lines.join('\n')}\n}\n`,
    };
  }

  if (fmt === 'tailwind') {
    const entries = {};
    colors.forEach((c, i) => {
      const key = String((i + 1) * 100);
      entries[key] = c.hex;
    });
    const config = {
      theme: {
        extend: {
          colors: {
            [slug]: entries,
          },
        },
      },
    };
    return {
      format: 'tailwind',
      filename: `${slug}.tailwind.js`,
      mime: 'text/javascript; charset=utf-8',
      content: `module.exports = ${JSON.stringify(config, null, 2)};\n`,
    };
  }

  if (fmt === 'json') {
    const payload = {
      name,
      colors: colors.map((c) => {
        const conv = convertColor(c.hex);
        return { name: c.name, hex: conv.hex, rgb: conv.rgb, hsl: conv.hsl, oklch: conv.oklch };
      }),
    };
    return {
      format: 'json',
      filename: `${slug}.json`,
      mime: 'application/json; charset=utf-8',
      content: `${JSON.stringify(payload, null, 2)}\n`,
    };
  }

  if (fmt === 'gpl') {
    const pad = (n) => String(n).padStart(3, ' ');
    const lines = [
      'GIMP Palette',
      `Name: ${name}`,
      'Columns: 4',
      '#',
      ...colors.map((c) => `${pad(c.rgb.r)} ${pad(c.rgb.g)} ${pad(c.rgb.b)}\t${c.name}`),
    ];
    return {
      format: 'gpl',
      filename: `${slug}.gpl`,
      mime: 'text/plain; charset=utf-8',
      content: `${lines.join('\n')}\n`,
    };
  }

  if (fmt === 'ase') {
    const buffer = encodeAse(name, colors);
    return {
      format: 'ase',
      filename: `${slug}.ase`,
      mime: 'application/octet-stream',
      buffer,
    };
  }

  throw new VaultError(`Format d’export non pris en charge : « ${format} ».`);
}

class PaletteStore {
  _file(vault) {
    return path.join(vault.root, CONFIG_DIR, 'palettes.json');
  }

  _load(vault) {
    try {
      const data = JSON.parse(fs.readFileSync(this._file(vault), 'utf8'));
      return {
        history: Array.isArray(data?.history) ? data.history : [],
        palettes: Array.isArray(data?.palettes) ? data.palettes : [],
      };
    } catch {
      return { history: [], palettes: [] };
    }
  }

  _save(vault, data) {
    atomicWrite(this._file(vault), JSON.stringify({
      version: 1,
      history: data.history,
      palettes: data.palettes,
    }, null, 2));
  }

  getAll(vault) {
    return this._load(vault);
  }

  addHistory(vault, rawColor) {
    const converted = convertColor(rawColor);
    const data = this._load(vault);
    data.history = data.history.filter((item) => item.hex !== converted.hex);
    data.history.unshift({ hex: converted.hex, ts: Date.now() });
    data.history = data.history.slice(0, MAX_HISTORY);
    this._save(vault, data);
    return { history: data.history, color: converted };
  }

  createPalette(vault, input = {}) {
    const name = String(input.name || '').trim() || 'Nouvelle palette';
    const colors = normalizePaletteColors(input.colors || []).map(({ hex, name: cname }) => ({ hex, name: cname }));
    if (!colors.length) throw new VaultError('Ajoutez au moins une couleur à la palette.');
    const now = Date.now();
    const palette = {
      id: crypto.randomBytes(6).toString('hex'),
      name: name.slice(0, 80),
      colors,
      createdAt: now,
      updatedAt: now,
    };
    const data = this._load(vault);
    data.palettes.unshift(palette);
    this._save(vault, data);
    return palette;
  }

  updatePalette(vault, id, patch = {}) {
    const cleanId = String(id || '').trim();
    const data = this._load(vault);
    const idx = data.palettes.findIndex((p) => p.id === cleanId);
    if (idx < 0) throw new VaultError('Palette introuvable.', 404, 'missing');
    const current = data.palettes[idx];
    const nextName = patch.name !== undefined ? (String(patch.name).trim() || current.name) : current.name;
    const nextColors = patch.colors !== undefined
      ? normalizePaletteColors(patch.colors).map(({ hex, name: cname }) => ({ hex, name: cname }))
      : current.colors;
    if (!nextColors.length) throw new VaultError('La palette doit contenir au moins une couleur.');
    const updated = {
      ...current,
      name: nextName.slice(0, 80),
      colors: nextColors,
      updatedAt: Date.now(),
    };
    data.palettes[idx] = updated;
    this._save(vault, data);
    return updated;
  }

  deletePalette(vault, id) {
    const cleanId = String(id || '').trim();
    const data = this._load(vault);
    const next = data.palettes.filter((p) => p.id !== cleanId);
    if (next.length === data.palettes.length) throw new VaultError('Palette introuvable.', 404, 'missing');
    data.palettes = next;
    this._save(vault, data);
    return { ok: true, id: cleanId };
  }

  exportById(vault, id, format) {
    const cleanId = String(id || '').trim();
    const data = this._load(vault);
    const palette = data.palettes.find((p) => p.id === cleanId);
    if (!palette) throw new VaultError('Palette introuvable.', 404, 'missing');
    return exportPalette(palette, format);
  }
}

function registerPaletteRoutes(routes, { needVault, palettes } = {}) {
  const store = palettes || new PaletteStore();

  routes['GET /api/palettes'] = () => store.getAll(needVault());

  routes['POST /api/palettes/history'] = async (ctx) => {
    const body = await ctx.json();
    return store.addHistory(needVault(), body.hex || body.color);
  };

  routes['POST /api/palettes'] = async (ctx) => {
    const body = await ctx.json();
    return { palette: store.createPalette(needVault(), body) };
  };

  routes['PUT /api/palettes'] = async (ctx) => {
    const body = await ctx.json();
    return { palette: store.updatePalette(needVault(), body.id, body) };
  };

  routes['DELETE /api/palettes'] = async (ctx) => {
    let id = ctx.query.get('id') || '';
    if (!id) {
      const body = await ctx.json().catch(() => ({}));
      id = String(body.id || '');
    }
    return store.deletePalette(needVault(), id);
  };

  routes['GET /api/palettes/export'] = (ctx) => {
    const exported = store.exportById(needVault(), ctx.query.get('id') || '', ctx.query.get('format') || 'css');
    if (ctx.query.get('download') === '1') {
      const data = exported.buffer || Buffer.from(exported.content, 'utf8');
      ctx.res.writeHead(200, {
        'Content-Type': exported.mime,
        'Content-Length': data.length,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      ctx.res.end(data);
      return undefined;
    }
    if (exported.buffer) {
      return {
        format: exported.format,
        filename: exported.filename,
        mime: exported.mime,
        base64: exported.buffer.toString('base64'),
      };
    }
    return exported;
  };

  return store;
}

module.exports = {
  PaletteStore,
  registerPaletteRoutes,
  parseColor,
  convertColor,
  rgbToHex,
  rgbToHsl,
  hslToRgb,
  rgbToOklch,
  oklchToRgb,
  relativeLuminance,
  contrastRatio,
  exportPalette,
};
