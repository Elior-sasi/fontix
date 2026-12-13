// Fontix - main process
const { app, BrowserWindow, ipcMain, dialog, clipboard, shell, globalShortcut, session, nativeImage, net, Menu, safeStorage, protocol, Tray } = require('electron');
const { pathToFileURL } = require('url');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');

const fonts = require('./src/fonts');
const installer = require('./src/install');
const web = require('./src/web');
const scanner = require('./src/scanfile');
const drive = require('./src/drive');
const sitefonts = require('./src/sitefonts');
const sfnt = require('./src/sfnt');
const { Store, DEFAULT_DB } = require('./src/store');

if (!app.requestSingleInstanceLock()) { app.quit(); }

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
const APP_URL = 'app://fontix/';
function appUrl(rel, query) { const u = new URL(rel, APP_URL); if (query) for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v); return u.toString(); }

web.setFetch((url, opts) => net.fetch(url, opts));

const USER = app.getPath('userData');
const P = {
  db: path.join(USER, 'fontix-db.json'),
  vectors: path.join(USER, 'vectors.json'),
  backup: path.join(USER, 'removed-fonts'),
  staging: path.join(USER, 'downloads'),
  catalog: path.join(USER, 'cache', 'fontsource.json'),
  auth: path.join(USER, 'drive-auth.bin'),
  shared: path.join(app.getPath('appData'), 'Fontix', 'shared', 'library.json')
};

const db = new Store(P.db, DEFAULT_DB);
db.data.settings = { ...DEFAULT_DB.settings, ...db.data.settings };
if ((db.data.version || 1) < 2) { db.data.fonts = {}; db.data.version = 2; }
db.data.watchSeen = db.data.watchSeen || [];
const vec = new Store(P.vectors, { v: {} });

let mainWin = null;
let quickWin = null;
let browserWin = null;
let indexing = false;
let lastSite = null;
const remoteInfo = new Map();
let quitting = false;
let tray = null;

// ---------- helpers ----------
function effectiveCategory(f) {
  return db.data.categoryOverrides[f.id] || f.hintCategory || f.category;
}

function publicFonts() {
  return Object.values(db.data.fonts).map((f) => ({ ...f, category: effectiveCategory(f), autoCategory: f.category }));
}

function state() {
  const d = db.data;
  return {
    fonts: publicFonts(),
    libraries: d.libraries,
    favorites: d.favorites,
    notes: d.notes,
    ratings: d.ratings,
    recents: d.recents,
    sources: d.sources,
    settings: { ...d.settings, driveConnected: fs.existsSync(P.auth) },
    indexing,
    platform: process.platform,
    version: app.getVersion()
  };
}

function broadcast(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, payload);
}

let sharedTimer = null;
function changed() {
  db.save();
  broadcast('state-changed');
  clearTimeout(sharedTimer);
  sharedTimer = setTimeout(writeShared, 1500);
  scheduleBackup();
}

function toast(text, kind) { broadcast('toast', { text, kind: kind || 'info' }); }

function addRecent(id, action) {
  const r = db.data.recents.filter((x) => !(x.id === id && x.action === action));
  r.unshift({ id, action, at: Date.now() });
  db.data.recents = r.slice(0, 60);
}

// Shared library file that Retitle, ComicLens and SubKit can read.
function writeShared() {
  try {
    const libsById = {};
    for (const l of db.data.libraries) for (const id of l.fontIds) (libsById[id] = libsById[id] || []).push(l.name);
    const out = {
      app: 'Fontix', version: 1, updated: new Date().toISOString(),
      fonts: publicFonts().map((f) => ({
        id: f.id, family: f.family, subfamily: f.subfamily, fullName: f.fullName, postscript: f.postscript,
        hebrewName: f.hebrewName, file: f.file, index: f.index, weight: f.weight, italic: f.italic,
        category: f.category, hasHebrew: f.hasHebrew, hebrew: f.hebrew, languages: f.languages,
        libraries: libsById[f.id] || [], favorite: db.data.favorites.includes(f.id), rating: db.data.ratings[f.id] || 0
      }))
    };
    fs.mkdirSync(path.dirname(P.shared), { recursive: true });
    fs.writeFileSync(P.shared + '.tmp', JSON.stringify(out, null, 1));
    fs.renameSync(P.shared + '.tmp', P.shared);
  } catch (e) { console.error('shared', e); }
}

