// Secondary screens: Google Fonts, web, identify/similar, file scan, compare, duplicates, settings.
import { api, h, clear, call, toast, loadFont, loadUrlFont, fontStack, CATEGORIES, LANG_NAMES, copyText, confirmDialog, weightName, promptDialog } from './lib.js';
import { S, U, setTab, selectFace, toggleCompare, applySettingsClasses, faceMenu, uninstallFaces, effCategory, applyPreview, matchesSmart, allTags, filteredFamilies, selectLib, previewText } from './app.js';
import { similar } from './similar.js';
import { readTextBox, cropTo } from './ocr.js';

const CAT_FROM_GF = { 'sans-serif': 'sans', serif: 'serif', display: 'display', handwriting: 'handwriting', monospace: 'monospace' };

function userLibOptions(sel) {
  sel.append(h('option', { value: '', text: 'בלי ספרייה' }));
  for (const l of S.libraries) sel.append(h('option', { value: l.id, text: l.name }));
  if (S.libraries.some((l) => l.id === U.lib)) sel.value = U.lib;
  return sel;
}

function progressBar() {
  const inner = h('div');
  const bar = h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, inner);
  bar.set = (done, total) => { const p = total ? Math.round((done / total) * 100) : 0; inner.style.width = p + '%'; bar.setAttribute('aria-valuenow', String(p)); };
  return bar;
}

function installedFamilyNames() { return new Set(S.families.map((f) => f.name.toLowerCase())); }

// ---------- Free catalogs: Google Fonts + Fontshare ----------
let catalogData = null;
let fontshareData = null;
let catSource = 'google';
async function catalogView(main) {
  clear(main);
  const v = h('div', { class: 'view' });
  main.append(v);
  v.append(h('h2', { text: 'קטלוגים חינמיים' }), h('p', { class: 'lead', text: 'Google Fonts (דרך Fontsource, עם הקבצים המלאים מהמאגר הרשמי) ו-Fontshare. החיפוש, "עברית בלבד" והקטגוריה מסרגל הכלים חלים גם כאן.' }));
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'מקור' },
    h('button', { class: 'seg-btn', 'aria-pressed': String(catSource === 'google'), text: 'Google Fonts', onclick: () => { catSource = 'google'; catalogView(main); } }),
    h('button', { class: 'seg-btn', 'aria-pressed': String(catSource === 'fontshare'), text: 'Fontshare', onclick: () => { catSource = 'fontshare'; catalogView(main); } }));
  const libSel = userLibOptions(h('select', { class: 'field select', id: 'gf-lib' }));
  v.append(h('div', { class: 'line' }, seg, h('span', { class: 'spacer' }), h('label', { for: 'gf-lib', text: 'להוסיף לספרייה:' }), libSel));
  const status = h('p', { class: 'muted', role: 'status', text: 'טוען קטלוג...' });
  const ul = h('ul', { class: 'results', 'aria-label': 'משפחות בקטלוג' });
  v.append(status, ul);
  let list;
  try {
    if (catSource === 'google') { catalogData = catalogData || await api.call('catalog'); list = catalogData.filter((c) => c.type === 'google').map((c) => ({ ...c, cat: CAT_FROM_GF[c.category], styles: c.weights.length * c.styles.length })); }
    else { fontshareData = fontshareData || await api.call('fontshare-catalog'); list = fontshareData.map((c) => ({ ...c, cat: c.category })); }
  } catch (e) { status.textContent = 'לא ניתן לטעון את הקטלוג. בדוק חיבור לאינטרנט.'; return; }
  const have = installedFamilyNames();
  if (U.hebrewOnly) list = list.filter((c) => c.subsets.includes('hebrew'));
  if (U.cat) list = list.filter((c) => c.cat === U.cat);
  if (U.search) list = list.filter((c) => c.family.toLowerCase().includes(U.search.toLowerCase()));
  list.sort((a, b) => (b.subsets.includes('hebrew') - a.subsets.includes('hebrew')) || a.family.localeCompare(b.family));
  status.textContent = list.length ? `${list.length} משפחות` : (U.hebrewOnly && catSource === 'fontshare' ? 'אין ב-Fontshare פונטים עם עברית. כבה את "עברית בלבד" כדי לראות את כולם.' : 'אין תוצאות');
  let shown = 0;
  const more = h('button', { class: 'btn', text: 'הצגת עוד' });
  const add = () => {
    for (const c of list.slice(shown, shown + 60)) {
      const heb = c.subsets.includes('hebrew');
      const prev = h('div', { class: 'prev', dir: 'auto', 'aria-hidden': 'true', text: heb ? (U.sample || c.family) : (/[\u0590-\u05FF]/.test(U.sample) ? c.family : U.sample || c.family) });
      const installed = have.has(c.family.toLowerCase());
      const btn = h('button', { class: 'btn' + (installed ? '' : ' primary'), text: installed ? 'מותקן' : 'התקנה', disabled: installed, 'aria-label': installed ? `${c.family} כבר מותקן` : `התקנת ${c.family}` });
      btn.onclick = async () => {
        btn.disabled = true; btn.textContent = 'מתקין...';
        try { await call(c.type === 'fontshare' ? 'fontshare-install' : 'catalog-install', c, libSel.value || null); btn.textContent = 'מותקן'; }
        catch (_) { btn.disabled = false; btn.textContent = 'התקנה'; }
      };
      ul.insertBefore(h('li', null,
        h('div', { class: 'grow' }, h('div', null, h('b', { text: c.family }), h('span', { class: 'tag', text: CATEGORIES[c.cat] || c.category }), heb ? h('span', { class: 'tag', text: 'עברית' }) : null, h('span', { class: 'tag', text: `${c.styles} סגנונות` }), c.variable ? h('span', { class: 'tag', text: 'משתנה' }) : null, h('span', { class: 'tag', text: c.license })), prev),
        btn), more.parentNode ? more : null);
      const url = c.type === 'fontshare' ? Promise.resolve(c.preview) : api.call('catalog-preview-url', c, heb);
      url.then((u) => u && loadUrlFont(c.id + (heb ? '-h' : ''), u)).then((ff) => { prev.style.fontFamily = fontStack(ff); });
    }
    shown += 60;
    if (shown >= list.length) more.remove();
  };
  more.onclick = add;
  ul.append(more);
  add();
}

