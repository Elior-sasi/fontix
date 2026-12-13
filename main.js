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
const http = require('http');
const os = require('os');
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
  vault: path.join(USER, 'vault'),
  staging: path.join(USER, 'downloads'),
  catalog: path.join(USER, 'cache', 'fontsource.json'),
  auth: path.join(USER, 'drive-auth.bin'),
  shared: path.join(app.getPath('appData'), 'Fontix', 'shared', 'library.json')
};

const db = new Store(P.db, DEFAULT_DB);
db.data.settings = { ...DEFAULT_DB.settings, ...db.data.settings };
if ((db.data.version || 1) < 2) { db.data.fonts = {}; db.data.version = 2; }
db.data.watchSeen = db.data.watchSeen || [];
for (const k of ['tags', 'usage', 'vault']) db.data[k] = db.data[k] || {};
db.data.smartLibs = db.data.smartLibs || [];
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
  const live = Object.values(db.data.fonts).map((f) => ({ ...f, category: effectiveCategory(f), autoCategory: f.category }));
  const off = Object.values(db.data.vault).map((f) => ({ ...f, inactive: true, category: effectiveCategory(f), autoCategory: f.category }));
  return live.concat(off);
}

// Moves every reference from old font ids to new ones (after reinstalling from the vault).
function remapIds(map) {
  const d = db.data;
  const m = (id) => map[id] || id;
  for (const l of d.libraries) l.fontIds = [...new Set(l.fontIds.map(m))];
  d.favorites = [...new Set(d.favorites.map(m))];
  for (const key of ['notes', 'ratings', 'categoryOverrides', 'sources', 'tags', 'usage']) {
    for (const [oldId, newId] of Object.entries(map)) {
      if (d[key][oldId] !== undefined) { d[key][newId] = d[key][oldId]; delete d[key][oldId]; }
    }
  }
  d.recents = d.recents.map((r) => ({ ...r, id: m(r.id) }));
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
    tags: d.tags,
    smartLibs: d.smartLibs,
    usage: d.usage,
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
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, backgroundThrottling: false }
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
  const f = db.data.fonts[id] || db.data.vault[id];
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
    if ('remoteEnabled' in patch) startRemote();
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
  'glyph-info': (id, code) => {
    const f = fontById(id);
    let font = require('fontkit').openSync(f.file);
    if (font.fonts) font = font.fonts[f.index || 0];
    const g = font.glyphForCodePoint(code);
    const bb = g.bbox;
    return {
      unitsPerEm: font.unitsPerEm, ascent: font.ascent, descent: font.descent,
      capHeight: font.capHeight, xHeight: font.xHeight,
      advance: g.advanceWidth, name: g.name, id: g.id,
      bbox: { minX: bb.minX, minY: bb.minY, maxX: bb.maxX, maxY: bb.maxY },
      path: g.path.toSVG()
    };
  },
  'set-tags': (ids, tags) => {
    const clean = [...new Set((tags || []).map((t) => String(t).trim()).filter(Boolean))];
    for (const id of ids) { if (clean.length) db.data.tags[id] = clean; else delete db.data.tags[id]; }
    changed();
  },
  'smart-save': (lib) => {
    const list = db.data.smartLibs;
    if (!lib.id) lib.id = 'smart-' + crypto.randomBytes(4).toString('hex');
    const i = list.findIndex((x) => x.id === lib.id);
    if (i >= 0) list[i] = lib; else list.push(lib);
    changed();
    return lib.id;
  },
  'smart-delete': (id) => { db.data.smartLibs = db.data.smartLibs.filter((x) => x.id !== id); changed(); },
  // Switch a library off: its fonts leave Windows and wait in Fontix's vault. On: they return.
  'library-toggle': async (libId, on) => {
    const lib = db.data.libraries.find((l) => l.id === libId);
    if (!lib) throw new Error('הספרייה לא נמצאה');
    if (!on) {
      const otherActive = new Set(db.data.libraries.filter((l) => l.id !== libId && !l.disabled).flatMap((l) => l.fontIds));
      const files = new Map();
      let skippedSystem = 0, shared = 0;
      for (const id of lib.fontIds) {
        const f = db.data.fonts[id];
        if (!f) continue;
        if (f.system) { skippedSystem++; continue; }
        if (otherActive.has(id)) { shared++; continue; }
        if (!files.has(f.file)) files.set(f.file, []);
        files.get(f.file).push(f);
      }
      for (const [file, faces] of files) {
        try {
          const { backup } = await installer.uninstallFile(file, P.vault);
          for (const f of faces) { db.data.vault[f.id] = { ...f, file: backup, origFile: file }; delete db.data.fonts[f.id]; }
        } catch (e) { toast(`${faces[0].fullName}: ${e.message}`, 'warn'); }
      }
      lib.disabled = true;
      changed();
      const notes = [];
      if (skippedSystem) notes.push(`${skippedSystem} פונטי מערכת נשארו`);
      if (shared) notes.push(`${shared} נשארו כי הם גם בספרייה פעילה אחרת`);
      toast(`הספרייה "${lib.name}" כובתה: ${files.size} קבצים הוצאו מ-Windows` + (notes.length ? ` (${notes.join(', ')})` : ''), 'ok');
    } else {
      const byFile = new Map();
      for (const id of lib.fontIds) { const v = db.data.vault[id]; if (v) { if (!byFile.has(v.file)) byFile.set(v.file, []); byFile.get(v.file).push(v); } }
      const map = {};
      const targets = [];
      for (const [vfile, faces] of byFile) {
        try {
          const parsed = fonts.parseFile(vfile);
          const { target } = await installer.installFile(vfile, parsed);
          targets.push(target);
          for (const nf of fonts.parseFile(target, { system: false })) {
            const old = faces.find((x) => x.index === nf.index) || faces[0];
            if (old.hintCategory) nf.hintCategory = old.hintCategory;
            db.data.fonts[nf.id] = nf;
            map[old.id] = nf.id;
          }
          for (const f of faces) delete db.data.vault[f.id];
          fs.rmSync(vfile, { force: true });
        } catch (e) { toast(`${faces[0].fullName}: ${e.message}`, 'warn'); }
      }
      if (targets.length) await installer.notifyFonts(targets, []).catch(() => {});
      remapIds(map);
      lib.disabled = false;
      changed();
      toast(`הספרייה "${lib.name}" הופעלה: ${targets.length} קבצים חזרו ל-Windows`, 'ok');
    }
  },
  'health-check': async () => {
    const out = { broken: [], badNames: [], missingReg: [], conflicts: [] };
    const dirs = [installer.systemFontDir(), installer.userFontDir()];
    for (const d of dirs) for (const f of fonts.listFontFiles(d, false)) {
      if (!fonts.parseFile(f).length) out.broken.push({ file: f, system: d === dirs[0] });
    }
    for (const f of Object.values(db.data.fonts)) {
      if (!f.family || /^(false|null|undefined)$/i.test(f.family) || !f.postscript) out.badNames.push({ id: f.id, fullName: f.fullName || f.file, file: f.file, system: f.system });
    }
    const reg = await installer.listUserRegistry();
    for (const [p, name] of Object.entries(reg)) {
      if (/^[a-z]:\\/i.test(p) && !fs.existsSync(p)) out.missingReg.push({ name, path: p });
    }
    const byName = new Map();
    for (const f of Object.values(db.data.fonts)) {
      const k = (f.fullName || '').toLowerCase();
      if (!k) continue;
      if (!byName.has(k)) byName.set(k, []);
      byName.get(k).push(f);
    }
    for (const list of byName.values()) {
      const vers = new Set(list.map((f) => f.version));
      if (list.length > 1 && vers.size > 1) out.conflicts.push(list.map((f) => ({ id: f.id, fullName: f.fullName, file: f.file, version: f.version, system: f.system })));
    }
    return out;
  },
  'health-fix-reg': async (name) => {
    if (process.platform !== 'win32') throw new Error('זמין רק ב-Windows');
    await new Promise((res, rej) => require('child_process').execFile('reg.exe', ['delete', 'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts', '/v', name, '/f'], { windowsHide: true }, (e) => (e ? rej(e) : res())));
    toast('הרישום השבור נמחק', 'ok');
  },
  'health-remove-file': async (file) => {
    const f = Object.values(db.data.fonts).find((x) => x.file === file);
    if (f) return handlers['uninstall']([f.id]);
    if (file.toLowerCase().startsWith(installer.systemFontDir().toLowerCase())) throw new Error('קובץ מערכת. Fontix לא מוחק אותו.');
    fs.mkdirSync(P.backup, { recursive: true });
    fs.copyFileSync(file, path.join(P.backup, path.basename(file)));
    fs.rmSync(file, { force: true });
    toast('הקובץ הפגום הוסר. עותק נשמר בגיבוי.', 'ok');
  },
  'save-pdf': async (e, suggested) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showSaveDialog(win, { title: 'שמירת קטלוג PDF', defaultPath: (suggested || 'Fontix catalog') + '.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (r.canceled) return null;
    const pdf = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { marginType: 'default' } });
    fs.writeFileSync(r.filePath, pdf);
    shell.openPath(r.filePath);
    return r.filePath;
  },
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
  // fam: one family from site-detect.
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
  'remote-info': async () => {
    const s = db.data.settings;
    if (!s.remoteEnabled) return { enabled: false };
    const url = remoteUrl();
    return { enabled: true, url, qr: await require('qrcode').toDataURL(url, { margin: 1, width: 260 }) };
  },
  'remote-new-token': () => { db.data.settings.remoteToken = crypto.randomBytes(12).toString('hex'); db.save(); startRemote(); },
  'remote-reply': (rid, result) => { const fn = remoteWaits.get(rid); if (fn) { remoteWaits.delete(rid); fn(result); } },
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
    const items = scanner.matchNames(res.names, all);
    const stamp = { file, kind: res.kind, at: Date.now() };
    for (const it of items) for (const id of it.fontIds) {
      const u = (db.data.usage[id] || []).filter((x) => x.file !== file);
      u.unshift(stamp);
      db.data.usage[id] = u.slice(0, 30);
    }
    changed();
    return { file: path.basename(file), kind: res.kind, items };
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
    try { return { ok: true, value: await (name === 'print' || name === 'save-pdf' ? fn(e, ...args) : fn(...args)) }; }
    catch (err) { return { ok: false, error: err.message || String(err) }; }
  });
}

