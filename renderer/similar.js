// Visual fingerprints of fonts: "similar to this", learning categories from user corrections,
// and matching a photo of text against the library.
import { api, loadFont, loadUrlFont } from './lib.js';
import { S, U, renderAll } from './app.js';

const LAT = 'aegnoRHQ';
const HEB = 'אבגשמלקצ';
const CELL = 16;      // stored cell size
const DRAW = 48;      // drawing canvas size

let vectors = {};     // id -> Uint8Array (base64 in storage)
let building = false;
const listeners = new Set();

function b64(u8) { let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s); }
function unb64(s) { const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }

const canvas = document.createElement('canvas');
canvas.width = DRAW; canvas.height = DRAW;
const ctx = canvas.getContext('2d', { willReadFrequently: true });
const small = document.createElement('canvas');
small.width = CELL; small.height = CELL;
const sctx = small.getContext('2d', { willReadFrequently: true });

function glyphCells(fam, chars, out, offset) {
  for (let i = 0; i < chars.length; i++) {
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, DRAW, DRAW);
    ctx.fillStyle = '#000';
    ctx.font = `36px "${fam}"`;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'center';
    ctx.fillText(chars[i], DRAW / 2, 38);
    sctx.fillStyle = '#fff'; sctx.fillRect(0, 0, CELL, CELL);
    sctx.drawImage(canvas, 0, 0, CELL, CELL);
    const d = sctx.getImageData(0, 0, CELL, CELL).data;
    for (let p = 0; p < CELL * CELL; p++) out[offset + i * CELL * CELL + p] = 255 - d[p * 4];
  }
}

// Vector layout: [flags(2)] [latin cells] [hebrew cells]
const LEN = 2 + (LAT.length + HEB.length) * CELL * CELL;

async function fingerprint(face) {
  const fam = await loadFont(face);
  if (!fam) return null;
  const v = new Uint8Array(LEN);
  const latin = face.languages.includes('latin');
  v[0] = latin ? 1 : 0; v[1] = face.hasHebrew ? 1 : 0;
  if (latin) glyphCells(fam, LAT, v, 2);
  if (face.hasHebrew) glyphCells(fam, HEB, v, 2 + LAT.length * CELL * CELL);
  return v;
}

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0, used = 0;
  const parts = [];
  if (a[0] && b[0]) parts.push([2, 2 + LAT.length * CELL * CELL]);
  if (a[1] && b[1]) parts.push([2 + LAT.length * CELL * CELL, LEN]);
  for (const [s, e] of parts) {
    for (let i = s; i < e; i++) { const x = a[i], y = b[i]; dot += x * y; na += x * x; nb += y * y; }
    used++;
  }
  if (!used || !na || !nb) return 0;
  return dot / Math.sqrt(na * nb);
}

function familyReps() { return S.families.map((f) => f.rep); }

async function build(onProgress) {
  if (building) return;
  building = true;
  try {
    const reps = familyReps().filter((f) => !vectors[f.id] && f.size < 25 * 1024 * 1024);
    const patch = {};
    let n = 0;
    for (const f of reps) {
      const v = await fingerprint(f);
      if (v) { vectors[f.id] = v; patch[f.id] = b64(v); }
      n++;
      if (n % 20 === 0) {
        if (onProgress) onProgress(n, reps.length);
        for (const l of listeners) l(n, reps.length);
        await api.call('vectors-set', patch); for (const k in patch) delete patch[k];
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    if (Object.keys(patch).length) await api.call('vectors-set', patch);
    learn();
  } finally { building = false; for (const l of listeners) l(1, 1); }
}

// Categories the user set act as labels; unlabelled, low-confidence fonts take the nearest label.
function learn(render = true) {
  const labelled = S.fonts.filter((f) => f.category !== f.autoCategory && vectors[repId(f)]);
  const learned = {};
  if (labelled.length) {
    for (const fam of S.families) {
      const r = fam.rep;
      if (r.category !== r.autoCategory || r.categoryConfidence >= 0.8 || !vectors[r.id]) continue;
      let best = 0, cat = null;
      for (const l of labelled) {
        const s = cosine(vectors[r.id], vectors[repId(l)]);
        if (s > best) { best = s; cat = l.category; }
      }
      if (cat && best > 0.9) for (const x of fam.faces) learned[x.id] = cat;
    }
  }
  U.learned = learned;
  if (render) renderAll();
}

function repId(f) {
  const fam = S.famByKey.get((f.family || f.fullName).toLowerCase());
  return fam ? fam.rep.id : f.id;
}

async function similarTo(faceId, limit) {
  const target = repId(S.byId.get(faceId));
  if (!vectors[target]) { const v = await fingerprint(S.byId.get(target)); if (v) vectors[target] = v; }
  const a = vectors[target];
  if (!a) return [];
  const out = [];
  for (const fam of S.families) {
    if (fam.rep.id === target) continue;
    const b = vectors[fam.rep.id];
    if (!b) continue;
    const s = cosine(a, b);
    if (s > 0) out.push({ fam, score: s });
  }
  return out.sort((x, y) => y.score - x.score).slice(0, limit || 30);
}

// ---------- matching a picture of text ----------
function otsu(gray) {
  const hist = new Array(256).fill(0);
  for (const g of gray) hist[g]++;
  const total = gray.length;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, max = 0, th = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > max) { max = between; th = t; }
  }
  return th;
}