// ---------- From the web ----------
function webView(main) {
  clear(main);
  const v = h('div', { class: 'view' });
  main.append(v);
  v.append(h('h2', { text: 'פונטים מהרשת' }));
  siteCard(v);
  v.append(h('h3', { text: 'הורדה מאתר פונטים', style: { marginTop: '18px' } }), h('p', { class: 'lead', text: 'מדביקים קישור לדף באתר פונטים, ו-Fontix מוצא את קבצי ההורדה שהאתר מציע (TTF, OTF, ZIP, WOFF). אפשר גם לגלוש בדפדפן המובנה: כל פונט שמורידים שם מותקן אוטומטית.' }));
  const url = h('input', { class: 'field', type: 'url', id: 'web-url', placeholder: 'https://', dir: 'ltr' });
  const err = h('div', { class: 'field-error', role: 'alert' });
  const scanBtn = h('button', { class: 'btn primary', text: 'סריקה' });
  const libSel = userLibOptions(h('select', { class: 'field select', id: 'web-lib' }));
  const out = h('div');
  v.append(h('div', { class: 'card' },
    h('label', { for: 'web-url', text: 'קישור לדף' }), h('div', { class: 'line' }, url, scanBtn), err,
    h('div', { class: 'line' }, h('label', { for: 'web-lib', text: 'להוסיף לספרייה:' }), libSel), out));
  url.addEventListener('input', () => { err.textContent = ''; });
  url.addEventListener('keydown', (e) => { if (e.key === 'Enter') scanBtn.click(); });
  scanBtn.onclick = async () => {
    const u = url.value.trim();
    if (!/^https?:\/\/\S+\.\S+/.test(u)) { err.textContent = 'צריך להדביק קישור מלא שמתחיל ב-https://'; url.focus(); return; }
    clear(out).append(h('p', { class: 'muted', role: 'status', text: 'סורק...' }));
    let links;
    try { links = await api.call('scan-page', u); } catch (e) { clear(out).append(h('p', { class: 'field-error', role: 'alert', text: e.message })); return; }
    clear(out);
    if (!links.length) {
      out.append(h('p', { role: 'status', text: 'לא נמצאו קישורי הורדה בדף. נסה לפתוח אותו בדפדפן המובנה וללחוץ שם על כפתור ההורדה.' }),
        h('button', { class: 'btn', text: 'פתיחה בדפדפן המובנה', onclick: () => call('open-browser', u) }));
      return;
    }
    const ul = h('ul', { class: 'results', 'aria-label': 'קישורי הורדה שנמצאו' });
    const boxes = [];
    links.forEach((l, i) => {
      const cb = h('input', { type: 'checkbox', id: 'wl' + i, checked: l.kind !== 'link' });
      boxes.push([cb, l]);
      ul.append(h('li', null, cb, h('label', { for: 'wl' + i, class: 'grow' }, h('b', { text: l.label }), h('div', { class: 'muted', dir: 'ltr', style: { fontSize: '.85em', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, text: l.url })), h('span', { class: 'tag', text: l.kind === 'link' ? 'קישור הורדה' : l.kind.toUpperCase() })));
    });
    const go = h('button', { class: 'btn primary', text: 'הורדה והתקנה' });
    const gerr = h('div', { class: 'field-error', role: 'alert' });
    go.onclick = async () => {
      const sel = boxes.filter(([cb]) => cb.checked).map(([, l]) => l.url);
      if (!sel.length) { gerr.textContent = 'צריך לסמן לפחות קישור אחד'; return; }
      gerr.textContent = ''; go.disabled = true; go.textContent = 'מוריד ומתקין...';
      try { await call('download-install', sel, u, libSel.value || null); } catch (_) {}
      go.disabled = false; go.textContent = 'הורדה והתקנה';
    };
    out.append(h('p', { role: 'status', text: `נמצאו ${links.length} קישורים` }), ul, gerr, go);
  };

  v.append(h('div', { class: 'card' },
    h('h3', { text: 'דפדפן מובנה' }),
    h('p', { class: 'muted', text: 'גולשים לאתר פונטים כרגיל. הורדה של TTF, OTF או ZIP נקלטת לספרייה עם שם האתר שממנו הגיעה.' }),
    h('div', { class: 'line' },
      h('button', { class: 'btn primary', text: 'פתיחת הדפדפן', onclick: () => call('open-browser', url.value.trim() || '') }),
      ...[['Google Fonts', 'https://fonts.google.com/?subset=hebrew'], ['Fontsource', 'https://fontsource.org/'], ['DaFont', 'https://www.dafont.com/'], ['Font Squirrel', 'https://www.fontsquirrel.com/']]
        .map(([n, u]) => h('button', { class: 'btn', text: n, onclick: () => call('open-browser', u) })))));
}

// "Which font is on this site?"
function siteCard(v) {
  const url = h('input', { class: 'field', type: 'url', id: 'site-url', placeholder: 'https://', dir: 'ltr' });
  const err = h('div', { class: 'field-error', role: 'alert' });
  const go = h('button', { class: 'btn primary', text: 'זיהוי הפונטים באתר' });
  const libSel = userLibOptions(h('select', { class: 'field select', id: 'site-lib' }));
  const out = h('div');
  v.append(h('div', { class: 'card' },
    h('h3', { text: 'איזה פונט יש באתר?' }),
    h('p', { class: 'muted', text: 'Fontix טוען את האתר ברקע ומציג את הפונטים שהוא משתמש בהם, מהנפוץ לפחות נפוץ. אפשר להוריד ולהתקין אותם בלחיצה.' }),
    h('label', { for: 'site-url', text: 'כתובת האתר' }), h('div', { class: 'line' }, url, go), err,
    h('div', { class: 'line' }, h('label', { for: 'site-lib', text: 'להוסיף לספרייה:' }), libSel), out));
  url.addEventListener('input', () => { err.textContent = ''; });
  url.addEventListener('keydown', (e) => { if (e.key === 'Enter') go.click(); });
  go.onclick = async () => {
    const u = url.value.trim();
    if (!/^(https?:\/\/)?[^\s.]+\.\S+/.test(u)) { err.textContent = 'צריך להדביק כתובת של אתר'; url.focus(); return; }
    go.disabled = true;
    clear(out).append(h('p', { class: 'muted', role: 'status', text: 'טוען את האתר ובודק את הפונטים... (עד חצי דקה)' }));
    let r;
    try { r = await api.call('site-detect', u); }
    catch (e) { clear(out).append(h('p', { class: 'field-error', role: 'alert', text: 'לא ניתן לטעון את האתר: ' + e.message })); go.disabled = false; return; }
    go.disabled = false;
    showSiteResult(out, r, libSel);
  };
  if (U.detectUrl) { url.value = U.detectUrl; U.detectUrl = null; setTimeout(() => go.click()); }
}

function showSiteResult(out, r, libSel) {
  clear(out);
  const fams = r.families;
  out.append(h('p', { role: 'status', text: fams.length ? `${r.title || r.url}: נמצאו ${fams.length} פונטים` : 'לא נמצאו פונטים באתר' }));
  const ul = h('ul', { class: 'results', 'aria-label': 'פונטים באתר' });
  const have = installedFamilyNames();
  const heb = /[\u0590-\u05FF]/.test(U.sample);
  for (const fam of fams) {
    const prev = h('div', { class: 'prev', dir: 'auto', 'aria-hidden': 'true', text: U.sample || fam.family });
    const tags = [];
    if (fam.provider) tags.push(fam.provider);
    if (fam.uses) tags.push(`בשימוש ב-${fam.uses} אלמנטים`);
    if (fam.faces.length) tags.push(`${fam.faces.length} סגנונות`);
    if (fam.split) tags.push('מפוצל לפי שפות');
    const actions = h('div', { class: 'line', style: { flexWrap: 'nowrap' } },
      h('button', { class: 'btn small', text: 'העתקת שם', onclick: () => copyText(fam.family) }));
    const installed = have.has(fam.family.toLowerCase());
    if (installed) actions.append(h('span', { class: 'tag', text: 'מותקן' }));
    else if (fam.systemOnly) actions.append(h('span', { class: 'tag', text: 'לא מוטמע באתר' }));
    else if (fam.provider === 'Adobe Fonts') actions.append(h('span', { class: 'tag', title: 'מפעילים אותו מתוך Creative Cloud', text: 'זמין ב-Adobe Fonts' }));
    else if (fam.faces.length) {
      const b = h('button', { class: 'btn small primary', text: 'התקנה', 'aria-label': `התקנת ${fam.family}` });
      b.onclick = () => installSiteFamily(fam, r.url, libSel, b, heb);
      actions.append(b);
    }
    ul.append(h('li', null, h('div', { class: 'grow' }, h('div', null, h('b', { text: fam.family }), ...tags.map((t) => h('span', { class: 'tag', text: t }))), prev), actions));
    const face = fam.faces.find((x) => x.weight === 400 && !x.italic) || fam.faces[0];
    if (face) {
      const f = face.files.find((x) => x.loaded) || face.files[0];
      if (f) loadUrlFont('site-' + fam.family + '-' + face.weight + (face.italic ? 'i' : ''), f.url, r.url).then(async (ff) => {
        prev.style.fontFamily = fontStack(ff);
        const info = await api.call('font-url-info', f.url).catch(() => null);
        if (info && heb && !info.hebrew) { prev.textContent = fam.family; prev.after(h('span', { class: 'tag warn', text: 'אין עברית' })); }
      });
    } else {
      prev.textContent = fam.family;
      prev.style.fontFamily = `"${fam.family}", "Segoe UI"`;
    }
  }
  out.append(ul);
}

async function installSiteFamily(fam, pageUrl, libSel, btn, preferHebrew) {
  // Google Fonts families install in full from the official repository
  if (fam.provider === 'Google Fonts') {
    try {
      catalogData = catalogData || await api.call('catalog');
      const item = catalogData.find((c) => c.family.toLowerCase() === fam.family.toLowerCase());
      if (item) { btn.disabled = true; btn.textContent = 'מתקין...'; await call('catalog-install', item, libSel.value || null); btn.textContent = 'מותקן'; return; }
    } catch (_) { btn.disabled = false; btn.textContent = 'התקנה'; return; }
  }
  btn.disabled = true; btn.textContent = 'מוריד...';
  try {
    const r = await call('site-install', fam, pageUrl, libSel.value || null, preferHebrew);
    btn.textContent = 'מותקן';
    if (r.partial) toast('האתר מחלק את הפונט לפי שפות, ולכן הותקן רק החלק של ' + (preferHebrew ? 'העברית' : 'הלטינית'), 'warn');
  } catch (_) { btn.disabled = false; btn.textContent = 'התקנה'; }
}

// ---------- Identify from image + similar ----------
function identifyView(main) {
  clear(main);
  const v = h('div', { class: 'view' });
  main.append(v);

  // similar block
  if (U.similarTo && !U.pairTo && S.byId.get(U.similarTo)) {
    const f = S.byId.get(U.similarTo);
    const card = h('div', { class: 'card' }, h('h2', { text: `דומים ל-${f.family}` }));
    const ul = h('ul', { class: 'results', 'aria-label': 'פונטים דומים' });
    const st = h('p', { class: 'muted', role: 'status', text: 'מחשב...' });
    card.append(st, ul);
    v.append(card);
    similar.similarTo(f.id, 30).then((res) => {
      st.textContent = res.length ? `${res.length} הכי דומים מהספרייה שלך` : 'עדיין אין מספיק מידע. Fontix מנתח את הפונטים ברקע, נסה שוב עוד רגע.';
      for (const r of res) ul.append(resultRow(r.fam.rep, r.score, r.fam.name));
    });
  }

  // English <-> Hebrew pairing block
  if (U.pairTo && S.byId.get(U.pairTo.id)) {
    const f = S.byId.get(U.pairTo.id);
    const wantHeb = U.pairTo.hebrew;
    const card = h('div', { class: 'card' }, h('h2', { text: wantHeb ? `פונטים עבריים שמתאימים ל-${f.family}` : `פונטים לטיניים שמתאימים ל-${f.family}` }),
      h('p', { class: 'muted', text: 'ההשוואה לפי סגנון: עובי קו, ניגודיות בין קווים עבים לדקים, צפיפות ונטייה. כשלפונט העברי יש גם אותיות לטיניות, הן מושוות ישירות.' }));
    const prog = progressBar();
    const st = h('p', { class: 'muted', role: 'status', text: 'משווה...' });
    const ul = h('ul', { class: 'results', 'aria-label': 'התאמות' });
    card.append(prog, st, ul);
    v.append(card);
    const srcSample = wantHeb ? 'The quick brown fox' : 'דג סקרן שט בים';
    const dstSample = wantHeb ? 'דג סקרן שט בים' : 'The quick brown fox';
    similar.pairings(f.id, wantHeb, { limit: 15, onProgress: (d, n) => prog.set(d, n) }).then(async (res) => {
      prog.set(1, 1);
      st.textContent = res.length ? `${res.length} התאמות מהספרייה שלך` : 'אין בספרייה פונטים מתאימים';
      const srcFam = await loadFont(f);
      for (const r of res) ul.append(pairRow(f, srcFam, srcSample, r.fam.rep, dstSample, r.score, r.fam.name));
      if (wantHeb) {
        try {
          catalogData = catalogData || await api.call('catalog');
          st.textContent += ' · בודק גם ב-Google Fonts...';
          const target = await similar.faceMetrics(f, false);
          const gf = await similar.pairingsCatalog(target, catalogData, (item, heb) => api.call('catalog-preview-url', item, heb));
          st.textContent = st.textContent.replace(' · בודק גם ב-Google Fonts...', '');
          const c2 = h('div', { class: 'card' }, h('h3', { text: 'עבריים מ-Google Fonts' }));
          const ul2 = h('ul', { class: 'results' });
          const have = installedFamilyNames();
          for (const x of gf) {
            const installed = have.has(x.item.family.toLowerCase());
            const b = h('button', { class: 'btn small' + (installed ? '' : ' primary'), text: installed ? 'מותקן' : 'התקנה', disabled: installed });
            b.onclick = async () => { b.disabled = true; b.textContent = 'מתקין...'; try { await call('catalog-install', x.item, null); b.textContent = 'מותקן'; } catch (_) { b.disabled = false; b.textContent = 'התקנה'; } };
            ul2.append(h('li', null, h('span', { class: 'tag', text: Math.round(x.score * 100) + '%' }),
              h('div', { class: 'grow pair' }, h('div', { class: 'prev', dir: 'rtl', style: { fontFamily: fontStack(x.fam) }, text: dstSample }), h('div', { class: 'prev', dir: 'ltr', style: { fontFamily: fontStack(srcFam) }, text: srcSample })),
              h('b', { text: x.item.family }), b));
          }
          c2.append(ul2); card.after(c2);
        } catch (_) {}
      }
    });
  }

  v.append(h('h2', { text: 'זיהוי פונט מתמונה' }), h('p', { class: 'lead', text: 'מדביקים צילום מסך (Ctrl+V) או גוררים תמונה, מכל מסך ב-Fontix. Fontix קורא את הטקסט ומחפש את הפונט הכי מתאים בספרייה וב-Google Fonts. כדי לזהות רק כותרת מסוימת, מסמנים אותה בעכבר והזיהוי רץ שוב.' }));
  const zone = h('div', { class: 'drop-zone', tabindex: '0', role: 'button', 'aria-label': 'אזור להדבקה או גרירה של תמונה. Enter לפתיחת קובץ' }, 'הדבק תמונה, גרור לכאן או לחץ לבחירת קובץ');
  const stage = h('div');
  const text = h('input', { class: 'field', id: 'id-text', dir: 'auto', placeholder: 'נקרא אוטומטית מהתמונה' });
  const ocrBtn = h('button', { class: 'btn', text: 'קריאה אוטומטית' });
  const ocrStatus = h('span', { class: 'muted', role: 'status' });
  let userTyped = false;
  const err = h('div', { class: 'field-error', role: 'alert' });
  const both = h('input', { type: 'checkbox', id: 'id-gf', checked: true });
  const go = h('button', { class: 'btn primary', text: 'זיהוי' });
  const prog = progressBar();
  const status = h('p', { class: 'muted', role: 'status' });
  const res = h('div');
  v.append(zone, stage,
    h('div', { class: 'card' }, h('label', { for: 'id-text', text: 'הטקסט שבתמונה' }), h('div', { class: 'line' }, text, ocrBtn, go), ocrStatus, err,
      h('div', { class: 'line' }, both, h('label', { for: 'id-gf', text: 'לחפש גם ב-Google Fonts (דורש אינטרנט)' })), prog, status),
    res);

  let img = null, sel = null, cnv = null, autoRun = false;
  const show = (dataUrl, auto) => {
    autoRun = !!auto;
    const im = new Image();
    im.onload = () => {
      img = im;
      cnv = h('canvas', { 'aria-label': 'התמונה. גרור בעכבר כדי לסמן את הטקסט. בלי סימון, כל התמונה נבדקת.' });
      const maxW = Math.min(im.width, 1100);
      const scale = maxW / im.width;
      cnv.width = Math.round(im.width * scale); cnv.height = Math.round(im.height * scale);
      cnv.getContext('2d').drawImage(im, 0, 0, cnv.width, cnv.height);
      cnv._scale = scale;
      const box = h('div', { class: 'ident-sel', style: { display: 'none' } });
      const wrap = h('div', { class: 'ident-wrap' }, cnv, box);
      clear(stage).append(wrap, h('p', { class: 'muted', text: 'גרור על התמונה כדי לסמן רק את הכותרת.' }));
      sel = null;
      let start = null;
      const pos = (e) => { const r = cnv.getBoundingClientRect(); return { x: (e.clientX - r.left) * (cnv.width / r.width), y: (e.clientY - r.top) * (cnv.height / r.height) }; };
      cnv.addEventListener('mousedown', (e) => { start = pos(e); });
      window.addEventListener('mousemove', (e) => {
        if (!start) return;
        const p = pos(e);
        sel = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
        const r = cnv.getBoundingClientRect(); const k = r.width / cnv.width;
        Object.assign(box.style, { display: 'block', left: sel.x * k + 'px', top: sel.y * k + 'px', width: sel.w * k + 'px', height: sel.h * k + 'px' });
      });
      window.addEventListener('mouseup', () => {
        if (!start) return;
        start = null;
        if (sel && (sel.w < 6 || sel.h < 6)) { sel = null; box.style.display = 'none'; }
        if (!userTyped) { autoRun = true; runOcr(); }
      }, { once: false });
      if (!userTyped) runOcr();
      text.focus();
    };
    im.src = dataUrl;
  };
  const openFile = async () => { const d = await call('open-image-dialog'); if (d) show(d, true); };
  zone.onclick = openFile;
  zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openFile(); } });
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault(); e.stopPropagation(); zone.classList.remove('over');
    const f = e.dataTransfer.files[0];
    if (f && f.type.startsWith('image/')) { const r = new FileReader(); r.onload = () => show(r.result, true); r.readAsDataURL(f); }
  });
  const onPaste = async (e) => {
    if (U.tab !== 'identify') { document.removeEventListener('paste', onPaste); return; }
    const item = [...(e.clipboardData || {}).items || []].find((i) => i.type.startsWith('image/'));
    if (item) { e.preventDefault(); const r = new FileReader(); r.onload = () => show(r.result, true); r.readAsDataURL(item.getAsFile()); return; }
    if (document.activeElement === text) return;
    const d = await api.call('clipboard-image'); if (d) show(d, true);
  };
  document.addEventListener('paste', onPaste);
  if (U.pendingImage) { const d = U.pendingImage; U.pendingImage = null; show(d, true); }
  text.addEventListener('input', () => { err.textContent = ''; userTyped = !!text.value; });
  const cropNow = () => {
    const crop = document.createElement('canvas');
    const s = cnv._scale;
    const r = sel ? { x: sel.x / s, y: sel.y / s, w: sel.w / s, h: sel.h / s } : { x: 0, y: 0, w: img.width, h: img.height };
    crop.width = Math.max(1, Math.round(r.w)); crop.height = Math.max(1, Math.round(r.h));
    crop.getContext('2d').drawImage(img, r.x, r.y, r.w, r.h, 0, 0, crop.width, crop.height);
    return crop;
  };
  let ocrRun = 0, ocrBox = null, ocrText = '';
  const runOcr = async () => {
    if (!img) return;
    const my = ++ocrRun;
    ocrStatus.textContent = 'קורא את הטקסט...';
    try {
      const r = await readTextBox(cropNow());
      const t = r.text;
      ocrBox = r.box; ocrText = t;
      if (my !== ocrRun) return;
      if (t) {
        text.value = t; userTyped = false; ocrStatus.textContent = 'הטקסט נקרא. אפשר לתקן אותו לפני הזיהוי.';
        if (autoRun) { autoRun = false; go.click(); }
      }
      else ocrStatus.textContent = 'לא הצלחתי לקרוא טקסט. אפשר להקליד אותו.';
    } catch (e) { if (my === ocrRun) ocrStatus.textContent = 'הקריאה האוטומטית נכשלה. אפשר להקליד את הטקסט.'; }
  };
  ocrBtn.onclick = () => { if (!img) { err.textContent = 'צריך קודם להדביק או לפתוח תמונה'; zone.focus(); return; } userTyped = false; runOcr(); };

  go.onclick = async () => {
    if (!img) { err.textContent = 'צריך קודם להדביק או לפתוח תמונה'; zone.focus(); return; }
    const t = text.value.trim();
    if (!t) { err.textContent = 'צריך את הטקסט שבתמונה. לחץ על "קריאה אוטומטית" או הקלד אותו.'; text.focus(); return; }
    // when the text is still what OCR read, compare only the area of those words
    const crop = (ocrBox && t === ocrText) ? cropTo(cropNow(), ocrBox) : cropNow();
    go.disabled = true; clear(res);
    try {
      status.textContent = 'משווה לספרייה שלך...';
      const local = await similar.identify(crop, t, (d, n) => { prog.set(d, n); });
      prog.set(1, 1);
      const card = h('div', { class: 'card' }, h('h3', { text: 'מהספרייה שלך' }));
      const ul = h('ul', { class: 'results' });
      for (const x of local) ul.append(resultRow(x.face, x.score, x.fam.name, t));
      if (!local.length) card.append(h('p', { class: 'muted', text: 'לא נמצאו פונטים מתאימים' }));
      card.append(ul); res.append(card);
      v.scrollTo({ top: card.offsetTop - 12, behavior: document.body.classList.contains('rm') ? 'auto' : 'smooth' });
      if (both.checked) {
        status.textContent = 'משווה ל-Google Fonts...';
        try {
          catalogData = catalogData || await api.call('catalog');
          const gf = await similar.identifyCatalog(crop, t, catalogData, (item, heb) => api.call('catalog-preview-url', item, heb), (d, n) => prog.set(d, n));
          const c2 = h('div', { class: 'card' }, h('h3', { text: 'מ-Google Fonts' }));
          const ul2 = h('ul', { class: 'results' });
          const have = installedFamilyNames();
          for (const x of gf) {
            const installed = have.has(x.item.family.toLowerCase());
            const b = h('button', { class: 'btn' + (installed ? '' : ' primary'), text: installed ? 'מותקן' : 'התקנה', disabled: installed });
            b.onclick = async () => { b.disabled = true; b.textContent = 'מתקין...'; try { await call('catalog-install', x.item, null); b.textContent = 'מותקן'; } catch (_) { b.disabled = false; b.textContent = 'התקנה'; } };
            ul2.append(h('li', null, h('span', { class: 'tag', text: Math.round(x.score * 100) + '%' }),
              h('div', { class: 'grow' }, h('b', { text: x.item.family }), h('div', { class: 'prev', dir: 'auto', style: { fontFamily: fontStack(x.fam) }, text: t })), b));
          }
          c2.append(ul2); res.append(c2);
        } catch (e) { res.append(h('p', { class: 'field-error', text: 'החיפוש ב-Google Fonts נכשל: ' + e.message })); }
      }
      if (!/[\u0590-\u05FF]/.test(t)) {
        status.textContent = 'מחפש פונטים עבריים דומים...';
        try {
          catalogData = catalogData || await api.call('catalog');
          const hb = await similar.hebrewForImage(crop, both.checked ? catalogData : null, (item, heb) => api.call('catalog-preview-url', item, heb));
          const c3 = h('div', { class: 'card' }, h('h3', { text: 'פונטים עבריים בסגנון דומה' }));
          const ul3 = h('ul', { class: 'results' });
          for (const x of hb.local) ul3.append(resultRow(x.face, x.score, x.fam.name, 'דג סקרן שט בים'));
          const have = installedFamilyNames();
          for (const x of hb.gf) {
            const installed = have.has(x.item.family.toLowerCase());
            const b = h('button', { class: 'btn small' + (installed ? '' : ' primary'), text: installed ? 'מותקן' : 'התקנה מ-Google Fonts', disabled: installed });
            b.onclick = async () => { b.disabled = true; b.textContent = 'מתקין...'; try { await call('catalog-install', x.item, null); b.textContent = 'מותקן'; } catch (_) { b.disabled = false; } };
            ul3.append(h('li', null, h('span', { class: 'tag', text: Math.round(x.score * 100) + '%' }), h('div', { class: 'grow' }, h('b', { text: x.item.family }), h('div', { class: 'prev', dir: 'rtl', style: { fontFamily: fontStack(x.fam) }, text: 'דג סקרן שט בים' })), b));
          }
          c3.append(ul3); res.append(c3);
        } catch (_) {}
      }
      status.textContent = 'הזיהוי הסתיים';
    } catch (e) { err.textContent = e.message; status.textContent = ''; }
    go.disabled = false;
  };
}