// ---------- indexing ----------
async function reindex() {
  if (indexing) return;
  indexing = true;
  broadcast('state-changed');
  try {
    const dirs = [
      { dir: installer.systemFontDir(), system: true },
      { dir: installer.userFontDir(), system: false }
    ];
    if (process.platform !== 'win32') dirs.push({ dir: '/usr/share/fonts', system: true }, { dir: path.join(require('os').homedir(), '.fonts'), system: false });
    const files = [];
    for (const d of dirs) for (const f of fonts.listFontFiles(d.dir, process.platform !== 'win32')) files.push({ f, system: d.system });

    const existingByFile = {};
    for (const font of Object.values(db.data.fonts)) (existingByFile[font.file.toLowerCase()] = existingByFile[font.file.toLowerCase()] || []).push(font);
    const seen = new Set();
    let done = 0;
    for (const { f, system } of files) {
      const key = f.toLowerCase();
      seen.add(key);
      const prev = existingByFile[key];
      let mtime = 0;
      try { mtime = fs.statSync(f).mtimeMs; } catch (_) { continue; }
      if (prev && prev[0].mtime === mtime) continue;
      if (prev) for (const p of prev) delete db.data.fonts[p.id];
      for (const face of fonts.parseFile(f, { system })) {
        const keep = prev && prev.find((p) => p.index === face.index);
        if (keep && keep.hintCategory) face.hintCategory = keep.hintCategory;
        db.data.fonts[face.id] = face;
      }
      if (++done % 40 === 0) {
        broadcast('index-progress', { done, total: files.length });
        await new Promise((r) => setImmediate(r));
      }
    }
    for (const font of Object.values(db.data.fonts)) if (!seen.has(font.file.toLowerCase())) delete db.data.fonts[font.id];
  } finally {
    indexing = false;
    changed();
  }
}

// ---------- install ----------
async function installPaths(paths, opts) {
  opts = opts || {};
  const installedTargets = [];
  const results = { installed: [], skipped: [], failed: [] };
  const byPs = new Map(Object.values(db.data.fonts).map((f) => [(f.postscript || f.fullName || '').toLowerCase() + '|' + (f.version || ''), f]));
  for (const p of paths) {
    const faces = fonts.parseFile(p);
    if (!faces.length) { results.failed.push({ file: path.basename(p), error: 'הקובץ אינו פונט תקין' }); continue; }
    const dupe = byPs.get((faces[0].postscript || faces[0].fullName || '').toLowerCase() + '|' + (faces[0].version || ''));
    if (dupe) {
      results.skipped.push(dupe.fullName);
      if (opts.libraryId) addToLibrary(opts.libraryId, [dupe.id]);
      continue;
    }
    try {
      const { target } = await installer.installFile(p, faces);
      installedTargets.push(target);
      for (const face of fonts.parseFile(target, { system: false })) {
        if (opts.categoryHint) face.hintCategory = opts.categoryHint;
        db.data.fonts[face.id] = face;
        if (opts.source) db.data.sources[face.id] = { ...opts.source, at: Date.now() };
        if (opts.libraryId) addToLibrary(opts.libraryId, [face.id]);
        addRecent(face.id, 'install');
        results.installed.push(face.fullName);
      }
    } catch (e) {
      results.failed.push({ file: path.basename(p), error: e.message });
    }
  }
  if (installedTargets.length) await installer.notifyFonts(installedTargets, []).catch(() => {});
  changed();
  const parts = [];
  if (results.installed.length) parts.push(`הותקנו ${results.installed.length} פונטים`);
  if (results.skipped.length) parts.push(`${results.skipped.length} כבר מותקנים`);
  if (results.failed.length) parts.push(`${results.failed.length} נכשלו`);
  if (parts.length) toast(parts.join(', '), results.failed.length ? 'warn' : 'ok');
  return results;
}

function addToLibrary(libId, ids) {
  const lib = db.data.libraries.find((l) => l.id === libId);
  if (!lib) return;
  for (const id of ids) if (!lib.fontIds.includes(id)) lib.fontIds.push(id);
}

const CATALOG_CAT = { 'sans-serif': 'sans', serif: 'serif', display: 'display', handwriting: 'handwriting', monospace: 'monospace' };

// ---------- windows ----------
function createMain() {
  mainWin = new BrowserWindow({
    width: 1440, height: 900, minWidth: 980, minHeight: 620,
    backgroundColor: '#1d1d1f', title: 'Fontix', show: false,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false }
  });
  mainWin.loadURL(appUrl('renderer/index.html'));
  mainWin.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) mainWin.show(); });
  mainWin.on('close', (e) => {
    if (!quitting && db.data.settings.runInBackground !== false) {
      e.preventDefault();
      mainWin.hide();
      if (!db.data.settings.trayHintShown) {
        db.data.settings.trayHintShown = true; db.save();
        if (tray && tray.displayBalloon) tray.displayBalloon({ title: 'Fontix ממשיך לרוץ ברקע', content: 'החיפוש המהיר זמין ב-' + (db.data.settings.hotkey || 'Ctrl+Alt+F') + '. ליציאה: לחיצה ימנית על האייקון ליד השעון.' });
      }
    }
  });
  if (process.env.FONTIX_SHOT) devShots(mainWin);
  mainWin.on('closed', () => { mainWin = null; if (quitting || db.data.settings.runInBackground === false) app.quit(); });
  mainWin.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

