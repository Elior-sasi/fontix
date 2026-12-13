import { api, h, clear, call, toast, loadFont, fontStack, CATEGORIES, LANG_NAMES, SAMPLES, hasHebrew, hasJapanese, representative, weightName, copyFormats, copyText, confirmDialog, promptDialog } from './lib.js';
import { views } from './views.js';
import { similar } from './similar.js';
import { readTextBox, readLines, cropTo } from './ocr.js';

// ---------- state ----------
export const S = { fonts: [], byId: new Map(), families: [], famByKey: new Map(), libraries: [], favorites: [], notes: {}, ratings: {}, recents: [], sources: {}, settings: {}, indexing: false };
export const U = {
  lib: 'all', search: '', chars: '', fg: '', bg: '', bold: false, italic: false, underline: false, caseMode: 'none', glyph: null, sample: '', size: 36, view: 'list', hebrewOnly: false, cat: '', lang: '', sort: 'name',
  fam: null, face: null, compare: new Set(), tab: 'library', filtered: [], learned: {}
};

const $ = (id) => document.getElementById(id);
const els = {};

export function effCategory(f) { return f.category === f.autoCategory && U.learned[f.id] ? U.learned[f.id] : f.category; }

function buildFamilies() {
  const map = new Map();
  for (const f of S.fonts) {
    const key = (f.family || f.fullName).toLowerCase();
    if (!map.has(key)) map.set(key, { key, name: f.family || f.fullName, faces: [] });
    map.get(key).faces.push(f);
  }
  for (const fam of map.values()) {
    fam.faces.sort((a, b) => (a.italic - b.italic) || (a.weight - b.weight));
    fam.rep = representative(fam.faces);
    fam.hasHebrew = fam.faces.some((f) => f.hasHebrew);
    fam.languages = [...new Set(fam.faces.flatMap((f) => f.languages))];
    fam.system = fam.faces.every((f) => f.system);
    fam.mtime = Math.max(...fam.faces.map((f) => f.mtime || 0));
    fam.hebrewName = fam.faces.map((f) => f.hebrewName).find(Boolean) || null;
  }
  S.families = [...map.values()];
  S.famByKey = map;
}

export async function loadState() {
  const st = await api.call('state');
  Object.assign(S, st);
  S.byId = new Map(S.fonts.map((f) => [f.id, f]));
  buildFamilies();
  if (wire.fillPresets) wire.fillPresets();
  if (!loadState.done) {
    loadState.done = true;
    const s = S.settings;
    U.sample = s.sampleText; U.size = s.previewSize; U.view = s.view; U.hebrewOnly = s.hebrewOnly;
    U.fg = s.previewFg || ''; U.bg = s.previewBg || ''; U.bold = !!s.previewBold; U.italic = !!s.previewItalic; U.underline = !!s.previewUnderline; U.caseMode = s.previewCase || 'none';
    $('sample').value = U.sample;
    $('size').value = U.size;
    syncStyleControls();
    applySettingsClasses();
  }
  if (U.fam && !S.famByKey.has(U.fam)) { U.fam = null; U.face = null; }
  if (U.face && !S.byId.has(U.face)) U.face = U.fam ? S.famByKey.get(U.fam).rep.id : null;
  for (const id of [...U.compare]) if (!S.byId.has(id)) U.compare.delete(id);
  if (similar.ready) { similar.learn(false); similar.scheduleBuild(); }
  renderAll();
}

export function applySettingsClasses() {
  const s = S.settings;
  document.documentElement.style.setProperty('--scale', s.uiScale || 1);
  document.body.classList.toggle('hc', !!s.highContrast);
  document.body.classList.toggle('rm', !!s.reducedMotion);
}

let saveTimer;
function saveUi() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => api.call('set-settings', { sampleText: U.sample, previewSize: U.size, view: U.view, hebrewOnly: U.hebrewOnly, lastLibrary: isUserLib(U.lib) ? U.lib : null,
    previewFg: U.fg, previewBg: U.bg, previewBold: U.bold, previewItalic: U.italic, previewUnderline: U.underline, previewCase: U.caseMode }), 500);
}

// Photoshop-style preview controls applied to a sample element.
export function applyPreview(el, opts) {
  el.style.color = U.fg || '';
  el.style.background = U.bg || '';
  el.style.padding = U.bg ? '0 8px' : '';
  el.style.borderRadius = U.bg ? '6px' : '';
  el.style.fontWeight = U.bold ? '700' : '';
  el.style.fontStyle = U.italic ? 'italic' : '';
  el.style.textDecoration = U.underline ? 'underline' : '';
  el.style.textTransform = U.caseMode === 'upper' ? 'uppercase' : U.caseMode === 'lower' ? 'lowercase' : '';
  if (opts && opts.features) el.style.fontFeatureSettings = opts.features;
  if (opts && opts.variations) el.style.fontVariationSettings = opts.variations;
}

const CASE_LABEL = { none: 'רגיל', upper: 'גדולות', lower: 'קטנות' };
function syncStyleControls() {
  $('fg').value = U.fg || '#f0f0f2';
  $('bg').value = U.bg || '#1d1d1f';
  $('fx-b').setAttribute('aria-pressed', String(U.bold));
  $('fx-i').setAttribute('aria-pressed', String(U.italic));
  $('fx-u').setAttribute('aria-pressed', String(U.underline));
  $('fx-case').setAttribute('aria-label', 'אותיות: ' + CASE_LABEL[U.caseMode]);
  $('fx-case').textContent = U.caseMode === 'upper' ? 'AA' : U.caseMode === 'lower' ? 'aa' : 'aA';
}

export function isUserLib(id) { return S.libraries.some((l) => l.id === id); }

