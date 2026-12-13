import { api, toast } from './lib.js';

const wv = document.getElementById('wv');
const addr = document.getElementById('addr');
const start = new URLSearchParams(location.search).get('url') || 'https://fonts.google.com/?subset=hebrew';

function go(u) {
  u = (u || '').trim();
  if (!u) return;
  if (!/^https?:\/\//i.test(u)) u = /\s|^[^.]+$/.test(u) ? 'https://www.google.com/search?q=' + encodeURIComponent(u + ' font download') : 'https://' + u;
  wv.src = u;
}

wv.src = start;
addr.value = start;
wv.addEventListener('did-navigate', (e) => { addr.value = e.url; });
wv.addEventListener('did-navigate-in-page', (e) => { if (e.isMainFrame) addr.value = e.url; });
wv.addEventListener('new-window', (e) => { wv.src = e.url; });
wv.addEventListener('page-title-updated', (e) => { document.title = 'Fontix - ' + e.title; });
document.getElementById('back').onclick = () => wv.canGoBack() && wv.goBack();
document.getElementById('fwd').onclick = () => wv.canGoForward() && wv.goForward();
document.getElementById('reload').onclick = () => wv.reload();
document.getElementById('go').onclick = () => go(addr.value);
document.getElementById('detect').onclick = () => api.call('detect-in-main', wv.getURL());
addr.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(addr.value); });
api.on('browser-go', (u) => go(u));
api.on('toast', (t) => toast(t.text, t.kind));
