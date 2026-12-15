// Opale — moodboard elements turned into PureRef notes that look like them:
// same place, size, colours, line breaks and basic formatting.
import { Markdown, Meta } from '../core.js';
import { store } from '../store.js';

const NOTE_FONT = 22;      // PureRef's own note font size at scale 1
const NOTE_PADDING = 16;   // and the margin it keeps around the text
const FIT = 0.94;          // its font is a little wider than Opale's
const LIGHT = '#fff5f5f5';
const CLEAR = '#00000000';

const TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'DEL', 'CODE', 'PRE', 'BLOCKQUOTE', 'TR', 'TD', 'TH', 'SUP', 'SUB']);
const SKIP = 'button, svg, img, iframe, video, style, script, textarea, select, .b-placeholder, .b-reactions';
const WIDGET_KINDS = new Set(['kanban', 'mindmap', 'usercard', 'flipcard', 'poll', 'scale', 'activity', 'wheel', 'timeline']);
const NOTE_KINDS = new Set(['text', 'sticky', 'mdcard', 'note', 'shape', 'ui', 'card', 'link', 'embed', 'video', 'file', 'code', 'table', 'frame', 'grid', 'emoji', ...WIDGET_KINDS]);

const esc = (value) => Markdown.escapeHtml(String(value ?? ''));
const multiline = (value) => esc(value).replace(/\r?\n/g, '<br>');
const hex2 = (value) => value.toString(16).padStart(2, '0');

/** Whether an element has something PureRef can show as a note. */
export function hasNote(el, view) {
  if (!NOTE_KINDS.has(el.kind)) return false;
  const d = el.data || {};
  if (el.kind === 'sticky') return !!d.text && !view.doc.settings.privateMode;
  if (el.kind === 'text' || el.kind === 'shape' || el.kind === 'ui') return !!d.text;
  if (el.kind === 'mdcard') return !!d.text;
  if (el.kind === 'note' || el.kind === 'file') return !!d.file;
  if (el.kind === 'link' || el.kind === 'embed') return !!d.url;
  if (el.kind === 'video') return !!(d.url || d.file);
  if (el.kind === 'code') return !!d.code;
  if (el.kind === 'table') return !!d.rows?.length;
  if (el.kind === 'frame' || el.kind === 'grid') return !!d.title;
  if (el.kind === 'emoji') return !!d.char;
  return true;
}

/** Rendered Markdown reduced to the tags PureRef understands. */
export function toHtml(root) {
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) return esc(node.nodeValue);
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    if (node.tagName === 'INPUT') return node.type === 'checkbox' ? (node.checked ? '☑ ' : '☐ ') : esc(node.value);
    if (node.matches(SKIP)) return '';
    if (node.tagName === 'BR') return '<br>';
    if (node.tagName === 'HR') return '<hr>';
    const inner = [...node.childNodes].map(walk).join('');
    if (node.tagName === 'TABLE') return `<table border="1" cellspacing="0" cellpadding="4">${inner}</table>`;
    if (!TAGS.has(node.tagName)) return inner;
    const tag = node.tagName.toLowerCase();
    return `<${tag}>${inner}</${tag}>`;
  };
  return root ? [...root.childNodes].map(walk).join('') : '';
}

let probe = null;
/** Any CSS colour (rgb, color-mix result…) as the #AARRGGBB PureRef stores. */
export function toArgb(css) {
  if (!css || css === 'transparent') return CLEAR;
  if (!probe) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    probe = canvas.getContext('2d', { willReadFrequently: true });
  }
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = '#000000';
  probe.fillStyle = css;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
  return `#${hex2(a)}${hex2(r)}${hex2(g)}${hex2(b)}`;
}