// ---------- filtering ----------
export function filteredFamilies() {
  let list = S.families;
  const favSet = new Set(S.favorites);
  if (U.lib === 'favorites') list = list.filter((f) => f.faces.some((x) => favSet.has(x.id)));
  else if (U.lib === 'recents') {
    const order = [];
    for (const r of S.recents) { const f = S.byId.get(r.id); if (f) { const k = (f.family || f.fullName).toLowerCase(); if (!order.includes(k)) order.push(k); } }
    list = order.map((k) => S.famByKey.get(k)).filter(Boolean);
  } else if (U.lib.startsWith('cat:')) {
    const c = U.lib.slice(4);
    list = list.filter((f) => f.faces.some((x) => effCategory(x) === c));
  } else if (U.lib.startsWith('tag:')) {
    const t = U.lib.slice(4);
    list = list.filter((f) => f.faces.some((x) => (S.tags[x.id] || []).includes(t)));
  } else if (U.lib.startsWith('smart:')) {
    const sl = (S.smartLibs || []).find((x) => 'smart:' + x.id === U.lib);
    list = sl ? list.filter((f) => matchesSmart(f, sl.rules)) : [];
  } else if (U.lib === 'auto-hebrew') list = list.filter((f) => f.hasHebrew);
  else if (U.lib === 'user') list = list.filter((f) => !f.system);
  else if (U.lib === 'system') list = list.filter((f) => f.system);
  else if (isUserLib(U.lib)) {
    const ids = new Set(S.libraries.find((l) => l.id === U.lib).fontIds);
    list = list.filter((f) => f.faces.some((x) => ids.has(x.id)));
  }
  if (U.hebrewOnly) list = list.filter((f) => f.hasHebrew);
  if (U.cat) list = list.filter((f) => f.faces.some((x) => effCategory(x) === U.cat));
  if (U.lang) list = list.filter((f) => f.languages.includes(U.lang));
  if (U.chars) {
    const codes = [...U.chars].map((c) => c.codePointAt(0)).filter((c) => c > 0x20);
    if (codes.length) list = list.filter((f) => f.faces.some((x) => codes.every((c) => hasCode(x, c))));
  }
  if (U.search) {
    const q = U.search.toLowerCase();
    list = list.filter((f) => f.name.toLowerCase().includes(q) || (f.hebrewName && f.hebrewName.includes(U.search)) || f.faces.some((x) => (x.fullName || '').toLowerCase().includes(q) || (x.postscript || '').toLowerCase().includes(q)));
  }
  if (U.lib !== 'recents') {
    const by = {
      name: (a, b) => a.name.localeCompare(b.name, 'he'),
      recent: (a, b) => b.mtime - a.mtime,
      rating: (a, b) => famRating(b) - famRating(a) || a.name.localeCompare(b.name),
      styles: (a, b) => b.faces.length - a.faces.length || a.name.localeCompare(b.name)
    }[U.sort];
    list = list.slice().sort(by);
  }
  return list;
}

export function hasCode(face, c) {
  const r = face.ranges;
  if (!r) return true;
  let lo = 0, hi = r.length - 1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (c < r[m][0]) hi = m - 1; else if (c > r[m][1]) lo = m + 1; else return true;
  }
  return false;
}

export function matchesSmart(fam, r) {
  r = r || {};
  if (r.hebrew && !fam.hasHebrew) return false;
  if (r.category && !fam.faces.some((x) => effCategory(x) === r.category)) return false;
  if (r.language && !fam.languages.includes(r.language)) return false;
  if (r.minRating && famRating(fam) < r.minRating) return false;
  if (r.favorite && !fam.faces.some((x) => S.favorites.includes(x.id))) return false;
  if (r.tag && !fam.faces.some((x) => (S.tags[x.id] || []).includes(r.tag))) return false;
  if (r.source && !fam.faces.some((x) => S.sources[x.id] && S.sources[x.id].site === r.source)) return false;
  if (r.variable && !fam.faces.some((x) => x.variable)) return false;
  return true;
}

export function allTags() {
  const m = new Map();
  for (const [id, tags] of Object.entries(S.tags || {})) {
    const f = S.byId.get(id); if (!f) continue;
    const key = (f.family || f.fullName).toLowerCase();
    for (const t of tags) { if (!m.has(t)) m.set(t, new Set()); m.get(t).add(key); }
  }
  return [...m.entries()].map(([t, set]) => [t, set.size]).sort((a, b) => a[0].localeCompare(b[0], 'he'));
}

function famRating(f) { return Math.max(0, ...f.faces.map((x) => S.ratings[x.id] || 0)); }

// ---------- rendering ----------
const LIVE_TABS = ['library', 'compare', 'specimen'];
export function renderAll(force) {
  renderLibs();
  renderFilters();
  if (force || LIVE_TABS.includes(U.tab)) renderMain();
  renderInfo();
  renderStatus();
}

function renderStatus() {
  const left = S.indexing ? 'סורק פונטים מותקנים...' : `${S.families.length} משפחות · ${S.fonts.length} קבצי סגנון`;
  $('status-left').textContent = left;
  const lib = libName(U.lib);
  $('status-right').textContent = `${lib}${U.fam ? ' · נבחר: ' + (S.byId.get(U.face) || {}).fullName : ''}`;
}

function libName(id) {
  if (id.startsWith('cat:')) return CATEGORIES[id.slice(4)] || '';
  if (id === 'auto-hebrew') return 'תומכים בעברית';
  if (id.startsWith('tag:')) return 'תגית: ' + id.slice(4);
  if (id.startsWith('smart:')) return ((S.smartLibs || []).find((x) => 'smart:' + x.id === id) || {}).name || '';
  return { all: 'כל הפונטים', favorites: 'מועדפים', recents: 'אחרונים', user: 'הותקנו על ידי', system: 'פונטי מערכת' }[id] || (S.libraries.find((l) => l.id === id) || {}).name || '';
}

function renderLibs() {
  const ul = clear($('libs'));
  const counts = (pred) => S.families.filter(pred).length;
  const favSet = new Set(S.favorites);
  const fixed = [
    ['all', 'כל הפונטים', S.families.length],
    ['favorites', 'מועדפים', counts((f) => f.faces.some((x) => favSet.has(x.id)))],
    ['recents', 'אחרונים', null],
    ['user', 'הותקנו על ידי', counts((f) => !f.system)],
    ['system', 'פונטי מערכת', counts((f) => f.system)]
  ];
  const item = (id, name, cnt, extra) => {
    const li = h('li', { role: 'option', id: 'lib-' + id, 'aria-selected': String(U.lib === id), tabindex: U.lib === id ? '0' : '-1', 'data-id': id },
      h('span', { text: name }), h('span', { class: 'cnt', text: cnt === null ? '' : String(cnt) }), extra || null);
    li.addEventListener('click', (e) => { if (e.target.closest('.lib-more')) return; selectLib(id); });
    li.addEventListener('keydown', (e) => libKey(e, id));
    if (isUserLib(id)) {
      li.addEventListener('dragover', (e) => { e.preventDefault(); li.classList.add('drop'); });
      li.addEventListener('dragleave', () => li.classList.remove('drop'));
      li.addEventListener('drop', (e) => {
        e.preventDefault(); li.classList.remove('drop');
        const ids = (e.dataTransfer.getData('text/fontix-ids') || '').split(',').filter(Boolean);
        if (ids.length) { call('library-add', id, ids); toast(`נוסף לספרייה ${name}`, 'ok'); }
      });
    }
    return li;
  };
  for (const [id, name, cnt] of fixed) ul.append(item(id, name, cnt));
  // automatic libraries: filled by the auto classification (and corrections)
  ul.append(h('li', { class: 'sub-h', role: 'presentation', text: 'סיווג אוטומטי' }));
  ul.append(item('auto-hebrew', 'תומכים בעברית', counts((f) => f.hasHebrew)));
  for (const [cat, name] of Object.entries(CATEGORIES)) {
    const n = counts((f) => f.faces.some((x) => effCategory(x) === cat));
    if (n) ul.append(item('cat:' + cat, name, n));
  }
  if ((S.smartLibs || []).length) {
    ul.append(h('li', { class: 'sub-h', role: 'presentation', text: 'ספריות חכמות' }));
    for (const sl of S.smartLibs) {
      const more = h('button', { class: 'lib-more', 'aria-label': `פעולות לספרייה החכמה ${sl.name}`, text: '⋯', tabindex: '-1', onclick: (e) => smartMenu(e, sl) });
      ul.append(item('smart:' + sl.id, '✦ ' + sl.name, counts((f) => matchesSmart(f, sl.rules)), more));
    }
  }
  const tags = allTags();
  if (tags.length) {
    ul.append(h('li', { class: 'sub-h', role: 'presentation', text: 'תגיות' }));
    for (const [t, n] of tags) ul.append(item('tag:' + t, '# ' + t, n));
  }
  ul.append(h('li', { class: 'sub-h', role: 'presentation', text: 'הספריות שלי' }));
  for (const l of S.libraries) {
    const fams = new Set(l.fontIds.map((id) => S.byId.get(id)).filter(Boolean).map((f) => (f.family || f.fullName).toLowerCase()));
    const more = h('button', { class: 'lib-more', 'aria-label': `פעולות לספרייה ${l.name}`, text: '⋯', tabindex: '-1', onclick: (e) => libMenu(e, l) });
    const li = item(l.id, l.name, fams.size, more);
    if (l.disabled) { li.querySelector('span').append(' ', h('span', { class: 'tag warn', text: 'כבויה' })); li.setAttribute('aria-label', `${l.name}, כבויה, ${fams.size}`); }
    ul.append(li);
  }
}