function toggleQuick() {
  if (quickWin && !quickWin.isDestroyed()) {
    if (quickWin.isVisible()) { quickWin.hide(); return; }
    quickWin.show(); quickWin.focus(); quickWin.webContents.send('quick-open'); return;
  }
  quickWin = new BrowserWindow({
    width: 620, height: 520, frame: false, resizable: false, alwaysOnTop: true, skipTaskbar: true, show: false,
    backgroundColor: '#1d1d1f', title: 'Fontix - חיפוש מהיר',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false }
  });
  quickWin.loadURL(appUrl('renderer/quick.html'));
  quickWin.once('ready-to-show', () => { quickWin.center(); quickWin.show(); quickWin.focus(); });
  quickWin.on('blur', () => { if (quickWin && !quickWin.webContents.isDevToolsOpened()) quickWin.hide(); });
}

function registerHotkey() {
  globalShortcut.unregisterAll();
  const key = db.data.settings.hotkey || 'Ctrl+Alt+F';
  try {
    const ok = globalShortcut.register(key.replace('Ctrl', 'CommandOrControl'), toggleQuick);
    if (!ok) toast(`קיצור המקלדת ${key} תפוס על ידי תוכנה אחרת. אפשר לשנות אותו בהגדרות.`, 'warn');
  } catch (_) {}
}

function openBrowser(url) {
  if (browserWin && !browserWin.isDestroyed()) {
    browserWin.show(); browserWin.focus();
    if (url) browserWin.webContents.send('browser-go', url);
    return;
  }
  browserWin = new BrowserWindow({
    width: 1280, height: 860, backgroundColor: '#1d1d1f', title: 'Fontix - דפדפן פונטים',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, webviewTag: true }
  });
  browserWin.loadURL(appUrl('renderer/browser.html', { url: url || '' }));
  browserWin.on('closed', () => { browserWin = null; });
}