// Returns {mask: Uint8Array(W*H), w, h} trimmed to ink and scaled to height H.
const H = 48, W = 320;
function maskFrom(srcCanvas, invertAuto) {
  const c = srcCanvas.getContext('2d', { willReadFrequently: true });
  const { width, height } = srcCanvas;
  const d = c.getImageData(0, 0, width, height).data;
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) gray[i] = (d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114) | 0;
  const th = otsu(gray);
  let dark = 0; for (const g of gray) if (g < th) dark++;
  const inkIsDark = invertAuto ? dark < gray.length / 2 : true;
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  const ink = new Uint8Array(gray.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    const on = inkIsDark ? gray[i] < th : gray[i] >= th;
    if (on) { ink[i] = 255; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return null;
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  const tmp = document.createElement('canvas'); tmp.width = bw; tmp.height = bh;
  const tc = tmp.getContext('2d');
  const img = tc.createImageData(bw, bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    const v = ink[(y + y0) * width + (x + x0)];
    const o = (y * bw + x) * 4; img.data[o] = img.data[o + 1] = img.data[o + 2] = v; img.data[o + 3] = 255;
  }
  tc.putImageData(img, 0, 0);
  const out = document.createElement('canvas'); out.width = W; out.height = H;
  const oc = out.getContext('2d', { willReadFrequently: true });
  oc.filter = 'blur(1px)';
  oc.drawImage(tmp, 0, 0, W, H);
  const od = oc.getImageData(0, 0, W, H).data;
  const mask = new Uint8Array(W * H);
  for (let i = 0; i < mask.length; i++) mask[i] = od[i * 4];
  return { mask, aspect: bw / bh };
}

function renderTextCanvas(fam, text) {
  const c = document.createElement('canvas');
  const size = 80;
  const m = c.getContext('2d');
  m.font = `${size}px "${fam}"`;
  const w = Math.ceil(m.measureText(text).width) + 40;
  c.width = Math.min(4000, Math.max(60, w)); c.height = Math.round(size * 1.8);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#000'; g.font = `${size}px "${fam}"`; g.textBaseline = 'middle';
  g.direction = /[֐-׿]/.test(text) ? 'rtl' : 'ltr';
  g.textAlign = 'center';
  g.fillText(text, c.width / 2, c.height / 2);
  return c;
}

function score(a, b) {
  let mn = 0, mx = 0;
  for (let i = 0; i < a.mask.length; i++) { const x = a.mask[i], y = b.mask[i]; mn += Math.min(x, y); mx += Math.max(x, y); }
  const iou = mx ? mn / mx : 0;
  const ar = Math.min(a.aspect, b.aspect) / Math.max(a.aspect, b.aspect);
  return iou * (0.6 + 0.4 * ar);
}

// cropCanvas: canvas with the text crop. text: what it says.
async function identify(cropCanvas, text, onProgress) {
  const target = maskFrom(cropCanvas, true);
  if (!target) throw new Error('לא נמצא טקסט באזור שנבחר');
  const needHeb = /[֐-׿]/.test(text);
  const needJp = /[぀-ヿ一-鿿]/.test(text);
  const faces = [];
  for (const fam of S.families) {
    if (needHeb && !fam.hasHebrew) continue;
    if (needJp && !fam.languages.includes('japanese')) continue;
    const pick = fam.faces.length <= 4 ? fam.faces : [fam.rep, ...fam.faces.filter((f) => f.weight >= 700 && !f.italic).slice(0, 1), ...fam.faces.filter((f) => f.weight <= 300 && !f.italic).slice(0, 1), ...fam.faces.filter((f) => f.italic).slice(0, 1)];
    for (const f of new Set(pick)) if (f.size < 25 * 1024 * 1024) faces.push({ f, fam });
  }
  const results = [];
  let n = 0;
  for (const { f, fam } of faces) {
    const ff = await loadFont(f);
    n++;
    if (onProgress && n % 10 === 0) onProgress(n, faces.length);
    if (!ff) continue;
    const m = maskFrom(renderTextCanvas(ff, text), false);
    if (!m) continue;
    results.push({ face: f, fam, score: score(target, m) });
    if (n % 25 === 0) await new Promise((r) => setTimeout(r, 0));
  }
  const best = new Map();
  for (const r of results.sort((a, b) => b.score - a.score)) if (!best.has(r.fam.key)) best.set(r.fam.key, r);
  return [...best.values()].slice(0, 15);
}

// Same for Google Fonts catalog entries (preview woff2 of the right subset).
async function identifyCatalog(cropCanvas, text, catalog, previewUrl, onProgress) {
  const target = maskFrom(cropCanvas, true);
  if (!target) throw new Error('לא נמצא טקסט באזור שנבחר');
  const needHeb = /[֐-׿]/.test(text);
  const list = catalog.filter((c) => (needHeb ? c.subsets.includes('hebrew') : true) && c.type === 'google').slice(0, needHeb ? 200 : 400);
  const out = [];
  let n = 0;
  for (const item of list) {
    const ff = await loadUrlFont(item.id + (needHeb ? '-h' : ''), await previewUrl(item, needHeb));
    n++;
    if (onProgress && n % 10 === 0) onProgress(n, list.length);
    if (!ff) continue;
    const m = maskFrom(renderTextCanvas(ff, text), false);
    if (m) out.push({ item, fam: ff, score: score(target, m) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 10);
}

// ---------- cross-script style matching (English <-> Hebrew) ----------
// Script-independent features measured on a rendered line: ink density, stroke width,
// stroke contrast (thick/thin) and slant. Compared with weighted distance.
const LAT_LINE = 'Hamburgefontsiv';
const HEB_LINE = 'אבגדהמשלנקרצ';
const metricCache = new Map();

function lineMetrics(c) {
  const g = c.getContext('2d', { willReadFrequently: true });
  const { width, height } = c;
  const d = g.getImageData(0, 0, width, height).data;
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) gray[i] = (d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114) | 0;
  const th = otsu(gray);
  let dark = 0; for (const v of gray) if (v < th) dark++;
  const inkDark = dark < gray.length / 2;
  const ink = (i) => (inkDark ? gray[i] < th : gray[i] >= th);
  let x0 = width, y0 = height, x1 = -1, y1 = -1, n = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (ink(y * width + x)) { n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return null;
  const h = y1 - y0 + 1;
  const runs = [];
  for (let y = y0; y <= y1; y++) { let r = 0; for (let x = x0; x <= x1 + 1; x++) { if (x <= x1 && ink(y * width + x)) r++; else if (r) { runs.push(r); r = 0; } } }
  const vr = [];
  for (let x = x0; x <= x1; x++) { let r = 0; for (let y = y0; y <= y1 + 1; y++) { if (y <= y1 && ink(y * width + x)) r++; else if (r) { vr.push(r); r = 0; } } }
  const all = runs.concat(vr).filter((r) => r > 0).sort((a, b) => a - b);
  const q = (arr, p) => arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * p))] : 0;
  const stroke = q(all, 0.5) / h;
  const contrast = (q(runs.sort((a, b) => a - b), 0.5) + 1) / (q(vr.sort((a, b) => a - b), 0.5) + 1);
  // slant: centroid shift between top and bottom halves
  let topX = 0, topN = 0, botX = 0, botN = 0; const mid = (y0 + y1) / 2;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (ink(y * width + x)) { if (y < mid) { topX += x; topN++; } else { botX += x; botN++; } }
  const slant = topN && botN ? ((topX / topN) - (botX / botN)) / h : 0;
  const density = n / ((x1 - x0 + 1) * h);
  return [density, stroke, Math.log(contrast), slant];
}