function libKey(e, id) {
  const items = [...$('libs').querySelectorAll('li[role="option"]')];
  const i = items.findIndex((x) => x.dataset.id === id);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const n = items[Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    selectLib(n.dataset.id); setTimeout(() => $('lib-' + n.dataset.id).focus());
  } else if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') {
    const l = S.libraries.find((x) => x.id === id);
    if (l) { e.preventDefault(); libMenu(e, l); }
  }
}

export function selectLib(id) { U.lib = id; saveUi(); renderLibs(); if (U.tab !== 'library') setTab('library'); else renderMain(); renderStatus(); }

function libMenu(e, l) {
  openMenu(e, [
    { label: 'שינוי שם', run: async () => { const n = await promptDialog('שם חדש לספרייה', l.name); if (n) call('library-rename', l.id, n); } },
    { label: 'הזזה למעלה', run: () => call('library-move', l.id, -1) },
    { label: 'הזזה למטה', run: () => call('library-move', l.id, 1) },
    { label: l.disabled ? 'הפעלת הספרייה (החזרה ל-Windows)' : 'כיבוי הספרייה (הוצאה מ-Windows)', run: async () => {
      if (!l.disabled && !(await confirmDialog(`לכבות את "${l.name}"? הפונטים שלה ייצאו מ-Windows (ולא יופיעו ב-Premiere ובפוטושופ) ויישמרו ב-Fontix. הפעלה מחזירה אותם בלחיצה.`, 'כיבוי'))) return;
      call('library-toggle', l.id, !!l.disabled);
    } },
    { label: 'אריזת הספרייה ל-ZIP', run: () => call('pack-zip', l.fontIds, l.name) },
    { label: 'קטלוג PDF של הספרייה', run: () => { selectLib(l.id); views.catalogPdf(); } },
    { sep: true },
    { label: 'מחיקת הספרייה', run: async () => { if (await confirmDialog(`למחוק את הספרייה "${l.name}"? הפונטים עצמם יישארו מותקנים.`, 'מחיקה')) { call('library-delete', l.id); if (U.lib === l.id) selectLib('all'); } } }
  ]);
}

function smartMenu(e, sl) {
  openMenu(e, [
    { label: 'עריכת הכללים', run: () => views.smartDialog(sl) },
    { label: 'מחיקה', run: async () => { if (await confirmDialog(`למחוק את הספרייה החכמה "${sl.name}"?`, 'מחיקה')) { call('smart-delete', sl.id); if (U.lib === 'smart:' + sl.id) selectLib('all'); } } }
  ]);
}

function renderFilters() {
  const cat = $('f-cat');
  if (!cat.options.length) {
    cat.append(h('option', { value: '', text: 'הכל' }));
    for (const [k, v] of Object.entries(CATEGORIES)) cat.append(h('option', { value: k, text: v }));
    const lang = $('f-lang');
    lang.append(h('option', { value: '', text: 'הכל' }));
    for (const [k, v] of Object.entries(LANG_NAMES)) lang.append(h('option', { value: k, text: v }));
  }
  $('hebrew-only').setAttribute('aria-pressed', String(U.hebrewOnly));
  $('view-list').setAttribute('aria-pressed', String(U.view === 'list'));
  $('view-grid').setAttribute('aria-pressed', String(U.view === 'grid'));
  $('compare-btn').textContent = `השוואה (${U.compare.size})`;
  $('compare-btn').disabled = U.compare.size === 0;
}

// ---------- library list ----------
let listEl, innerEl, rowH = 70;

function rowHeight() { return Math.round(Math.max(64, U.size * (U.sample.includes('\n') ? 2.6 : 1.45) + 30)); }

function renderMain() {
  const main = $('main-area');
  if (U.tab !== 'library') { views[U.tab](main); return; }
  U.filtered = filteredFamilies();
  $('count').textContent = `${U.filtered.length} משפחות`;
  clear(main);
  if (!U.filtered.length) {
    main.append(h('div', { class: 'empty' }, S.indexing ? 'סורק את הפונטים המותקנים...' : 'אין פונטים שמתאימים לסינון'));
    return;
  }
  if (U.view === 'grid') return renderGrid(main);
  rowH = rowHeight();
  listEl = h('div', { class: 'list', role: 'listbox', tabindex: '0', 'aria-label': `רשימת פונטים, ${U.filtered.length} משפחות`, id: 'font-list' });
  innerEl = h('div', { class: 'list-inner', style: { height: U.filtered.length * rowH + 'px' } });
  listEl.append(innerEl);
  main.append(listEl);
  listEl.addEventListener('scroll', drawRows, { passive: true });
  listEl.addEventListener('keydown', listKey);
  listEl.addEventListener('contextmenu', (e) => { const r = e.target.closest('.row'); if (r) { e.preventDefault(); selectFamily(r.dataset.key); faceMenu(e, S.byId.get(U.face)); } });
  new ResizeObserver(drawRows).observe(listEl);
  const idx = U.filtered.findIndex((f) => f.key === U.fam);
  if (idx >= 0) listEl.scrollTop = Math.max(0, idx * rowH - 120);
  drawRows();
}

function drawRows() {
  if (!listEl || !listEl.isConnected) return;
  const top = listEl.scrollTop;
  const hgt = listEl.clientHeight || 800;
  const first = Math.max(0, Math.floor(top / rowH) - 4);
  const last = Math.min(U.filtered.length - 1, Math.ceil((top + hgt) / rowH) + 4);
  const keep = new Map();
  for (const r of [...innerEl.children]) {
    const i = +r.dataset.i;
    if (i < first || i > last || r.dataset.key !== (U.filtered[i] || {}).key) r.remove(); else keep.set(i, r);
  }
  for (let i = first; i <= last; i++) {
    const fam = U.filtered[i];
    let r = keep.get(i);
    if (!r) { r = makeRow(fam, i); innerEl.append(r); }
    updateRow(r, fam);
  }
  const sel = U.filtered.findIndex((f) => f.key === U.fam);
  if (sel >= 0) listEl.setAttribute('aria-activedescendant', 'row-' + sel); else listEl.removeAttribute('aria-activedescendant');
}