function setupBrowserDownloads() {
  const ses = session.fromPartition('persist:fontix-browser');
  ses.on('will-download', (event, item, wc) => {
    const name = item.getFilename();
    const ext = path.extname(name).toLowerCase();
    const okExt = ['.ttf', '.otf', '.ttc', '.otc', '.zip', '.woff', '.woff2'];
    if (!okExt.includes(ext)) {
      item.cancel();
      toast(`"${name}" אינו קובץ פונט או ZIP, ולכן לא הורד`, 'warn');
      return;
    }
    const dir = path.join(P.staging, 'browser-' + Date.now());
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, name.replace(/[<>:"/\\|?*]/g, '_'));
    item.setSavePath(target);
    const pageUrl = wc && !wc.isDestroyed() ? wc.getURL() : item.getURL();
    let site = '';
    try { site = new URL(pageUrl).hostname.replace(/^www\./, ''); } catch (_) {}
    toast(`מוריד את ${name}...`);
    item.once('done', async (e, st) => {
      if (st !== 'completed') { toast(`ההורדה של ${name} לא הושלמה`, 'warn'); return; }
      const buf = fs.readFileSync(target);
      fs.rmSync(target, { force: true });
      const files = await web.saveBuffer(buf, path.basename(target), dir);
      if (!files.length) { toast(`לא נמצאו פונטים בתוך ${name}`, 'warn'); return; }
      await installPaths(files, { source: { site, url: pageUrl }, libraryId: db.data.settings.lastLibrary || null });
    });
  });
}

// ---------- Drive backup ----------
function readAuth() {
  try {
    const raw = fs.readFileSync(P.auth);
    const txt = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString('utf8');
    return JSON.parse(txt);
  } catch (_) { return null; }
}
function writeAuth(a) {
  const txt = JSON.stringify(a);
  fs.writeFileSync(P.auth, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(txt) : Buffer.from(txt));
}
function driveCreds() {
  const s = db.data.settings;
  if (!s.driveClientId || !s.driveClientSecret) throw new Error('צריך להגדיר קודם Client ID ו-Client Secret של Google בהגדרות');
  return [s.driveClientId, s.driveClientSecret];
}
function backupPayload() {
  const d = db.data;
  return JSON.stringify({
    app: 'Fontix', at: new Date().toISOString(),
    libraries: d.libraries.map((l) => ({ ...l, fonts: l.fontIds.map((id) => d.fonts[id] && { postscript: d.fonts[id].postscript, fullName: d.fonts[id].fullName }).filter(Boolean) })),
    favorites: d.favorites.map((id) => d.fonts[id] && d.fonts[id].postscript).filter(Boolean),
    notes: mapByPs(d.notes), ratings: mapByPs(d.ratings), categoryOverrides: mapByPs(d.categoryOverrides),
    settings: { ...d.settings, driveClientSecret: undefined }
  });
}
function mapByPs(obj) {
  const out = {};
  for (const [id, v] of Object.entries(obj)) { const f = db.data.fonts[id]; if (f && f.postscript) out[f.postscript] = v; }
  return out;
}
async function backupNow() {
  const [id, secret] = driveCreds();
  const auth = readAuth();
  if (!auth) throw new Error('צריך להתחבר קודם ל-Google Drive');
  const token = await drive.accessToken(auth, id, secret);
  writeAuth(auth);
  await drive.upload(token, backupPayload());
  db.data.settings.lastBackup = Date.now();
  db.save();
  return db.data.settings.lastBackup;
}
let backupTimer = null;
function scheduleBackup() {
  if (!db.data.settings.driveAutoBackup || !fs.existsSync(P.auth)) return;
  clearTimeout(backupTimer);
  backupTimer = setTimeout(() => backupNow().catch(() => {}), 60 * 1000);
}
async function restoreBackup() {
  const [id, secret] = driveCreds();
  const auth = readAuth();
  if (!auth) throw new Error('צריך להתחבר קודם ל-Google Drive');
  const token = await drive.accessToken(auth, id, secret);
  const b = await drive.download(token);
  if (!b) throw new Error('לא נמצא גיבוי ב-Drive');
  const data = JSON.parse(b.json);
  const byPs = new Map(Object.values(db.data.fonts).filter((f) => f.postscript).map((f) => [f.postscript, f.id]));
  const idOf = (ps) => byPs.get(ps);
  db.data.libraries = data.libraries.map((l) => ({ id: l.id, name: l.name, fontIds: (l.fonts || []).map((f) => idOf(f.postscript)).filter(Boolean) }));
  db.data.favorites = (data.favorites || []).map(idOf).filter(Boolean);
  const back = (o) => { const r = {}; for (const [ps, v] of Object.entries(o || {})) { const i = idOf(ps); if (i) r[i] = v; } return r; };
  db.data.notes = back(data.notes); db.data.ratings = back(data.ratings); db.data.categoryOverrides = back(data.categoryOverrides);
  const keep = { driveClientId: db.data.settings.driveClientId, driveClientSecret: db.data.settings.driveClientSecret };
  db.data.settings = { ...DEFAULT_DB.settings, ...data.settings, ...keep };
  changed();
  return b.modified;
}

// ---------- IPC ----------
function fontById(id) {
  const f = db.data.fonts[id];
  if (!f) throw new Error('הפונט לא נמצא');
  return f;
}

const handlers = {
  'state': () => state(),
  'reindex': () => reindex(),
  'font-data': (id) => { const f = fontById(id); return fs.readFileSync(f.file); },
  'char-map': (id) => { const f = fontById(id); return fonts.charMap(f.file, f.index); },
  'missing-chars': (id, text) => { const f = fontById(id); return fonts.missingChars(f.file, f.index, text); },
  'copy': (text, id, label) => {
    clipboard.writeText(text);
    if (id) { addRecent(id, 'copy'); db.save(); broadcast('state-changed'); }
    return true;
  },
  'install-dialog': async (libraryId) => {
    const r = await dialog.showOpenDialog(mainWin, {
      title: 'בחר פונטים להתקנה', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'פונטים ו-ZIP', extensions: ['ttf', 'otf', 'ttc', 'otc', 'zip', 'woff', 'woff2'] }]
    });
    if (r.canceled) return null;
    return handlers['install-paths'](r.filePaths, libraryId);
  },
  'install-folder-dialog': async (libraryId) => {
    const r = await dialog.showOpenDialog(mainWin, { title: 'בחר תיקיית פונטים', properties: ['openDirectory'] });
    if (r.canceled) return null;
    return handlers['install-paths'](fonts.listFontFiles(r.filePaths[0], true), libraryId);
  },
  'install-paths': async (paths, libraryId) => {
    const expanded = [];
    for (const p of paths) {
      if (/\.zip$/i.test(p)) expanded.push(...await web.extractZip(fs.readFileSync(p), path.join(P.staging, 'zip-' + Date.now())));
      else if (/\.woff2?$/i.test(p)) expanded.push(...await web.saveBuffer(fs.readFileSync(p), path.basename(p), path.join(P.staging, 'woff-' + Date.now())));
      else if (fs.existsSync(p) && fs.statSync(p).isDirectory()) expanded.push(...fonts.listFontFiles(p, true));
      else expanded.push(p);
    }
    return installPaths(expanded, { libraryId });
  },
  'uninstall': async (ids) => {
    const removed = [], errors = [];
    for (const id of ids) {
      const f = db.data.fonts[id];
      if (!f) continue;
      try {
        await installer.uninstallFile(f.file, P.backup);
        for (const x of Object.values(db.data.fonts)) if (x.file === f.file) delete db.data.fonts[x.id];
        removed.push(f.fullName);
      } catch (e) { errors.push(`${f.fullName}: ${e.message}`); }
    }
    changed();
    if (removed.length) toast(`הוסרו ${removed.length} פונטים. עותק נשמר בתיקיית הגיבוי.`, 'ok');
    if (errors.length) toast(errors[0], 'warn');
    return { removed, errors };
  },
  'open-backup-folder': () => { fs.mkdirSync(P.backup, { recursive: true }); shell.openPath(P.backup); },
  'show-in-folder': (id) => shell.showItemInFolder(fontById(id).file),
  'duplicates': () => {
    const groups = new Map();
    for (const f of Object.values(db.data.fonts)) {
      const key = `${(f.postscript || f.fullName || '').toLowerCase()}|${f.version || ''}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(f);
    }
    const bySize = new Map();
    for (const f of Object.values(db.data.fonts)) {
      if (!bySize.has(f.size)) bySize.set(f.size, []);
      bySize.get(f.size).push(f);
    }
    const hashGroups = new Map();
    for (const list of bySize.values()) {
      const files = [...new Set(list.map((f) => f.file))];
      if (files.length < 2) continue;
      for (const file of files) {
        let h; try { h = fonts.hashFile(file); } catch (_) { continue; }
        if (!hashGroups.has(h)) hashGroups.set(h, []);
        hashGroups.get(h).push(...list.filter((f) => f.file === file));
      }
    }
    const out = [];
    const seen = new Set();
    for (const g of [...hashGroups.values(), ...groups.values()]) {
      const files = [...new Set(g.map((f) => f.file))];
      if (files.length < 2) continue;
      const key = files.sort().join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(g.map((f) => ({ id: f.id, fullName: f.fullName, file: f.file, size: f.size, system: f.system, version: f.version })));
    }
    return out;
  },
  'toggle-favorite': (id) => {
    const fav = db.data.favorites;
    const i = fav.indexOf(id);
    if (i >= 0) fav.splice(i, 1); else fav.push(id);
    changed();
    return i < 0;
  },
  'set-note': (id, text) => { if (text) db.data.notes[id] = text; else delete db.data.notes[id]; changed(); },
  'set-rating': (id, n) => { if (n) db.data.ratings[id] = n; else delete db.data.ratings[id]; changed(); },
  'set-category': (ids, cat) => {
    for (const id of ids) { if (cat) db.data.categoryOverrides[id] = cat; else delete db.data.categoryOverrides[id]; }
    changed();
  },
  'library-create': (name) => {
    const id = 'lib-' + crypto.randomBytes(4).toString('hex');
    db.data.libraries.push({ id, name, fontIds: [] });
    changed();
    return id;
  },
  'library-rename': (id, name) => { const l = db.data.libraries.find((x) => x.id === id); if (l) l.name = name; changed(); },
  'library-delete': (id) => { db.data.libraries = db.data.libraries.filter((x) => x.id !== id); changed(); },
  'library-add': (id, ids) => { addToLibrary(id, ids); changed(); },
  'library-remove': (id, ids) => { const l = db.data.libraries.find((x) => x.id === id); if (l) l.fontIds = l.fontIds.filter((x) => !ids.includes(x)); changed(); },
  'library-move': (id, dir) => {
    const a = db.data.libraries; const i = a.findIndex((x) => x.id === id); const j = i + dir;
    if (i < 0 || j < 0 || j >= a.length) return;
    [a[i], a[j]] = [a[j], a[i]]; changed();
  },
  'set-settings': (patch) => {
    const before = db.data.settings.hotkey;
    Object.assign(db.data.settings, patch);
    if (patch.hotkey && patch.hotkey !== before) registerHotkey();
    if ('watchEnabled' in patch || 'watchFolder' in patch) startWatch(true);
    if ('startWithWindows' in patch && app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!patch.startWithWindows, args: ['--hidden'] });
    changed();
  },
  // web
  'scan-page': (url) => web.scanPage(url),
  'download-install': async (urls, pageUrl, libraryId) => {
    const dir = path.join(P.staging, 'web-' + Date.now());
    const files = [];
    const errors = [];
    for (const u of urls) {
      try { files.push(...await web.downloadToDir(u, dir, pageUrl)); } catch (e) { errors.push(e.message); }
    }
    if (!files.length) throw new Error(errors[0] || 'לא נמצאו קבצי פונט בהורדה');
    let site = ''; try { site = new URL(pageUrl).hostname.replace(/^www\./, ''); } catch (_) {}
    return installPaths(files, { source: { site, url: pageUrl }, libraryId });
  },
  'open-browser': (url) => openBrowser(url),
  'fetch-font': async (url, referer) => {
    if (url.startsWith('data:')) return Buffer.from(url.split(',')[1] || '', 'base64');
    const res = await net.fetch(url, { headers: referer ? { Referer: referer } : {} });
    if (!res.ok) throw new Error('הפונט לא נטען (' + res.status + ')');
    const buf = Buffer.from(await res.arrayBuffer());
    try { const fk = require('fontkit').create(buf); const f = fk.fonts ? fk.fonts[0] : fk; remoteInfo.set(url, { hebrew: f.hasGlyphForCodePoint(0x05D0) && f.hasGlyphForCodePoint(0x05E9) }); } catch (_) {}
    return buf;
  },
  'font-url-info': (url) => remoteInfo.get(url) || null,
  'site-detect': async (url) => {
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    const r = await sitefonts.detect(BrowserWindow, url, 'persist:fontix-browser', async (u, ref) => {
      const res = await net.fetch(u, { headers: { Referer: ref } });
      if (!res.ok) throw new Error(String(res.status));
      return res.text();
    });
    lastSite = r;
    return r;
  },
  // fam: one family from site-detect. force: user confirmed a non-free license.
  'site-install': async (fam, pageUrl, libraryId, preferHebrew, force) => {
    if (fam.provider === 'Adobe Fonts') throw new Error('פונטים של Adobe Fonts מופעלים דרך Creative Cloud ולא מורדים מאתרים');
    const dir = path.join(P.staging, 'site-' + Date.now());
    fs.mkdirSync(dir, { recursive: true });
    const files = [];
    let license = null;
    for (const face of fam.faces) {
      const f = sitefonts.pickFile(face, preferHebrew);
      if (!f) continue;
      let buf = await handlers['fetch-font'](f.url, pageUrl);
      buf = await sfnt.toSfnt(buf);
      const ext = sfnt.kind(buf) === 'otf' ? '.otf' : '.ttf';
      const tmpFile = path.join(dir, `tmp-${face.weight}${face.italic ? 'i' : ''}${ext}`);
      fs.writeFileSync(tmpFile, buf);
      const parsed = fonts.parseFile(tmpFile)[0];
      if (parsed && parsed.license) license = license || parsed.license;
      const badName = !parsed || !parsed.family || /^(false|null|undefined|font|webfont)$/i.test(parsed.family) || parsed.family.length < 2;
      const mismatch = parsed && parsed.family && !parsed.family.toLowerCase().replace(/\W/g, '').includes(fam.family.toLowerCase().replace(/\W/g, '').slice(0, 6));
      if (badName || mismatch) buf = sfnt.renameSfnt(buf, fam.family, face.variable ? 400 : face.weight, face.italic);
      const safe = fam.family.replace(/[^A-Za-z0-9\u0590-\u05FF ]/g, '').trim() || 'SiteFont';
      const out = path.join(dir, `${safe}-${face.weight}${face.italic ? 'Italic' : ''}${ext}`);
      fs.writeFileSync(out, buf);
      fs.rmSync(tmpFile, { force: true });
      files.push(out);
    }
    if (!files.length) throw new Error('לא נמצאו קבצים להורדה');
    const free = ['OFL', 'Apache', 'UFL', 'חופשי'].includes(license);
    if (!free && !force) return { needsConfirm: true, license: license || 'לא ידוע' };
    let site = ''; try { site = new URL(pageUrl).hostname.replace(/^www\./, ''); } catch (_) {}
    const partial = fam.faces.some((x) => x.files.length > 1);
    const r = await installPaths(files, { source: { site, url: pageUrl, fromSite: true, partial }, libraryId });
    return { ...r, partial };
  },
  'fontshare-catalog': () => web.fontshareCatalog(path.join(USER, 'cache', 'fontshare.json')),
  'fontshare-install': async (item, libraryId) => {
    const files = await web.downloadFontshare(item, path.join(P.staging, 'fs-' + item.slug + '-' + Date.now()));
    return installPaths(files, { source: { site: 'Fontshare', url: `https://www.fontshare.com/fonts/${item.slug}` }, categoryHint: item.category, libraryId });
  },
  'watch-folder-dialog': async () => {
    const r = await dialog.showOpenDialog(mainWin, { title: 'בחר תיקייה למעקב', properties: ['openDirectory'] });
    if (r.canceled) return null;
    db.data.settings.watchFolder = r.filePaths[0];
    db.data.settings.watchEnabled = true;
    startWatch(true);
    changed();
    return r.filePaths[0];
  },
  'detect-in-main': (url) => {
    if (!mainWin) createMain();
    mainWin.show(); mainWin.focus();
    mainWin.webContents.send('detect-site', url);
  },
  'catalog': () => web.catalog(P.catalog),
  'catalog-preview-url': (item, heb) => web.previewUrl(item, heb),
  'catalog-install': async (item, libraryId) => {
    const dir = path.join(P.staging, 'gf-' + item.id);
    const files = await web.downloadGoogleFamily(item, dir);
    return installPaths(files, { source: { site: 'Google Fonts', url: `https://fonts.google.com/specimen/${encodeURIComponent(item.family).replace(/%20/g, '+')}` }, categoryHint: CATALOG_CAT[item.category], libraryId });
  },
  // tools
  'scan-project-dialog': async () => {
    const r = await dialog.showOpenDialog(mainWin, {
      title: 'בחר קובץ לסריקת פונטים', properties: ['openFile'],
      filters: [{ name: 'קבצי פרויקט', extensions: ['ass', 'ssa', 'docx', 'dotx', 'psd', 'psb', 'prproj', 'idml', 'html', 'css', 'svg', 'xml', 'txt'] }]
    });
    if (r.canceled) return null;
    return handlers['scan-project'](r.filePaths[0]);
  },
  'scan-project': (file) => {
    const all = publicFonts();
    const known = [...new Set(all.flatMap((f) => [f.family, f.fullName, f.postscript]).filter(Boolean))];
    const res = scanner.scanFile(file, known);
    return { file: path.basename(file), kind: res.kind, items: scanner.matchNames(res.names, all) };
  },
  'pack-zip': async (ids, suggested) => {
    const list = ids.map((id) => db.data.fonts[id]).filter(Boolean);
    if (!list.length) throw new Error('אין פונטים לאריזה');
    const r = await dialog.showSaveDialog(mainWin, {
      title: 'שמירת חבילת פונטים', defaultPath: (suggested || 'fonts') + '.zip', filters: [{ name: 'ZIP', extensions: ['zip'] }]
    });
    if (r.canceled) return null;
    const zip = new AdmZip();
    const files = [...new Set(list.map((f) => f.file))];
    for (const f of files) zip.addLocalFile(f);
    const lines = list.map((f) => `${f.fullName}\t${f.postscript || ''}\t${path.basename(f.file)}\t${f.license || ''}`);
    zip.addFile('fonts.txt', Buffer.from('﻿שם מלא\tPostScript\tקובץ\tרישיון\n' + lines.join('\n'), 'utf8'));
    zip.writeZip(r.filePath);
    toast(`נשמרה חבילה עם ${files.length} קבצים`, 'ok');
    shell.showItemInFolder(r.filePath);
    return r.filePath;
  },
  'save-png': async (dataUrl, suggested) => {
    const r = await dialog.showSaveDialog(mainWin, { title: 'ייצוא לתמונה', defaultPath: (suggested || 'fontix') + '.png', filters: [{ name: 'PNG', extensions: ['png'] }] });
    if (r.canceled) return null;
    fs.writeFileSync(r.filePath, Buffer.from(dataUrl.split(',')[1], 'base64'));
    toast('התמונה נשמרה', 'ok');
    return r.filePath;
  },
  'print': (e) => new Promise((resolve) => {
    const wc = BrowserWindow.fromWebContents(e.sender).webContents;
    wc.print({ printBackground: true }, (ok) => resolve(ok));
  }),
  'open-image-dialog': async () => {
    const r = await dialog.showOpenDialog(mainWin, { title: 'בחר תמונה עם טקסט', properties: ['openFile'], filters: [{ name: 'תמונות', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] }] });
    if (r.canceled) return null;
    const p = r.filePaths[0];
    const ext = path.extname(p).slice(1).toLowerCase().replace('jpg', 'jpeg');
    return `data:image/${ext};base64,` + fs.readFileSync(p).toString('base64');
  },
  'clipboard-image': () => { const img = clipboard.readImage(); return img.isEmpty() ? null : img.toDataURL(); },
  'vectors-get': () => vec.data.v,
  'vectors-set': (patch) => { Object.assign(vec.data.v, patch); vec.save(); },
  'shared-path': () => P.shared,
  'open-shared-folder': () => { writeShared(); shell.showItemInFolder(P.shared); },
  // drive
  'drive-signin': async () => {
    const [id, secret] = driveCreds();
    const tok = await drive.signIn(id, secret, (u) => shell.openExternal(u));
    if (!tok.refresh_token) throw new Error('Google לא החזיר הרשאה קבועה. נסה שוב.');
    writeAuth(tok);
    broadcast('state-changed');
    await backupNow().catch(() => {});
    return true;
  },
  'drive-signout': () => { fs.rmSync(P.auth, { force: true }); broadcast('state-changed'); },
  'drive-backup': () => backupNow(),
  'drive-restore': () => restoreBackup(),
  'open-external': (url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); },
  'quick-hide': () => { if (quickWin) quickWin.hide(); },
  'focus-main': (id) => {
    if (!mainWin) createMain();
    mainWin.show(); mainWin.focus();
    if (id) mainWin.webContents.send('select-font', id);
  }
};

