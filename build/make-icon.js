// Builds the Fontix icon (logo ג2): blue rounded square, white F with dark outline, dark x.
// Output: build/icon.svg, build/icon.png (512), build/icon.ico (16-256).
const fs = require('fs');
const path = require('path');
const fontkit = require('fontkit');
const { Resvg } = require('@resvg/resvg-js');

const fontFile = require.resolve('@fontsource/rubik/files/rubik-latin-800-normal.woff');
const font = fontkit.openSync(fontFile);

function glyphPath(ch, x, baseline, size) {
  const run = font.layout(ch);
  const g = run.glyphs[0];
  const scale = size / font.unitsPerEm;
  // fontkit paths are y-up; flip into SVG space
  return g.path.scale(scale, -scale).translate(x, baseline).toSVG();
}

const F = glyphPath('F', 18, 63, 52);
const X = glyphPath('x', 47, 63, 32);

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 84 84" width="84" height="84">
<rect width="84" height="84" rx="20" fill="#4d8ff0"/>
<path d="${F}" fill="none" stroke="#1d1d1f" stroke-width="4.4" stroke-linejoin="round"/>
<path d="${F}" fill="#ffffff"/>
<path d="${X}" fill="#1d1d1f"/>
</svg>`;

const out = path.join(__dirname);
fs.writeFileSync(path.join(out, 'icon.svg'), svg);

function png(size) {
  return new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
}

fs.writeFileSync(path.join(out, 'icon.png'), png(512));

// ICO with embedded PNGs
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const images = sizes.map(png);
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
const dir = Buffer.alloc(16 * sizes.length);
let offset = 6 + dir.length;
sizes.forEach((s, i) => {
  const b = i * 16;
  dir.writeUInt8(s >= 256 ? 0 : s, b);
  dir.writeUInt8(s >= 256 ? 0 : s, b + 1);
  dir.writeUInt8(0, b + 2); dir.writeUInt8(0, b + 3);
  dir.writeUInt16LE(1, b + 4); dir.writeUInt16LE(32, b + 6);
  dir.writeUInt32LE(images[i].length, b + 8);
  dir.writeUInt32LE(offset, b + 12);
  offset += images[i].length;
});
fs.writeFileSync(path.join(out, 'icon.ico'), Buffer.concat([header, dir, ...images]));
console.log('icon written');
