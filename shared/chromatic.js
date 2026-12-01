(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OpaleChromatic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function normalize(colors) {
    return (Array.isArray(colors) ? colors : []).filter((color) =>
      color && /^#[a-f0-9]{6}$/i.test(color.hex) && Number.isInteger(color.share) && color.share > 0 && color.share <= 100
    ).slice(0, 8).map(({ hex, share }) => ({ hex: hex.toUpperCase(), share }));
  }

  function lab(rgb) {
    const [r, g, b] = rgb.map((n) => n <= 10 ? n / 3294.6 : ((n / 255 + 0.055) / 1.055) ** 2.4);
    const l = Math.cbrt(0.41222147 * r + 0.53633254 * g + 0.05144599 * b);
    const m = Math.cbrt(0.21190350 * r + 0.68069955 * g + 0.10739696 * b);
    const s = Math.cbrt(0.08830246 * r + 0.28171884 * g + 0.62997870 * b);
    return [0.21045426 * l + 0.79361779 * m - 0.00407205 * s,
      1.97799850 * l - 2.42859221 * m + 0.45059371 * s,
      0.02590404 * l + 0.78277177 * m - 0.80867577 * s];
  }

  const distance = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  function extract(pixels) {
    // Quantize the sample first so that large flat areas contribute by weight.
    const bins = new Map();
    let total = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const weight = pixels[i + 3] / 255;
      if (weight < 0.1) continue;
      const rgb = [pixels[i], pixels[i + 1], pixels[i + 2]];
      const key = (rgb[0] >> 3) * 1024 + (rgb[1] >> 3) * 32 + (rgb[2] >> 3);
      if (!bins.has(key)) bins.set(key, { weight: 0, rgb: [0, 0, 0] });
      const bin = bins.get(key);
      bin.weight += weight;
      rgb.forEach((channel, j) => { bin.rgb[j] += channel * weight; });
      total += weight;
    }
    const samples = [...bins.values()].sort((a, b) => b.weight - a.weight);
    if (!samples.length) return [];
    for (const sample of samples) {
      sample.rgb = sample.rgb.map((channel) => channel / sample.weight);
      sample.lab = lab(sample.rgb);
    }
    const centers = [samples[0].lab];
    // Pick distinct seeds by perceptual distance, with preference for large areas.
    while (centers.length < 8) {
      let score = 0; let next;
      for (const sample of samples) {
        const gap = Math.min(...centers.map((center) => distance(center, sample.lab)));
        const candidate = gap * Math.sqrt(sample.weight);
        if (gap >= 0.0036 && candidate > score) { score = candidate; next = sample; }
      }
      if (!next) break;
      centers.push(next.lab);
    }
    let groups;
    for (let pass = 0; pass < 8; pass++) {
      groups = centers.map(() => ({ weight: 0, lab: [0, 0, 0], rgb: [0, 0, 0] }));
      for (const sample of samples) {
        let index = 0; let nearest = Infinity;
        centers.forEach((center, j) => {
          const gap = distance(center, sample.lab);
          if (gap < nearest) { index = j; nearest = gap; }
        });
        const group = groups[index];
        group.weight += sample.weight;
        for (let j = 0; j < 3; j++) {
          group.lab[j] += sample.lab[j] * sample.weight;
          group.rgb[j] += sample.rgb[j] * sample.weight;
        }
      }
      groups.forEach((group, i) => {
        if (group.weight) centers[i] = group.lab.map((channel) => channel / group.weight);
      });
    }
    return normalize(groups.sort((a, b) => b.weight - a.weight).filter((group) => group.weight / total >= 0.01).map((group) => ({
      hex: '#' + group.rgb.map((channel) => Math.round(channel / group.weight).toString(16).padStart(2, '0')).join(''),
      share: Math.round(group.weight / total * 100),
    })));
  }

  function svg(colors) {
    colors = normalize(colors);
    if (!colors.length) return '';
    let angle = -90;
    const point = (degrees) => {
      const radians = degrees * Math.PI / 180;
      return `${(100 + 68 * Math.cos(radians)).toFixed(3)} ${(100 + 68 * Math.sin(radians)).toFixed(3)}`;
    };
    const segments = colors.map(({ hex, share }) => {
      const sweep = 360 / colors.length;
      const title = `<title>${hex} · ${share} %</title>`;
      if (sweep >= 359.999) return `<circle cx="100" cy="100" r="68" fill="none" stroke="${hex}" stroke-width="24">${title}</circle>`;
      const path = `<path d="M ${point(angle)} A 68 68 0 ${sweep > 180 ? 1 : 0} 1 ${point(angle + sweep)}" fill="none" stroke="${hex}" stroke-width="24">${title}</path>`;
      angle += sweep;
      return path;
    }).join('');
    return `<svg class="chromatic-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" role="img" aria-label="Roue chromatique, ${colors.map(({ hex, share }) => `${hex} ${share} %`).join(', ')}"><rect x="2" y="2" width="196" height="196" rx="22" fill="#17181d" stroke="#626570"/>${segments}</svg>`;
  }

  const summary = (colors) => normalize(colors).map(({ hex, share }) => `${hex} · ${share} %`).join('\n');
  return { normalize, extract, svg, summary };
});