function renderLine(fam, text, size) {
  const c = document.createElement('canvas');
  size = size || 72;
  const m = c.getContext('2d'); m.font = `${size}px "${fam}"`;
  c.width = Math.min(3000, Math.ceil(m.measureText(text).width) + 40); c.height = Math.round(size * 1.6);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#000'; g.font = `${size}px "${fam}"`; g.textBaseline = 'middle';
  g.direction = /[\u0590-\u05FF]/.test(text) ? 'rtl' : 'ltr'; g.textAlign = 'center';
  g.fillText(text, c.width / 2, c.height / 2);
  return c;
}

async function metricsFor(key, famPromise, text) {
  const k = key + '|' + text;
  if (metricCache.has(k)) return metricCache.get(k);
  const fam = await famPromise;
  const m = fam ? lineMetrics(renderLine(fam, text)) : null;
  metricCache.set(k, m);
  return m;
}

function styleScore(a, b) {
  if (!a || !b) return 0;
  const w = [6, 14, 1.6, 3];
  let d = 0;
  for (let i = 0; i < 4; i++) d += w[i] * w[i] * (a[i] - b[i]) * (a[i] - b[i]);
  return Math.exp(-Math.sqrt(d));
}

function weightSpread(fam) {
  const up = fam.faces.filter((f) => !f.italic && !f.inactive);
  if (up.length <= 6) return up.length ? up : [fam.rep];
  const step = (up.length - 1) / 5;
  return [0, 1, 2, 3, 4, 5].map((i) => up[Math.round(i * step)]);
}

