// Font parsing: names, coverage, Hebrew check, languages, auto category.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const fontkit = require('fontkit');

const FONT_EXT = new Set(['.ttf', '.otf', '.ttc', '.otc']);

const HEB_LETTERS = range(0x05D0, 0x05EA);
const HEB_FINALS = [0x05DA, 0x05DD, 0x05DF, 0x05E3, 0x05E5];
const HEB_NIQQUD = [...range(0x05B0, 0x05BC), 0x05C1, 0x05C2, 0x05C7];
const HEB_GERESH = [0x05F3, 0x05F4];
const HEB_MAQAF = [0x05BE];

const LANGS = {
  hebrew: HEB_LETTERS,
  latin: [...range(0x41, 0x5A), ...range(0x61, 0x7A)],
  japanese: [...range(0x3042, 0x3093), ...range(0x30A2, 0x30F3), 0x65E5, 0x672C, 0x8A9E],
  arabic: range(0x0627, 0x064A),
  cyrillic: range(0x0410, 0x044F),
  greek: range(0x0391, 0x03C9)
};

function range(a, b) { const r = []; for (let i = a; i <= b; i++) r.push(i); return r; }

function isFontFile(p) { return FONT_EXT.has(path.extname(p).toLowerCase()); }

function hashFile(p) {
  return crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex');
}

function idFor(file, index) {
  return crypto.createHash('sha1').update(file.toLowerCase() + '#' + (index || 0)).digest('hex').slice(0, 16);
}

// Read a name record, preferring a given Windows language id.
function nameRecord(font, key, lang) {
  const rec = font.name && font.name.records && font.name.records[key];
  if (!rec) return null;
  if (lang && rec[lang]) return rec[lang];
  return rec.en || rec[Object.keys(rec)[0]] || null;
}

function hebrewName(font) {
  const recs = font.name && font.name.records;
  if (!recs) return null;
  for (const key of ['preferredFamily', 'fontFamily', 'fullName']) {
    const r = recs[key];
    if (!r) continue;
    for (const lang of Object.keys(r)) {
      if (/^he/i.test(lang) && /[֐-׿]/.test(r[lang])) return r[lang];
    }
    // some fonts store the Hebrew name under another language tag
    for (const lang of Object.keys(r)) {
      if (/[֐-׿]/.test(r[lang])) return r[lang];
    }
  }
  return null;
}

// Compact list of code point ranges the face covers: [[start, end], ...]
function cmapRanges(font) {
  const set = (font.characterSet || []).slice().sort((a, b) => a - b);
  const out = [];
  for (const c of set) {
    const last = out[out.length - 1];
    if (last && c === last[1] + 1) last[1] = c; else out.push([c, c]);
  }
  return out.length > 3000 ? out.slice(0, 3000) : out;
}

function coverage(font, codes) {
  let n = 0;
  for (const c of codes) if (font.hasGlyphForCodePoint(c)) n++;
  return n / codes.length;
}

function hebrewReport(font) {
  const has = (list) => list.filter((c) => font.hasGlyphForCodePoint(c)).length;
  const letters = has(HEB_LETTERS);
  return {
    letters: letters === HEB_LETTERS.length,
    lettersCount: letters,
    finals: has(HEB_FINALS) === HEB_FINALS.length,
    niqqud: has(HEB_NIQQUD) === HEB_NIQQUD.length,
    niqqudCount: has(HEB_NIQQUD),
    geresh: has(HEB_GERESH) === HEB_GERESH.length,
    maqaf: has(HEB_MAQAF) === HEB_MAQAF.length
  };
}

function languages(font) {
  const out = [];
  for (const [k, codes] of Object.entries(LANGS)) if (coverage(font, codes) >= 0.9) out.push(k);
  return out;
}

const KEYWORDS = [
  ['handwriting', /(script|hand|brush|marker|pen|cursive|kalligr|calligr|signature|scribble|כתב.?יד|ktav|יד)/i],
  ['comic', /(comic|cartoon|manga|anime|bubble|balloon|קומיקס)/i],
  ['monospace', /(mono|code|console|courier|typewriter)/i],
  ['blackletter', /(gothic|fraktur|blackletter|textura|old english)/i],
  ['display', /(display|headline|poster|title|deco|stencil|shadow|outline|inline|3d|grunge)/i],
  ['serif', /(serif(?!.*sans)|roman|times|garamond|bodoni|didot|caslon|baskerville|frank ?ruhl|david|narkis|hadassah|miriam ?fixed)/i],
  ['sans', /(sans|grotesk|grotesque|gothic sans|helvet|arial|rubik|heebo|assistant|alef|open sans|noto sans)/i]
];

