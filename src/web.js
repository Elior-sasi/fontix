// Fonts from the web: scan any page for download links, download/extract,
// and the Fontsource catalog (all Google Fonts) with full-family downloads
// from the google/fonts repository.
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { isFontFile } = require('./fonts');

let fetchImpl = globalThis.fetch;
function setFetch(f) { fetchImpl = f; }

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Fontix/1.0';
const DL_EXT = /\.(ttf|otf|ttc|otc|zip|woff2?)(\?|#|$)/i;

function decodeEntities(s) {
  return s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

function stripTags(s) { return decodeEntities(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(); }

// Returns [{url, label, kind}] of likely font downloads offered by the page itself.
async function scanPage(pageUrl) {
  const res = await fetchImpl(pageUrl, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`האתר החזיר שגיאה ${res.status}`);
  const html = await res.text();
  const base = res.url || pageUrl;
  const found = new Map();
  const re = /<a\b([^>]*?)href\s*=\s*["']([^"'#]+)["']([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const attrs = m[1] + ' ' + m[3];
    let href;
    try { href = new URL(decodeEntities(m[2]), base).toString(); } catch (_) { continue; }
    if (!/^https?:/i.test(href)) continue;
    const label = stripTags(m[4]) || path.basename(new URL(href).pathname);
    const isFile = DL_EXT.test(href);
    const looksDownload = /\bdownload\b/i.test(attrs) || /(download|הורד|להורדה)/i.test(label) || /\/(download|dl)(\/|\?|$)/i.test(href);
    if (!isFile && !looksDownload) continue;
    const kind = isFile ? (href.match(DL_EXT)[1].toLowerCase()) : 'link';
    if (kind === 'woff' || kind === 'woff2') continue; // web formats: not installable as-is
    if (!found.has(href)) found.set(href, { url: href, label: label.slice(0, 120), kind });
  }
  return [...found.values()];
}

function filenameFrom(res, url) {
  const cd = res.headers.get('content-disposition') || '';
  const star = cd.match(/filename\*\s*=\s*[^']*''([^;]+)/i);
  if (star) return decodeURIComponent(star[1].trim().replace(/"/g, ''));
  const plain = cd.match(/filename\s*=\s*"?([^";]+)"?/i);
  if (plain) return plain[1].trim();
  return decodeURIComponent(path.basename(new URL(url).pathname)) || 'font';
}

function safeName(n) { return n.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 150); }

// Downloads one URL into dir. ZIPs are extracted. Returns list of font file paths.
async function downloadToDir(url, dir, referer) {
  fs.mkdirSync(dir, { recursive: true });
  const res = await fetchImpl(url, { headers: { 'User-Agent': UA, ...(referer ? { Referer: referer } : {}) } });
  if (!res.ok) throw new Error(`ההורדה נכשלה (${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  let name = safeName(filenameFrom(res, url));
  return saveBuffer(buf, name, dir);
}

function sniff(buf) {
  const sig = buf.slice(0, 4).toString('latin1');
  if (buf[0] === 0x50 && buf[1] === 0x4b) return 'zip';
  if (sig === 'OTTO') return 'otf';
  if (sig === 'ttcf') return 'ttc';
  if (buf.readUInt32BE(0) === 0x00010000 || sig === 'true') return 'ttf';
  if (sig === 'wOFF' || sig === 'wOF2') return 'woff';
  return null;
}

function saveBuffer(buf, name, dir) {
  const kind = sniff(buf);
  if (kind === 'zip') return extractZip(buf, dir);
  if (!kind || kind === 'woff') return [];
  if (!isFontFile(name)) name = name.replace(/\.[^.]*$/, '') + '.' + kind;
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, name);
  fs.writeFileSync(p, buf);
  return [p];
}

function extractZip(buf, dir) {
  const out = [];
  fs.mkdirSync(dir, { recursive: true });
  const zip = new AdmZip(buf);
  for (const e of zip.getEntries()) {
    if (e.isDirectory) continue;
    const base = path.basename(e.entryName);
    if (base.startsWith('._') || e.entryName.includes('__MACOSX')) continue;
    const data = e.getData();
    if (/\.zip$/i.test(base)) { out.push(...extractZip(data, dir)); continue; }
    if (!isFontFile(base)) continue;
    const p = path.join(dir, safeName(base));
    fs.writeFileSync(p, data);
    out.push(p);
  }
  return out;
}

// ---- Fontsource / Google Fonts ----
let catalogCache = null;
async function catalog(cacheFile) {
  if (catalogCache) return catalogCache;
  try {
    const st = fs.statSync(cacheFile);
    if (Date.now() - st.mtimeMs < 24 * 3600 * 1000) {
      catalogCache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      return catalogCache;
    }
  } catch (_) {}
  const res = await fetchImpl('https://api.fontsource.org/v1/fonts', { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error('לא ניתן לטעון את הקטלוג של Fontsource');
  const list = await res.json();
  catalogCache = list.map((f) => ({
    id: f.id, family: f.family, subsets: f.subsets, weights: f.weights, styles: f.styles,
    category: f.category, license: f.license, type: f.type, variable: f.variable, defSubset: f.defSubset
  }));
  try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify(catalogCache)); } catch (_) {}
  return catalogCache;
}

// URL of a small preview face (woff2 of one subset) for the catalog list.
function previewUrl(item, preferHebrew) {
  const subset = preferHebrew && item.subsets.includes('hebrew') ? 'hebrew' : item.defSubset;
  const w = item.weights.includes(400) ? 400 : item.weights[0];
  return `https://cdn.jsdelivr.net/fontsource/fonts/${item.id}@latest/${subset}-${w}-normal.woff2`;
}

// Full family files from github.com/google/fonts (ofl / apache / ufl).
async function downloadGoogleFamily(item, dir) {
  const slug = item.id.replace(/-/g, '');
  for (const lic of ['ofl', 'apache', 'ufl']) {
    const base = `https://raw.githubusercontent.com/google/fonts/main/${lic}/${slug}/`;
    const res = await fetchImpl(base + 'METADATA.pb', { headers: { 'User-Agent': UA } });
    if (!res.ok) continue;
    const meta = await res.text();
    const files = [...new Set([...meta.matchAll(/filename:\s*"([^"]+)"/g)].map((m) => m[1]))];
    const out = [];
    for (const f of files) {
      const r = await fetchImpl(base + encodeURIComponent(f).replace(/%5B/g, '[').replace(/%5D/g, ']').replace(/%2C/g, ','), { headers: { 'User-Agent': UA } });
      if (!r.ok) continue;
      const p = path.join(dir, safeName(f));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(p, Buffer.from(await r.arrayBuffer()));
      out.push(p);
    }
    if (out.length) return out;
  }
  // Fallback: per-weight TTFs from Fontsource (one file per subset - prefer full latin+hebrew by merging is not possible, so take each subset file)
  throw new Error('לא נמצאו קבצי התקנה מלאים למשפחה הזו');
}

module.exports = { scanPage, downloadToDir, saveBuffer, extractZip, catalog, previewUrl, downloadGoogleFamily, setFetch, sniff };
