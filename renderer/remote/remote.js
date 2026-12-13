// Fontix phone remote. Talks to Fontix on the PC over the home network.
(function () {
  const q = new URLSearchParams(location.search);
  if (q.get('t')) { try { localStorage.setItem('fx-token', q.get('t')); } catch (_) {} history.replaceState(null, '', location.pathname); }
  let TOKEN = '';
  try { TOKEN = localStorage.getItem('fx-token') || ''; } catch (_) {}

  const $ = (id) => document.getElementById(id);
  const main = $('main');
  const CAT = { sans: 'סנס', serif: 'סריף', handwriting: 'כתב יד', display: 'תצוגה', comic: 'קומיקס', monospace: 'מונוספייס', blackletter: 'גותי' };
  const SAMPLE_HE = 'דג סקרן שט בים';
  const SAMPLE_EN = 'The quick brown fox';

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v == null) continue;
      if (k === 'text') el.textContent = v;
      else if (k === 'class') el.className = v;
      else if (k === 'style') Object.assign(el.style, v);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return el;
  }
  const clear = (el) => { while (el.firstChild) el.firstChild.remove(); return el; };
  const add = (el, ...k) => { el.append(...k.flat().filter((x) => x != null && x !== false)); return el; };

  let toastT;
  function toast(text, warn) {
    const t = $('toast');
    t.textContent = text; t.className = 'toast show' + (warn ? ' warn' : '');
    clearTimeout(toastT); toastT = setTimeout(() => { t.className = 'toast'; }, 2600);
  }

  async function api(path, body) {
    const res = await fetch('/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: Object.assign({ 'X-Fontix-Token': TOKEN }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || 'שגיאה ' + res.status);
    return j;
  }

  // ---------- fonts ----------
  const loaded = new Map();
  function loadFont(id, url) {
    if (loaded.has(id)) return loaded.get(id);
    const fam = 'fx' + id.replace(/\W/g, '');
    const p = new FontFace(fam, `url(${url})`).load().then((ff) => { document.fonts.add(ff); return fam; }).catch(() => null);
    loaded.set(id, p);
    return p;
  }
  const fontUrl = (id) => `/api/font/${id}?t=${encodeURIComponent(TOKEN)}`;
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const el = e.target; io.unobserve(el);
      loadFont(el.dataset.fid, el.dataset.url).then((fam) => { if (fam) el.style.fontFamily = `"${fam}", sans-serif`; });
    }
  }, { rootMargin: '300px' });
  function lazyFont(el, id, url) { el.dataset.fid = id; el.dataset.url = url; io.observe(el); return el; }

  async function copyPhone(text) {
    try { await navigator.clipboard.writeText(text); toast('הועתק לטלפון'); return; } catch (_) {}
    const ta = h('textarea', { style: { position: 'fixed', top: '-100px', opacity: '0' } }); ta.value = text;
    document.body.append(ta); ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
    let ok = false; try { ok = document.execCommand('copy'); } catch (_) {}
    ta.remove();
    toast(ok ? 'הועתק לטלפון' : 'לא הצלחתי להעתיק בטלפון', !ok);
  }
  async function copyPc(text, id) {
    try { await api('copy-pc', { text, id }); toast('הועתק ללוח של המחשב: ' + text); }
    catch (e) { toast(e.message, true); }
  }

  // ---------- state ----------
  let S = null, families = [], famByKey = new Map();
  async function loadState() {
    try {
      S = await api('state');
      $('conn').textContent = '● מחובר'; $('conn').className = 'conn';
    } catch (e) {
      $('conn').textContent = '● לא מחובר'; $('conn').className = 'conn bad';
      clear(main).append(h('div', { class: 'pad stack' }, h('p', { text: TOKEN ? e.message : 'סרוק את קוד ה-QR בהגדרות של Fontix במחשב.' }),
        h('p', { class: 'muted', text: 'הטלפון והמחשב צריכים להיות באותה רשת, ו-Fontix צריך לרוץ במחשב.' }),
        h('button', { class: 'btn', text: 'ניסיון חוזר', onclick: () => loadState().then(() => go('library')) })));
      throw e;
    }
    const m = new Map();
    for (const f of S.fonts) {
      const k = (f.family || f.fullName).toLowerCase();
      if (!m.has(k)) m.set(k, { key: k, name: f.family || f.fullName, faces: [] });
      m.get(k).faces.push(f);
    }
    for (const fam of m.values()) {
      fam.faces.sort((a, b) => (a.italic - b.italic) || (Math.abs(a.weight - 400) - Math.abs(b.weight - 400)));
      fam.rep = fam.faces[0];
      fam.hasHebrew = fam.faces.some((x) => x.hasHebrew);
      fam.faces.sort((a, b) => (a.italic - b.italic) || (a.weight - b.weight));
    }
    families = [...m.values()].sort((a, b) => a.name.localeCompare(b.name, 'he'));
    famByKey = m;
  }

  // ---------- navigation ----------
  const stack = [];
  function setTitle(t, canBack) { $('title').textContent = t; $('back').hidden = !canBack; }
  function go(tab) {
    stack.length = 0;
    for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false');
    ({ library, camera, google })[tab]();
    main.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  $('back').onclick = () => { const fn = stack.pop(); if (fn) fn(); };
  for (const b of document.querySelectorAll('.tabs button')) b.onclick = () => go(b.dataset.tab);

  // ---------- library ----------
  const L = { q: '', filter: 'all', shown: 60 };
  function library() {
    setTitle('Fontix', false);
    clear(main);
    const search = h('input', { class: 'field', type: 'search', placeholder: 'חיפוש פונט', 'aria-label': 'חיפוש פונט', value: L.q });
    const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'סינון' });
    const opts = [['all', 'הכל'], ['hebrew', 'עברית'], ['fav', 'מועדפים'], ...S.libraries.map((l) => ['lib:' + l.id, l.name]), ...[...new Set(Object.values(S.tags || {}).flat())].map((t) => ['tag:' + t, '# ' + t])];
    for (const [k, n] of opts) chips.append(h('button', { class: 'chip', 'aria-pressed': String(L.filter === k), text: n, onclick: () => { L.filter = k; L.shown = 60; library(); } }));
    const count = h('p', { class: 'muted', role: 'status', style: { margin: '0 14px 6px' } });
    const ul = h('ul', { class: 'list', 'aria-label': 'פונטים' });
    main.append(h('div', { class: 'pad' }, search), chips, count, ul);
    const draw = () => {
      let list = families;
      const fav = new Set(S.favorites);
      if (L.filter === 'hebrew') list = list.filter((f) => f.hasHebrew);
      else if (L.filter === 'fav') list = list.filter((f) => f.faces.some((x) => fav.has(x.id)));
      else if (L.filter.startsWith('lib:')) { const l = S.libraries.find((x) => 'lib:' + x.id === L.filter); const ids = new Set(l ? l.fontIds : []); list = list.filter((f) => f.faces.some((x) => ids.has(x.id))); }
      else if (L.filter.startsWith('tag:')) { const t = L.filter.slice(4); list = list.filter((f) => f.faces.some((x) => (S.tags[x.id] || []).includes(t))); }
      if (L.q) { const s = L.q.toLowerCase(); list = list.filter((f) => f.name.toLowerCase().includes(s) || f.faces.some((x) => (x.hebrewName || '').includes(L.q) || (x.postscript || '').toLowerCase().includes(s))); }
      count.textContent = `${list.length} משפחות`;
      clear(ul);
      for (const fam of list.slice(0, L.shown)) {
        const pv = lazyFont(h('div', { class: 'pv', dir: 'auto', 'aria-hidden': 'true', text: fam.hasHebrew ? SAMPLE_HE : fam.name }), fam.rep.id, fontUrl(fam.rep.id));
        ul.append(h('li', null, h('button', { class: 'item', 'aria-label': `${fam.name}, ${CAT[fam.rep.category] || ''}, ${fam.hasHebrew ? 'עברית' : 'בלי עברית'}`, onclick: () => { stack.push(library); detail(fam); } },
          h('div', { class: 'nm' }, h('b', { text: fam.name }), h('span', { text: `${fam.faces.length} · ${CAT[fam.rep.category] || ''}` })), pv)));
      }
      if (list.length > L.shown) ul.append(h('li', null, h('div', { class: 'pad' }, h('button', { class: 'btn', text: 'עוד', onclick: () => { L.shown += 60; draw(); } }))));
    };
    let t; search.oninput = () => { clearTimeout(t); t = setTimeout(() => { L.q = search.value.trim(); L.shown = 60; draw(); }, 200); };
    draw();
  }

  function detail(fam, faceId) {
    setTitle(fam.name, true);
    clear(main);
    const f = fam.faces.find((x) => x.id === faceId) || fam.rep;
    const big = lazyFont(h('div', { class: 'big', dir: 'auto', 'aria-hidden': 'true', text: fam.hasHebrew ? SAMPLE_HE : SAMPLE_EN }), f.id, fontUrl(f.id));
    const hb = f.hebrew || {};
    const box = h('div', { class: 'pad stack' }, big,
      h('div', null, h('span', { class: 'tag', text: CAT[f.category] || '' }), h('span', { class: 'tag', text: `${fam.faces.length} סגנונות` }), fam.hasHebrew ? h('span', { class: 'tag', text: 'עברית ✓' }) : null, hb.niqqud ? h('span', { class: 'tag', text: 'ניקוד ✓' }) : null));
    if (fam.faces.length > 1) {
      const sel = h('select', { class: 'field', 'aria-label': 'סגנון' }, ...fam.faces.map((x) => h('option', { value: x.id, text: x.subfamily || x.weight })));
      sel.value = f.id;
      sel.onchange = () => detail(fam, sel.value);
      box.append(sel);
    }
    add(box,
      h('button', { class: 'btn p', text: 'העתקה ללוח של המחשב', onclick: () => copyPc(f.fullName, f.id) }),
      h('button', { class: 'btn', text: 'העתקה לטלפון', onclick: () => copyPhone(f.fullName) }),
      h('div', { class: 'row' },
        f.postscript ? h('button', { class: 'btn small', text: 'PostScript', 'aria-label': 'העתקת שם PostScript למחשב', onclick: () => copyPc(f.postscript, f.id) }) : null,
        h('button', { class: 'btn small', text: 'שם משפחה', 'aria-label': 'העתקת שם המשפחה למחשב', onclick: () => copyPc(f.family, f.id) }),
        h('button', { class: 'btn small', text: 'CSS', 'aria-label': 'העתקת CSS למחשב', onclick: () => copyPc(`font-family: '${f.family}'; font-weight: ${f.weight};`, f.id) })),
      f.hebrewName ? h('button', { class: 'btn small', text: 'שם עברי: ' + f.hebrewName, onclick: () => copyPc(f.hebrewName, f.id) }) : null);
    const isFav = S.favorites.includes(f.id);
    box.append(h('button', { class: 'btn', 'aria-pressed': String(isFav), text: isFav ? '★ מועדף' : '☆ הוספה למועדפים', onclick: async () => {
      try { const r = await api('favorite', { id: f.id }); if (r.on) S.favorites.push(f.id); else S.favorites = S.favorites.filter((x) => x !== f.id); detail(fam, f.id); } catch (e) { toast(e.message, true); }
    } }));
    main.append(box);
  }

  // ---------- camera ----------
  function camera() {
    setTitle('זיהוי מצילום', false);
    clear(main);
    const input = h('input', { type: 'file', accept: 'image/*', capture: 'environment', id: 'cam', style: { display: 'none' } });
    const pick = h('label', { for: 'cam', class: 'btn p', role: 'button', tabindex: '0', text: '📷 צילום או בחירת תמונה' });
    pick.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
    const shot = h('div');
    const status = h('p', { class: 'muted', role: 'status', style: { margin: '0 14px' } });
    const res = h('div');
    main.append(h('div', { class: 'pad stack' }, pick, input, h('p', { class: 'muted', style: { margin: 0 }, text: 'אחרי הצילום אפשר לסמן באצבע רק את הכותרת. המחשב קורא את הטקסט ומזהה את הפונט.' })), shot, status, res);
    let img = null, sel = null, cnv = null;
    input.onchange = () => {
      const file = input.files[0]; if (!file) return;
      const url = URL.createObjectURL(file);
      const im = new Image();
      im.onload = () => {
        img = im; sel = null;
        const k = Math.min(1, 1600 / Math.max(im.width, im.height));
        cnv = h('canvas', { 'aria-label': 'התמונה. אפשר לגרור באצבע כדי לסמן את הכותרת' });
        cnv.width = Math.round(im.width * k); cnv.height = Math.round(im.height * k);
        cnv.getContext('2d').drawImage(im, 0, 0, cnv.width, cnv.height);
        const box = h('div', { class: 'sel', hidden: true });
        const wrap = h('div', { class: 'shot' }, cnv, box);
        const go = h('button', { class: 'btn', text: 'זיהוי של האזור שסימנתי' });
        clear(shot).append(wrap, h('div', { class: 'pad' }, h('p', { class: 'muted', style: { margin: '0 0 8px' }, text: 'הזיהוי רץ לבד על כל הכותרות בתמונה. אם רוצים רק כותרת אחת, מסמנים אותה באצבע ולוחצים כאן.' }), go));
        let start = null;
        const pos = (t) => { const r = cnv.getBoundingClientRect(); return { x: (t.clientX - r.left) * cnv.width / r.width, y: (t.clientY - r.top) * cnv.height / r.height, r }; };
        cnv.addEventListener('pointerdown', (e) => { start = pos(e); cnv.setPointerCapture(e.pointerId); });
        cnv.addEventListener('pointermove', (e) => {
          if (!start) return;
          const p = pos(e);
          sel = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
          const k2 = p.r.width / cnv.width;
          box.hidden = false;
          Object.assign(box.style, { left: sel.x * k2 + 'px', top: sel.y * k2 + 'px', width: sel.w * k2 + 'px', height: sel.h * k2 + 'px' });
        });
        cnv.addEventListener('pointerup', () => { start = null; if (sel && (sel.w < 12 || sel.h < 8)) { sel = null; box.hidden = true; } });
        go.onclick = () => { if (!sel) { toast('צריך קודם לסמן אזור באצבע', true); return; } identify(go, false); };
        identify(go, true); // automatic: no marking needed
      };
      im.src = url;
    };
    async function identify(btn, auto) {
      const c = document.createElement('canvas');
      const r = (!auto && sel) || { x: 0, y: 0, w: cnv.width, h: cnv.height };
      c.width = Math.round(r.w); c.height = Math.round(r.h);
      c.getContext('2d').drawImage(cnv, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
      btn.disabled = true; clear(res);
      status.textContent = auto ? 'המחשב מחפש את הכותרות בתמונה ומזהה... (עד חצי דקה)' : 'המחשב קורא ומזהה... (עד חצי דקה)';
      try {
        const out = await api('identify', { image: c.toDataURL('image/jpeg', 0.9), auto });
        if (out.error) { status.textContent = out.error; btn.disabled = false; return; }
        const lines = out.lines || [out];
        status.textContent = lines.length > 1 ? `נמצאו ${lines.length} כותרות בתמונה` : 'נקרא: ' + lines[0].text;
        for (const line of lines) {
          if (lines.length > 1) res.append(h('h2', { class: 'line-h', text: '״' + line.text + '״' }));
          showResults(res, line);
        }
      } catch (e) { status.textContent = e.message; }
      btn.disabled = false;
    }
  }

  function localRow(x, sample) {
    const fam = famByKey.get((S.fonts.find((f) => f.id === x.id) || {}).family?.toLowerCase());
    const pv = lazyFont(h('div', { class: 'pv', dir: 'auto', 'aria-hidden': 'true', style: { fontSize: '24px' }, text: sample }), x.id, fontUrl(x.id));
    return h('div', { class: 'res col' },
      h('div', { class: 'res-head' }, h('b', { text: x.name }), h('span', { class: 'tag', text: Math.round(x.score * 100) + '%' })),
      pv,
      h('div', { class: 'row' },
        h('button', { class: 'btn small', text: 'העתקה למחשב', 'aria-label': `העתקת ${x.fullName} למחשב`, onclick: () => copyPc(x.fullName, x.id) }),
        fam ? h('button', { class: 'btn small', text: 'פתיחה', onclick: () => { stack.push(camera); detail(fam, x.id); } }) : null));
  }
  function gfRow(x, sample, hebrewPreview) {
    const b = h('button', { class: 'btn small p', text: 'התקנה במחשב', 'aria-label': `התקנת ${x.family} במחשב` });
    b.onclick = async () => { b.disabled = true; b.textContent = 'מתקין...'; try { await api('catalog-install', { id: x.id }); b.textContent = 'הותקן'; toast(x.family + ' הותקן במחשב'); await loadState(); } catch (e) { b.disabled = false; b.textContent = 'התקנה במחשב'; toast(e.message, true); } };
    return h('div', { class: 'res col' },
      h('div', { class: 'res-head' }, h('b', { text: x.family }), h('span', { class: 'tag', text: Math.round(x.score * 100) + '%' })),
      h('div', { class: 'muted', text: 'Google Fonts' }), b);
  }
  function showResults(box, out) {
    const sample = out.text;
    if (out.local.length) { box.append(h('h2', { text: 'מהספרייה במחשב' })); for (const x of out.local) box.append(localRow(x, sample)); }
    if (out.gf && out.gf.length) { box.append(h('h2', { text: 'מ-Google Fonts' })); for (const x of out.gf) box.append(gfRow(x)); }
    if (out.heb && out.heb.length) { box.append(h('h2', { text: 'פונטים עבריים בסגנון דומה' })); for (const x of out.heb) box.append(localRow(x, SAMPLE_HE)); }
    if (out.hebGf && out.hebGf.length) { box.append(h('h2', { text: 'עבריים מ-Google Fonts' })); for (const x of out.hebGf) box.append(gfRow(x)); }
  }

  // ---------- Google Fonts ----------
  const G = { q: '', heb: true };
  function google() {
    setTitle('Google Fonts', false);
    clear(main);
    const search = h('input', { class: 'field', type: 'search', placeholder: 'חיפוש ב-Google Fonts', 'aria-label': 'חיפוש ב-Google Fonts', value: G.q });
    const heb = h('button', { class: 'chip', 'aria-pressed': String(G.heb), text: 'עברית בלבד', onclick: () => { G.heb = !G.heb; google(); } });
    const status = h('p', { class: 'muted', role: 'status', style: { margin: '0 14px' }, text: 'טוען...' });
    const list = h('div');
    main.append(h('div', { class: 'pad' }, search), h('div', { class: 'chips' }, heb), status, list);
    const draw = async () => {
      try {
        const items = await api(`catalog?hebrew=${G.heb ? 1 : 0}&q=${encodeURIComponent(G.q)}`);
        status.textContent = `${items.length} משפחות`;
        clear(list);
        for (const c of items) {
          const pv = lazyFont(h('div', { class: 'pv', dir: 'auto', 'aria-hidden': 'true', style: { fontSize: '26px' }, text: G.heb ? SAMPLE_HE : c.family }), 'g' + c.id, `/api/remote-font?t=${encodeURIComponent(TOKEN)}&url=${encodeURIComponent(c.preview)}`);
          const b = h('button', { class: 'btn small' + (c.installed ? '' : ' p'), text: c.installed ? 'מותקן' : 'התקנה במחשב', disabled: c.installed, 'aria-label': c.installed ? `${c.family} מותקן` : `התקנת ${c.family} במחשב` });
          b.onclick = async () => { b.disabled = true; b.textContent = 'מתקין...'; try { await api('catalog-install', { id: c.id }); b.textContent = 'מותקן'; toast(c.family + ' הותקן במחשב'); } catch (e) { b.disabled = false; b.textContent = 'התקנה במחשב'; toast(e.message, true); } };
          list.append(h('div', { class: 'res' }, h('div', { class: 'grow' }, h('b', { text: c.family }), pv), b));
        }
      } catch (e) { status.textContent = e.message; }
    };
    let t; search.oninput = () => { clearTimeout(t); t = setTimeout(() => { G.q = search.value.trim(); draw(); }, 300); };
    draw();
  }

  loadState().then(() => go('library')).catch(() => {});
})();
