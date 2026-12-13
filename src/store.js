// Small JSON store with debounced atomic writes.
const fs = require('fs');
const path = require('path');

class Store {
  constructor(file, defaults) {
    this.file = file;
    this.data = JSON.parse(JSON.stringify(defaults));
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      Object.assign(this.data, raw);
    } catch (_) {}
    this.timer = null;
  }
  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 400);
  }
  flush() {
    clearTimeout(this.timer);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }
}

const DEFAULT_DB = {
  version: 2,
  fonts: {},            // id -> face description (installed fonts index)
  libraries: [
    { id: 'subs', name: 'כתוביות', fontIds: [] },
    { id: 'comics', name: 'קומיקס', fontIds: [] },
    { id: 'titles', name: 'כותרות', fontIds: [] }
  ],
  favorites: [],
  notes: {},            // id -> text
  ratings: {},          // id -> 1..5
  recents: [],          // [{id, action, at}]
  categoryOverrides: {},// id -> category
  sources: {},          // id -> {site, url, at}
  tags: {},             // id -> [tag]
  smartLibs: [],        // [{id, name, rules}]
  usage: {},            // id -> [{file, kind, at}]
  vault: {},            // id -> face (fonts of switched-off libraries, kept outside Windows)
  settings: {
    uiScale: 1,
    reducedMotion: false,
    highContrast: false,
    hotkey: 'Ctrl+Alt+F',
    previewSize: 36,
    previewFg: '',
    previewBg: '',
    previewBold: false,
    previewItalic: false,
    previewUnderline: false,
    previewCase: 'none',
    sampleText: 'דג סקרן שט בים מאוכזב ולפתע מצא חברה',
    customSamples: [],
    view: 'list',
    hebrewOnly: false,
    driveClientId: '',
    driveAutoBackup: true,
    lastBackup: 0,
    runInBackground: true,
    startWithWindows: false,
    watchEnabled: false,
    watchFolder: '',
    remoteEnabled: false,
    remoteToken: '',
    remotePort: 47821
  }
};

module.exports = { Store, DEFAULT_DB };
