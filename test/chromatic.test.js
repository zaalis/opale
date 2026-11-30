const test = require('node:test');
const assert = require('node:assert/strict');
const Chromatic = require('../shared/chromatic.js');
const Markdown = require('../shared/markdown.js');
const Board = require('../shared/board.js');

test('a dominant palette weights visible pixels and keeps neutral colors', () => {
  const colors = Chromatic.extract(new Uint8ClampedArray([
    255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 0, 25, 25, 25, 255,
  ]));
  assert.deepEqual(colors, [{ hex: '#FF0000', share: 67 }, { hex: '#191919', share: 33 }]);
  assert.deepEqual(Chromatic.extract(new Uint8ClampedArray([0, 0, 0, 0])), []);
  assert.match(Chromatic.svg(colors), /#FF0000 · 67 %/);
});

test('a note wheel survives sizing, alignment, and a switch of corner', () => {
  const palette = [{ hex: '#0066CC', share: 100 }];
  const raw = Markdown.rewriteImage('![Paysage|center|300](https://example.com/img.png)', { palette, paletteSide: 'left' });
  const moved = Markdown.rewriteImage(raw, { paletteSide: 'right', width: 480 });
  assert.match(Markdown.render(moved), /chromatic-note-image align-center/);
  assert.match(Markdown.render(moved), /width="480".*chromatic-note-wheel is-right/);
  assert.match(Markdown.render(moved), /#0066CC · 100 %/);
  assert.doesNotMatch(Markdown.render(Markdown.rewriteImage(moved, { palette: null })), /chromatic/);
});

test('a board wheel keeps its palette, image reference and group across saves', () => {
  const doc = Board.emptyDoc();
  const group = 'chromatic:pair';
  const image = Board.create('image', { group, data: { file: 'Image.png' } });
  doc.elements.push(image, Board.create('chromatic', { group, data: {
    imageId: image.id, colors: [{ hex: '#ff0088', share: 100 }, { hex: '"invalide', share: 2 }],
  } }));
  const [savedImage, savedWheel] = Board.parse(Board.serialize(doc)).doc.elements;
  assert.equal(savedWheel.group, savedImage.group);
  assert.ok(Board.isChromaticPair(savedWheel.group));
  assert.equal(savedWheel.data.imageId, savedImage.id);
  assert.deepEqual(savedWheel.data.colors, [{ hex: '#FF0088', share: 100 }]);
});

test('wheel shows equal segments on a gray background regardless of image proportions', () => {
  const svg = Chromatic.svg([{ hex: '#FF0000', share: 90 }, { hex: '#0000FF', share: 10 }]);
  assert.match(svg, /<rect[^>]+fill="#17181d"/);
  assert.match(svg, /M 100\.000 32\.000 A 68 68 0 0 1 100\.000 168\.000/);
  assert.match(svg, /M 100\.000 168\.000 A 68 68 0 0 1 100\.000 32\.000/);
  assert.doesNotMatch(svg, /hsl\(/);
});
