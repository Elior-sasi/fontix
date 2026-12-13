// Offline text reading for "identify from image" (Tesseract, Hebrew + English models bundled).
let workerPromise = null;

async function getWorker() {
  if (workerPromise) return workerPromise;
  workerPromise = (async () => {
    const mod = await import('./vendor/ocr/tesseract.esm.min.js');
    const createWorker = (mod.default && mod.default.createWorker) || mod.createWorker;
    const base = new URL('./vendor/ocr/', location.href).href;
    return createWorker(['heb', 'eng'], 1, {
      workerPath: base + 'worker.min.js',
      corePath: base + 'core/',
      langPath: base + 'lang',
      gzip: true,
      workerBlobURL: false,
      cacheMethod: 'none'
    });
  })();
  workerPromise.catch(() => { workerPromise = null; });
  return workerPromise;
}

function normalize(canvas) {
  const c = document.createElement('canvas');
  c.width = canvas.width; c.height = canvas.height;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(canvas, 0, 0);
  const img = g.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) { const y = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0; d[i] = y; hist[y]++; }
  const total = d.length / 4;
  let acc = 0, median = 0, lo = 0, hi = 255;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (!lo && acc > total * 0.02) lo = v; if (acc >= total / 2) { median = v; break; } }
  acc = 0; for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > total * 0.02) { hi = v; break; } }
  const invert = median < 128;
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) {
    let y = Math.max(0, Math.min(255, ((d[i] - lo) * 255) / span));
    if (invert) y = 255 - y;
    d[i] = d[i + 1] = d[i + 2] = y; d[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return c;
}

function flattenWords(data) {
  if (data.words && data.words.length) return data.words;
  const out = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) for (const w of l.words || []) out.push(w);
  return out;
}

const HEB = /[֐-׿]/;
const LAT = /[A-Za-z]/;

// canvas -> { text, box }: box is the area (canvas pixels) of the words kept.
// Low-confidence words and stray words of the other script (noise like "HY") are dropped,
// so the picture and the text describe the same thing.
export async function readTextBox(canvas) {
  const w = await getWorker();
  let src = canvas, k = 1;
  if (canvas.height < 80) {
    k = Math.min(4, 80 / canvas.height);
    src = document.createElement('canvas');
    src.width = Math.round(canvas.width * k); src.height = Math.round(canvas.height * k);
    const g = src.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(canvas, 0, 0, src.width, src.height);
  }
  // Read both the picture as it is and a cleaned-up version (grayscale, dark backgrounds inverted,
  // contrast stretched), and keep whichever reading Tesseract is more confident about.
  const a = analyze((await w.recognize(src, {}, { text: true, blocks: true })).data, k, canvas);
  const b = analyze((await w.recognize(normalize(src), {}, { text: true, blocks: true })).data, k, canvas);
  return (b.quality > a.quality ? b : a);
}

// All separate text lines in a picture, biggest first (titles before small print), up to max.
export async function readLines(canvas, max) {
  const w = await getWorker();
  const k = 1;
  const ra = (await w.recognize(canvas, {}, { text: true, blocks: true })).data;
  const rb = (await w.recognize(normalize(canvas), {}, { text: true, blocks: true })).data;
  const la = splitLines(ra, k, canvas), lb = splitLines(rb, k, canvas);
  const qa = la.reduce((s, l) => s + l.quality, 0), qb = lb.reduce((s, l) => s + l.quality, 0);
  return (qb > qa ? lb : la).slice(0, max || 3);
}