// A font without the sample's script shows its own name instead of fallback glyphs.
export function previewText(fam) {
  if (!U.sample) return fam.name;
  if (hasHebrew(U.sample) && !fam.hasHebrew) return fam.name;
  if (hasJapanese(U.sample) && !fam.languages.includes('japanese')) return fam.name;
  return U.sample;
}

function famLabel(fam) {
  const parts = [fam.name, `${fam.faces.length} סגנונות`, CATEGORIES[effCategory(fam.rep)] || ''];
  parts.push(fam.hasHebrew ? 'תומך עברית' : 'בלי עברית');
  if (fam.faces.every((x) => x.inactive)) parts.push('כבוי');
  return parts.join(', ');
}

function makeRow(fam, i) {
  const f = fam.rep;
  const prev = h('div', { class: 'prev' + (U.sample.includes('\n') ? ' pre' : ''), dir: 'auto', 'aria-hidden': 'true' });
  const star = h('button', { class: 'icon-btn star', 'aria-label': `מועדף: ${fam.name}`, tabindex: '-1', text: '★' });
  const cmp = h('button', { class: 'icon-btn', 'aria-label': `הוספה להשוואה: ${fam.name}`, tabindex: '-1', text: '⇆' });
  const cp = h('button', { class: 'icon-btn', 'aria-label': `העתקת השם המלא: ${f.fullName}`, tabindex: '-1', title: 'העתקת שם (לחיצה ימנית לעוד אפשרויות)', text: '⧉' });
  const r = h('div', { class: 'row', role: 'option', id: 'row-' + i, 'data-i': i, 'data-key': fam.key, 'aria-posinset': i + 1, 'aria-setsize': U.filtered.length, draggable: 'true', style: { top: i * rowH + 'px', height: rowH + 'px' } },
    h('div', { class: 'namebox' }, h('div', { class: 'name' }), h('div', { class: 'meta' })),
    prev,
    h('div', { class: 'acts' }, cp, star, cmp));
  r.addEventListener('click', (e) => {
    if (e.target === star) { e.stopPropagation(); toggleFav(fam.rep.id); return; }
    if (e.target === cmp) { e.stopPropagation(); toggleCompare(fam.rep.id); return; }
    if (e.target === cp) { e.stopPropagation(); const face = U.fam === fam.key && U.face ? S.byId.get(U.face) : fam.rep; copyText(face.fullName, face.id); return; }
    selectFamily(fam.key);
    listEl.focus({ preventScroll: true });
  });
  r.addEventListener('dblclick', () => toggleCompare(fam.rep.id));
  r.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/fontix-ids', fam.faces.map((x) => x.id).join(',')); });
  return r;
}

function updateRow(r, fam) {
  const f = fam.rep;
  r.style.top = (+r.dataset.i) * rowH + 'px';
  r.style.height = rowH + 'px';
  r.classList.toggle('sel', fam.key === U.fam);
  const off = fam.faces.every((x) => x.inactive);
  r.classList.toggle('off', off);
  r.classList.toggle('cmp', fam.faces.some((x) => U.compare.has(x.id)));
  r.setAttribute('aria-selected', String(fam.key === U.fam));
  r.setAttribute('aria-label', famLabel(fam));
  const nm = r.querySelector('.name');
  if (nm.textContent !== fam.name) nm.textContent = fam.name;
  const meta = r.querySelector('.meta');
  clear(meta);
  meta.append(`${fam.faces.length} ${fam.faces.length === 1 ? 'סגנון' : 'סגנונות'} · ${CATEGORIES[effCategory(f)] || ''}`);
  if (hasHebrew(U.sample) && !fam.hasHebrew) meta.append(h('span', { class: 'tag warn', text: 'אין עברית' }));
  if (hasJapanese(U.sample) && !fam.languages.includes('japanese')) meta.append(h('span', { class: 'tag warn', text: 'אין יפנית' }));
  const src = S.sources[f.id];
  if (src && src.site) meta.append(h('span', { class: 'tag', text: src.site }));
  if (fam.system) meta.append(h('span', { class: 'tag', text: 'מערכת' }));
  if (off) meta.append(h('span', { class: 'tag warn', text: 'כבוי' }));
  const fav = fam.faces.some((x) => S.favorites.includes(x.id));
  const star = r.querySelector('.star');
  star.setAttribute('aria-pressed', String(fav));
  const prev = r.querySelector('.prev');
  prev.style.fontSize = U.size + 'px';
  applyPreview(prev);
  const txt = previewText(fam);
  if (prev.dataset.text !== txt) { prev.textContent = txt; prev.dataset.text = txt; }
  if (!prev.dataset.loaded) {
    prev.dataset.loaded = '1';
    loadFont(f).then((fam2) => { prev.style.fontFamily = fontStack(fam2); if (!fam2) prev.append(h('span', { class: 'tag warn', text: 'לא ניתן להציג' })); });
  }
}

function listKey(e) {
  const n = U.filtered.length;
  let i = U.filtered.findIndex((f) => f.key === U.fam);
  const page = Math.max(1, Math.floor(listEl.clientHeight / rowH) - 1);
  const go = (j) => { j = Math.max(0, Math.min(n - 1, j)); selectFamily(U.filtered[j].key); ensureVisible(j); e.preventDefault(); };
  switch (e.key) {
    case 'ArrowDown': return go(i + 1);
    case 'ArrowUp': return go(i < 0 ? 0 : i - 1);
    case 'PageDown': return go(i + page);
    case 'PageUp': return go(i - page);
    case 'Home': return go(0);
    case 'End': return go(n - 1);
  }
  if (i < 0) return;
  const fam = U.filtered[i];
  const face = S.byId.get(U.face) || fam.rep;
  if (e.key === ' ') { e.preventDefault(); toggleCompare(fam.rep.id); }
  else if (e.key === 'Enter') { e.preventDefault(); const t = document.querySelector('#info-body [tabindex="0"], #info-body button'); if (t) t.focus(); }
  else if ((e.key === 'c' || e.key === 'C' || e.code === 'KeyC') && e.ctrlKey && !e.shiftKey) { e.preventDefault(); copyText(face.fullName, face.id); }
  else if (e.code === 'KeyF' && !e.ctrlKey && !e.altKey) { e.preventDefault(); toggleFav(fam.rep.id); }
  else if (e.key === 'Delete') { e.preventDefault(); uninstallFaces(fam.faces); }
  else if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') {
    e.preventDefault();
    const row = document.getElementById('row-' + i);
    const rect = row ? row.getBoundingClientRect() : { left: 200, bottom: 200 };
    faceMenu({ clientX: rect.left + 300, clientY: rect.bottom - 10 }, face);
  }
}