for (const [name, fn] of Object.entries(handlers)) {
  ipcMain.handle(name, async (e, ...args) => {
    try { return { ok: true, value: await (name === 'print' ? fn(e) : fn(...args)) }; }
    catch (err) { return { ok: false, error: err.message || String(err) }; }
  });
}

// ---------- watch folder ----------
let watcher = null;
let watchTimer = null;
const WATCH_EXT = /\.(ttf|otf|ttc|otc|zip|woff2?)$/i;
function watchKey(p, st) { return `${p.toLowerCase()}|${st.size}|${Math.round(st.mtimeMs)}`; }
function startWatch(baseline) {
  if (watcher) { watcher.close(); watcher = null; }
  const s = db.data.settings;
  if (!s.watchEnabled || !s.watchFolder || !fs.existsSync(s.watchFolder)) return;
  const seen = new Set(db.data.watchSeen);
  if (baseline) {
    // files already in the folder when watching starts are not installed
    for (const n of fs.readdirSync(s.watchFolder)) {
      const p = path.join(s.watchFolder, n);
      try { const st = fs.statSync(p); if (st.isFile() && WATCH_EXT.test(n)) seen.add(watchKey(p, st)); } catch (_) {}
    }
    db.data.watchSeen = [...seen].slice(-3000); db.save();
  }
  try {
    watcher = fs.watch(s.watchFolder, () => { clearTimeout(watchTimer); watchTimer = setTimeout(checkWatch, 2500); });
  } catch (e) { toast('לא ניתן לעקוב אחרי התיקייה: ' + e.message, 'warn'); }
}
async function checkWatch() {
  const dir = db.data.settings.watchFolder;
  const seen = new Set(db.data.watchSeen);
  const fresh = [];
  for (const n of fs.readdirSync(dir)) {
    if (!WATCH_EXT.test(n) || /\.(crdownload|part|tmp)$/i.test(n)) continue;
    const p = path.join(dir, n);
    let st; try { st = fs.statSync(p); } catch (_) { continue; }
    if (!st.isFile()) continue;
    const k = watchKey(p, st);
    if (seen.has(k)) continue;
    seen.add(k);
    fresh.push(p);
  }
  db.data.watchSeen = [...seen].slice(-3000);
  if (!fresh.length) { db.save(); return; }
  toast(`נמצאו ${fresh.length} קבצים חדשים בתיקיית המעקב`);
  await handlers['install-paths'](fresh, db.data.settings.lastLibrary || null);
}

