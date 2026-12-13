// Per-user font install/uninstall on Windows 10 1809+ (no admin needed).
// Fonts go to %LOCALAPPDATA%\Microsoft\Windows\Fonts and are registered under
// HKCU\Software\Microsoft\Windows NT\CurrentVersion\Fonts, then loaded with
// AddFontResource and announced with WM_FONTCHANGE.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const REG_KEY = 'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts';

function userFontDir() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'Microsoft', 'Windows', 'Fonts');
}

function systemFontDir() {
  return path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
}

function isWindows() { return process.platform === 'win32'; }

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).toString().trim()));
      else resolve(stdout.toString());
    });
  });
}

function psQuote(s) { return "'" + String(s).replace(/'/g, "''") + "'"; }

// Runs AddFontResource/RemoveFontResource for the given files and broadcasts the change.
async function notifyFonts(addFiles, removeFiles) {
  if (!isWindows()) return;
  const script = `
$sig = @'
[DllImport("gdi32.dll", CharSet=CharSet.Unicode)] public static extern int AddFontResourceW(string f);
[DllImport("gdi32.dll", CharSet=CharSet.Unicode)] public static extern bool RemoveFontResourceW(string f);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessageTimeoutW(IntPtr h, uint m, UIntPtr w, IntPtr l, uint f, uint t, out UIntPtr r);
'@
$api = Add-Type -MemberDefinition $sig -Name FontixApi -Namespace Fontix -PassThru
${(addFiles || []).map((f) => `[void]$api::AddFontResourceW(${psQuote(f)})`).join('\n')}
${(removeFiles || []).map((f) => `[void]$api::RemoveFontResourceW(${psQuote(f)})`).join('\n')}
$r = [UIntPtr]::Zero
[void]$api::SendMessageTimeoutW([IntPtr]0xffff, 0x001D, [UIntPtr]::Zero, [IntPtr]::Zero, 2, 1000, [ref]$r)
`;
  const tmp = path.join(os.tmpdir(), `fontix-${Date.now()}.ps1`);
  fs.writeFileSync(tmp, '\ufeff' + script, 'utf8');
  try {
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmp]);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function uniqueTarget(dir, name) {
  let target = path.join(dir, name);
  if (!fs.existsSync(target)) return target;
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  for (let i = 2; i < 1000; i++) {
    target = path.join(dir, `${base}_${i}${ext}`);
    if (!fs.existsSync(target)) return target;
  }
  throw new Error('אין שם פנוי לקובץ');
}

function regName(face) {
  const kind = face.ext === '.otf' ? 'OpenType' : 'TrueType';
  return `${face.fullName || face.family} (${kind})`;
}

// faces: parsed descriptions of the source file (first face used for the registry name).
async function installFile(src, faces) {
  if (!isWindows()) throw new Error('התקנה זמינה רק ב-Windows');
  const dir = userFontDir();
  fs.mkdirSync(dir, { recursive: true });
  const target = uniqueTarget(dir, path.basename(src));
  fs.copyFileSync(src, target);
  const name = faces && faces.length > 1 && faces[0].ext === '.ttc'
    ? faces.map((f) => f.fullName).join(' & ') + ' (TrueType)'
    : regName(faces[0]);
  await run('reg.exe', ['add', REG_KEY, '/v', name, '/t', 'REG_SZ', '/d', target, '/f']);
  return { target, regName: name };
}

async function listUserRegistry() {
  if (!isWindows()) return {};
  const out = await run('reg.exe', ['query', REG_KEY]).catch(() => '');
  const map = {};
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/^\s+(.+?)\s+REG_(?:SZ|EXPAND_SZ)\s+(.+)$/);
    if (m) map[m[2].trim().toLowerCase()] = m[1].trim();
  }
  return map;
}

// Removes a user-installed font. A copy goes to backupDir first.
async function uninstallFile(file, backupDir) {
  if (!isWindows()) throw new Error('הסרה זמינה רק ב-Windows');
  const sys = systemFontDir().toLowerCase();
  if (file.toLowerCase().startsWith(sys)) {
    const e = new Error('זה פונט מערכת. הסרה שלו דורשת הרשאות מנהל, ולכן Fontix לא מסיר אותו.');
    e.code = 'SYSTEM_FONT';
    throw e;
  }
  fs.mkdirSync(backupDir, { recursive: true });
  const backup = uniqueTarget(backupDir, path.basename(file));
  fs.copyFileSync(file, backup);
  const reg = await listUserRegistry();
  const valueName = reg[file.toLowerCase()] || reg[path.basename(file).toLowerCase()];
  await notifyFonts([], [file]);
  if (valueName) await run('reg.exe', ['delete', REG_KEY, '/v', valueName, '/f']).catch(() => {});
  try { fs.rmSync(file, { force: true }); } catch (e) {
    // still locked by an app; Windows removes it on next sign-in
  }
  return { backup };
}

module.exports = { installFile, uninstallFile, notifyFonts, userFontDir, systemFontDir, isWindows, listUserRegistry };