function pairRow(src, srcFam, srcText, dst, dstText, score, title) {
  const a = h('div', { class: 'prev', dir: 'auto', text: dstText, 'aria-hidden': 'true' });
  const b = h('div', { class: 'prev', dir: 'auto', text: srcText, style: { fontFamily: fontStack(srcFam) }, 'aria-hidden': 'true' });
  loadFont(dst).then((ff) => { a.style.fontFamily = fontStack(ff); });
  const li = h('li', { tabindex: '0', 'aria-label': `${title}, התאמה ${Math.round(score * 100)} אחוז` },
    h('span', { class: 'tag', text: Math.round(score * 100) + '%' }),
    h('div', { class: 'grow' }, h('b', { text: title }), h('div', { class: 'pair' }, a, b)),
    h('button', { class: 'btn small', text: 'העתקת שם', onclick: () => copyText(dst.fullName, dst.id) }),
    h('button', { class: 'btn small', text: 'פתיחה', onclick: () => { setTab('library'); selectFace(dst.id); } }));
  li.addEventListener('contextmenu', (e) => { e.preventDefault(); faceMenu(e, dst); });
  return li;
}

function resultRow(face, score, title, text) {
  const prev = h('div', { class: 'prev', dir: 'auto', 'aria-hidden': 'true', text: text || U.sample || title });
  loadFont(face).then((ff) => { prev.style.fontFamily = fontStack(ff); });
  const li = h('li', { tabindex: '0', 'aria-label': `${title}, התאמה ${Math.round(score * 100)} אחוז` },
    h('span', { class: 'tag', text: Math.round(score * 100) + '%' }),
    h('div', { class: 'grow' }, h('b', { text: title }), prev),
    h('button', { class: 'btn small', text: 'העתקת שם', onclick: (e) => { e.stopPropagation(); copyText(face.fullName, face.id); } }),
    h('button', { class: 'btn small', text: 'פתיחה', onclick: () => { setTab('library'); selectFace(face.id); } }));
  li.addEventListener('contextmenu', (e) => { e.preventDefault(); faceMenu(e, face); });
  return li;
}