// ---------- tray ----------
function createTray() {
  if (tray) return;
  const img = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png')).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('Fontix');
  const menu = () => Menu.buildFromTemplate([
    { label: 'פתיחת Fontix', click: () => { if (!mainWin) createMain(); mainWin.show(); mainWin.focus(); } },
    { label: 'חיפוש מהיר (' + (db.data.settings.hotkey || 'Ctrl+Alt+F') + ')', click: toggleQuick },
    { label: 'דפדפן פונטים', click: () => openBrowser('') },
    { type: 'separator' },
    { label: 'יציאה', click: () => { quitting = true; app.quit(); } }
  ]);
  tray.setContextMenu(menu());
  tray.on('click', () => { if (!mainWin) createMain(); if (mainWin.isVisible() && mainWin.isFocused()) mainWin.hide(); else { mainWin.show(); mainWin.focus(); } });
}

// Developer check: captures screenshots of each screen and logs renderer errors.
function devShots(win) {
  win.webContents.on('console-message', (_e, level, msg, line, src) => { if (level >= 2) console.log('[renderer]', msg, src + ':' + line); });
  const dir = process.env.FONTIX_SHOT;
  const steps = (process.env.FONTIX_STEPS || 'library').split(',');
  win.webContents.once('did-finish-load', async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await wait(9000);
    for (const st of steps) {
      const [tab, js] = st.split('|');
      await win.webContents.executeJavaScript(`document.querySelector('[data-view="${tab}"]').click(); ${js ? decodeURIComponent(js) : ''}`).catch((e) => console.log('step', e.message));
      await wait(+process.env.FONTIX_WAIT || 3500);
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(dir, tab + '.png'), img.toPNG());
    }
    app.quit();
  });
}

