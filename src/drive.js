// Google Drive backup into the app's hidden appDataFolder (scope drive.appdata).
// Uses the OAuth "Desktop app" loopback flow with PKCE.
const http = require('http');
const crypto = require('crypto');

const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const BACKUP_NAME = 'fontix-backup.json';

function b64url(buf) { return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }

// openExternal: function(url). Returns {refresh_token, access_token, expires_at}.
function signIn(clientId, clientSecret, openExternal) {
  return new Promise((resolve, reject) => {
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    const server = http.createServer(async (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname !== '/callback') { res.writeHead(404); res.end(); return; }
      const code = u.searchParams.get('code');
      const ok = code && u.searchParams.get('state') === state;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<html dir="rtl" lang="he"><body style="font-family:Segoe UI;background:#1d1d1f;color:#f0f0f2;display:grid;place-items:center;height:100vh;font-size:22px">${ok ? 'החיבור ל-Google Drive הצליח. אפשר לסגור את החלון ולחזור ל-Fontix.' : 'החיבור נכשל. נסה שוב מתוך Fontix.'}</body></html>`);
      server.close();
      if (!ok) return reject(new Error('ההתחברות בוטלה'));
      try {
        const redirect = `http://127.0.0.1:${server.address() ? server.address().port : port}/callback`;
        const tok = await tokenRequest({
          code, client_id: clientId, client_secret: clientSecret, code_verifier: verifier,
          grant_type: 'authorization_code', redirect_uri: redirect
        });
        resolve(tok);
      } catch (e) { reject(e); }
    });
    let port;
    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      const redirect = `http://127.0.0.1:${port}/callback`;
      const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: SCOPE,
        code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent'
      });
      openExternal(url);
    });
    setTimeout(() => { try { server.close(); } catch (_) {} reject(new Error('תם הזמן להתחברות')); }, 5 * 60 * 1000);
  });
}

async function tokenRequest(params) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params)
  });
  const j = await res.json();
  if (!res.ok) throw new Error(j.error_description || j.error || 'שגיאת התחברות');
  return { ...j, expires_at: Date.now() + (j.expires_in - 60) * 1000 };
}

async function accessToken(auth, clientId, clientSecret) {
  if (auth.access_token && auth.expires_at > Date.now()) return auth.access_token;
  const t = await tokenRequest({ client_id: clientId, client_secret: clientSecret, refresh_token: auth.refresh_token, grant_type: 'refresh_token' });
  auth.access_token = t.access_token; auth.expires_at = t.expires_at;
  return auth.access_token;
}

async function findBackup(token) {
  const q = encodeURIComponent(`name='${BACKUP_NAME}'`);
  const res = await fetch(`https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id,modifiedTime)`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await res.json();
  if (!res.ok) throw new Error(j.error && j.error.message || 'Drive error');
  return j.files && j.files[0];
}

async function upload(token, json) {
  const existing = await findBackup(token);
  const boundary = 'fontix' + Date.now();
  const meta = existing ? {} : { name: BACKUP_NAME, parents: ['appDataFolder'] };
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${json}\r\n--${boundary}--`;
  const url = existing
    ? `https://www.googleapis.com/upload/drive/v3/files/${existing.id}?uploadType=multipart`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
  const res = await fetch(url, { method: existing ? 'PATCH' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
  if (!res.ok) throw new Error('העלאת הגיבוי נכשלה');
  return true;
}

async function download(token) {
  const f = await findBackup(token);
  if (!f) return null;
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${f.id}?alt=media`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error('הורדת הגיבוי נכשלה');
  return { json: await res.text(), modified: f.modifiedTime };
}

module.exports = { signIn, accessToken, upload, download };