// ---------- scan project file ----------
function scanView(main) {
  clear(main);
  const v = h('div', { class: 'view' });
  main.append(v);
  v.append(h('h2', { text: 'סריקת קובץ' }), h('p', { class: 'lead', text: 'גוררים קובץ ASS, Word, Photoshop, Premiere או InDesign (IDML) ומקבלים את רשימת הפונטים שבו. פונטים חסרים מסומנים, ואפשר לחפש ולהתקין אותם מ-Google Fonts.' }));
  const zone = h('div', { class: 'drop-zone', tabindex: '0', role: 'button', 'aria-label': 'גרור קובץ לכאן או לחץ לבחירה' }, 'גרור קובץ לכאן או לחץ לבחירה');
  const out = h('div');
  v.append(zone, out);
  const showResult = (r) => {
    if (!r) return;
    clear(out);
    const found = r.items.filter((x) => x.found);
    const missing = r.items.filter((x) => !x.found);
    out.append(h('h3', { text: `${r.file} (${r.kind})` }),
      h('p', { role: 'status', text: r.items.length ? `${r.items.length} פונטים: ${found.length} מותקנים, ${missing.length} חסרים` : 'לא נמצאו פונטים בקובץ' }));
    const ul = h('ul', { class: 'results' });
    for (const it of r.items) {
      const li = h('li', null,
        h('span', { class: 'tag' + (it.found ? '' : ' warn'), text: it.found ? '✓ מותקן' : '✗ חסר' }),
        h('div', { class: 'grow' }, h('b', { text: it.name })));
      if (it.found) {
        const f = S.byId.get(it.fontIds[0]);
        if (f) li.append(h('button', { class: 'btn small', text: 'העתקת שם', onclick: () => copyText(f.fullName, f.id) }), h('button', { class: 'btn small', text: 'פתיחה', onclick: () => { setTab('library'); selectFace(f.id); } }));
      } else {
        const b = h('button', { class: 'btn small', text: 'חיפוש ב-Google Fonts' });
        b.onclick = async () => {
          catalogData = catalogData || await api.call('catalog');
          const base = it.name.replace(/[-_ ]?(Regular|Bold|Light|Medium|Black|Italic|SemiBold|ExtraBold|Thin|Heavy)$/i, '').replace(/([a-z])([A-Z])/g, '$1 $2').trim().toLowerCase();
          const m = catalogData.find((c) => c.family.toLowerCase() === base || c.family.toLowerCase().replace(/ /g, '') === base.replace(/ /g, ''));
          if (!m) { toast(`${it.name} לא נמצא ב-Google Fonts`, 'warn'); return; }
          b.disabled = true; b.textContent = `מתקין ${m.family}...`;
          try { await call('catalog-install', m, null); b.textContent = 'הותקן'; } catch (_) { b.disabled = false; b.textContent = 'חיפוש ב-Google Fonts'; }
        };
        li.append(b);
      }
      ul.append(li);
    }
    out.append(ul);
    const ids = found.flatMap((x) => x.fontIds);
    if (ids.length) {
      const allFaces = [...new Set(ids.flatMap((id) => { const f = S.byId.get(id); const fam = f && S.famByKey.get((f.family || f.fullName).toLowerCase()); return fam ? fam.faces.map((x) => x.id) : [id]; }))];
      out.append(h('div', { class: 'line' },
        h('button', { class: 'btn primary', text: 'אריזת הפונטים ל-ZIP', onclick: () => call('pack-zip', allFaces, r.file.replace(/\.[^.]+$/, '') + ' - fonts') }),
        h('button', { class: 'btn', text: 'שמירה כספרייה חדשה', onclick: async () => { const id = await call('library-create', r.file.replace(/\.[^.]+$/, '')); await call('library-add', id, allFaces); toast('נוצרה ספרייה חדשה', 'ok'); } })));
    }
  };
  const pick = async () => showResult(await call('scan-project-dialog'));
  zone.onclick = pick;
  zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', async (e) => {
    e.preventDefault(); e.stopPropagation(); zone.classList.remove('over');
    const f = e.dataTransfer.files[0];
    if (f) showResult(await call('scan-project', api.pathForFile(f)));
  });
  // whole-view drop also scans
  v.addEventListener('drop', async (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) showResult(await call('scan-project', api.pathForFile(f))); });
  v.addEventListener('dragover', (e) => e.preventDefault());
}

// ---------- compare ----------
function compareView(main) {
  clear(main);
  const v = h('div', { class: 'view' });
  main.append(v);
  const ids = [...U.compare].filter((id) => S.byId.has(id));
  v.append(h('h2', { text: 'השוואה' }));
  if (!ids.length) { v.append(h('p', { class: 'lead', text: 'אין פונטים בהשוואה. ברשימה: רווח או לחיצה כפולה מוסיפים פונט, או כפתור ⇆.' })); return; }
  const txt = h('textarea', { class: 'field', id: 'cmp-text', dir: 'auto', 'aria-label': 'טקסט להשוואה' });
  txt.value = U.sample;
  const size = h('input', { type: 'range', min: '16', max: '160', value: String(Math.max(U.size, 48)), id: 'cmp-size', 'aria-label': 'גודל בהשוואה' });
  v.append(h('div', { class: 'line' }, txt), h('div', { class: 'line' }, h('label', { for: 'cmp-size', text: 'גודל' }), size,
    h('button', { class: 'btn', text: 'ייצוא לתמונה', onclick: () => exportImage(ids.map((id) => S.byId.get(id)), txt.value, +size.value) }),
    h('button', { class: 'btn', text: 'הדפסה', onclick: () => printSpec(ids.map((id) => S.byId.get(id)), txt.value) }),
    h('button', { class: 'btn', text: 'אריזה ל-ZIP', onclick: () => call('pack-zip', ids, 'compare') }),
    h('button', { class: 'btn ghost', text: 'ניקוי', onclick: () => { U.compare.clear(); compareView(main); document.getElementById('compare-btn').textContent = 'השוואה (0)'; } })));
  const items = [];
  for (const id of ids) {
    const f = S.byId.get(id);
    const prev = h('div', { class: 'prev', dir: 'auto' });
    items.push(prev);
    loadFont(f).then((ff) => { prev.style.fontFamily = fontStack(ff); });
    const it = h('section', { class: 'cmp-item', 'aria-label': f.fullName },
      h('div', { class: 'cmp-head' }, h('span', null, h('b', { text: f.fullName }), ' · ', CATEGORIES[effCategory(f)] || ''),
        h('span', null,
          h('button', { class: 'btn small', text: 'העתקת שם', onclick: () => copyText(f.fullName, f.id) }), ' ',
          h('button', { class: 'btn small ghost', 'aria-label': `הסרת ${f.fullName} מההשוואה`, text: 'הסרה', onclick: () => toggleCompare(f.id) }))),
      prev);
    it.addEventListener('contextmenu', (e) => { e.preventDefault(); faceMenu(e, f); });
    v.append(it);
  }
  const upd = () => { for (const p of items) { p.textContent = txt.value || 'אבג'; p.style.fontSize = size.value + 'px'; p.style.whiteSpace = 'pre-wrap'; applyPreview(p); } drawOverlay(); };
  txt.addEventListener('input', upd); size.addEventListener('input', upd);

  // overlay of two fonts
  let drawOverlay = () => {};
  if (ids.length >= 2) {
    const selA = h('select', { class: 'field select', id: 'ov-a', 'aria-label': 'פונט ראשון בשכבות' }, ...ids.map((id) => h('option', { value: id, text: S.byId.get(id).fullName })));
    const selB = h('select', { class: 'field select', id: 'ov-b', 'aria-label': 'פונט שני בשכבות' }, ...ids.map((id) => h('option', { value: id, text: S.byId.get(id).fullName })));
    selB.value = ids[1];
    const op = h('input', { type: 'range', min: '20', max: '100', value: '80', id: 'ov-op', 'aria-label': 'שקיפות' });
    const box = h('div', { class: 'overlay', style: { height: '220px' } });
    const la = h('div', { class: 'ol', dir: 'auto', 'aria-hidden': 'true' }), lb = h('div', { class: 'ol', dir: 'auto', 'aria-hidden': 'true' });
    box.append(la, lb);
    const legA = h('span'), legB = h('span');
    drawOverlay = async () => {
      const fa = S.byId.get(selA.value), fb = S.byId.get(selB.value);
      const [ffa, ffb] = await Promise.all([loadFont(fa), loadFont(fb)]);
      const t = (txt.value || 'אבג').split('\n')[0];
      const o = (+op.value) / 100;
      for (const [el, ff, col] of [[la, ffa, `rgba(77,143,240,${o})`], [lb, ffb, `rgba(242,120,90,${o})`]]) {
        el.textContent = t; el.style.fontFamily = fontStack(ff); el.style.fontSize = Math.max(48, +size.value) + 'px'; el.style.color = col;
      }
      legA.textContent = '■ כחול: ' + fa.fullName; legA.style.color = '#7fb0ff';
      legB.textContent = '■ כתום: ' + fb.fullName; legB.style.color = '#ff9b80';
      box.setAttribute('aria-label', `השוואה בשכבות: ${fa.fullName} בכחול, ${fb.fullName} בכתום`);
    };
    for (const el of [selA, selB, op]) el.addEventListener('input', drawOverlay);
    const sec = h('section', { class: 'card', 'aria-label': 'השוואה בשכבות' }, h('h3', { text: 'השוואה בשכבות' }),
      h('div', { class: 'line' }, selA, selB, h('label', { for: 'ov-op', text: 'שקיפות' }), op), box, h('div', { class: 'legend' }, legA, legB));
    v.insertBefore(sec, v.querySelector('.cmp-item'));
  }
  upd();
}