// ---------- lifecycle ----------
app.on('web-contents-created', (_e, wc) => {
  if (wc.getType() === 'webview') {
    wc.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) wc.loadURL(url); return { action: 'deny' }; });
  }
});

app.on('second-instance', () => { if (mainWin) { if (mainWin.isMinimized()) mainWin.restore(); mainWin.focus(); } });

app.whenReady().then(() => {
  const root = path.resolve(__dirname);
  protocol.handle('app', (req) => {
    const u = new URL(req.url);
    const file = path.resolve(root, '.' + decodeURIComponent(u.pathname));
    if (!file.startsWith(root)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  Menu.setApplicationMenu(null);
  createTray();
  startWatch(false);
  setupBrowserDownloads();
  createMain();
  registerHotkey();
  setTimeout(() => reindex(), 300);
  writeShared();
  if (app.isPackaged) {
    try {
      const { autoUpdater } = require('electron-updater');
      autoUpdater.on('update-downloaded', () => toast('גרסה חדשה של Fontix הורדה ותותקן בסגירה הבאה', 'ok'));
      autoUpdater.checkForUpdatesAndNotify().catch(() => {});
    } catch (_) {}
  }
});

app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => { globalShortcut.unregisterAll(); db.flush(); vec.flush(); });
app.on('window-all-closed', () => { if (quitting || db.data.settings.runInBackground === false) app.quit(); });
