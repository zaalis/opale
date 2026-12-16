'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { encode, decode, parseExport } = require('../lib/pureref.js');

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=';
const image = { png, x: -200, y: 120, w: 100, h: 100, rotation: -30, opacity: 0.8, locked: true };

test('PureRef keeps embedded images, image geometry, opacity, and Unicode notes', () => {
  const scene = decode(encode([image, { x: 10, y: -100, w: 280, h: 60, rotation: 0, text: 'Références — été' }]));
  assert.equal(scene.elements.length, 2);
  assert.equal(scene.assets[0].bytes, png);
  assert.equal(scene.simplified, 0);
  const placed = scene.elements[0];
  for (const key of ['x', 'y', 'w', 'h', 'rotation']) assert.ok(Math.abs(placed[key] - image[key]) < 1e-8, key);
  assert.equal(placed.opacity, 0.8);
  assert.equal(placed.locked, true);
  assert.equal(scene.elements[1].text, 'Références — été');
});

test('PureRef refuses a damaged scene instead of importing a partial result', () => {
  const file = encode([image]);
  file[file.length - 1] ^= 1;
  assert.throws(() => decode(file), /endommagé/);
  assert.throws(() => decode(file.subarray(0, -1)), /incomplet/);
});

test('PureRef notes keep their size, scale and line breaks, and formatted notes come back as text', () => {
  const [plain, rich] = decode(encode([
    { x: 40, y: 60, w: 600, h: 300, rotation: 0, scale: 2, text: 'une\ndeux', color: '#1f1d16', background: '#ffffe08a' },
    { x: 0, y: 500, w: 320, h: 200, rotation: 0, scale: 1, html: '<div><h2>Titre &amp; suite</h2><ul><li>puce</li></ul>fin<br>ligne</div>' },
  ])).elements;
  assert.equal(plain.text, 'une\ndeux');
  assert.equal(plain.fontSize, 44);
  assert.equal(plain.color, '#ff1f1d16');
  // The 16 px PureRef margin, scaled, is removed again.
  for (const [key, value] of Object.entries({ x: 72, y: 92, w: 536, h: 236 })) assert.ok(Math.abs(plain[key] - value) < 1e-6, key);
  assert.equal(rich.text, 'Titre & suite\n- puce\nfin\nligne');
});

test('PureRef export request embeds JPEG and PNG files as they are, once per image', () => {
  // Smallest JPEG header the encoder needs: SOI, SOF0 (2 x 3 pixels), padding, EOI.
  const jpg = Buffer.from('ffd8ffc0000b080003000201011100ffd9000000000000000000', 'hex');
  const pngBytes = Buffer.from(png, 'base64');
  const header = Buffer.from(JSON.stringify({
    elements: [
      { blob: 0, x: 0, y: 0, w: 20, h: 30, rotation: 0 },
      { blob: 1, x: 100, y: 0, w: 10, h: 10, rotation: 0 },
      { blob: 0, x: 200, y: 0, w: 20, h: 30, rotation: 0 },
    ],
    sizes: [jpg.length, pngBytes.length],
  }));
  const length = Buffer.alloc(4); length.writeUInt32LE(header.length);
  const scene = decode(encode(parseExport(Buffer.concat([length, header, jpg, pngBytes]))));
  assert.equal(scene.elements.length, 3);
  assert.equal(Object.keys(scene.assets).length, 2);
  assert.equal(scene.elements[0].asset, scene.elements[2].asset);
  assert.equal(scene.assets[scene.elements[0].asset].bytes, jpg.toString('base64'));
  assert.equal(scene.assets[scene.elements[0].asset].ext, 'jpg');
  assert.throws(() => parseExport(Buffer.concat([length, header, jpg])), /incomplètes/);
});