// ---------- duplicates ----------
async function dupesView(main) {
  clear(main);
  const v = h('div', { class: 'view' });
  main.append(v);
  v.append(h('h2', { text: 'בדיקת תקינות' }), h('p', { class: 'lead', text: 'פונטים פגומים, שמות שבורים, רישומים ב-Windows שמצביעים על קבצים שלא קיימים, ופונטים עם אותו שם בגרסאות שונות שמתנגשים זה בזה.' }));
  const hst = h('p', { class: 'muted', role: 'status', text: 'בודק...' });
  const hbox = h('div');
  v.append(hst, hbox);
  api.call('health-check').then((r) => {
    const total = r.broken.length + r.badNames.length + r.missingReg.length + r.conflicts.length;
    hst.textContent = total ? `נמצאו ${total} בעיות` : 'הכל תקין';
    const sec = (title, items, render) => { if (!items.length) return; const ul = h('ul', { class: 'results' }); for (const it of items) ul.append(render(it)); hbox.append(h('div', { class: 'card' }, h('h3', { text: `${title} (${items.length})` }), ul)); };
    sec('קבצים פגומים', r.broken, (it) => h('li', null, h('div', { class: 'grow', dir: 'ltr', style: { textAlign: 'right' }, text: it.file }),
      it.system ? h('span', { class: 'tag', text: 'מערכת' }) : h('button', { class: 'btn small danger', text: 'הסרה', onclick: async () => { if (await confirmDialog('להסיר את הקובץ הפגום? עותק יישמר בגיבוי.', 'הסרה')) { await call('health-remove-file', it.file); dupesView(main); } } })));
    sec('שמות שבורים', r.badNames, (it) => h('li', null, h('div', { class: 'grow' }, h('b', { text: it.fullName }), h('div', { class: 'muted', dir: 'ltr', style: { textAlign: 'right' }, text: it.file }))));
    sec('רישומים שבורים ב-Windows', r.missingReg, (it) => h('li', null, h('div', { class: 'grow' }, h('b', { text: it.name }), h('div', { class: 'muted', dir: 'ltr', style: { textAlign: 'right' }, text: it.path })),
      h('button', { class: 'btn small', text: 'מחיקת הרישום', onclick: async () => { await call('health-fix-reg', it.name); dupesView(main); } })));
    sec('התנגשויות (אותו שם, גרסאות שונות)', r.conflicts, (g) => h('li', null, h('div', { class: 'grow' }, h('b', { text: g[0].fullName }), ...g.map((f) => h('div', { class: 'muted', dir: 'ltr', style: { textAlign: 'right' }, text: `${f.version || ''} · ${f.file}` })))));
  }).catch((e) => { hst.textContent = e.message; });
  v.append(h('h2', { text: 'כפילויות', style: { marginTop: '18px' } }), h('p', { class: 'lead', text: 'פונטים שמותקנים יותר מפעם אחת: אותו קובץ בדיוק, או אותו פונט באותה גרסה בשמות קבצים שונים.' }));
  const st = h('p', { class: 'muted', role: 'status', text: 'בודק...' });
  v.append(st);
  let groups;
  try { groups = await api.call('duplicates'); } catch (e) { st.textContent = e.message; return; }
  st.textContent = groups.length ? `נמצאו ${groups.length} קבוצות של כפילויות` : 'לא נמצאו כפילויות';
  for (const g of groups) {
    const card = h('div', { class: 'card' }, h('h3', { text: g[0].fullName }));
    const ul = h('ul', { class: 'results' });
    for (const f of g) {
      ul.append(h('li', null,
        h('div', { class: 'grow' }, h('div', { dir: 'ltr', style: { textAlign: 'right' }, text: f.file }), h('div', { class: 'muted', text: `${Math.round(f.size / 1024)} KB · ${f.version || ''}${f.system ? ' · מערכת' : ''}` })),
        f.system ? h('span', { class: 'tag', text: 'מערכת' }) : h('button', { class: 'btn small danger', text: 'הסרת העותק', onclick: async () => {
          if (await confirmDialog(`להסיר את העותק ${f.file}? גיבוי יישמר.`, 'הסרה')) { await call('uninstall', [f.id]); dupesView(main); }
        } })));
    }
    card.append(ul); v.append(card);
  }
}