function ensureVisible(j) {
  const t = j * rowH;
  if (t < listEl.scrollTop) listEl.scrollTop = t;
  else if (t + rowH > listEl.scrollTop + listEl.clientHeight) listEl.scrollTop = t + rowH - listEl.clientHeight;
  drawRows();
}

function renderGrid(main) {
  const grid = h('div', { class: 'grid', role: 'listbox', 'aria-label': 'אריחי פונטים', tabindex: '0' });
  const LIMIT = 300;
  let shown = 0;
  const addMore = () => {
    const slice = U.filtered.slice(shown, shown + LIMIT);
    for (const fam of slice) {
      const prev = h('div', { class: 'prev', dir: 'auto', 'aria-hidden': 'true', style: { fontSize: Math.min(U.size, 64) + 'px' }, text: previewText(fam).split('\n')[0] });
      applyPreview(prev);
      const tile = h('div', { class: 'tile' + (fam.key === U.fam ? ' sel' : ''), role: 'option', tabindex: '-1', 'aria-selected': String(fam.key === U.fam), 'aria-label': famLabel(fam), draggable: 'true' },
        prev, h('div', { class: 'name', text: fam.name }), h('div', { class: 'meta muted', text: `${fam.faces.length} סגנונות · ${CATEGORIES[effCategory(fam.rep)] || ''}${fam.hasHebrew ? '' : ' · אין עברית'}` }));
      tile.addEventListener('click', () => { selectFamily(fam.key); grid.querySelectorAll('.tile').forEach((t) => { t.classList.remove('sel'); t.setAttribute('aria-selected', 'false'); }); tile.classList.add('sel'); tile.setAttribute('aria-selected', 'true'); });
      tile.addEventListener('dblclick', () => toggleCompare(fam.rep.id));
      tile.addEventListener('contextmenu', (e) => { e.preventDefault(); selectFamily(fam.key); faceMenu(e, fam.rep); });
      tile.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/fontix-ids', fam.faces.map((x) => x.id).join(',')));
      grid.insertBefore(tile, moreBtn.parentNode === grid ? moreBtn : null);
      loadFont(fam.rep).then((ff) => { prev.style.fontFamily = fontStack(ff); });
    }
    shown += slice.length;
    if (shown >= U.filtered.length) moreBtn.remove();
  };
  const moreBtn = h('button', { class: 'btn', text: 'הצגת עוד', onclick: addMore });
  grid.append(moreBtn);
  main.append(grid);
  addMore();
}

// ---------- selection & actions ----------
export function selectFamily(key, faceId) {
  const fam = S.famByKey.get(key);
  if (!fam) return;
  U.fam = key;
  U.face = faceId && fam.faces.some((f) => f.id === faceId) ? faceId : (U.face && fam.faces.some((f) => f.id === U.face) ? U.face : fam.rep.id);
  if (U.tab === 'library' && U.view === 'list') drawRows();
  if (U.tab === 'specimen') renderMain();
  renderInfo();
  renderStatus();
}

export function selectFace(id) {
  const f = S.byId.get(id);
  if (!f) return;
  const key = (f.family || f.fullName).toLowerCase();
  U.fam = key; U.face = id;
  renderInfo(); renderStatus();
}

async function toggleFav(id) {
  const on = await call('toggle-favorite', id);
  toast(on ? 'נוסף למועדפים' : 'הוסר מהמועדפים', 'ok');
}

export function toggleCompare(id) {
  if (U.compare.has(id)) U.compare.delete(id); else U.compare.add(id);
  const f = S.byId.get(id);
  toast(U.compare.has(id) ? `${f.fullName} נוסף להשוואה` : `${f.fullName} הוסר מההשוואה`);
  renderFilters();
  if (U.tab === 'library' && U.view === 'list') drawRows();
  if (U.tab === 'compare') renderMain();
}

export async function uninstallFaces(faces) {
  faces = faces.filter((f) => !f.inactive);
  if (!faces.length) { toast('הפונט כבוי. מפעילים את הספרייה שלו כדי להחזיר אותו.', 'warn'); return; }
  const sys = faces.filter((f) => f.system);
  if (sys.length === faces.length) { toast('פונטי מערכת לא מוסרים דרך Fontix, כי זה דורש הרשאות מנהל.', 'warn'); return; }
  const list = faces.filter((f) => !f.system);
  const ok = await confirmDialog(`להסיר ${list.length === 1 ? 'את ' + list[0].fullName : list.length + ' סגנונות'}? עותק יישמר בתיקיית הגיבוי של Fontix.`, 'הסרה');
  if (ok) call('uninstall', list.map((f) => f.id));
}

// ---------- context menu ----------
let menuEl = null;
export function closeMenu() { if (menuEl) { const back = menuEl._prev; menuEl.remove(); menuEl = null; if (back && back.isConnected) back.focus(); } }

export function openMenu(e, items) {
  closeMenu();
  const prev = document.activeElement;
  const m = h('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (it.sep) { m.append(h('hr', { role: 'separator' })); continue; }
    const b = h('button', { role: 'menuitem', tabindex: '-1' }, h('span', { text: it.label }), it.value ? h('span', { class: 'v', text: it.value }) : null);
    b.addEventListener('click', () => { closeMenu(); it.run(); });
    m.append(b);
  }
  m._prev = prev;
  document.getElementById('menu-root').append(m);
  const x = e.clientX || 200, y = e.clientY || 200;
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(6, Math.min(x - r.width, window.innerWidth - r.width - 6)) + 'px';
  m.style.top = Math.max(6, Math.min(y, window.innerHeight - r.height - 6)) + 'px';
  menuEl = m;
  const btns = [...m.querySelectorAll('[role="menuitem"]')];
  btns[0] && btns[0].focus();
  m.addEventListener('keydown', (ev) => {
    const i = btns.indexOf(document.activeElement);
    if (ev.key === 'ArrowDown') { ev.preventDefault(); btns[(i + 1) % btns.length].focus(); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); btns[(i - 1 + btns.length) % btns.length].focus(); }
    else if (ev.key === 'Escape' || ev.key === 'Tab') { ev.preventDefault(); closeMenu(); }
  });
}
document.addEventListener('mousedown', (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); });

export function faceMenu(e, f) {
  if (!f) return;
  const items = copyFormats(f).map((c) => ({ label: 'העתקת ' + c.label, value: c.value, run: () => copyText(c.value, f.id) }));
  items.push({ sep: true });
  items.push({ label: S.favorites.includes(f.id) ? 'הסרה מהמועדפים' : 'הוספה למועדפים', run: () => toggleFav(f.id) });
  items.push({ label: U.compare.has(f.id) ? 'הסרה מההשוואה' : 'הוספה להשוואה', run: () => toggleCompare(f.id) });
  items.push({ label: 'דומים לזה', run: () => { U.similarTo = f.id; setTab('identify'); } });
  items.push({ label: 'הצגה בתיקייה', run: () => call('show-in-folder', f.id) });
  if (!f.system) items.push({ label: 'הסרת הפונט', run: () => uninstallFaces([f]) });
  openMenu(e, items);
}

