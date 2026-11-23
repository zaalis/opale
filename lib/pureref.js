'use strict';

// PureRef 2.x layout and SQL schema from LazyRef's format research.
// https://github.com/achrllrogia45/LazyRef/blob/main/docs/FORMAT.md
// Schema attribution: pureref.LICENSE
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { imageExtension } = require('./miro-media.js');
const LIMIT = 40 * 1024 * 1024;
const MAX_ITEMS = 2000;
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
    const note = db.prepare('SELECT text, text_color FROM items_notes WHERE id=?');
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
          if (assetBytes > LIMIT) throw new Error('Les images PureRef dépassent 40 Mo.');
          assets[img.id] = { bytes: data.toString('base64'), ext };
        }
        const fullBounds = rectanglePath(img.width, img.height, local[4], local[5]);
        const [a, b, c, d] = world;
        if ((img.bounds && Buffer.from(img.bounds).toString('utf8') !== fullBounds)
          || a*d - b*c < 0 || Math.abs(a*c + b*d) > 1e-5
          || Math.abs(shape.w/shape.h - img.width/img.height) > 0.01) simplified++;
        elements.push({ ...shape, asset: img.id, name: row.name, opacity: row.opacity, locked: !!row.locked });
      } else if (typeof label?.text === 'string') {
        const lines = label.text.split('\n');
        const w = Math.max(120, ...lines.slice(0, 100).map(line => Math.min(600, line.length * 12)));
        const h = Math.min(1800, Math.max(48, lines.length * 32));
        const shape = geometry(compose(matrix, [1, 0, 0, 1, -w/2, -h/2]), w, h);
        if (shape) elements.push({ ...shape, text: label.text, color: label.text_color, locked: !!row.locked });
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
    const photo = db.prepare("INSERT INTO images VALUES(?,?,'PNG',?,?,?,1,?,?)");
    const placed = db.prepare('INSERT INTO items_images VALUES(1,0,0,?,?,1,?,?)');
    const note = db.prepare('INSERT INTO items_notes VALUES(NULL,NULL,?,0,?,?)');
    for (const [id, el] of elements.entries()) {
      const { x, y, w, h, rotation, name } = el;
      if (![x,y,w,h,rotation].every(Number.isFinite) || w < 1 || h < 1) throw new Error('Dimensions PureRef invalides.');
      const angle = rotation * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
      const cx = x + w/2, cy = y + h/2;
      const opacity = Number.isFinite(el.opacity) ? Math.max(0, Math.min(1, el.opacity)) : 1;
      if (typeof el.text === 'string') {
        const color = /^#[\da-f]{6}$/i.test(el.color) ? '#ff' + el.color.slice(1) : '#fff5f5f5';
        item.run(1, id+1, Number(!!el.locked), order(id+1), transform([c,s,-s,c,cx,cy]), null, id);
        note.run(color, el.text, id);
        continue;
      }
      const bytes = Buffer.from(typeof el.png === 'string' ? el.png : '', 'base64');
      if (bytes.length < 24 || imageExtension(bytes) !== 'png') throw new Error('Image PNG PureRef invalide.');
      const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
      if (!width || !height || width > 16384 || height > 16384) throw new Error('Dimensions de l’image PureRef invalides.');
      const source = (typeof name === 'string' ? name.slice(0, 160) : 'Image') + '.png';
      const sx = w/width, sy = h/height;
      item.run(opacity, id+1, Number(!!el.locked), order(id+1), transform([c*sx,s*sx,-s*sy,c*sy,cx,cy]), source, id);
      photo.run(width, md5(bytes), source, height, bytes, source, id);
      placed.run(rectanglePath(width,height,-width/2,-height/2), transform([1,0,0,1,-width/2,-height/2]), id, id);
    }
    db.exec("INSERT INTO metadata (id,saved,application_version,horizontal_scroll,vertical_scroll) VALUES (0,1,'2.1.3',0,0); COMMIT;");
    return pack(fs.readFileSync(file));
  });
}

module.exports = { decode, encode, LIMIT };