// Best-guess category from tables and names. Returns {category, confidence}.
function classify(font, names) {
  const hay = [names.family, names.fullName, names.postscript, names.hebrew].filter(Boolean).join(' ');
  if (font.post && font.post.isFixedPitch) return { category: 'monospace', confidence: 0.95 };
  if (KEYWORDS[1][1].test(hay)) return { category: 'comic', confidence: 0.8 };
  const os2 = font['OS/2'];
  if (os2 && os2.panose) {
    const p = os2.panose;
    if (p[0] === 3) return { category: 'handwriting', confidence: 0.85 };
    if (p[0] === 4) return { category: 'display', confidence: 0.7 };
    if (p[0] === 2 && p[3] === 9) return { category: 'monospace', confidence: 0.85 };
  }
  for (const [cat, re] of KEYWORDS) if (re.test(hay)) {
    if (cat === 'serif' && /sans/i.test(hay)) continue;
    return { category: cat, confidence: 0.75 };
  }
  if (os2 && typeof os2.sFamilyClass === 'number') {
    const cls = os2.sFamilyClass >> 8;
    if (cls >= 1 && cls <= 7) return { category: 'serif', confidence: 0.7 };
    if (cls === 8) return { category: 'sans', confidence: 0.7 };
    if (cls === 9) return { category: 'display', confidence: 0.6 };
    if (cls === 10) return { category: 'handwriting', confidence: 0.7 };
  }
  if (os2 && os2.panose && os2.panose[0] === 2) {
    const serif = os2.panose[1];
    if (serif >= 11 && serif <= 13) return { category: 'sans', confidence: 0.65 };
    if (serif >= 2 && serif <= 10) return { category: 'serif', confidence: 0.6 };
  }
  return { category: 'sans', confidence: 0.3 };
}

function licenseOf(names) {
  const t = ((names.license || '') + ' ' + (names.licenseURL || '')).toLowerCase();
  if (!t.trim()) return null;
  if (t.includes('open font license') || t.includes('scripts.sil.org/ofl') || t.includes('openfontlicense')) return 'OFL';
  if (t.includes('apache')) return 'Apache';
  if (t.includes('ubuntu font licence')) return 'UFL';
  if (t.includes('public domain') || t.includes('cc0')) return 'חופשי';
  if (t.includes('commercial') || t.includes('eula') || t.includes('all rights reserved') || t.includes('license required')) return 'מסחרי';
  return 'אחר';
}

function describe(font, file, index, extra) {
  const names = {
    family: nameRecord(font, 'preferredFamily') || nameRecord(font, 'fontFamily') || font.familyName,
    subfamily: nameRecord(font, 'preferredSubfamily') || nameRecord(font, 'fontSubfamily') || font.subfamilyName,
    fullName: font.fullName || nameRecord(font, 'fullName'),
    postscript: font.postscriptName,
    hebrew: hebrewName(font),
    version: nameRecord(font, 'version'),
    designer: nameRecord(font, 'designer'),
    manufacturer: nameRecord(font, 'manufacturer'),
    license: nameRecord(font, 'license'),
    licenseURL: nameRecord(font, 'licenseURL')
  };
  const os2 = font['OS/2'] || {};
  const axes = font.variationAxes ? Object.entries(font.variationAxes).map(([tag, a]) => ({ tag, name: a.name, min: a.min, max: a.max, def: a.default })) : [];
  const heb = hebrewReport(font);
  const cls = classify(font, names);
  const stat = fs.statSync(file);
  return {
    id: idFor(file, index),
    file,
    index: index || 0,
    ext: path.extname(file).toLowerCase(),
    size: stat.size,
    mtime: stat.mtimeMs,
    family: names.family || path.basename(file, path.extname(file)),
    subfamily: names.subfamily || 'Regular',
    fullName: names.fullName || names.family,
    postscript: names.postscript || null,
    hebrewName: names.hebrew,
    version: names.version,
    designer: names.designer,
    manufacturer: names.manufacturer,
    license: licenseOf(names),
    weight: os2.usWeightClass || 400,
    italic: !!(os2.fsSelection && os2.fsSelection.italic) || /italic|oblique/i.test(names.subfamily || ''),
    variable: axes.length > 0,
    axes,
    glyphs: font.numGlyphs,
    features: (font.availableFeatures || []).slice(0, 60),
    hebrew: heb,
    hasHebrew: heb.lettersCount >= 20,
    languages: languages(font),
    ranges: cmapRanges(font),
    category: cls.category,
    categoryConfidence: cls.confidence,
    ...(extra || {})
  };
}

// Parse a font file. Returns an array (collections give several faces).
function parseFile(file, extra) {
  let f;
  try { f = fontkit.openSync(file); } catch (e) { return []; }
  const out = [];
  try {
    if (f.fonts && Array.isArray(f.fonts)) {
      f.fonts.forEach((face, i) => { try { out.push(describe(face, file, i, extra)); } catch (_) {} });
    } else {
      out.push(describe(f, file, 0, extra));
    }
  } catch (_) {}
  return out;
}

function listFontFiles(dir, recursive) {
  const out = [];
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && recursive) out.push(...listFontFiles(p, true));
    else if (e.isFile() && isFontFile(p)) out.push(p);
  }
  return out;
}

// Character map for a face: list of code points (capped).
function charMap(file, index, limit) {
  let f = fontkit.openSync(file);
  if (f.fonts) f = f.fonts[index || 0];
  const set = f.characterSet.filter((c) => c > 0x20).sort((a, b) => a - b);
  return set.slice(0, limit || 4000);
}

function missingChars(file, index, text) {
  let f = fontkit.openSync(file);
  if (f.fonts) f = f.fonts[index || 0];
  const miss = new Set();
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c <= 0x20 || c === 0x200F || c === 0x200E) continue;
    if (!f.hasGlyphForCodePoint(c)) miss.add(ch);
  }
  return [...miss];
}

module.exports = { parseFile, listFontFiles, isFontFile, hashFile, charMap, missingChars, classify, LANGS, FONT_EXT };
