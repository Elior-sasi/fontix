import { api, h, clear, loadFont, fontStack, copyFormats, toast } from './lib.js';

let fonts = [];
let results = [];
let sel = 0;
const q = document.getElementById('q');
const ul = document.getElementById('ql');

async function load() {
  const st = await api.call('state');
  fonts = st.fonts;
  const recentIds = st.recents.map((r) => r.id);
  fonts.sort((a, b) => {
    const ra = recentIds.indexOf(a.id), rb = recentIds.indexOf(b.id);
    if (ra !== rb) return (ra < 0 ? 1e9 : ra) - (rb < 0 ? 1e9 : rb);
    return a.fullName.localeCompare(b.fullName);
  });
  document.documentElement.style.setProperty('--scale', st.settings.uiScale || 1);
  document.body.classList.toggle('hc', !!st.settings.highContrast);
  update();
}

function update() {
  const t = q.value.trim().toLowerCase();
  results = (t ? fonts.filter((f) => [f.fullName, f.family, f.postscript, f.hebrewName].some((x) => x && x.toLowerCase().includes(t))) : fonts).slice(0, 40);
  sel = 0;
  draw();
}

function draw() {
  clear(ul);
  results.forEach((f, i) => {
    const p = h('div', { class: 'p', dir: 'auto', 'aria-hidden': 'true', text: f.hasHebrew ? 'אבגד הוזח - ' + f.family : f.family });
    const li = h('li', { role: 'option', id: 'q' + i, 'aria-selected': String(i === sel) }, h('b', { text: f.fullName }), h('span', { class: 'muted', dir: 'ltr', text: f.postscript || '' }), p);
    li.addEventListener('click', () => { sel = i; copy('full'); });
    ul.append(li);
    loadFont(f).then((ff) => { p.style.fontFamily = fontStack(ff); });
  });
  q.setAttribute('aria-activedescendant', results.length ? 'q' + sel : '');
  const cur = document.getElementById('q' + sel);
  if (cur) cur.scrollIntoView({ block: 'nearest' });
}

async function copy(key) {
  const f = results[sel];
  if (!f) return;
  const fmt = copyFormats(f).find((c) => c.key === key) || copyFormats(f).find((c) => c.key === 'full');
  await api.call('copy', fmt.value, f.id);
  toast(`הועתק: ${fmt.value}`, 'ok');
  setTimeout(() => api.call('quick-hide'), 450);
}

q.addEventListener('input', update);
q.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(results.length - 1, sel + 1); draw(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
  else if (e.key === 'Enter') { e.preventDefault(); copy('full'); }
  else if (e.key === 'Escape') { api.call('quick-hide'); }
  else if (e.ctrlKey && ['1', '2', '3', '4'].includes(e.key)) { e.preventDefault(); copy({ 1: 'family', 2: 'ps', 3: 'heb', 4: 'css' }[e.key]); }
  else if (e.ctrlKey && e.code === 'KeyO') { e.preventDefault(); const f = results[sel]; if (f) { api.call('focus-main', f.id); api.call('quick-hide'); } }
});

api.on('quick-open', () => { q.value = ''; load(); q.focus(); });
api.on('state-changed', () => load());
load();
q.focus();
