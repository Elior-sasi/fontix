// Engine checks that run anywhere (no Windows needed): node test/engine.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const AdmZip = require('adm-zip');
const fonts = require('../src/fonts');
const web = require('../src/web');
const scan = require('../src/scanfile');

const rubikWoff = require.resolve('@fontsource/rubik/files/rubik-hebrew-800-normal.woff');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fontix-test-'));

(async () => {
  // fontkit can read the woff; build a TTF-looking copy is not possible, so parse the woff directly
  const faces = fonts.parseFile(rubikWoff);
  assert.ok(faces.length === 1, 'parses a face');
  const f = faces[0];
  assert.ok(f.family.startsWith('Rubik'));
  assert.ok(f.hasHebrew, 'detects Hebrew');
  assert.ok(f.hebrew.finals, 'detects final letters');
  console.log('✓ parse', f.fullName, f.category, JSON.stringify(f.hebrew));

  // ZIP extraction keeps only font files, ignores __MACOSX
  const zip = new AdmZip();
  zip.addFile('Fam/Font-Regular.ttf', Buffer.from('\x00\x01\x00\x00fake'));
  zip.addFile('__MACOSX/._Font-Regular.ttf', Buffer.from('x'));
  zip.addFile('readme.txt', Buffer.from('hi'));
  const out = web.extractZip(zip.toBuffer(), path.join(tmp, 'z'));
  assert.deepStrictEqual(out.map((p) => path.basename(p)), ['Font-Regular.ttf']);
  console.log('✓ zip extract');

  // Page scan finds direct files and download links, skips webfonts
  const html = `<html><body>
    <a href="/files/cool.zip">Cool Font</a>
    <a href="fonts/a.otf">A</a>
    <a href="/css/site.woff2">web</a>
    <a href="/dl/123" class="btn">להורדה</a>
    <a href="/about">About</a></body></html>`;
  const srv = http.createServer((req, res) => {
    if (req.url === '/files/cool.zip') { res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="cool.zip"' }); res.end(zip.toBuffer()); return; }
    res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(html);
  }).listen(0);
  const base = `http://127.0.0.1:${srv.address().port}/page`;
  const links = await web.scanPage(base);
  assert.deepStrictEqual(links.map((l) => l.kind).sort(), ['link', 'otf', 'zip']);
  const got = await web.downloadToDir(links.find((l) => l.kind === 'zip').url, path.join(tmp, 'dl'), base);
  assert.strictEqual(path.basename(got[0]), 'Font-Regular.ttf');
  srv.close();
  console.log('✓ page scan + download');

  // Project file scans
  assert.deepStrictEqual(scan.scanAss('Format: Name, Fontname, Fontsize\nStyle: Default,Rubik,40\nDialogue: x{\\fnSecular One}טקסט'), ['Rubik', 'Secular One']);
  const m = scan.matchNames(['Rubik', 'Missing Font'], [f]);
  assert.ok(m[0].found && !m[1].found);
  console.log('✓ file scan');

  // Classification keywords
  const fake = { post: {}, 'OS/2': {} };
  assert.strictEqual(fonts.classify(fake, { family: 'Comic Neue' }).category, 'comic');
  assert.strictEqual(fonts.classify(fake, { family: 'Dancing Script' }).category, 'handwriting');
  assert.strictEqual(fonts.classify({ post: { isFixedPitch: 1 } }, { family: 'X' }).category, 'monospace');
  console.log('✓ classify');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('all engine tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
