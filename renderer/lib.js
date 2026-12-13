// Shared helpers: DOM builder, IPC, font loading, toasts.
export const api = window.fontix;

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const k of kids.flat(Infinity)) {
    if (k === null || k === undefined || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return el;
}

export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

export async function call(name, ...args) {
  try { return await api.call(name, ...args); }
  catch (e) { toast(e.message, 'warn'); throw e; }
}

// ---- toasts (announced to screen readers) ----
let toastBox;
export function toast(text, kind) {
  if (!toastBox) toastBox = document.getElementById('toasts');
  if (!toastBox) return;
  const t = h('div', { class: 'toast ' + (kind || 'info'), role: kind === 'warn' ? 'alert' : 'status' },
    h('span', { class: 'toast-icon', 'aria-hidden': 'true', text: kind === 'warn' ? '!' : kind === 'ok' ? '✓' : 'i' }),
    h('span', { text }));
  toastBox.append(t);
  setTimeout(() => t.classList.add('out'), 4200);
  setTimeout(() => t.remove(), 4700);
}

// ---- font loading ----
const loaded = new Map(); // id -> Promise<cssFamily|null>
const queue = [];
let active = 0;
const MAX = 6;

export function cssFamily(id) { return 'fx-' + id; }

function pump() {
  while (active < MAX && queue.length) {
    const job = queue.shift();
    active++;
    job().finally(() => { active--; pump(); });
  }
}

// font: face object from state. Resolves to a CSS family name usable in style.fontFamily.
export function loadFont(font) {
  if (loaded.has(font.id)) return loaded.get(font.id);
  const p = new Promise((resolve) => {
    queue.push(async () => {
      const fam = cssFamily(font.id);
      try {
        if (font.size > 40 * 1024 * 1024) throw new Error('big');
        const buf = await api.call('font-data', font.id);
        const ff = new FontFace(fam, buf);
        await ff.load();
        document.fonts.add(ff);
        resolve(fam);
      } catch (_) {
        try {
          const ff = new FontFace(fam, `local("${(font.postscript || font.fullName).replace(/"/g, '')}"), local("${(font.fullName || '').replace(/"/g, '')}")`);
          await ff.load();
          document.fonts.add(ff);
          resolve(fam);
        } catch (_) { resolve(null); }
      }
    });
    pump();
  });
  loaded.set(font.id, p);
  return p;
}

const urlLoaded = new Map();
// Remote fonts are fetched by the main process (no CORS/CSP issues) and loaded from bytes.
export function loadUrlFont(key, url, referer) {
  if (urlLoaded.has(key)) return urlLoaded.get(key);
  const p = new Promise((resolve) => {
    queue.push(async () => {
      try {
        const buf = await api.call('fetch-font', url, referer || null);
        const ff = new FontFace('fxu-' + key.replace(/[^\w-]/g, '_'), buf);
        await ff.load();
        document.fonts.add(ff);
        resolve(ff.family);
      } catch (_) { resolve(null); }
    });
    pump();
  });
  urlLoaded.set(key, p);
  return p;
}

export function fontStack(fam) { return fam ? `"${fam}", "Segoe UI", sans-serif` : '"Segoe UI", sans-serif'; }

export const CATEGORIES = {
  sans: 'סנס',
  serif: 'סריף',
  handwriting: 'כתב יד',
  display: 'תצוגה',
  comic: 'קומיקס',
  monospace: 'מונוספייס',
  blackletter: 'גותי ודקורטיבי'
};

export const LANG_NAMES = { hebrew: 'עברית', latin: 'לטינית', japanese: 'יפנית', arabic: 'ערבית', cyrillic: 'קירילית', greek: 'יוונית' };

export const SAMPLES = [
  { name: 'כל האותיות', text: 'דג סקרן שט בים מאוכזב ולפתע מצא חברה' },
  { name: 'שורת כתובית', text: '- אני לא מאמין שעשית את זה!\n- תאמין.' },
  { name: 'אפקט קומיקס', text: 'בּוּם! טְרָאח!!' },
  { name: 'ניקוד', text: 'בְּרֵאשִׁית בָּרָא אֱלֹהִים' },
  { name: 'סימנים', text: 'צה״ל, ג׳ירפה, תל־אביב 0123456789 ₪ ?!' },
  { name: 'לטינית', text: 'The quick brown fox jumps over the lazy dog' },
  { name: 'יפנית', text: 'あいうえお カタカナ 日本語' }
];

export function hasHebrew(text) { return /[֐-׿]/.test(text); }
export function hasJapanese(text) { return /[぀-ヿ一-鿿]/.test(text); }

// Pick the most "regular" face of a family.
export function representative(faces) {
  return faces.slice().sort((a, b) => (a.italic - b.italic) || (Math.abs(a.weight - 400) - Math.abs(b.weight - 400)))[0];
}

export function weightName(w) {
  const n = { 100: 'Thin', 200: 'ExtraLight', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black' };
  return n[Math.round(w / 100) * 100] || String(w);
}

export function copyFormats(f) {
  const list = [
    { key: 'family', label: 'שם משפחה', value: f.family, hint: 'SubKit וסגנונות ASS' },
    { key: 'full', label: 'שם מלא', value: f.fullName },
    { key: 'ps', label: 'שם PostScript', value: f.postscript, hint: 'Premiere, After Effects, Photoshop' }
  ];
  if (f.hebrewName) list.push({ key: 'heb', label: 'שם עברי', value: f.hebrewName });
  list.push({ key: 'css', label: 'CSS', value: `font-family: '${f.family}'; font-weight: ${f.weight};${f.italic ? ' font-style: italic;' : ''}` });
  list.push({ key: 'path', label: 'נתיב הקובץ', value: f.file });
  return list.filter((x) => x.value);
}

export async function copyText(text, id) {
  await call('copy', text, id);
  toast(`הועתק: ${text.length > 60 ? text.slice(0, 60) + '…' : text}`, 'ok');
}

export function confirmDialog(message, okLabel) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const ok = h('button', { class: 'btn primary', text: okLabel || 'אישור' });
    const cancel = h('button', { class: 'btn', text: 'ביטול' });
    const box = h('div', { class: 'modal', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'cfm-text' },
      h('p', { id: 'cfm-text', text: message }), h('div', { class: 'modal-actions' }, ok, cancel));
    const back = h('div', { class: 'modal-back' }, box);
    const done = (v) => { back.remove(); if (prev) prev.focus(); resolve(v); };
    ok.onclick = () => done(true);
    cancel.onclick = () => done(false);
    back.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') done(false);
      if (e.key === 'Tab') { e.preventDefault(); (document.activeElement === ok ? cancel : ok).focus(); }
    });
    document.body.append(back);
    cancel.focus();
  });
}

export function promptDialog(message, value) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const input = h('input', { type: 'text', class: 'field', value: value || '', 'aria-label': message });
    const err = h('div', { class: 'field-error', role: 'alert' });
    const ok = h('button', { class: 'btn primary', text: 'אישור' });
    const cancel = h('button', { class: 'btn', text: 'ביטול' });
    const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': message },
      h('label', { text: message }), input, err, h('div', { class: 'modal-actions' }, ok, cancel));
    const back = h('div', { class: 'modal-back' }, box);
    const done = (v) => { back.remove(); if (prev) prev.focus(); resolve(v); };
    const submit = () => {
      const v = input.value.trim();
      if (!v) { err.textContent = 'צריך להקליד שם'; input.focus(); return; }
      done(v);
    };
    input.addEventListener('input', () => { err.textContent = ''; });
    ok.onclick = submit;
    cancel.onclick = () => done(null);
    back.addEventListener('keydown', (e) => { if (e.key === 'Escape') done(null); if (e.key === 'Enter') submit(); });
    document.body.append(back);
    input.focus(); input.select();
  });
}