// ---------- settings ----------
function settingsView(main) {
  clear(main);
  const s = S.settings;
  const v = h('div', { class: 'view' });
  main.append(v);
  v.append(h('h2', { text: 'הגדרות' }));
  const set = (patch) => api.call('set-settings', patch).then(() => { Object.assign(S.settings, patch); applySettingsClasses(); });

  const scale = h('select', { class: 'field select', id: 's-scale' }, ...[1, 1.15, 1.3, 1.5, 1.75, 2].map((x) => h('option', { value: String(x), text: Math.round(x * 100) + '%' })));
  scale.value = String(s.uiScale || 1);
  scale.onchange = () => set({ uiScale: +scale.value });
  const hc = h('input', { type: 'checkbox', id: 's-hc', checked: !!s.highContrast });
  hc.onchange = () => set({ highContrast: hc.checked });
  const rm = h('input', { type: 'checkbox', id: 's-rm', checked: !!s.reducedMotion });
  rm.onchange = () => set({ reducedMotion: rm.checked });
  const hk = h('input', { class: 'field', id: 's-hk', value: s.hotkey || 'Ctrl+Alt+F', dir: 'ltr' });
  const hkErr = h('div', { class: 'field-error', role: 'alert' });
  hk.onchange = () => {
    const val = hk.value.trim();
    if (!/^((Ctrl|Alt|Shift|Super)\+)+[A-Z0-9]$|^((Ctrl|Alt|Shift)\+)+F\d{1,2}$/i.test(val)) { hkErr.textContent = 'פורמט: Ctrl+Alt+F'; return; }
    hkErr.textContent = ''; set({ hotkey: val });
  };
  hk.oninput = () => { hkErr.textContent = ''; };

  const customs = h('ul', { class: 'results', 'aria-label': 'טקסטים שלי' });
  const newSample = h('input', { class: 'field', id: 's-new', dir: 'auto', placeholder: 'טקסט דוגמה חדש' });
  const sErr = h('div', { class: 'field-error', role: 'alert' });
  const drawCustoms = () => {
    clear(customs);
    for (const t of S.settings.customSamples || []) customs.append(h('li', null, h('span', { class: 'grow', dir: 'auto', text: t }),
      h('button', { class: 'btn small ghost', 'aria-label': `מחיקת הטקסט ${t}`, text: 'מחיקה', onclick: () => { set({ customSamples: S.settings.customSamples.filter((x) => x !== t) }).then(drawCustoms); } })));
  };
  drawCustoms();
  const addSample = h('button', { class: 'btn', text: 'הוספה', onclick: () => {
    const t = newSample.value.trim();
    if (!t) { sErr.textContent = 'צריך להקליד טקסט'; newSample.focus(); return; }
    set({ customSamples: [...(S.settings.customSamples || []), t] }).then(() => { newSample.value = ''; drawCustoms(); });
  } });
  newSample.oninput = () => { sErr.textContent = ''; };

  v.append(h('div', { class: 'card' }, h('h3', { text: 'תצוגה ונגישות' }), h('div', { class: 'settings-grid' },
    h('label', { for: 's-scale', text: 'גודל טקסט בממשק' }), scale,
    h('label', { for: 's-hc', text: 'ניגודיות גבוהה' }), hc,
    h('label', { for: 's-rm', text: 'בלי אנימציות' }), rm,
    h('label', { for: 's-hk', text: 'קיצור לחיפוש מהיר' }), h('div', null, hk, hkErr),
    h('div', { class: 'hint', text: 'פותח חלון חיפוש קטן מעל כל תוכנה. Enter מעתיק את השם המלא.' }))));

  const bg = h('input', { type: 'checkbox', id: 's-bg', checked: s.runInBackground !== false });
  bg.onchange = () => set({ runInBackground: bg.checked });
  const login = h('input', { type: 'checkbox', id: 's-login', checked: !!s.startWithWindows });
  login.onchange = () => set({ startWithWindows: login.checked });
  const wEn = h('input', { type: 'checkbox', id: 's-watch', checked: !!s.watchEnabled });
  const wPath = h('span', { class: 'muted', dir: 'ltr', text: s.watchFolder || 'לא נבחרה תיקייה' });
  wEn.onchange = async () => {
    if (wEn.checked && !S.settings.watchFolder) { const p = await call('watch-folder-dialog'); if (!p) { wEn.checked = false; return; } wPath.textContent = p; S.settings.watchFolder = p; return; }
    set({ watchEnabled: wEn.checked });
  };
  v.append(h('div', { class: 'card' }, h('h3', { text: 'רקע ותיקיית מעקב' }), h('div', { class: 'settings-grid' },
    h('label', { for: 's-bg', text: 'להמשיך לרוץ ברקע אחרי סגירה' }), bg,
    h('div', { class: 'hint', text: 'אייקון ליד השעון שומר על החיפוש המהיר פעיל. יציאה מלאה: לחיצה ימנית על האייקון.' }),
    h('label', { for: 's-login', text: 'להפעיל עם Windows' }), login,
    h('label', { for: 's-watch', text: 'התקנה אוטומטית מתיקייה' }), wEn,
    h('span', { text: 'תיקייה:' }), h('div', { class: 'line' }, wPath, h('button', { class: 'btn small', text: 'בחירת תיקייה', onclick: async () => { const p = await call('watch-folder-dialog'); if (p) { wPath.textContent = p; wEn.checked = true; S.settings.watchFolder = p; S.settings.watchEnabled = true; } } })),
    h('div', { class: 'hint', text: 'כל פונט, ZIP או WOFF חדש שנשמר בתיקייה מותקן לבד, לספרייה האחרונה שבחרת. קבצים שכבר היו בתיקייה לא מותקנים.' }))));

  // phone remote
  const rEn = h('input', { type: 'checkbox', id: 's-remote', checked: !!s.remoteEnabled });
  const rBox = h('div');
  const drawRemote = async () => {
    clear(rBox);
    const info = await api.call('remote-info').catch(() => ({ enabled: false }));
    if (!info.enabled) { rBox.append(h('p', { class: 'muted', text: 'כבוי' })); return; }
    rBox.append(h('div', { class: 'line', style: { alignItems: 'flex-start' } },
      h('img', { src: info.qr, alt: 'קוד QR לחיבור הטלפון', width: '200', height: '200', style: { borderRadius: '8px', background: '#fff' } }),
      h('div', { style: { lineHeight: '1.9' } },
        h('p', { style: { margin: 0 }, text: '1. סורקים את הקוד במצלמה של הטלפון.' }),
        h('p', { style: { margin: 0 }, text: '2. בספארי: שיתוף, ואז "הוסף למסך הבית".' }),
        h('p', { class: 'muted', style: { margin: 0 }, text: 'הטלפון והמחשב צריכים להיות באותה רשת Wi-Fi. אם Windows שואל על חומת האש, מאשרים "רשתות פרטיות".' }),
        h('code', { text: info.url }),
        h('div', { class: 'line' },
          h('button', { class: 'btn small', text: 'העתקת הקישור', onclick: () => copyText(info.url) }),
          h('button', { class: 'btn small', text: 'קוד חדש (מנתק טלפונים מחוברים)', onclick: async () => { await call('remote-new-token'); drawRemote(); } })))));
  };
  rEn.onchange = async () => { await set({ remoteEnabled: rEn.checked }); setTimeout(drawRemote, 400); };
  v.append(h('div', { class: 'card' }, h('h3', { text: 'שלט לטלפון' }),
    h('p', { class: 'muted', text: 'חיפוש בספרייה, העתקת שמות ללוח של המחשב, צילום וזיהוי פונטים והתקנה מרחוק - מהטלפון, ברשת הביתית.' }),
    h('div', { class: 'line' }, rEn, h('label', { for: 's-remote', text: 'הפעלת השלט' })), rBox));
  drawRemote();

  v.append(h('div', { class: 'card' }, h('h3', { text: 'טקסטים לדוגמה שלי' }), customs, h('div', { class: 'line' }, newSample, addSample), sErr));

  // Drive
  const cid = h('input', { class: 'field', id: 's-cid', dir: 'ltr', value: s.driveClientId || '' });
  const csec = h('input', { class: 'field', id: 's-csec', type: 'password', dir: 'ltr', value: s.driveClientSecret || '' });
  cid.onchange = () => set({ driveClientId: cid.value.trim() });
  csec.onchange = () => set({ driveClientSecret: csec.value.trim() });
  const auto = h('input', { type: 'checkbox', id: 's-auto', checked: s.driveAutoBackup !== false });
  auto.onchange = () => set({ driveAutoBackup: auto.checked });
  const dst = h('p', { role: 'status', class: 'muted', text: s.driveConnected ? `מחובר. גיבוי אחרון: ${s.lastBackup ? new Date(s.lastBackup).toLocaleString('he-IL') : 'עדיין לא'}` : 'לא מחובר' });
  const btns = h('div', { class: 'line' });
  if (s.driveConnected) {
    btns.append(
      h('button', { class: 'btn primary', text: 'גיבוי עכשיו', onclick: async () => { const t = await call('drive-backup'); dst.textContent = `גיבוי אחרון: ${new Date(t).toLocaleString('he-IL')}`; toast('הגיבוי הועלה ל-Drive', 'ok'); } }),
      h('button', { class: 'btn', text: 'שחזור מהגיבוי', onclick: async () => { if (await confirmDialog('לשחזר ספריות, מועדפים, הערות ודירוגים מהגיבוי? המצב הנוכחי יוחלף.', 'שחזור')) { await call('drive-restore'); toast('השחזור הושלם', 'ok'); } } }),
      h('button', { class: 'btn ghost', text: 'ניתוק', onclick: async () => { await call('drive-signout'); S.settings.driveConnected = false; settingsView(main); } }));
  } else {
    btns.append(h('button', { class: 'btn primary', text: 'התחברות ל-Google Drive', onclick: async () => { dst.textContent = 'נפתח דפדפן להתחברות...'; try { await call('drive-signin'); toast('מחובר ל-Google Drive', 'ok'); S.settings.driveConnected = true; settingsView(main); } catch (_) { dst.textContent = 'לא מחובר'; } } }));
  }
  v.append(h('div', { class: 'card' }, h('h3', { text: 'גיבוי ל-Google Drive' }),
    h('p', { class: 'muted', text: 'מגבה ספריות, מועדפים, הערות, דירוגים וסיווגים לתיקייה מוסתרת ב-Drive שרק Fontix רואה. הפונטים עצמם לא מועלים.' }),
    h('div', { class: 'settings-grid' },
      h('label', { for: 's-cid', text: 'Client ID' }), cid,
      h('label', { for: 's-csec', text: 'Client Secret' }), csec,
      h('label', { for: 's-auto', text: 'גיבוי אוטומטי אחרי שינויים' }), auto),
    dst, btns));

  v.append(h('div', { class: 'card' }, h('h3', { text: 'ספרייה משותפת' }),
    h('p', { class: 'muted', text: 'Fontix שומר את הספרייה בקובץ JSON ש-Retitle, ComicLens ו-SubKit יכולים לקרוא: פונטים, שמות בכל הפורמטים, נתיבים, קטגוריות, ספריות ומועדפים.' }),
    h('div', { class: 'line' }, h('button', { class: 'btn', text: 'פתיחת התיקייה', onclick: () => call('open-shared-folder') }))));

  v.append(h('div', { class: 'card' }, h('h3', { text: 'תחזוקה' }), h('div', { class: 'line' },
    h('button', { class: 'btn', text: 'סריקה מחדש של הפונטים המותקנים', onclick: () => call('reindex') }),
    h('button', { class: 'btn', text: 'ניתוח דמיון מחדש', onclick: () => { toast('מנתח פונטים ברקע'); similar.build(); } }),
    h('button', { class: 'btn', text: 'תיקיית פונטים שהוסרו', onclick: () => call('open-backup-folder') })),
    h('p', { class: 'muted', text: `Fontix ${S.version || ''}` })));
}

