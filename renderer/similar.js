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

export const similar = {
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