// PureRef's canvas is dark: text without its own background must stay readable.
function onCanvas(color) {
  const value = toArgb(color);
  const [r, g, b] = [3, 5, 7].map((i) => parseInt(value.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b < 110 ? LIGHT : value;
}

const scaleFor = (fontSize) => Math.max(0.05, (fontSize / NOTE_FONT) * FIT);
const grow = (box, by) => ({ ...box, x: box.x - by, y: box.y - by, w: box.w + by * 2, h: box.h + by * 2 });

function emphasise(html, css) {
  if (!css) return html;
  let out = html;
  if (Number(css.fontWeight) >= 600) out = `<b>${out}</b>`;
  if (css.fontStyle === 'italic') out = `<i>${out}</i>`;
  if (/underline/.test(css.textDecorationLine)) out = `<u>${out}</u>`;
  if (/line-through/.test(css.textDecorationLine)) out = `<s>${out}</s>`;
  return out;
}

function makeNote(box, { html, fontSize, color = LIGHT, background = CLEAR, align = 'left', top = 0 }) {
  const side = align === 'center' || align === 'right' ? align : '';
  const margin = top > 1 ? ` style="margin-top:${Math.round(top)}px"` : '';
  const body = margin || side ? `<p${side ? ` align="${side}"` : ''}${margin}>${html}</p>` : `<div>${html}</div>`;
  return { ...box, html: body, color, background, scale: scaleFor(fontSize) };
}

/** Space above the text, in note units, to centre it in its box like Opale does. */
const centring = (boxHeight, textHeight, fontSize) => Math.max(0, (boxHeight - textHeight) / 2 / scaleFor(fontSize) - NOTE_PADDING);

/** Shrinks the type of a scrolling block so all of it still fits the box. */
function fittedSize(fontSize, scroller) {
  if (!scroller?.clientHeight || scroller.scrollHeight <= scroller.clientHeight + 4) return fontSize;
  return fontSize * Math.max(0.35, Math.sqrt(scroller.clientHeight / scroller.scrollHeight) * 0.95);
}

async function noteContent(el, body) {
  const shown = body?.querySelector('.b-note-content');
  if (shown && !shown.querySelector('.b-placeholder')) return shown;
  const holder = document.createElement('div');
  try {
    const text = await store.text(el.data.file);
    holder.innerHTML = Markdown.render(text, store.renderContext(el.data.file, { embedDepth: 1 })) || '';
  } catch { /* the title alone is exported */ }
  return holder;
}

/** The PureRef note for one element, or null when there is nothing to write. */
export async function noteFor(el, view, box) {
  const body = view.nodeOf(el.id)?.querySelector(':scope > .b-body');
  const find = (selector) => body?.querySelector(selector) || null;
  const css = (node) => (node ? getComputedStyle(node) : null);
  const d = el.data || {};
  const s = el.style || {};
  const own = css(body);
  const card = (html, fontSize) => makeNote(box, {
    html,
    fontSize,
    color: own ? toArgb(own.color) : LIGHT,
    background: own && toArgb(own.backgroundColor) !== CLEAR ? toArgb(own.backgroundColor) : '#ff25232e',
  });

  switch (el.kind) {
    case 'text': {
      const inner = find('.b-text-inner');
      const fontSize = s.fontSize || 22;
      const html = emphasise(inner ? toHtml(inner) : multiline(d.text), css(inner));
      return makeNote(grow(box, NOTE_PADDING * scaleFor(fontSize)), {
        html,
        fontSize,
        color: s.color ? toArgb(s.color) : LIGHT,
        background: /^#[\da-f]{6}$/i.test(s.highlight || '') ? toArgb(s.highlight) : CLEAR,
        align: s.align,
      });
    }
    case 'sticky': {
      const inner = find('.b-sticky-text');
      const fontSize = parseFloat(css(inner)?.fontSize) || s.fontSize || 18;
      return makeNote(box, {
        html: emphasise(inner ? toHtml(inner) : multiline(d.text), css(inner)),
        fontSize,
        color: toArgb(s.color || '#1f1d16'),
        background: toArgb(s.fill || window.OpaleBoard.STICKY_COLORS[0]),
        align: s.align || 'center',
        top: inner ? centring(el.h, inner.offsetHeight, fontSize) : 0,
      });
    }
    case 'shape':
    case 'ui': {
      const inner = find('.b-shape-text > div');
      const holder = find('.b-shape-text');
      const fontSize = parseFloat(css(holder)?.fontSize) || s.fontSize || 18;
      const filled = s.fill && toArgb(s.fill) !== CLEAR;
      const color = css(holder)?.color || s.color || '#111827';
      return makeNote(box, {
        html: emphasise(inner ? toHtml(inner) : multiline(d.text), css(holder)),
        fontSize,
        color: filled ? toArgb(color) : onCanvas(color),
        background: filled ? toArgb(s.fill) : CLEAR,
        align: s.align || 'center',
        top: inner && (s.valign || 'middle') === 'middle' ? centring(el.h, inner.offsetHeight, fontSize) : 0,
      });
    }
    case 'mdcard': {
      const inner = find('.b-mdcard-inner');
      const fontSize = parseFloat(css(inner)?.fontSize) || 14;
      return card(inner ? toHtml(inner) : multiline(d.text), fittedSize(fontSize, inner));
    }
    case 'note': {
      const content = await noteContent(el, body);
      const fontSize = parseFloat(css(find('.b-note-content'))?.fontSize) || 14;
      return card(`<p><b>${esc(Meta.stem(d.file))}</b></p>${toHtml(content)}`, fittedSize(fontSize, find('.b-note-content')));
    }
    case 'card': {
      const facts = [d.assignee, d.due, d.points && `${d.points} pts`, d.tshirt, ...(d.tags || []).map((tag) => `#${tag}`)].filter(Boolean);
      return card(`<p><b>${esc(d.title || 'Carte')}</b></p>${d.description ? `<p>${multiline(d.description)}</p>` : ''}${facts.length ? `<p>${esc(facts.join(' · '))}</p>` : ''}`, 14);
    }
    case 'link':
    case 'embed':
      return card(`${d.title ? `<b>${esc(d.title)}</b><br>` : ''}${esc(d.url)}`, 13);
    case 'video':
    case 'file':
      return card(`<b>${esc(d.file ? Meta.baseName(d.file) : 'Vidéo')}</b>${d.url ? `<br>${esc(d.url)}` : ''}`, 13);
    case 'code':
      return card(`<pre>${esc(d.code)}</pre>`, 13);
    case 'table': {
      const rows = (d.rows || []).map((row, i) => {
        const tag = d.header && i === 0 ? 'th' : 'td';
        return `<tr>${row.map((cell) => `<${tag}>${multiline(cell)}</${tag}>`).join('')}</tr>`;
      }).join('');
      return card(`<table border="1" cellspacing="0" cellpadding="4">${rows}</table>`, 13);
    }
    case 'frame':
    case 'grid':
      // Only the title: a filled note would hide what the frame surrounds.
      return makeNote(grow({ ...box, y: box.y - 32, h: 28 }, NOTE_PADDING * scaleFor(16)), {
        html: `<b>${esc(d.title)}</b>`, fontSize: 16,
      });
    case 'emoji':
      return makeNote(box, { html: esc(d.char), fontSize: Math.min(el.w, el.h) * 0.6, align: 'center' });
    default: {
      const html = toHtml(body);
      return html.replace(/<[^>]*>/g, '').trim() ? card(html, 13) : null;
    }
  }
}

/** Pinned image annotations, as small numbered notes where the pins are. */
export function annotationNotes(el) {
  const fontSize = Math.max(13, Math.min(el.w, el.h) / 28);
  return (el.data.annotations || []).flatMap((annotation, index) => (annotation.text ? [makeNote({
    x: el.x + annotation.x * el.w, y: el.y + annotation.y * el.h, w: fontSize * 15, h: fontSize * 2.6, rotation: 0, locked: el.locked,
  }, { html: `<b>${index + 1}.</b> ${multiline(annotation.text)}`, fontSize, background: '#ee1e1d25' })] : []));
}