// ---------- specimen: waterfall, OpenType, variable axes, paragraph, glyph inspector ----------
const OT_NAMES = { liga: 'ליגטורות', dlig: 'ליגטורות נוספות', calt: 'חלופות הקשר', salt: 'חלופות סגנון', swsh: 'סלסולים', smcp: 'קפיטלים קטנים', c2sc: 'גדולות לקפיטלים', onum: 'ספרות ישנות', lnum: 'ספרות בקו אחד', tnum: 'ספרות ברוחב קבוע', pnum: 'ספרות פרופורציונליות', frac: 'שברים', zero: 'אפס עם קו', case: 'סימנים לאותיות גדולות', kern: 'קרנינג', sups: 'עילי', subs: 'תחתי', ordn: 'סדרתי' };
const specState = { feats: {}, axes: {}, head: 40, body: 16, lh: 1.7 };
async function specimenView(main) {
  clear(main);
  const v = h('div', { class: 'view' });
  main.append(v);
  const fam = U.fam && S.famByKey.get(U.fam);
  if (!fam) { v.append(h('h2', { text: 'פונט נבחר' }), h('p', { class: 'lead', text: 'בחר פונט ברשימה כדי לראות אותו כאן במלואו.' })); return; }
  const f = S.byId.get(U.face) || fam.rep;
  const ff = await loadFont(f);
  const stack = fontStack(ff);
  if (specState.for !== f.id) { specState.for = f.id; specState.feats = {}; specState.axes = {}; for (const a of f.axes || []) specState.axes[a.tag] = a.def; }
  const featStr = () => Object.entries(specState.feats).map(([k, on]) => `"${k}" ${on ? 1 : 0}`).join(', ') || 'normal';
  const varStr = () => Object.entries(specState.axes).map(([k, val]) => `"${k}" ${val}`).join(', ') || 'normal';
  const live = [];
  const style = (el) => { el.style.fontFamily = stack; applyPreview(el, { features: featStr(), variations: varStr() }); live.push(el); return el; };
  const restyle = () => { for (const el of live) applyPreview(el, { features: featStr(), variations: varStr() }); };

  v.append(h('div', { class: 'line', style: { justifyContent: 'space-between' } },
    h('h2', { text: f.fullName }),
    h('div', { class: 'line' },
      h('button', { class: 'btn small', text: 'העתקת שם', onclick: () => copyText(f.fullName, f.id) }),
      h('button', { class: 'btn small', text: 'קטלוג PDF של הפונט', onclick: () => catalogPdf([fam]) }))));

  // OpenType features
  const feats = (f.features || []).filter((x) => OT_NAMES[x] || /^ss\d\d$|^cv\d\d$/.test(x));
  if (feats.length) {
    const grid = h('div', { class: 'feat-grid' });
    for (const tag of feats) {
      const defOn = ['liga', 'calt', 'kern'].includes(tag);
      const cb = h('input', { type: 'checkbox', id: 'ot-' + tag, checked: specState.feats[tag] !== undefined ? specState.feats[tag] : defOn });
      cb.onchange = () => { specState.feats[tag] = cb.checked; restyle(); };
      grid.append(h('label', { for: 'ot-' + tag }, cb, OT_NAMES[tag] || (tag.startsWith('ss') ? 'סט סגנוני ' + +tag.slice(2) : 'חלופת תו ' + +tag.slice(2)), h('code', { text: tag })));
    }
    v.append(h('section', { class: 'card spec-sec', 'aria-labelledby': 'h-ot' }, h('h3', { id: 'h-ot', text: 'תכונות OpenType' }), grid));
  }
  // variable axes
  if (f.axes && f.axes.length) {
    const sec = h('section', { class: 'card spec-sec', 'aria-labelledby': 'h-var' }, h('h3', { id: 'h-var', text: 'פונט משתנה' }));
    const AX = { wght: 'עובי', wdth: 'רוחב', slnt: 'נטייה', ital: 'נטוי', opsz: 'גודל אופטי', GRAD: 'משקל דק' };
    for (const a of f.axes) {
      const out = h('output', { text: String(Math.round(specState.axes[a.tag])) });
      const r = h('input', { type: 'range', min: a.min, max: a.max, step: a.max - a.min > 10 ? 1 : 0.1, value: specState.axes[a.tag], id: 'ax-' + a.tag, 'aria-label': AX[a.tag] || a.name || a.tag });
      r.oninput = () => { specState.axes[a.tag] = +r.value; out.textContent = String(Math.round(+r.value * 10) / 10); restyle(); };
      sec.append(h('div', { class: 'axis' }, h('label', { for: 'ax-' + a.tag, text: `${AX[a.tag] || a.name || a.tag} (${a.tag})` }), r, out));
    }
    v.append(sec);
  }
  // waterfall
  const wf = h('div', { class: 'waterfall' });
  const text = previewText(fam).split('\n')[0];
  for (const sz of [10, 12, 14, 16, 18, 24, 32, 40, 48, 64, 80, 96, 120]) wf.append(h('div', { class: 'wl' }, h('span', { class: 'sz', text: String(sz) }), style(h('span', { dir: 'auto', style: { fontSize: sz + 'px' }, text }))));
  v.append(h('section', { class: 'card spec-sec', 'aria-labelledby': 'h-wf' }, h('h3', { id: 'h-wf', text: 'מפל גדלים' }), wf));
  // paragraph
  const heb = fam.hasHebrew;
  const headEl = style(h('div', { dir: 'auto', text: heb ? 'כותרת ראשית בפונט הנבחר' : 'A headline set in this typeface' }));
  const bodyEl = style(h('p', { dir: 'auto', style: { margin: '6px 0 0' }, text: heb
    ? 'זה טקסט לדוגמה שמראה איך הפונט נראה בפסקה ארוכה. אפשר לבדוק את הקריאות, את המרווח בין השורות ואת הצבע הכללי של הטקסט על המסך, לפני שבוחרים אותו לעבודה. כתוביות, שלטים בקומיקס וכותרות בטריילר דורשים דברים שונים מאותו פונט.'
    : 'This is sample copy that shows how the typeface reads in a longer paragraph. Check legibility, line spacing and the overall texture of the text before choosing it for a project.' }));
  const sizeIn = (id, label, key, min, max, step) => {
    const i = h('input', { type: 'number', class: 'field', id, min, max, step: step || 1, value: specState[key], style: { width: '80px' } });
    i.oninput = () => { if (+i.value) { specState[key] = +i.value; paint(); } };
    return [h('label', { for: id, text: label }), i];
  };
  const paint = () => { headEl.style.fontSize = specState.head + 'px'; bodyEl.style.fontSize = specState.body + 'px'; bodyEl.style.lineHeight = specState.lh; };
  paint();
  v.append(h('section', { class: 'card spec-sec', 'aria-labelledby': 'h-par' }, h('h3', { id: 'h-par', text: 'תצוגת פסקה' }),
    h('div', { class: 'line' }, ...sizeIn('p-h', 'כותרת', 'head', 12, 120), ...sizeIn('p-b', 'טקסט', 'body', 8, 48), ...sizeIn('p-lh', 'מרווח שורות', 'lh', 1, 3, 0.05)), headEl, bodyEl));
  // glyph inspector
  const gsec = h('section', { class: 'card spec-sec', 'aria-labelledby': 'h-gl' }, h('h3', { id: 'h-gl', text: 'בוחן אות' }));
  v.append(gsec);
  let code = U.glyph;
  if (!code) code = heb ? 0x05E9 : 0x61;
  const gIn = h('input', { class: 'field', id: 'g-in', dir: 'auto', maxlength: '2', value: String.fromCodePoint(code), style: { width: '70px', flex: 'none', minWidth: '0', fontSize: '20px' }, 'aria-label': 'תו לבדיקה' });
  const gOut = h('div');
  gsec.append(h('div', { class: 'line' }, h('label', { for: 'g-in', text: 'תו:' }), gIn, h('span', { class: 'muted', text: 'או לחיצה על תו במפת התווים' })), gOut);
  const drawGlyph = async (c) => {
    clear(gOut);
    let g;
    try { g = await api.call('glyph-info', f.id, c); } catch (e) { gOut.append(h('p', { class: 'field-error', text: e.message })); return; }
    const upm = g.unitsPerEm, asc = g.ascent, desc = g.descent;
    const W = Math.max(g.advance, upm * 0.6), H = asc - desc;
    const pad = upm * 0.1;
    const vb = `${-pad} ${-asc - pad} ${W + pad * 2} ${H + pad * 2}`;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', vb); svg.setAttribute('width', '300'); svg.setAttribute('height', String(Math.round(300 * (H + pad * 2) / (W + pad * 2))));
    svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', `התו ${String.fromCodePoint(c)} עם קווי מדידה`);
    svg.style.direction = 'ltr';
    const line = (y, col, label) => {
      const l = document.createElementNS(ns, 'line'); l.setAttribute('x1', -pad); l.setAttribute('x2', W + pad); l.setAttribute('y1', -y); l.setAttribute('y2', -y);
      l.setAttribute('stroke', col); l.setAttribute('stroke-width', upm / 300); l.setAttribute('stroke-dasharray', upm / 60); svg.append(l);
      const t = document.createElementNS(ns, 'text'); t.setAttribute('x', -pad + upm * 0.01); t.setAttribute('y', -y - upm * 0.015); t.setAttribute('fill', col); t.setAttribute('font-size', upm * 0.045); t.textContent = label; svg.append(t);
    };
    if (g.capHeight) line(g.capHeight, '#4d8ff0', 'גובה גדולה');
    if (g.xHeight) line(g.xHeight, '#6fbf73', 'גובה x');
    line(0, '#f2785a', 'קו בסיס');
    const adv = document.createElementNS(ns, 'rect'); adv.setAttribute('x', 0); adv.setAttribute('y', -asc); adv.setAttribute('width', g.advance); adv.setAttribute('height', H);
    adv.setAttribute('fill', 'none'); adv.setAttribute('stroke', '#55555c'); adv.setAttribute('stroke-width', upm / 400); svg.append(adv);
    const p = document.createElementNS(ns, 'path'); p.setAttribute('d', g.path); p.setAttribute('fill', U.fg || '#f0f0f2'); p.setAttribute('transform', 'scale(1,-1)'); svg.append(p);
    const hex = 'U+' + c.toString(16).toUpperCase().padStart(4, '0');
    gOut.append(h('div', { class: 'glyph-box' }, svg, h('div', { style: { lineHeight: '2' } },
      h('div', { style: { fontSize: '22px' }, text: `${String.fromCodePoint(c)} · ${hex}` }),
      h('div', { class: 'muted', text: 'שם בפונט: ' + (g.name || '-') }),
      h('div', { class: 'muted', text: `רוחב: ${g.advance} מתוך ${upm} יחידות` }),
      g.capHeight ? h('div', { class: 'muted', text: `גובה גדולה ${g.capHeight} · גובה x ${g.xHeight || '-'}` }) : null,
      h('div', { class: 'line' },
        h('button', { class: 'btn small', text: 'העתקת התו', onclick: () => copyText(String.fromCodePoint(c)) }),
        h('button', { class: 'btn small', text: 'העתקת הקוד', onclick: () => copyText(hex) })))));
  };
  gIn.addEventListener('input', () => { const c = gIn.value.codePointAt(0); if (c) { U.glyph = c; drawGlyph(c); } });
  drawGlyph(code);
}

// ---------- smart library dialog ----------
function smartDialog(existing) {
  const r = (existing && existing.rules) || {};
  const prev = document.activeElement;
  const name = h('input', { class: 'field', id: 'sm-name', value: existing ? existing.name : '' });
  const heb = h('input', { type: 'checkbox', id: 'sm-heb', checked: !!r.hebrew });
  const cat = h('select', { class: 'field select', id: 'sm-cat' }, h('option', { value: '', text: 'הכל' }), ...Object.entries(CATEGORIES).map(([k, v]) => h('option', { value: k, text: v })));
  cat.value = r.category || '';
  const lang = h('select', { class: 'field select', id: 'sm-lang' }, h('option', { value: '', text: 'הכל' }), ...Object.entries(LANG_NAMES).map(([k, v]) => h('option', { value: k, text: v })));
  lang.value = r.language || '';
  const rate = h('select', { class: 'field select', id: 'sm-rate' }, ...[0, 1, 2, 3, 4, 5].map((n) => h('option', { value: String(n), text: n ? `${n} ומעלה` : 'בלי' })));
  rate.value = String(r.minRating || 0);
  const fav = h('input', { type: 'checkbox', id: 'sm-fav', checked: !!r.favorite });
  const vari = h('input', { type: 'checkbox', id: 'sm-var', checked: !!r.variable });
  const tag = h('select', { class: 'field select', id: 'sm-tag' }, h('option', { value: '', text: 'בלי' }), ...allTags().map(([t]) => h('option', { value: t, text: t })));
  tag.value = r.tag || '';
  const sources = [...new Set(Object.values(S.sources).map((x) => x.site).filter(Boolean))];
  const src = h('select', { class: 'field select', id: 'sm-src' }, h('option', { value: '', text: 'הכל' }), ...sources.map((x) => h('option', { value: x, text: x })));
  src.value = r.source || '';
  const err = h('div', { class: 'field-error', role: 'alert' });
  const count = h('p', { class: 'muted', role: 'status' });
  const rules = () => ({ hebrew: heb.checked, category: cat.value, language: lang.value, minRating: +rate.value, favorite: fav.checked, variable: vari.checked, tag: tag.value, source: src.value });
  const upd = () => { count.textContent = `${S.families.filter((f) => matchesSmart(f, rules())).length} משפחות מתאימות`; };
  const save = h('button', { class: 'btn primary', text: 'שמירה' });
  const cancel = h('button', { class: 'btn', text: 'ביטול' });
  const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sm-title', style: { width: 'min(560px, 92vw)' } },
    h('h2', { id: 'sm-title', style: { margin: 0, fontSize: '1.2em' }, text: existing ? 'עריכת ספרייה חכמה' : 'ספרייה חכמה חדשה' }),
    h('div', { class: 'settings-grid', style: { gridTemplateColumns: '130px 1fr' } },
      h('label', { for: 'sm-name', text: 'שם' }), name,
      h('label', { for: 'sm-heb', text: 'תומך בעברית' }), heb,
      h('label', { for: 'sm-cat', text: 'קטגוריה' }), cat,
      h('label', { for: 'sm-lang', text: 'שפה' }), lang,
      h('label', { for: 'sm-rate', text: 'דירוג' }), rate,
      h('label', { for: 'sm-fav', text: 'רק מועדפים' }), fav,
      h('label', { for: 'sm-var', text: 'רק פונטים משתנים' }), vari,
      h('label', { for: 'sm-tag', text: 'תגית' }), tag,
      h('label', { for: 'sm-src', text: 'מקור' }), src),
    count, err, h('div', { class: 'modal-actions' }, save, cancel));
  const back = h('div', { class: 'modal-back' }, box);
  const close = () => { back.remove(); if (prev) prev.focus(); };
  for (const el of [heb, cat, lang, rate, fav, vari, tag, src]) el.addEventListener('change', upd);
  name.addEventListener('input', () => { err.textContent = ''; });
  save.onclick = async () => {
    if (!name.value.trim()) { err.textContent = 'צריך לתת שם לספרייה'; name.focus(); return; }
    const id = await call('smart-save', { id: existing && existing.id, name: name.value.trim(), rules: rules() });
    close(); selectLib('smart:' + id);
  };
  cancel.onclick = close;
  back.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  document.body.append(back);
  upd(); name.focus();
}