// ---------- info panel ----------
export function renderInfo() {
  const box = clear($('info-body'));
  const cm = $('cmap');
  if (!U.fam || !S.famByKey.has(U.fam)) { box.append(h('p', { class: 'muted', text: 'בחר פונט מהרשימה' })); clear(cm); cm.dataset.id = ''; return; }
  const fam = S.famByKey.get(U.fam);
  const f = S.byId.get(U.face) || fam.rep;
  const big = h('div', { class: 'info-big', dir: 'auto', 'aria-hidden': 'true', text: previewText(fam).split('\n')[0] });
  loadFont(f).then((ff) => { big.style.fontFamily = fontStack(ff); });
  applyPreview(big);

  box.append(
    h('h3', { class: 'info-name', text: fam.name }),
    h('p', { class: 'info-sub', text: [fam.hebrewName, f.subfamily].filter(Boolean).join(' · ') }),
    big
  );

  // faces
  if (fam.faces.length > 1) {
    const ul = h('ul', { class: 'faces', role: 'listbox', 'aria-label': 'סגנונות במשפחה' });
    for (const x of fam.faces) {
      const li = h('li', { role: 'option', tabindex: x.id === f.id ? '0' : '-1', 'aria-selected': String(x.id === f.id) },
        h('span', { text: x.subfamily || weightName(x.weight) }), h('span', { class: 'muted', text: String(x.weight) + (x.italic ? ' נטוי' : '') }));
      li.addEventListener('click', () => { U.face = x.id; renderInfo(); renderStatus(); if (U.tab === 'specimen') renderMain(); });
      li.addEventListener('contextmenu', (e) => { e.preventDefault(); faceMenu(e, x); });
      li.addEventListener('keydown', (e) => {
        const i = fam.faces.indexOf(x);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const n = fam.faces[Math.max(0, Math.min(fam.faces.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
          U.face = n.id; renderInfo(); setTimeout(() => { const s = box.querySelector('.faces [aria-selected="true"]'); if (s) s.focus(); });
        } else if (e.ctrlKey && e.code === 'KeyC') { e.preventDefault(); copyText(x.fullName, x.id); }
        else if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') { e.preventDefault(); const r = li.getBoundingClientRect(); faceMenu({ clientX: r.right, clientY: r.bottom }, x); }
      });
      ul.append(li);
    }
    box.append(ul);
  }

  // Hebrew check
  const hb = f.hebrew || {};
  const chk = (ok, label) => h('li', { class: ok ? 'yes' : 'no' }, h('span', { class: 'sr-only', text: ok ? 'יש: ' : 'חסר: ' }), label);
  box.append(h('ul', { class: 'checks', 'aria-label': 'בדיקת עברית' },
    chk(hb.letters, 'אותיות'), chk(hb.finals, 'סופיות'), chk(hb.niqqud, 'ניקוד'), chk(hb.geresh, 'גרשיים ״ ׳'), chk(hb.maqaf, 'מקף עברי ־')));
  const missBox = h('div', { class: 'muted', role: 'status' });
  box.append(missBox);
  if (U.sample) api.call('missing-chars', f.id, U.sample).then((m) => { if (m.length) missBox.textContent = `חסרים בטקסט הדוגמה: ${m.join(' ')}`; }).catch(() => {});

  // chips
  const chips = h('div', { class: 'chips' });
  for (const l of f.languages) chips.append(h('span', { class: 'tag', text: LANG_NAMES[l] || l }));
  if (f.variable) chips.append(h('span', { class: 'tag', text: 'משתנה: ' + f.axes.map((a) => a.tag).join(', ') }));
  if (f.license) chips.append(h('span', { class: 'tag', text: 'רישיון: ' + f.license }));
  const src = S.sources[f.id];
  if (src && src.site) chips.append(h('span', { class: 'tag', text: 'מקור: ' + src.site }));
  if (f.system) chips.append(h('span', { class: 'tag', text: 'פונט מערכת' }));
  box.append(chips);

  // category
  const catSel = h('select', { class: 'field select', id: 'cat-sel' });
  const auto = U.learned[f.id] || f.autoCategory;
  catSel.append(h('option', { value: '', text: `אוטומטי (${CATEGORIES[auto] || auto}${U.learned[f.id] ? ', נלמד' : ''})` }));
  for (const [k, v] of Object.entries(CATEGORIES)) catSel.append(h('option', { value: k, text: v }));
  const overridden = f.category !== f.autoCategory;
  catSel.value = overridden ? f.category : '';
  catSel.addEventListener('change', () => { call('set-category', fam.faces.map((x) => x.id), catSel.value || null); toast(catSel.value ? 'הסיווג נשמר. Fontix ילמד ממנו לפונטים דומים.' : 'הסיווג חזר לאוטומטי', 'ok'); });
  box.append(h('div', { class: 'row-line' }, h('label', { for: 'cat-sel', text: 'סיווג' }), catSel));

  // copy
  box.append(h('div', { class: 'panel-h', style: { marginTop: '10px' }, text: 'העתקת שם' }));
  const cl = h('div', { class: 'copy-list' });
  for (const c of copyFormats(f)) {
    cl.append(h('button', { class: 'copy-item', 'aria-label': `העתקת ${c.label}: ${c.value}`, title: c.hint || '', onclick: () => copyText(c.value, f.id) },
      h('span', { text: c.label }), h('span', { class: 'v', text: c.value })));
  }
  box.append(cl);

  // rating + favorite
  const stars = h('div', { class: 'stars', role: 'group', 'aria-label': 'דירוג' });
  const cur = S.ratings[f.id] || 0;
  for (let n = 1; n <= 5; n++) stars.append(h('button', { 'aria-label': `דירוג ${n} מתוך 5`, 'aria-pressed': String(n <= cur), text: '★', onclick: () => call('set-rating', f.id, n === cur ? 0 : n) }));
  const fav = S.favorites.includes(f.id);
  box.append(h('div', { class: 'row-line' }, h('label', { text: 'דירוג' }), stars,
    h('button', { class: 'icon-btn', 'aria-pressed': String(fav), 'aria-label': fav ? 'הסרה מהמועדפים' : 'הוספה למועדפים', text: '♥', onclick: () => toggleFav(f.id) })));

  // note
  const note = h('textarea', { class: 'field', id: 'note', placeholder: 'למשל: מתאים לשלטים בקומיקס', 'aria-label': 'הערה לפונט' });
  note.value = S.notes[f.id] || '';
  note.addEventListener('change', () => call('set-note', f.id, note.value.trim()));
  box.append(note);

  // tags
  const tagBox = h('div', { class: 'chips', 'aria-label': 'תגיות' });
  const curTags = S.tags[f.id] || [];
  for (const t of curTags) tagBox.append(h('span', { class: 'tag-chip' }, '# ' + t, h('button', { 'aria-label': `הסרת התגית ${t}`, text: '×', onclick: () => call('set-tags', fam.faces.map((x) => x.id), curTags.filter((x) => x !== t)) })));
  const tagIn = h('input', { class: 'field', id: 'tag-in', list: 'tag-list', placeholder: 'תגית חדשה ו-Enter', 'aria-label': 'הוספת תגית' });
  const tagList = h('datalist', { id: 'tag-list' }, ...allTags().map(([t]) => h('option', { value: t })));
  tagIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && tagIn.value.trim()) { e.preventDefault(); call('set-tags', fam.faces.map((x) => x.id), [...curTags, ...tagIn.value.split(',')]); }
  });
  box.append(h('div', { class: 'row-line' }, h('label', { for: 'tag-in', text: 'תגיות' }), tagIn), tagList, tagBox);

  // library
  const libSel = h('select', { class: 'field select', id: 'lib-sel' }, h('option', { value: '', text: 'בחר ספרייה' }), ...S.libraries.map((l) => h('option', { value: l.id, text: l.name + (l.fontIds.includes(f.id) ? ' ✓' : '') })));
  libSel.addEventListener('change', async () => {
    if (!libSel.value) return;
    const l = S.libraries.find((x) => x.id === libSel.value);
    if (l.fontIds.includes(f.id)) { await call('library-remove', l.id, fam.faces.map((x) => x.id)); toast(`הוסר מ-${l.name}`, 'ok'); }
    else { await call('library-add', l.id, fam.faces.map((x) => x.id)); toast(`נוסף ל-${l.name}`, 'ok'); }
  });
  box.append(h('div', { class: 'row-line' }, h('label', { for: 'lib-sel', text: 'ספרייה' }), libSel));

  const pairHeb = !fam.hasHebrew;
  box.append(h('div', { class: 'info-actions' },
    h('button', { class: 'btn small', text: 'דומים לזה', onclick: () => { U.similarTo = f.id; U.pairTo = null; setTab('identify'); } }),
    h('button', { class: 'btn small', text: pairHeb ? 'פונט עברי דומה' : 'התאמה בלטינית', onclick: () => { U.pairTo = { id: f.id, hebrew: pairHeb }; U.similarTo = null; setTab('identify'); } }),
    h('button', { class: 'btn small', text: 'תצוגה מלאה', onclick: () => setTab('specimen') }),
    h('button', { class: 'btn small', text: 'בתיקייה', onclick: () => call('show-in-folder', f.id) }),
    h('button', { class: 'btn small', text: 'ייצוא לתמונה', onclick: () => views.exportImage(fam.faces) }),
    f.system ? null : h('button', { class: 'btn small danger', text: 'הסרה', onclick: () => uninstallFaces([f]) })));

  const usage = (S.usage || {})[f.id];
  if (usage && usage.length) {
    box.append(h('div', { class: 'panel-h', style: { marginTop: '10px' }, text: 'שימוש בפרויקטים' }),
      h('ul', { class: 'checks', style: { gridTemplateColumns: '1fr' } }, ...usage.slice(0, 8).map((u) => h('li', { title: u.file, text: `${u.file.split(/[\\/]/).pop()} · ${u.kind} · ${new Date(u.at).toLocaleDateString('he-IL')}` }))));
  }
  if (f.inactive) box.prepend(h('p', { class: 'tag warn', role: 'note', text: 'הפונט כבוי: הוא לא מותקן ב-Windows כרגע, כי הספרייה שלו כבויה.' }));
  if (f.designer || f.version) box.append(h('p', { class: 'muted', style: { fontSize: '.85em' }, text: [f.designer && 'מעצב: ' + f.designer, f.version].filter(Boolean).join(' · ') }));
  renderCmap(f);
}

