// "Which fonts does this site use?" - loads the page in a hidden window, reads the fonts
// the page actually loaded and its @font-face rules, and groups them into families.

function stripQuotes(s) { return s.trim().replace(/^['"]|['"]$/g, '').trim(); }

function parseFontFaces(css, baseUrl) {
  const out = [];
  const re = /@font-face\s*{([^}]*)}/gi;
  let m;
  while ((m = re.exec(css))) {
    const body = m[1];
    const prop = (name) => { const r = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, 'i').exec(body); return r ? r[1].trim() : ''; };
    const family = stripQuotes(prop('font-family'));
    if (!family) continue;
    const srcs = [];
    const srcRe = /url\(\s*(['"]?)([^'")]+)\1\s*\)\s*(?:format\(\s*['"]?([^'")]+)['"]?\s*\))?/gi;
    let s;
    while ((s = srcRe.exec(prop('src')))) {
      if (s[2].startsWith('data:')) { srcs.push({ url: s[2], format: (s[3] || '').toLowerCase(), data: true }); continue; }
      try { srcs.push({ url: new URL(s[2], baseUrl).toString(), format: (s[3] || '').toLowerCase() }); } catch (_) {}
    }
    const w = prop('font-weight') || '400';
    const nums = (w.match(/\d+/g) || []).map(Number);
    const variable = nums.length >= 2 || /variations/i.test(prop('src'));
    const weight = /bold/i.test(w) ? 700 : /normal/i.test(w) ? 400 : variable && nums.length >= 2 ? (nums[0] <= 400 && nums[1] >= 400 ? 400 : nums[0]) : nums[0] || 400;
    out.push({ family, weight, variable, weightRange: nums.length >= 2 ? nums.slice(0, 2) : null, italic: /italic|oblique/i.test(prop('font-style')), srcs, unicodeRange: prop('unicode-range') });
  }
  return out;
}

function importsOf(css, baseUrl) {
  const out = [];
  const re = /@import\s+(?:url\()?\s*['"]?([^'")\s;]+)['"]?\s*\)?/gi;
  let m;
  while ((m = re.exec(css))) { try { out.push(new URL(m[1], baseUrl).toString()); } catch (_) {} }
  return out;
}

const PROVIDERS = [
  [/fonts\.(googleapis|gstatic)\.com/i, 'Google Fonts'],
  [/use\.typekit\.net|p\.typekit\.net/i, 'Adobe Fonts'],
  [/fontshare\.com/i, 'Fontshare'],
  [/fonts\.com|fast\.fonts\.net/i, 'Monotype'],
  [/cloud\.typography\.com/i, 'Hoefler&Co']
];
function providerOf(url) { for (const [re, n] of PROVIDERS) if (re.test(url)) return n; return null; }

const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-sans-serif|ui-serif|ui-monospace|emoji|math|inherit|initial|unset|-apple-system|blinkmacsystemfont)$/i;

// Script injected into the page: returns what the browser actually loaded and uses.
const COLLECT = `(() => {
  const loaded = [];
  for (const f of document.fonts) loaded.push({ family: f.family.replace(/^['"]|['"]$/g, ''), weight: f.weight, style: f.style, status: f.status });
  const sheets = [];
  const inline = [];
  for (const s of document.styleSheets) {
    try { const txt = [...s.cssRules].map((r) => r.cssText).join('\\n'); inline.push({ base: s.href || location.href, css: txt }); }
    catch (e) { if (s.href) sheets.push(s.href); }
  }
  const files = performance.getEntriesByType('resource').map((e) => e.name).filter((u) => /\\.(woff2?|ttf|otf)(\\?|#|$)/i.test(u) || /fonts\\.gstatic|use\\.typekit/.test(u));
  const usage = {};
  const els = document.querySelectorAll('body *');
  let n = 0;
  for (const el of els) {
    if (++n > 4000) break;
    if (!el.childNodes.length || ![...el.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())) continue;
    const first = getComputedStyle(el).fontFamily.split(',')[0].replace(/['"]/g, '').trim();
    if (first) usage[first] = (usage[first] || 0) + 1;
  }
  return { loaded, sheets, inline, files, usage, title: document.title, url: location.href };
})()`;

async function loadPageData(BrowserWindow, url, partition) {
  const win = new BrowserWindow({ show: false, width: 1366, height: 900, webPreferences: { partition, sandbox: true, javascript: true, offscreen: false } });
  try {
    const done = new Promise((resolve) => {
      win.webContents.once('did-finish-load', resolve);
      win.webContents.once('did-fail-load', resolve);
    });
    win.loadURL(url, { userAgent: win.webContents.getUserAgent().replace(/Electron\/\S+\s?/, '') }).catch(() => {});
    await Promise.race([done, new Promise((r) => setTimeout(r, 25000))]);
    await new Promise((r) => setTimeout(r, 2500));
    await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)', true).catch(() => {});
    return await win.webContents.executeJavaScript(COLLECT, true);
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

// fetchText(url, referer) -> string
async function detect(BrowserWindow, url, partition, fetchText) {
  const page = await loadPageData(BrowserWindow, url, partition);
  const faces = [];
  const seenCss = new Set();
  for (const s of page.inline) faces.push(...parseFontFaces(s.css, s.base));
  const queue = [...page.sheets];
  for (const s of page.inline) queue.push(...importsOf(s.css, s.base));
  while (queue.length && seenCss.size < 30) {
    const u = queue.shift();
    if (seenCss.has(u)) continue;
    seenCss.add(u);
    try {
      const css = await fetchText(u, page.url);
      faces.push(...parseFontFaces(css, u));
      queue.push(...importsOf(css, u));
    } catch (_) {}
  }

  const loadedSet = new Set(page.loaded.filter((f) => f.status === 'loaded').map((f) => f.family.toLowerCase()));
  const fileSet = new Set(page.files);
  const fams = new Map();
  for (const f of faces) {
    const key = f.family.toLowerCase();
    if (!fams.has(key)) fams.set(key, { family: f.family, faces: [], provider: null });
    const fam = fams.get(key);
    const usable = f.srcs.filter((s) => !s.data);
    const prov = usable.map((s) => providerOf(s.url)).find(Boolean);
    if (prov) fam.provider = prov;
    // merge same weight/style (subset files split by unicode-range)
    let face = fam.faces.find((x) => x.weight === f.weight && x.italic === f.italic);
    if (!face) { face = { weight: f.weight, italic: f.italic, variable: f.variable, weightRange: f.weightRange, files: [] }; fam.faces.push(face); }
    const best = pickSrc(f.srcs);
    if (best) face.files.push({ url: best.url, format: best.format, data: !!best.data, unicodeRange: f.unicodeRange, loaded: fileSet.has(best.url) });
  }
  const usage = page.usage;
  const out = [];
  for (const fam of fams.values()) {
    const key = fam.family.toLowerCase();
    const uses = Object.entries(usage).filter(([k]) => k.toLowerCase() === key).reduce((a, [, v]) => a + v, 0);
    fam.faces.sort((a, b) => a.italic - b.italic || a.weight - b.weight);
    out.push({ ...fam, uses, loaded: loadedSet.has(key), split: fam.faces.some((x) => x.files.length > 1) });
  }
  // Families used on the page without an @font-face rule: loaded by script, or the visitor's own fonts
  const claimed = new Set(out.flatMap((f) => f.faces.flatMap((x) => x.files.map((y) => y.url))));
  const unclaimed = page.files.filter((u) => !claimed.has(u));
  for (const [name, cnt] of Object.entries(usage)) {
    if (GENERIC.test(name) || fams.has(name.toLowerCase())) continue;
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const file = unclaimed.find((u) => decodeURIComponent(u.split('/').pop()).toLowerCase().replace(/[^a-z0-9]/g, '').includes(key));
    const viaScript = loadedSet.has(name.toLowerCase());
    if (file) {
      out.push({ family: name, faces: [{ weight: 400, italic: false, files: [{ url: file, format: '', loaded: true }] }], provider: null, uses: cnt, loaded: true, split: false });
    } else {
      out.push({ family: name, faces: [], provider: viaScript ? 'נטען בקוד האתר' : 'מותקן אצל הגולש', uses: cnt, loaded: viaScript, systemOnly: true });
    }
  }
  out.sort((a, b) => (b.uses - a.uses) || (b.loaded - a.loaded) || a.family.localeCompare(b.family));
  return { url: page.url, title: page.title, families: out };
}

function pickSrc(srcs) {
  const rank = (s) => {
    const f = s.format || (s.url.match(/\.(woff2|woff|ttf|otf)(\?|#|$)/i) || [])[1] || '';
    return { woff2: 4, woff: 3, truetype: 2, ttf: 2, opentype: 2, otf: 2 }[f.toLowerCase()] || (s.data ? 0 : 1);
  };
  return srcs.slice().sort((a, b) => rank(b) - rank(a))[0];
}

// For a face split into subsets, pick the file that covers the wanted script.
function pickFile(face, preferHebrew) {
  if (face.files.length === 1) return face.files[0];
  const covers = (f, lo, hi) => {
    if (!f.unicodeRange) return true;
    return f.unicodeRange.split(',').some((r) => {
      const m = r.trim().match(/U\+([0-9A-F?]+)(?:-([0-9A-F]+))?/i);
      if (!m) return false;
      const a = parseInt(m[1].replace(/\?/g, '0'), 16), b = m[2] ? parseInt(m[2], 16) : parseInt(m[1].replace(/\?/g, 'F'), 16);
      return a <= hi && b >= lo;
    });
  };
  return (preferHebrew && face.files.find((f) => covers(f, 0x05D0, 0x05EA))) || face.files.find((f) => covers(f, 0x41, 0x5A)) || face.files[0];
}

module.exports = { detect, parseFontFaces, pickFile, providerOf };