// ---------- phone remote (LAN) ----------
let remoteServer = null;
const remoteWaits = new Map();
function lanAddress() {
  const all = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) all.push(a.address);
  return all.find((a) => /^192\.168\./.test(a)) || all.find((a) => /^10\./.test(a)) || all.find((a) => /^172\.(1[6-9]|2\d|3[01])\./.test(a)) || all[0] || '127.0.0.1';
}
function remoteUrl() { const s = db.data.settings; return `http://${lanAddress()}:${s.remotePort || 47821}/?t=${s.remoteToken}`; }
function stopRemote() { if (remoteServer) { remoteServer.close(); remoteServer = null; } }
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
function sendJson(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(new Error('too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(e); } });
  });
}
// Asks the main window (where OCR and shape matching run) to identify a photo.
function identifyInMain(image, auto) {
  return new Promise((resolve, reject) => {
    if (!mainWin) createMain();
    const rid = crypto.randomBytes(6).toString('hex');
    const t = setTimeout(() => { remoteWaits.delete(rid); reject(new Error('timeout')); }, 120000);
    remoteWaits.set(rid, (r) => { clearTimeout(t); resolve(r); });
    const send = () => mainWin.webContents.send('remote-identify', { rid, image, auto: !!auto });
    if (mainWin.webContents.isLoading()) mainWin.webContents.once('did-finish-load', () => setTimeout(send, 1500)); else send();
  });
}
function remoteState() {
  const fontsList = publicFonts().filter((f) => !f.inactive).map((f) => ({ id: f.id, family: f.family, fullName: f.fullName, postscript: f.postscript, hebrewName: f.hebrewName, weight: f.weight, italic: f.italic, hasHebrew: f.hasHebrew, category: f.category, subfamily: f.subfamily, size: f.size, hebrew: f.hebrew, languages: f.languages }));
  return { fonts: fontsList, libraries: db.data.libraries.filter((l) => !l.disabled).map((l) => ({ id: l.id, name: l.name, fontIds: l.fontIds })), favorites: db.data.favorites, tags: db.data.tags, smartLibs: db.data.smartLibs, ratings: db.data.ratings };
}
function startRemote() {
  stopRemote();
  const s = db.data.settings;
  if (!s.remoteEnabled) return;
  if (!s.remoteToken) { s.remoteToken = crypto.randomBytes(12).toString('hex'); db.save(); }
  const root = path.join(__dirname, 'renderer', 'remote');
  remoteServer = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://x');
      if (!u.pathname.startsWith('/api/')) {
        // static files of the phone page (and the app icon)
        let rel = u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname.slice(1));
        let file = rel === 'icon.png' ? path.join(__dirname, 'build', 'icon.png') : path.resolve(root, rel);
        if (rel !== 'icon.png' && !file.startsWith(root)) { res.writeHead(403); res.end(); return; }
        fs.readFile(file, (err, data) => {
          if (err) { res.writeHead(404); res.end(); return; }
          res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
          res.end(data);
        });
        return;
      }
      const tok = req.headers['x-fontix-token'] || u.searchParams.get('t');
      if (tok !== db.data.settings.remoteToken) { sendJson(res, 401, { error: 'הקוד לא תקין. סרוק שוב את ה-QR במחשב.' }); return; }
      const api = u.pathname.slice(5);
      if (api === 'state' && req.method === 'GET') return sendJson(res, 200, remoteState());
      if (api.startsWith('font/') && req.method === 'GET') {
        const f = fontById(api.slice(5));
        res.writeHead(200, { 'Content-Type': 'font/ttf', 'Cache-Control': 'max-age=86400' });
        fs.createReadStream(f.file).pipe(res);
        return;
      }
      if (api === 'remote-font' && req.method === 'GET') {
        const buf = await handlers['fetch-font'](u.searchParams.get('url'), null);
        res.writeHead(200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'max-age=86400' }); res.end(buf); return;
      }
      if (api === 'catalog' && req.method === 'GET') {
        const cat = await web.catalog(P.catalog);
        const heb = u.searchParams.get('hebrew') === '1';
        const q = (u.searchParams.get('q') || '').toLowerCase();
        const have = new Set(publicFonts().map((f) => (f.family || '').toLowerCase()));
        const list = cat.filter((c) => c.type === 'google' && (!heb || c.subsets.includes('hebrew')) && (!q || c.family.toLowerCase().includes(q)))
          .slice(0, 80).map((c) => ({ ...c, installed: have.has(c.family.toLowerCase()), preview: web.previewUrl(c, heb && c.subsets.includes('hebrew')) }));
        return sendJson(res, 200, list);
      }
      if (req.method !== 'POST') { sendJson(res, 404, { error: 'not found' }); return; }
      const body = await readBody(req, 15 * 1024 * 1024);
      if (api === 'copy-pc') { clipboard.writeText(String(body.text || '')); if (body.id) addRecent(body.id, 'copy'); db.save(); toast('הועתק מהטלפון: ' + String(body.text).slice(0, 60), 'ok'); return sendJson(res, 200, { ok: true }); }
      if (api === 'favorite') { const on = handlers['toggle-favorite'](body.id); return sendJson(res, 200, { on }); }
      if (api === 'catalog-install') {
        const cat = await web.catalog(P.catalog);
        const item = cat.find((c) => c.id === body.id);
        if (!item) return sendJson(res, 404, { error: 'לא נמצא בקטלוג' });
        const r = await handlers['catalog-install'](item, null);
        return sendJson(res, 200, r);
      }
      if (api === 'identify') {
        if (!/^data:image\//.test(body.image || '')) return sendJson(res, 400, { error: 'צריך תמונה' });
        const r = await identifyInMain(body.image, body.auto);
        return sendJson(res, 200, r);
      }
      sendJson(res, 404, { error: 'not found' });
    } catch (e) { sendJson(res, 500, { error: e.message }); }
  });
  remoteServer.on('error', (e) => toast('השלט לטלפון לא הופעל: ' + (e.code === 'EADDRINUSE' ? 'הפורט תפוס' : e.message), 'warn'));
  remoteServer.listen(s.remotePort || 47821, '0.0.0.0');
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
  const steps = (process.env.FONTIX_STEPS || 'library').split(';;');
  win.webContents.once('did-finish-load', async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await wait(9000);
    for (const st of steps) {
      const [tab, js] = st.split('|');
      await win.webContents.executeJavaScript(`document.querySelector('[data-view="${tab}"]').click(); ${js ? '{' + decodeURIComponent(js) + '}' : ''}`).catch((e) => console.log('step', e.message));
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
  startRemote();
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
