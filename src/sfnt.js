// Web font conversion and name fixing.
// - WOFF 1.0 -> TTF/OTF (zlib per table)
// - WOFF2 -> TTF/OTF (wawoff2)
// - Rewrite the 'name' table when a web font carries missing/garbage names.
const zlib = require('zlib');

function kind(buf) {
  const sig = buf.slice(0, 4).toString('latin1');
  if (sig === 'wOFF') return 'woff';
  if (sig === 'wOF2') return 'woff2';
  if (sig === 'OTTO') return 'otf';
  if (sig === 'ttcf') return 'ttc';
  if (buf.readUInt32BE(0) === 0x00010000 || sig === 'true') return 'ttf';
  return null;
}

function calcChecksum(buf) {
  const padded = buf.length % 4 ? Buffer.concat([buf, Buffer.alloc(4 - (buf.length % 4))]) : buf;
  let sum = 0;
  for (let i = 0; i < padded.length; i += 4) sum = (sum + padded.readUInt32BE(i)) >>> 0;
  return sum;
}

// tables: [{tag, data}] -> sfnt buffer with directory and checkSumAdjustment
function buildSfnt(flavor, tables) {
  tables = tables.slice().sort((a, b) => (a.tag < b.tag ? -1 : 1));
  const n = tables.length;
  let p = 1; while (p * 2 <= n) p *= 2;
  const header = Buffer.alloc(12 + 16 * n);
  header.writeUInt32BE(flavor, 0);
  header.writeUInt16BE(n, 4);
  header.writeUInt16BE(p * 16, 6);
  header.writeUInt16BE(Math.log2(p), 8);
  header.writeUInt16BE(n * 16 - p * 16, 10);
  let offset = header.length;
  const chunks = [];
  let headOffset = -1;
  tables.forEach((t, i) => {
    let data = t.data;
    if (t.tag === 'head') { data = Buffer.from(data); data.writeUInt32BE(0, 8); headOffset = offset; }
    const b = 12 + i * 16;
    header.write(t.tag.padEnd(4, ' '), b, 'latin1');
    header.writeUInt32BE(calcChecksum(data), b + 4);
    header.writeUInt32BE(offset, b + 8);
    header.writeUInt32BE(data.length, b + 12);
    const pad = (4 - (data.length % 4)) % 4;
    chunks.push(data, Buffer.alloc(pad));
    offset += data.length + pad;
  });
  const out = Buffer.concat([header, ...chunks]);
  if (headOffset >= 0) out.writeUInt32BE((0xB1B0AFBA - calcChecksum(out)) >>> 0, headOffset + 8);
  return out;
}

function readSfntTables(buf) {
  const n = buf.readUInt16BE(4);
  const tables = [];
  for (let i = 0; i < n; i++) {
    const b = 12 + i * 16;
    const tag = buf.toString('latin1', b, b + 4);
    const off = buf.readUInt32BE(b + 8);
    const len = buf.readUInt32BE(b + 12);
    tables.push({ tag, data: buf.slice(off, off + len) });
  }
  return { flavor: buf.readUInt32BE(0), tables };
}

function woff1ToSfnt(buf) {
  const flavor = buf.readUInt32BE(4);
  const n = buf.readUInt16BE(12);
  const tables = [];
  for (let i = 0; i < n; i++) {
    const b = 44 + i * 20;
    const tag = buf.toString('latin1', b, b + 4);
    const off = buf.readUInt32BE(b + 4);
    const comp = buf.readUInt32BE(b + 8);
    const orig = buf.readUInt32BE(b + 12);
    let data = buf.slice(off, off + comp);
    if (comp < orig) data = zlib.inflateSync(data);
    tables.push({ tag, data });
  }
  return buildSfnt(flavor, tables);
}

let wawoff2 = null;
async function toSfnt(buf) {
  const k = kind(buf);
  if (k === 'woff') return woff1ToSfnt(buf);
  if (k === 'woff2') {
    wawoff2 = wawoff2 || require('wawoff2');
    return Buffer.from(await wawoff2.decompress(buf));
  }
  if (k === 'ttf' || k === 'otf' || k === 'ttc') return buf;
  throw new Error('פורמט פונט לא מוכר');
}

// Writes a fresh name table (Windows Unicode English + Mac Roman) for the given names.
function buildNameTable(names) {
  const ids = [
    [1, names.family], [2, names.subfamily], [3, names.unique], [4, names.full],
    [5, names.version || 'Version 1.000'], [6, names.postscript], [16, names.typoFamily], [17, names.typoSubfamily]
  ].filter(([, v]) => v);
  const recs = [];
  for (const [id, v] of ids) {
    recs.push({ platform: 3, enc: 1, lang: 0x409, id, data: Buffer.from(v, 'utf16le').swap16() });
    if (/^[\x20-\x7e]*$/.test(v)) recs.push({ platform: 1, enc: 0, lang: 0, id, data: Buffer.from(v, 'latin1') });
  }
  recs.sort((a, b) => a.platform - b.platform || a.enc - b.enc || a.lang - b.lang || a.id - b.id);
  const head = Buffer.alloc(6 + recs.length * 12);
  head.writeUInt16BE(0, 0); head.writeUInt16BE(recs.length, 2); head.writeUInt16BE(head.length, 4);
  let off = 0;
  recs.forEach((r, i) => {
    const b = 6 + i * 12;
    head.writeUInt16BE(r.platform, b); head.writeUInt16BE(r.enc, b + 2); head.writeUInt16BE(r.lang, b + 4);
    head.writeUInt16BE(r.id, b + 6); head.writeUInt16BE(r.data.length, b + 8); head.writeUInt16BE(off, b + 10);
    off += r.data.length;
  });
  return Buffer.concat([head, ...recs.map((r) => r.data)]);
}

const WEIGHT_NAMES = { 100: 'Thin', 200: 'ExtraLight', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black' };

// Rename an sfnt buffer to family/weight/italic (used for site fonts with broken names).
function renameSfnt(buf, family, weight, italic) {
  const { flavor, tables } = readSfntTables(buf);
  const w = Math.round((weight || 400) / 100) * 100;
  let style = WEIGHT_NAMES[w] || 'Regular';
  if (italic) style = style === 'Regular' ? 'Italic' : style + ' Italic';
  const ribbi = (w === 400 || w === 700);
  const legacyFamily = ribbi ? family : `${family} ${WEIGHT_NAMES[w] || w}`;
  const legacySub = ribbi ? (w === 700 ? (italic ? 'Bold Italic' : 'Bold') : (italic ? 'Italic' : 'Regular')) : (italic ? 'Italic' : 'Regular');
  const ps = (family.replace(/[^A-Za-z0-9]/g, '') || 'Font') + '-' + style.replace(/ /g, '');
  const name = buildNameTable({
    family: legacyFamily, subfamily: legacySub, unique: `Fontix:${ps}`, full: `${family} ${style}`.replace(/ Regular$/, ' Regular'),
    postscript: ps.slice(0, 63), typoFamily: family, typoSubfamily: style
  });
  const out = tables.filter((t) => t.tag !== 'name');
  out.push({ tag: 'name', data: name });
  return buildSfnt(flavor, out);
}

module.exports = { kind, toSfnt, woff1ToSfnt, renameSfnt, readSfntTables, buildSfnt };