async function renderCmap(f) {
  const cm = $('cmap');
  if (cm.dataset.id === f.id) return;
  cm.dataset.id = f.id;
  clear(cm);
  let codes;
  try { codes = await api.call('char-map', f.id); } catch (_) { return; }
  if (cm.dataset.id !== f.id) return;
  const fam = await loadFont(f);
  const heb = codes.filter((c) => c >= 0x0590 && c <= 0x05ff);
  const rest = codes.filter((c) => c < 0x0590 || c > 0x05ff);
  const ordered = heb.concat(rest);
  let shown = 0;
  const more = h('button', { class: 'btn small', style: { gridColumn: '1 / -1' }, text: 'עוד תווים' });
  const add = () => {
    for (const c of ordered.slice(shown, shown + 280)) {
      const ch = String.fromCodePoint(c);
      cm.insertBefore(h('button', { 'aria-label': `${ch} U+${c.toString(16).toUpperCase().padStart(4, '0')}`, title: `U+${c.toString(16).toUpperCase().padStart(4, '0')} - לחיצה פותחת בוחן אות`, style: { fontFamily: fontStack(fam) }, text: (c >= 0x0591 && c <= 0x05C7 && !(c >= 0x05BE && c <= 0x05C0) && c !== 0x05C3 && c !== 0x05C6) ? '◌' + ch : ch, onclick: () => { U.glyph = c; setTab('specimen'); } }), more.parentNode ? more : null);
    }
    shown += 280;
    if (shown >= ordered.length) more.remove();
  };
  more.onclick = add;
  cm.append(more);
  add();
}

// ---------- tabs ----------
export function setTab(tab) {
  U.tab = tab;
  for (const b of document.querySelectorAll('.tabs [role="tab"]')) {
    const on = b.dataset.view === tab;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
    if (on) $('main-area').setAttribute('aria-labelledby', b.id);
  }
  renderMain();
}