function splitLines(data, k, canvas) {
  const words = flattenWords(data)
    .map((x) => ({ text: (x.text || '').replace(/[|_~`'"\u200e\u200f\u202a-\u202e]/g, '').trim(), conf: x.confidence, bbox: x.bbox }))
    .filter((x) => x.text && x.bbox && x.conf >= 60 && /[A-Za-z\u0590-\u05FF]/.test(x.text));
  const lines = [];
  for (const wd of words.sort((p, q) => (p.bbox.y0 + p.bbox.y1) - (q.bbox.y0 + q.bbox.y1))) {
    const hW = wd.bbox.y1 - wd.bbox.y0, cW = (wd.bbox.y0 + wd.bbox.y1) / 2;
    const line = lines.find((l) => Math.abs(l.c - cW) < Math.max(l.h, hW) * 0.5 && hW > l.h * 0.5 && hW < l.h * 2);
    if (line) { line.words.push(wd); line.h = Math.max(line.h, hW); }
    else lines.push({ c: cW, h: hW, words: [wd] });
  }
  const out = [];
  for (const l of lines) {
    let ws = l.words;
    const heb = ws.filter((x) => HEB.test(x.text)).length, lat = ws.length - heb;
    if (heb && lat) ws = ws.filter((x) => (heb >= lat ? !(LAT.test(x.text) && !HEB.test(x.text) && x.text.length <= 3) : !(HEB.test(x.text) && x.text.length <= 2)));
    // a "line" of one or two letters is usually noise (icons, buttons)
    const letters = ws.reduce((s, x) => s + x.text.replace(/[^A-Za-z\u0590-\u05FF]/g, '').length, 0);
    if (letters < 3) continue;
    ws.sort((p, q) => (heb >= lat ? q.bbox.x0 - p.bbox.x0 : p.bbox.x0 - q.bbox.x0));
    const x0 = Math.min(...ws.map((x) => x.bbox.x0)), y0 = Math.min(...ws.map((x) => x.bbox.y0));
    const x1 = Math.max(...ws.map((x) => x.bbox.x1)), y1 = Math.max(...ws.map((x) => x.bbox.y1));
    const pad = (y1 - y0) * 0.15;
    out.push({
      text: ws.map((x) => x.text).join(' '),
      box: { x: Math.max(0, (x0 - pad) / k), y: Math.max(0, (y0 - pad) / k), w: Math.min(canvas.width, (x1 - x0 + pad * 2) / k), h: Math.min(canvas.height, (y1 - y0 + pad * 2) / k) },
      height: y1 - y0,
      quality: ws.reduce((s, x) => s + x.conf * x.text.length, 0)
    });
  }
  return out.sort((p, q) => q.height - p.height);
}

function analyze(data, k, canvas) {
  let words = flattenWords(data)
    .map((x) => ({ text: (x.text || '').replace(/[|_~`'"\u200e\u200f\u202a-\u202e]/g, '').trim(), conf: x.confidence, bbox: x.bbox }))
    .filter((x) => x.text && x.bbox);
  if (!words.length) return { text: (data.text || '').replace(/\s+/g, ' ').trim(), box: null, quality: 0 };
  let good = words.filter((x) => x.conf >= 60);
  if (!good.length) good = words.filter((x) => x.conf >= 35);
  const heb = good.filter((x) => HEB.test(x.text)).length;
  const lat = good.filter((x) => LAT.test(x.text) && !HEB.test(x.text)).length;
  if (heb && lat) good = good.filter((x) => (heb >= lat ? !(LAT.test(x.text) && !HEB.test(x.text) && x.text.length <= 3) : !(HEB.test(x.text) && x.text.length <= 2)));
  // keep the main line: words near the tallest word's line and of similar height
  const tallest = good.slice().sort((p, q) => (q.bbox.y1 - q.bbox.y0) - (p.bbox.y1 - p.bbox.y0))[0];
  if (tallest) {
    const hT = tallest.bbox.y1 - tallest.bbox.y0, cT = (tallest.bbox.y0 + tallest.bbox.y1) / 2;
    good = good.filter((x) => Math.abs((x.bbox.y0 + x.bbox.y1) / 2 - cT) < hT * 0.7 && (x.bbox.y1 - x.bbox.y0) > hT * 0.45);
  }
  // pure-number "words" next to real words are usually noise
  if (good.some((x) => /[A-Za-z\u0590-\u05FF]/.test(x.text))) good = good.filter((x) => /[A-Za-z\u0590-\u05FF]/.test(x.text));
  if (!good.length) return { text: '', box: null, quality: 0 };
  good.sort((p, q) => (heb >= lat ? q.bbox.x0 - p.bbox.x0 : p.bbox.x0 - q.bbox.x0));
  const x0 = Math.min(...good.map((x) => x.bbox.x0)), y0 = Math.min(...good.map((x) => x.bbox.y0));
  const x1 = Math.max(...good.map((x) => x.bbox.x1)), y1 = Math.max(...good.map((x) => x.bbox.y1));
  const pad = (y1 - y0) * 0.15;
  const box = {
    x: Math.max(0, (x0 - pad) / k), y: Math.max(0, (y0 - pad) / k),
    w: Math.min(canvas.width, (x1 - x0 + pad * 2) / k), h: Math.min(canvas.height, (y1 - y0 + pad * 2) / k)
  };
  const text = good.map((x) => x.text).join(' ');
  const quality = good.reduce((acc, x) => acc + x.conf * x.text.length, 0);
  return { text, box, quality };
}

export async function readText(canvas) { return (await readTextBox(canvas)).text; }

export function cropTo(canvas, box) {
  if (!box) return canvas;
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(box.w)); c.height = Math.max(1, Math.round(box.h));
  c.getContext('2d').drawImage(canvas, box.x, box.y, box.w, box.h, 0, 0, c.width, c.height);
  return c;
}
