// Finds the font names a project file uses: ASS/SSA, DOCX, PSD, Premiere (.prproj), IDML/XML-ish.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const AdmZip = require('adm-zip');

function uniq(a) { return [...new Set(a.map((s) => s.trim()).filter(Boolean))]; }

function scanAss(text) {
  const names = [];
  let fmt = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^Format:/i.test(line) && fmt === null && /fontname/i.test(line)) {
      fmt = line.slice(7).split(',').map((s) => s.trim().toLowerCase());
    } else if (/^Style:/i.test(line)) {
      const parts = line.slice(6).split(',');
      const idx = fmt ? fmt.indexOf('fontname') : 1;
      if (parts[idx]) names.push(parts[idx].replace(/^@/, ''));
    }
    for (const m of line.matchAll(/\\fn([^\\}]+)/g)) names.push(m[1].replace(/^@/, ''));
  }
  return uniq(names);
}

function scanDocx(buf) {
  const zip = new AdmZip(buf);
  const names = [];
  const read = (n) => { const e = zip.getEntry(n); return e ? e.getData().toString('utf8') : ''; };
  const docs = ['word/document.xml', 'word/styles.xml', 'word/header1.xml', 'word/footer1.xml', 'word/numbering.xml'];
  for (const d of docs) {
    const x = read(d);
    for (const m of x.matchAll(/w:(?:ascii|hAnsi|cs|eastAsia)="([^"]+)"/g)) names.push(m[1]);
  }
  // fontTable lists fonts Word knows about; used fonts come from runs above. Theme fonts resolve via theme.
  const theme = read('word/theme/theme1.xml');
  const majors = [...theme.matchAll(/<a:(?:latin|cs) typeface="([^"]+)"/g)].map((m) => m[1]);
  return uniq(names.concat(majors).filter((n) => !/^\+/.test(n)));
}

// Photoshop text layers keep font PostScript names in EngineData as UTF-16BE strings: /Name (\xFE\xFF....)
function scanPsd(buf) {
  const names = [];
  const marker = Buffer.from('/Name (\xFE\xFF', 'latin1');
  let i = 0;
  while ((i = buf.indexOf(marker, i)) !== -1) {
    let j = i + marker.length;
    const chars = [];
    while (j + 1 < buf.length) {
      let hi = buf[j], lo = buf[j + 1];
      if (hi === 0x5c) { j++; hi = buf[j]; lo = buf[j + 1]; } // escaped byte
      if (hi === 0x00 && lo === 0x29) break; // ')'
      if (hi === 0x29) break;
      chars.push(String.fromCharCode((hi << 8) | lo));
      j += 2;
      if (chars.length > 120) break;
    }
    const s = chars.join('').replace(/\\/g, '');
    if (s && !/^(AdobeInvisFont|MyriadPro-Regular)$/.test(s) && /^[\x20-\x7e֐-׿]+$/.test(s)) names.push(s);
    i = j;
  }
  // Layer "font" descriptors in newer files also carry plain ASCII PostScript names
  return uniq(names);
}

// Premiere projects are gzipped XML; titles store fonts in several places (some base64).
function scanPrproj(buf, knownNames) {
  let xml;
  try { xml = zlib.gunzipSync(buf).toString('utf8'); } catch (_) { xml = buf.toString('utf8'); }
  const names = [];
  for (const m of xml.matchAll(/<(?:FontName|FontFamily|mFontName|PostScriptName)>([^<]{2,80})<\//gi)) names.push(m[1]);
  for (const m of xml.matchAll(/"(?:fontName|fontFamily|postScriptName)"\s*:\s*"([^"]{2,80})"/g)) names.push(m[1]);
  // Search decoded base64 blobs for known installed names (Essential Graphics/legacy titles)
  const haystacks = [xml];
  for (const m of xml.matchAll(/>([A-Za-z0-9+/=\r\n]{400,})</g)) {
    try { haystacks.push(Buffer.from(m[1], 'base64').toString('latin1')); } catch (_) {}
  }
  if (knownNames && knownNames.length) {
    const all = haystacks.join('\n');
    for (const n of knownNames) if (n.length > 3 && all.includes(n)) names.push(n);
  }
  return uniq(names);
}

function scanText(text, knownNames) {
  const names = [];
  for (const m of text.matchAll(/font-family\s*:\s*([^;}"]+)/gi)) names.push(...m[1].split(',').map((s) => s.replace(/['"]/g, '')));
  for (const n of knownNames || []) if (n.length > 3 && text.includes(n)) names.push(n);
  return uniq(names.filter((n) => !/^(serif|sans-serif|monospace|inherit|initial|cursive|fantasy|system-ui)$/i.test(n)));
}

function scanFile(file, knownNames) {
  const ext = path.extname(file).toLowerCase();
  const buf = fs.readFileSync(file);
  switch (ext) {
    case '.ass': case '.ssa': return { kind: 'ASS', names: scanAss(buf.toString('utf8')) };
    case '.docx': case '.dotx': return { kind: 'Word', names: scanDocx(buf) };
    case '.psd': case '.psb': return { kind: 'Photoshop', names: scanPsd(buf) };
    case '.prproj': return { kind: 'Premiere', names: scanPrproj(buf, knownNames) };
    case '.idml': {
      const zip = new AdmZip(buf);
      const names = [];
      for (const e of zip.getEntries()) {
        const x = e.getData().toString('utf8');
        for (const m of x.matchAll(/AppliedFont[^>]*>([^<]+)</g)) names.push(m[1]);
        for (const m of x.matchAll(/FontFamily="([^"]+)"/g)) names.push(m[1]);
      }
      return { kind: 'InDesign', names: uniq(names) };
    }
    default: return { kind: 'טקסט', names: scanText(buf.toString('utf8'), knownNames) };
  }
}

// Match names to the installed index (family, full name, PostScript, Hebrew name).
function matchNames(names, fonts) {
  const idx = new Map();
  for (const f of fonts) {
    for (const k of [f.family, f.fullName, f.postscript, f.hebrewName]) {
      if (!k) continue;
      const key = k.toLowerCase();
      if (!idx.has(key)) idx.set(key, []);
      idx.get(key).push(f.id);
    }
  }
  return names.map((n) => {
    const key = n.toLowerCase();
    let ids = idx.get(key) || idx.get(key.replace(/[-_]/g, ' ')) || [];
    if (!ids.length) ids = fonts.filter((f) => (f.family || '').toLowerCase().startsWith(key + ' ')).map((f) => f.id);
    return { name: n, found: ids.length > 0, fontIds: ids };
  });
}

module.exports = { scanFile, matchNames, scanAss, scanDocx, scanPsd, scanPrproj };
