'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { encode, decode } = require('../lib/pureref.js');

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