// Fonts of the other script that look like the given face. wantHebrew: target script.
async function pairings(faceId, wantHebrew, opts) {
  opts = opts || {};
  const face = S.byId.get(faceId);
  const fromText = wantHebrew ? LAT_LINE : HEB_LINE;
  const toText = wantHebrew ? HEB_LINE : LAT_LINE;
  const target = await metricsFor(face.id, loadFont(face), fromText);
  const tv = vectors[repId(face)];
  const out = [];
  const fams = S.families.filter((f) => (wantHebrew ? f.hasHebrew : f.languages.includes('latin') && !f.hasHebrew) && f.key !== (face.family || face.fullName).toLowerCase() && !f.rep.inactive);
  let n = 0;
  for (const fam of fams) {
    let score = 0;
    for (const f2 of weightSpread(fam)) score = Math.max(score, styleScore(target, await metricsFor(f2.id, loadFont(f2), toText)));
    // both have Latin glyphs: their Latin shapes are directly comparable
    if (wantHebrew && fam.languages.includes('latin') && tv && vectors[fam.rep.id]) score = 0.45 * score + 0.55 * cosine(tv, vectors[fam.rep.id]);
    // category agreement: a monospace or handwriting font is rarely a good partner for a text face
    const ca = face.category, cb = fam.rep.category;
    if (ca !== cb) score *= (ca === 'monospace' || cb === 'monospace' || ca === 'handwriting' || cb === 'handwriting') ? 0.6 : 0.85;
    out.push({ fam, score });
    if (opts.onProgress && ++n % 10 === 0) opts.onProgress(n, fams.length);
  }
  return out.sort((a, b) => b.score - a.score).slice(0, opts.limit || 20);
}

// Same, against Google Fonts families that have Hebrew (installable).
async function pairingsCatalog(targetMetrics, catalog, previewUrl) {
  const list = catalog.filter((c) => c.type === 'google' && c.subsets.includes('hebrew'));
  const out = [];
  for (const item of list) {
    const url = await previewUrl(item, true);
    const m = await metricsFor('gf-' + item.id, loadUrlFont(item.id + '-h', url), HEB_LINE);
    out.push({ item, score: styleScore(targetMetrics, m), fam: await loadUrlFont(item.id + '-h', url) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 10);
}

async function faceMetrics(face, hebrew) { return metricsFor(face.id, loadFont(face), hebrew ? HEB_LINE : LAT_LINE); }
function imageMetrics(canvas) { return lineMetrics(canvas); }

// Hebrew fonts that match the style of a picture of (Latin) text.
async function hebrewForImage(crop, catalog, previewUrl) {
  const target = lineMetrics(crop);
  const local = [];
  for (const fam of S.families.filter((f) => f.hasHebrew && !f.rep.inactive)) {
    // compare every weight (up to 6) and keep the best: a bold title should meet the bold face
    let best = 0, bestFace = fam.rep;
    for (const face of weightSpread(fam)) {
      const sc = styleScore(target, await metricsFor(face.id, loadFont(face), HEB_LINE));
      if (sc > best) { best = sc; bestFace = face; }
    }
    local.push({ fam, face: bestFace, score: best });
  }
  local.sort((a, b) => b.score - a.score);
  let gf = [];
  if (catalog) gf = await pairingsCatalog(target, catalog, previewUrl);
  return { local: local.slice(0, 10), gf };
}

export const similar = {
  pairings, pairingsCatalog, faceMetrics, imageMetrics, hebrewForImage, HEB_LINE, LAT_LINE,
  async init() {
    try {
      const raw = await api.call('vectors-get');
      for (const [k, v] of Object.entries(raw)) { try { const u = unb64(v); if (u.length === LEN) vectors[k] = u; } catch (_) {} }
    } catch (_) {}
    this.ready = true;
    learn();
    // Build missing fingerprints quietly in the background after start-up
    this.scheduleBuild(4000);
  },
  ready: false,
  scheduleBuild(ms) {
    clearTimeout(this._t);
    this._t = setTimeout(() => { if (!building && S.families.some((f) => !vectors[f.rep.id])) build(); }, ms || 3000);
  },
  build, similarTo, identify, identifyCatalog,
  onProgress(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  get building() { return building; },
  learn
};