// ---------- wiring ----------
function wire() {
  const search = $('search');
  search.addEventListener('input', () => { U.search = search.value.trim(); renderMain(); });
  const sample = $('sample');
  sample.value = U.sample;
  sample.addEventListener('input', () => { U.sample = sample.value; saveUi(); if (U.tab === 'library') renderMain(); renderInfo(); });
  const preset = $('sample-preset');
  const fillPresets = () => {
    clear(preset);
    preset.append(h('option', { value: '', text: 'טקסטים מוכנים' }));
    for (const s of SAMPLES) preset.append(h('option', { value: s.text, text: s.name }));
    for (const s of S.settings.customSamples || []) preset.append(h('option', { value: s, text: 'שלי: ' + s.slice(0, 24) }));
  };
  fillPresets();
  wire.fillPresets = fillPresets;
  preset.addEventListener('change', () => { if (!preset.value) return; U.sample = preset.value.replace(/\\n/g, '\n'); sample.value = U.sample; preset.value = ''; saveUi(); renderMain(); renderInfo(); });
  const size = $('size');
  size.value = U.size;
  size.addEventListener('input', () => {
    const v = Math.round(+size.value);
    if (!v || v < 6 || v > 300) return;
    U.size = v; saveUi(); if (['library', 'specimen', 'compare'].includes(U.tab)) renderMain();
  });
  const restyle = () => { syncStyleControls(); saveUi(); renderMain(); renderInfo(); };
  $('fg').addEventListener('input', (e) => { U.fg = e.target.value; restyle(); });
  $('bg').addEventListener('input', (e) => { U.bg = e.target.value; restyle(); });
  $('swap').onclick = () => { const a = U.fg || '#f0f0f2', b = U.bg || '#1d1d1f'; U.fg = b; U.bg = a; restyle(); };
  $('reset-colors').onclick = () => { U.fg = ''; U.bg = ''; restyle(); toast('הצבעים חזרו לרגילים'); };
  $('fx-b').onclick = () => { U.bold = !U.bold; restyle(); };
  $('fx-i').onclick = () => { U.italic = !U.italic; restyle(); };
  $('fx-u').onclick = () => { U.underline = !U.underline; restyle(); };
  $('fx-case').onclick = () => { U.caseMode = { none: 'upper', upper: 'lower', lower: 'none' }[U.caseMode]; restyle(); };
  $('palette-btn').onclick = () => views.palette();
  $('view-list').onclick = () => { U.view = 'list'; saveUi(); renderFilters(); if (U.tab !== 'library') setTab('library'); else renderMain(); };
  $('view-grid').onclick = () => { U.view = 'grid'; saveUi(); renderFilters(); if (U.tab !== 'library') setTab('library'); else renderMain(); };
  $('hebrew-only').onclick = () => { U.hebrewOnly = !U.hebrewOnly; saveUi(); renderFilters(); renderMain(); };
  $('f-cat').onchange = (e) => { U.cat = e.target.value; renderMain(); };
  $('f-lang').onchange = (e) => { U.lang = e.target.value; renderMain(); };
  $('f-sort').onchange = (e) => { U.sort = e.target.value; renderMain(); };
  $('f-chars').addEventListener('input', (e) => { U.chars = e.target.value.trim(); if (U.tab !== 'library') setTab('library'); else renderMain(); });
  $('compare-btn').onclick = () => setTab('compare');
  $('install-btn').onclick = (e) => openMenu(e, [
    { label: 'התקנת קבצי פונט או ZIP', run: () => call('install-dialog', isUserLib(U.lib) ? U.lib : null) },
    { label: 'התקנת תיקייה שלמה', run: () => call('install-folder-dialog', isUserLib(U.lib) ? U.lib : null) },
    { label: 'מ-Google Fonts', run: () => setTab('catalog') },
    { label: 'מאתר אחר (קישור או דפדפן)', run: () => setTab('web') }
  ]);
  $('lib-new').insertAdjacentElement('afterend', h('button', { class: 'btn ghost small', text: '+ ספרייה חכמה', onclick: () => views.smartDialog(null) }));
  $('lib-new').onclick = async () => { const n = await promptDialog('שם לספרייה החדשה'); if (n) { const id = await call('library-create', n); selectLib(id); } };

  const tabs = [...document.querySelectorAll('.tabs [role="tab"]')];
  for (const b of tabs) {
    b.tabIndex = b.getAttribute('aria-selected') === 'true' ? 0 : -1;
    b.addEventListener('click', () => setTab(b.dataset.view));
    b.addEventListener('keydown', (e) => {
      const i = tabs.indexOf(b);
      // RTL: ArrowLeft moves forward
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const n = tabs[(i + (e.key === 'ArrowLeft' ? 1 : -1) + tabs.length) % tabs.length];
        n.focus(); setTab(n.dataset.view);
      }
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.code === 'KeyF') { e.preventDefault(); search.focus(); search.select(); }
    if (e.ctrlKey && e.code === 'KeyK') { e.preventDefault(); views.palette(); }
    if (e.key === 'Escape' && menuEl) closeMenu();
  });

  // drop files to install
  document.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  const identifyImage = (fileOrBlob) => {
    const r = new FileReader();
    r.onload = () => { U.pendingImage = r.result; setTab('identify'); };
    r.readAsDataURL(fileOrBlob);
  };
  document.addEventListener('paste', (e) => {
    if (U.tab === 'identify') return; // that screen handles paste itself
    const a = document.activeElement;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) return;
    const item = [...((e.clipboardData || {}).items || [])].find((i) => i.type.startsWith('image/'));
    if (item) { e.preventDefault(); identifyImage(item.getAsFile()); }
  });
  document.addEventListener('drop', (e) => {
    if (!e.dataTransfer.files.length) return;
    const img = [...e.dataTransfer.files].find((f) => f.type.startsWith('image/'));
    if (img && U.tab !== 'scan') { e.preventDefault(); identifyImage(img); return; }
    if (U.tab === 'identify' || U.tab === 'scan') return; // handled by those views
    e.preventDefault();
    const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
    if (paths.length) call('install-paths', paths, isUserLib(U.lib) ? U.lib : null);
  });

  api.on('state-changed', () => loadState());
  api.on('toast', (t) => toast(t.text, t.kind));
  api.on('index-progress', (p) => { $('status-left').textContent = `סורק פונטים מותקנים... ${p.done} מתוך ${p.total}`; });
  api.on('select-font', (id) => { setTab('library'); selectFace(id); renderMain(); });
  api.on('detect-site', (url) => { U.detectUrl = url; setTab('web'); });
  api.on('remote-identify', (req) => remoteIdentify(req));
}

// Photo sent from the phone remote: read the text, then match it (same work as the identify screen).
async function remoteIdentify({ rid, image, auto }) {
  const reply = (r) => api.call('remote-reply', rid, r);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = image; });
    const k = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    // automatic: every text line in the photo, biggest first. With a marked area: just that area.
    let lines;
    if (auto) lines = await readLines(c, 3);
    else { const r = await readTextBox(c); lines = r.text ? [r] : []; }
    if (!lines.length) return reply({ error: 'לא נמצא טקסט בתמונה. נסה לצלם קרוב יותר או לסמן את הכותרת.' });
    const previewUrl = (item, heb) => api.call('catalog-preview-url', item, heb);
    let catalog = null;
    try { catalog = await api.call('catalog'); } catch (_) {}
    const out = { lines: [] };
    for (const [i, line] of lines.entries()) {
      const crop = cropTo(c, line.box);
      const text = line.text;
      const one = { text, local: [], heb: [], gf: [], hebGf: [] };
      one.local = (await similar.identify(crop, text)).slice(0, 6).map((x) => ({ id: x.face.id, name: x.fam.name, fullName: x.face.fullName, score: x.score }));
      if (catalog && i === 0) {
        try { one.gf = (await similar.identifyCatalog(crop, text, catalog, previewUrl)).slice(0, 5).map((x) => ({ id: x.item.id, family: x.item.family, score: x.score })); } catch (_) {}
      }
      if (!hasHebrew(text) && i === 0) {
        try {
          const hb = await similar.hebrewForImage(crop, catalog, previewUrl);
          one.heb = hb.local.slice(0, 5).map((x) => ({ id: x.face.id, name: x.fam.name, fullName: x.face.fullName, score: x.score }));
          one.hebGf = hb.gf.slice(0, 5).map((x) => ({ id: x.item.id, family: x.item.family, score: x.score }));
        } catch (_) {}
      }
      out.lines.push(one);
    }
    // older phone pages read the first line at the top level
    Object.assign(out, out.lines[0]);
    reply(out);
  } catch (e) { reply({ error: e.message || 'הזיהוי נכשל' }); }
}

window.__fontix = { S, U, similar };
wire();
loadState().then(() => {
  similar.init();
});
