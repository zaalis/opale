'use strict';

// PureRef 2.x layout and SQL schema from LazyRef's format research.
// https://github.com/achrllrogia45/LazyRef/blob/main/docs/FORMAT.md
// Schema attribution: pureref.LICENSE
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { imageExtension } = require('./miro-media.js');
// Import goes back to the page as base64 in one JSON answer, so it has a lower
// ceiling than export, which travels as raw bytes.
const LIMIT = 300 * 1024 * 1024;
const EXPORT_LIMIT = 1536 * 1024 * 1024;
const MAX_ITEMS = 10000;
const NOTE_FONT = 22;      // PureRef's own note font size, in pixels, at scale 1
const NOTE_PADDING = 16;   // and the margin it keeps around the text
const md5 = bytes => createHash('md5').update(bytes).digest('hex');
const utf16 = value => Buffer.from(value, 'utf16le').swap16();
const identity = [1, 0, 0, 1, 0, 0];

function database(run, input) {
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opale-pur-'));
  const file = path.join(dir, 'scene.sqlite');
  let db;
  try {
    if (input) fs.writeFileSync(file, input);
    db = new DatabaseSync(file, { readOnly: !!input });
    db.exec('PRAGMA trusted_schema=OFF');
    return run(db, file);
  } finally {
    try { db?.close(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
}

function unpack(bytes) {
  let pos = 0;
  const string = () => {
    const size = bytes.readUInt32BE(pos); pos += 4;
    if (size % 2 || size > 256 || pos + size > bytes.length) throw new Error('En-tête PureRef invalide.');
    const value = Buffer.from(bytes.subarray(pos, pos + size)).swap16().toString('utf16le');
    pos += size;
    return value;
  };
  const version = string();
  if (!/^2\.\d+$/.test(version)) throw new Error('Ce fichier doit être enregistré au format standard de PureRef 2.');
  pos += 4;
  const size = Number(bytes.readBigUInt64BE(pos)); pos += 8;
  string();
  const checksum = string();
  const header = pos + 4 + bytes.readUInt32BE(pos);
  if (header > size || size + header !== bytes.length || md5(bytes.subarray(pos)) !== checksum) {
    throw new Error('Fichier PureRef incomplet ou endommagé.');
  }
  return Buffer.concat([bytes.subarray(size), bytes.subarray(header, size)]);
}

function pack(data) {
  const header = Buffer.alloc(108);
  header.writeUInt32BE(6); utf16('2.1').copy(header, 4);
  header.writeBigUInt64BE(BigInt(data.length), 14);
  header.writeUInt32BE(10, 22); utf16('2.1.3').copy(header, 26);
  header.writeUInt32BE(64, 36);
  const result = Buffer.concat([header, data.subarray(header.length), data.subarray(0, header.length)]);
  utf16(md5(result.subarray(104))).copy(result, 40);
  return result;
}

function readTransform(blob) {
  if (!blob) return identity;
  const b = Buffer.from(blob).toString('utf8');
  const data = Buffer.from(b, 'latin1');
  if (data.length !== 77 || data.readUInt32BE(0) !== 80) throw new Error('Transformation PureRef invalide.');
  const m = Array.from({ length: 9 }, (_, i) => data.readDoubleBE(5 + i * 8));
  if (!m.every(Number.isFinite) || m[2] || m[5] || m[8] !== 1) throw new Error('Transformation PureRef non prise en charge.');
  return [m[0], m[1], m[3], m[4], m[6], m[7]];
}

function transform([a, b, c, d, x, y]) {
  const data = Buffer.alloc(77);
  data.writeUInt32BE(80);
  [a, b, 0, c, d, 0, x, y, 1].forEach((n, i) => data.writeDoubleBE(n, 5 + i * 8));
  return data.toString('latin1');
}

function compose([a,b,c,d,x,y], [e,f,g,h,u,v]) {
  return [a*e+c*f, b*e+d*f, a*g+c*h, b*g+d*h, a*u+c*v+x, b*u+d*v+y];
}

function geometry([a,b,c,d,x,y], width, height) {
  const w = Math.hypot(a, b) * width;
  const h = Math.hypot(c, d) * height;
  if (!(w >= 1 && h >= 1 && w <= 1e6 && h <= 1e6 && Math.abs(x) <= 1e7 && Math.abs(y) <= 1e7)) return null;
  return {
    x: x + (a*width + c*height - w)/2,
    y: y + (b*width + d*height - h)/2,
    w, h, rotation: Math.atan2(b, a) * 180 / Math.PI,
  };
}

// PureRef (Qt) starts a new line on U+2029 only, and stores formatted notes as HTML.
const RICH_TEXT = /^\s*<(?:!DOCTYPE|html|qt|body|div|p|h[1-6]|ul|ol|table|pre|blockquote|span|center|b|i|br|hr)\b/i;
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function plainText(value) {
  if (!RICH_TEXT.test(value)) return value.replace(/[\u2028\u2029]/g, '\n');
  return value
    .replace(/<(style|head|script)\b[\s\S]*?<\/\1>|<!DOCTYPE[^>]*>/gi, '')
    .replace(/>\r?\n\s*</g, '><')
    .replace(/<br\b[^>]*>|<hr\b[^>]*>|<\/(p|div|h[1-6]|li|tr|pre|blockquote)>/gi, '\n')
    .replace(/<\/(td|th)>/gi, ' ')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, name) => {
      if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? match;
      const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : match;
    })
    .replace(/[\u2028\u2029]/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// A QSizeF, the same serialization as the transforms.
function noteSize(width, height) {
  const data = Buffer.alloc(21);
  data.writeUInt32BE(22);
  data.writeDoubleBE(width, 5);
  data.writeDoubleBE(height, 13);
  return data.toString('latin1');
}

function readNoteSize(blob) {
  if (!blob) return null;
  const data = Buffer.from(Buffer.from(blob).toString('utf8'), 'latin1');
  if (data.length !== 21 || data.readUInt32BE(0) !== 22) return null;
  const width = data.readDoubleBE(5), height = data.readDoubleBE(13);
  return width >= 1 && height >= 1 && width <= 1e6 && height <= 1e6 ? { width, height } : null;
}

function decode(bytes) {
  return database(db => {
    const tables = db.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table'").all();
    for (const name of ['items', 'images', 'items_images', 'items_notes']) {
      if (!tables.some(table => table.name === name)) throw new Error('Scène PureRef invalide.');
    }
    const rows = db.prepare(`SELECT id, parent, name, opacity, locked, CAST(transform AS BLOB) AS matrix
      FROM items ORDER BY z, id LIMIT ${MAX_ITEMS + 1}`).all();
    if (rows.length > MAX_ITEMS) throw new Error('Cette scène PureRef contient trop d’éléments.');
    const items = new Map(rows.map(row => [row.id, row]));
    const image = db.prepare(`SELECT img.id, img.width, img.height, img.data,
      CAST(ii.image_transform AS BLOB) AS matrix, CAST(ii.image_bounds AS BLOB) AS bounds
      FROM items_images ii JOIN images img ON img.id=ii.image WHERE ii.id=?`);
    const note = db.prepare('SELECT text, text_color, CAST(fixed_size AS BLOB) AS size FROM items_notes WHERE id=?');
    const assets = Object.create(null);
    const elements = [];
    let skipped = 0, simplified = 0, assetBytes = 0;
    for (const row of rows) {
      let matrix = readTransform(row.matrix);
      const parents = new Set([row.id]);
      let parent = items.get(row.parent);
      while (parent && !parents.has(parent.id)) {
        parents.add(parent.id);
        matrix = compose(readTransform(parent.matrix), matrix);
        parent = items.get(parent.parent);
      }
      if (parent) throw new Error('Groupes PureRef invalides.');
      const img = image.get(row.id);
      const label = note.get(row.id);
      if (img) {
        const data = img.data && Buffer.from(img.data);
        const ext = data && imageExtension(data);
        const local = readTransform(img.matrix);
        const world = compose(matrix, local);
        const shape = geometry(world, img.width, img.height);
        if (!ext || !shape) { skipped++; continue; }
        if (!assets[img.id]) {
          assetBytes += data.length;
          if (assetBytes > LIMIT) throw new Error('Les images PureRef dépassent 300 Mo.');
          assets[img.id] = { bytes: data.toString('base64'), ext };
        }
        const fullBounds = rectanglePath(img.width, img.height, local[4], local[5]);
        const [a, b, c, d] = world;
        if ((img.bounds && Buffer.from(img.bounds).toString('utf8') !== fullBounds)
          || a*d - b*c < 0 || Math.abs(a*c + b*d) > 1e-5
          || Math.abs(shape.w/shape.h - img.width/img.height) > 0.01) simplified++;
        elements.push({ ...shape, asset: img.id, name: row.name, opacity: row.opacity, locked: !!row.locked });
      } else if (typeof label?.text === 'string') {
        const text = plainText(label.text);
        const fixed = readNoteSize(label.size);
        const scale = Math.hypot(matrix[0], matrix[1]) || 1;
        const lines = text.split('\n');
        let w = fixed ? fixed.width : Math.max(120, ...lines.slice(0, 100).map(line => Math.min(600, line.length * 12)));
        let h = fixed ? fixed.height : Math.min(1800, Math.max(48, lines.length * 32));
        // A sized note keeps a margin around its text: the Opale box has none.
        if (fixed && w > NOTE_PADDING * 3 && h > NOTE_PADDING * 3) { w -= NOTE_PADDING * 2; h -= NOTE_PADDING * 2; }
        const shape = geometry(compose(matrix, [1, 0, 0, 1, -w/2, -h/2]), w, h);
        const fontSize = Math.min(2000, Math.max(6, Math.round(NOTE_FONT * scale)));
        if (shape) elements.push({ ...shape, text, color: label.text_color, ...(fixed ? { fontSize } : {}), locked: !!row.locked });
        else skipped++;
      } else skipped++;
    }
    return { elements, assets, skipped, simplified };
  }, unpack(bytes));
}

function userType(name, length) {
  const header = Buffer.alloc(10 + name.length + length);
  header.writeUInt32BE(1024);
  header.writeUInt32BE(name.length + 1, 5);
  header.write(name, 9);
  return { data: header, offset: 10 + name.length };
}

function rectanglePath(width, height, x, y) {
  const { data, offset } = userType('QPainterPath', 112);
  data.writeUInt32BE(5, offset);
  [[x,y], [x+width,y], [x+width,y+height], [x,y+height], [x,y]].forEach(([px,py], i) => {
    const pos = offset + 4 + 20*i;
    data.writeUInt32BE(i ? 1 : 0, pos);
    data.writeDoubleBE(px, pos + 4); data.writeDoubleBE(py, pos + 12);
  });
  return data.toString('latin1');
}

function order(n) {
  const { data, offset } = userType('BigRational', 32);
  [1,0,1,n,1,0,1,1].forEach((value, i) => data.writeUInt32BE(value, offset + i*4));
  return data.toString('latin1');
}

// Pixel size of a PNG or JPEG, the two formats PureRef embeds as they are.
function imageSize(bytes) {
  const ext = bytes.length >= 24 ? imageExtension(bytes) : '';
  if (ext === 'png') return { format: 'PNG', ext: '.png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  if (ext !== 'jpg' && ext !== 'jpeg') return null;
  for (let pos = 2; pos + 9 <= bytes.length;) {
    if (bytes[pos] !== 0xff) return null;
    const marker = bytes[pos + 1];
    if (marker === 0xff) { pos++; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { pos += 2; continue; }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { format: 'JPG', ext: '.jpg', height: bytes.readUInt16BE(pos + 5), width: bytes.readUInt16BE(pos + 7) };
    }
    pos += 2 + bytes.readUInt16BE(pos + 2);
  }
  return null;
}

const argb = (value, fallback) => /^#[\da-f]{6}$/i.test(value) ? '#ff' + value.slice(1)
  : /^#[\da-f]{8}$/i.test(value) ? value : fallback;

// Export request: [u32 header length][JSON { elements, sizes }][image files, end to end].
// An image element names its file by position with `blob`.
function parseExport(body) {
  if (body.length < 4) throw new Error('Demande d’export PureRef invalide.');
  const length = body.readUInt32LE(0);
  if (length > body.length - 4) throw new Error('Demande d’export PureRef invalide.');
  const header = JSON.parse(body.subarray(4, 4 + length).toString('utf8'));
  if (!Array.isArray(header?.elements) || !Array.isArray(header.sizes)) throw new Error('Demande d’export PureRef invalide.');
  let pos = 4 + length;
  const blobs = header.sizes.map(size => {
    if (!Number.isInteger(size) || size < 0 || pos + size > body.length) throw new Error('Images de l’export PureRef incomplètes.');
    const bytes = body.subarray(pos, pos + size);
    pos += size;
    return bytes;
  });
  return header.elements.map(el => Number.isInteger(el?.blob) ? { ...el, image: blobs[el.blob] } : el);
}

function encode(elements) {
  if (!Array.isArray(elements) || !elements.length || elements.length > MAX_ITEMS) throw new Error('Nombre d’éléments PureRef invalide.');
  return database((db, file) => {
    db.exec(`
      PRAGMA application_id=940753918; PRAGMA user_version=200101;
      CREATE TABLE images (width INTEGER,checksum TEXT,format TEXT,source TEXT,height INTEGER,data BLOB,source_type INTEGER,origin TEXT,id INTEGER PRIMARY KEY);
      CREATE TABLE items_groups (lock_mode INTEGER,background_color TEXT,id INTEGER PRIMARY KEY);
      CREATE TABLE items_drawings (strokes BLOB,id INTEGER PRIMARY KEY);
      CREATE TABLE items_notes (fixed_size TEXT,background_color TEXT,text_color TEXT,style INTEGER,text TEXT,id INTEGER PRIMARY KEY);
      CREATE TABLE items_images (playback_speed REAL,playback_frame INTEGER,playback_state INTEGER,image_bounds BLOB,image_transform BLOB,flags INTEGER,image INTEGER,id INTEGER PRIMARY KEY);
      CREATE TABLE items (comment INTEGER,opacity REAL,z REAL,locked INTEGER,parent INTEGER,sort_order BLOB,transform BLOB,name TEXT,id INTEGER PRIMARY KEY);
      CREATE TABLE metadata (thumbnail BLOB,saved INTEGER,last_load_checksum TEXT,last_load_path TEXT,last_save_path TEXT,vertical_scroll INTEGER,scene_rect TEXT,view_transform TEXT,application_version TEXT,horizontal_scroll INTEGER,id INTEGER PRIMARY KEY);
      BEGIN;
    `);
    const item = db.prepare('INSERT INTO items VALUES(NULL,?, ?, ?, -1, ?, ?, ?, ?)');
    const photo = db.prepare("INSERT INTO images VALUES(?,?,?,?,?,?,1,?,?)");
    const placed = db.prepare('INSERT INTO items_images VALUES(1,0,0,?,?,1,?,?)');
    const note = db.prepare('INSERT INTO items_notes VALUES(?,?,?,0,?,?)');
    const stored = new Map();   // one copy of an image placed several times
    for (const [id, el] of elements.entries()) {
      const { x, y, w, h, rotation, name } = el;
      if (![x,y,w,h,rotation].every(Number.isFinite) || w < 1 || h < 1) throw new Error('Dimensions PureRef invalides.');
      const angle = rotation * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
      const cx = x + w/2, cy = y + h/2;
      const opacity = Number.isFinite(el.opacity) ? Math.max(0, Math.min(1, el.opacity)) : 1;
      const html = typeof el.html === 'string' ? el.html : null;
      if (html !== null || typeof el.text === 'string') {
        // The note is drawn at PureRef's font size, then scaled to the Opale one.
        const k = Number.isFinite(el.scale) && el.scale > 0.01 && el.scale < 1000 ? el.scale : 1;
        const sized = html !== null || el.scale !== undefined;
        item.run(opacity, id+1, Number(!!el.locked), order(id+1), transform([c*k,s*k,-s*k,c*k,cx,cy]), null, id);
        note.run(sized ? noteSize(w/k, h/k) : null, el.background === undefined ? null : argb(el.background, null),
          argb(el.color, '#fff5f5f5'), html ?? el.text.replace(/\r?\n/g, '\u2029'), id);
        continue;
      }
      const bytes = Buffer.isBuffer(el.image) ? el.image : Buffer.from(typeof el.png === 'string' ? el.png : '', 'base64');
      const info = imageSize(bytes);
      if (!info) throw new Error('Image PureRef invalide (PNG ou JPEG attendu).');
      const { width, height } = info;
      if (!width || !height || width > 16384 || height > 16384) throw new Error('Dimensions de l’image PureRef invalides.');
      const source = (typeof name === 'string' ? name.slice(0, 160) : 'Image') + info.ext;
      const sx = w/width, sy = h/height;
      item.run(opacity, id+1, Number(!!el.locked), order(id+1), transform([c*sx,s*sx,-s*sy,c*sy,cx,cy]), source, id);
      const checksum = md5(bytes);
      let imageId = stored.get(checksum);
      if (imageId === undefined) {
        imageId = stored.size;
        stored.set(checksum, imageId);
        photo.run(width, checksum, info.format, source, height, bytes, source, imageId);
      }
      placed.run(rectanglePath(width,height,-width/2,-height/2), transform([1,0,0,1,-width/2,-height/2]), imageId, id);
    }
    db.exec("INSERT INTO metadata (id,saved,application_version,horizontal_scroll,vertical_scroll) VALUES (0,1,'2.1.3',0,0); COMMIT;");
    return pack(fs.readFileSync(file));
  });
}

module.exports = { decode, encode, parseExport, LIMIT, EXPORT_LIMIT };