// ---------- command palette (Ctrl+K) ----------
function palette() {
  if (document.getElementById('palette-in')) return;
  const prev = document.activeElement;
  const tabs = [['library', 'הספרייה'], ['specimen', 'פונט נבחר'], ['catalog', 'קטלוגים'], ['web', 'מהרשת'], ['identify', 'זיהוי מתמונה'], ['scan', 'סריקת קובץ'], ['compare', 'השוואה'], ['dupes', 'תקינות'], ['settings', 'הגדרות']];
  const base = [
    ...tabs.map(([k, n]) => ({ label: 'מעבר ל' + n, kind: 'מסך', run: () => setTab(k) })),
    { label: 'הוספת פונטים מקבצים', kind: 'פעולה', run: () => call('install-dialog', null) },
    { label: 'הוספת תיקיית פונטים', kind: 'פעולה', run: () => call('install-folder-dialog', null) },
    { label: 'ספרייה חדשה', kind: 'פעולה', run: async () => { const n = await promptDialog('שם לספרייה החדשה'); if (n) { const id = await call('library-create', n); selectLib(id); } } },
    { label: 'ספרייה חכמה חדשה', kind: 'פעולה', run: () => smartDialog(null) },
    { label: 'קטלוג PDF של התצוגה הנוכחית', kind: 'פעולה', run: () => catalogPdf() },
    { label: 'סריקה מחדש של הפונטים המותקנים', kind: 'פעולה', run: () => call('reindex') },
    { label: 'פתיחת דפדפן הפונטים', kind: 'פעולה', run: () => call('open-browser', '') },
    { label: 'עברית בלבד: הפעלה או כיבוי', kind: 'פעולה', run: () => document.getElementById('hebrew-only').click() },
    ...S.libraries.map((l) => ({ label: 'ספרייה: ' + l.name, kind: 'ספרייה', run: () => selectLib(l.id) })),
    ...(S.smartLibs || []).map((l) => ({ label: 'ספרייה חכמה: ' + l.name, kind: 'ספרייה', run: () => selectLib('smart:' + l.id) }))
  ];
  const input = h('input', { class: 'field', id: 'palette-in', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'palette-list', 'aria-autocomplete': 'list', placeholder: 'מה לעשות? פעולה, מסך, ספרייה או שם פונט' });
  const ul = h('ul', { id: 'palette-list', role: 'listbox', 'aria-label': 'תוצאות' });
  const box = h('div', { class: 'modal palette', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'לוח פקודות' }, input, ul);
  const back = h('div', { class: 'modal-back', style: { alignItems: 'start', paddingTop: '12vh' } }, box);
  let items = [], sel = 0;
  const close = () => { back.remove(); if (prev && prev.isConnected) prev.focus(); };
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    items = base.filter((x) => !q || x.label.toLowerCase().includes(q));
    if (q.length >= 2) {
      for (const fam of S.families) {
        if (items.length > 40) break;
        if (fam.name.toLowerCase().includes(q) || (fam.hebrewName || '').includes(input.value.trim())) {
          items.push({ label: fam.name, kind: 'פונט', run: () => { setTab('library'); selectFace(fam.rep.id); } });
          items.push({ label: 'העתקת השם ' + fam.rep.fullName, kind: 'פונט', run: () => copyText(fam.rep.fullName, fam.rep.id) });
        }
      }
    }
    sel = Math.min(sel, Math.max(0, items.length - 1));
    clear(ul);
    items.slice(0, 60).forEach((it, i) => {
      const li = h('li', { role: 'option', id: 'pal-' + i, 'aria-selected': String(i === sel) }, h('span', { text: it.label }), h('span', { class: 'k', text: it.kind }));
      li.onclick = () => { close(); it.run(); };
      ul.append(li);
    });
    input.setAttribute('aria-activedescendant', items.length ? 'pal-' + sel : '');
    const cur = document.getElementById('pal-' + sel); if (cur) cur.scrollIntoView({ block: 'nearest' });
  };
  input.addEventListener('input', () => { sel = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); const it = items[sel]; if (it) { close(); it.run(); } }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.body.append(back);
  draw(); input.focus();
}

// ---------- PDF catalog ----------
export async function catalogPdf(fams) {
  fams = fams || filteredFamilies();
  if (!fams.length) { toast('אין פונטים בתצוגה הנוכחית', 'warn'); return; }
  if (fams.length > 300) { if (!(await confirmDialog(`הקטלוג יכלול ${fams.length} משפחות (עמוד לכל אחת). להמשיך?`, 'המשך'))) return; }
  toast('מכין קטלוג PDF...');
  const root = clear(document.getElementById('print-root'));
  root.append(h('div', { class: 'spec page', style: { textAlign: 'center', paddingTop: '30vh' } },
    h('div', { style: { font: '600 36px "Segoe UI"' }, text: 'קטלוג פונטים' }),
    h('div', { style: { font: '16px "Segoe UI"', color: '#555', marginTop: '10px' }, text: `${fams.length} משפחות · ${new Date().toLocaleDateString('he-IL')} · Fontix` })));
  for (const fam of fams) {
    const ff = fontStack(await loadFont(fam.rep));
    const heb = fam.hasHebrew;
    const page = h('div', { class: 'spec page' },
      h('div', { style: { font: '600 22px "Segoe UI"' }, text: fam.name }),
      h('div', { class: 'n', text: `${fam.faces.length} סגנונות · ${CATEGORIES[effCategory(fam.rep)] || ''}${fam.hebrewName ? ' · ' + fam.hebrewName : ''}` }),
      h('div', { dir: 'auto', style: { fontFamily: ff, fontSize: '54px', margin: '18px 0 8px' }, text: heb ? 'אבגדהוזחטיכלמנסעפצקרשת' : 'ABCDEFGHIJKLM' }),
      h('div', { dir: 'auto', style: { fontFamily: ff, fontSize: '28px' }, text: heb ? 'ךםןףץ 0123456789 ₪ ״ ׳ ־' : 'abcdefghijklmnopqrstuvwxyz 0123456789' }),
      ...[12, 18, 24, 36].map((sz) => h('div', { dir: 'auto', style: { fontFamily: ff, fontSize: sz + 'px', margin: '6px 0' }, text: heb ? 'דג סקרן שט בים מאוכזב ולפתע מצא חברה' : 'The quick brown fox jumps over the lazy dog' })),
      ...fam.faces.slice(0, 12).map((x) => h('div', { class: 'n', style: { marginTop: '4px' }, text: `${x.subfamily} · ${x.postscript || ''}` })));
    root.append(page);
  }
  await new Promise((r) => setTimeout(r, 300));
  await call('save-pdf', fams.length === 1 ? fams[0].name : 'Fontix catalog');
}

// ---------- export / print ----------
export async function exportImage(faces, text, size) {
  text = text || U.sample || 'אבג';
  size = size || Math.max(U.size, 48);
  const fams = await Promise.all(faces.map((f) => loadFont(f)));
  const lines = text.split('\n');
  const pad = 40, labelH = 26, lineH = size * 1.35;
  const blockH = labelH + lines.length * lineH + 24;
  const c = document.createElement('canvas');
  const m = c.getContext('2d');
  let maxW = 600;
  faces.forEach((f, i) => { m.font = `${size}px ${fontStack(fams[i])}`; for (const l of lines) maxW = Math.max(maxW, m.measureText(l).width); });
  c.width = Math.min(6000, Math.ceil(maxW + pad * 2)); c.height = Math.min(16000, Math.ceil(pad * 2 + blockH * faces.length));
  m.fillStyle = '#ffffff'; m.fillRect(0, 0, c.width, c.height);
  m.direction = 'rtl'; m.textAlign = 'right';
  faces.forEach((f, i) => {
    const y0 = pad + i * blockH;
    m.fillStyle = '#666'; m.font = '15px "Segoe UI"'; m.fillText(f.fullName, c.width - pad, y0 + 16);
    m.fillStyle = '#111'; m.font = `${size}px ${fontStack(fams[i])}`;
    lines.forEach((l, j) => { m.direction = /[֐-׿]/.test(l) ? 'rtl' : 'ltr'; m.textAlign = m.direction === 'rtl' ? 'right' : 'left'; m.fillText(l, m.direction === 'rtl' ? c.width - pad : pad, y0 + labelH + (j + 0.85) * lineH); });
  });
  await call('save-png', c.toDataURL('image/png'), faces.length === 1 ? faces[0].family : 'fontix');
}

export async function printSpec(faces, text) {
  const root = clear(document.getElementById('print-root'));
  const fams = await Promise.all(faces.map((f) => loadFont(f)));
  faces.forEach((f, i) => root.append(h('div', { class: 'spec' }, h('div', { class: 'n', text: f.fullName }),
    h('div', { dir: 'auto', style: { fontFamily: fontStack(fams[i]), fontSize: '36px', whiteSpace: 'pre-wrap' }, text: text || U.sample }),
    h('div', { dir: 'auto', style: { fontFamily: fontStack(fams[i]), fontSize: '16px' }, text: 'אבגדהוזחטיכלמנסעפצקרשת ךםןףץ 0123456789 ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz' }))));
  await call('print');
}

export const views = {
  library: () => {},
  specimen: specimenView,
  smartDialog, palette, catalogPdf,
  catalog: catalogView,
  web: webView,
  identify: identifyView,
  scan: scanView,
  compare: compareView,
  dupes: dupesView,
  settings: settingsView,
  exportImage
};
