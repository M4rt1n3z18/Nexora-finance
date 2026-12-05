// ══════════════ SIGN IN WITH GOOGLE, AND THE PROFILE FILES IN THE USER'S DRIVE ══════════════
// Plain Node (no Electron), so it can be tested against a stand-in for Google's
// servers. main.js routes the profile files here once someone has signed in.
//
// Sign-in is Google's flow for installed apps: the system browser opens Google's
// own page, and Google sends the answer to a one-time address on this computer
// (127.0.0.1, a random port). PKCE ties that answer to this request and `state`
// to this attempt, so an answer meant for something else is ignored. Nexora asks
// for the person's name and email and for its own private area in their Drive
// (drive.appdata): it can't see their other files, and other apps can't see it.
//
// Every file is mirrored on this computer, still encrypted, so Nexora opens
// offline and a save never waits for the network. A save is checked against
// Drive first: if the file changed since this computer last read or wrote it,
// nothing is overwritten and the newer copy is handed back instead. Saves made
// offline wait here and go up when Drive is reachable again, with the same check.
'use strict';
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');

const GOOGLE = {
  auth:   'https://accounts.google.com/o/oauth2/v2/auth',
  token:  'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  drive:  'https://www.googleapis.com/drive/v3',
  upload: 'https://www.googleapis.com/upload/drive/v3',
};
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const SCOPES = ['openid', 'email', 'profile', DRIVE_SCOPE];
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const FILE_NAME = /^(profiles\.json|[a-z0-9]{3,32}\.nexora)$/i;   // nothing else is ever read or written
const FIELDS = 'id,name,md5Checksum';

const b64url = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const md5 = text => crypto.createHash('md5').update(text, 'utf8').digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; } };
function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

class GoogleError extends Error {
  // offline · reauth (sign in again) · denied · cancelled · timeout · no_drive_scope · unavailable · failed · http · verify
  constructor(code, detail) { super(detail ? `${code}: ${detail}` : code); this.code = code; }
}

// The page the browser shows once Google has answered (the app's language)
const PAGE = {
  en: ['You’re signed in', 'You can close this tab and go back to Nexora.', 'Sign-in didn’t finish', 'Go back to Nexora and try again.'],
  pt: ['Sessão iniciada', 'Podes fechar este separador e voltar à Nexora.', 'O início de sessão não terminou', 'Volta à Nexora e tenta outra vez.'],
  zh: ['已登录', '你可以关闭此标签页，返回 Nexora。', '登录未完成', '请返回 Nexora 重试。'],
};
const page = (lang, ok) => {
  const t = PAGE[lang] || PAGE.en, [h, p] = ok ? t.slice(0, 2) : t.slice(2);
  return `<!doctype html><html lang="${PAGE[lang] ? lang : 'en'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Nexora</title>` +
    `<body style="margin:0;height:100vh;display:grid;place-items:center;background:#0D0F14;color:#E8EAF0;font:16px -apple-system,'Segoe UI',Roboto,sans-serif">` +
    `<div style="text-align:center;padding:24px"><h1 style="font-size:22px;margin:0 0 8px">${h}</h1><p style="margin:0;color:#9AA3B2">${p}</p></div></body></html>`;
};

// What the ID token says about the person. It comes straight from Google's token
// endpoint over HTTPS, which is what makes it trustworthy without checking its
// signature (OpenID Connect, section 3.1.3.7); issuer, audience and expiry are checked.
function idClaims(idToken, clientId) {
  try {
    const c = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8'));
    const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (!ISSUERS.includes(c.iss) || !aud.includes(clientId) || !(c.exp * 1000 > Date.now() - 300000) || !c.sub) return null;
    return c;
  } catch (e) { return null; }
}

// The profile list from two devices: what each changed since the version both had
// (`base`) is kept. A profile removed on one side stays removed unless the other
// side changed it meanwhile; one added anywhere stays.
function mergeLists(baseText, mineText, theirsText) {
  const parse = t => { try { return JSON.parse(t); } catch (e) { return null; } };
  const mine = parse(mineText), theirs = parse(theirsText);
  if (!theirs || !Array.isArray(theirs.profiles)) return mineText;
  if (!mine || !Array.isArray(mine.profiles)) return theirsText;
  const by = list => new Map((list || []).map(p => [p.id, p]));
  const B = by(parse(baseText)?.profiles), M = by(mine.profiles), T = by(theirs.profiles);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const changed = (b, m) => Object.fromEntries(Object.entries(m).filter(([k, v]) => !same(v, b[k])));
  const out = [];
  for (const id of new Set([...T.keys(), ...M.keys()])) {
    const b = B.get(id), m = M.get(id), t = T.get(id);
    if (m && t) out.push(!b ? m : same(m, b) ? t : same(t, b) ? m : { ...t, ...changed(b, m) });
    else if (m) { if (!b || !same(m, b)) out.push(m); }
    else if (!b || !same(t, b)) out.push(t);
  }
  return JSON.stringify({ ...theirs, profiles: out });
}

function createGoogle({ clientId, clientSecret, endpoints, dir, tokenStore, openBrowser, onKept, fetchImpl = globalThis.fetch, timeoutMs = 5 * 60 * 1000 }) {
  const E = { ...GOOGLE, ...(endpoints || {}) };
  const ACCOUNT_FILE = path.join(dir, 'account.json');
  let account = readJson(ACCOUNT_FILE);          // { sub, email, name, givenName }: who, not a secret
  let refresh = account ? tokenStore.load() : null;
  let access = null;                             // { token, until }
  let signing = null;                            // the sign-in waiting for the browser
  let idx = null;                                // this account's sync.json

  // ── This computer's copy ──
  const home = () => path.join(dir, String(account.sub).replace(/[^\w-]/g, ''));
  const mirrorPath = name => path.join(home(), name);
  const mirrorRead = name => { try { return fs.readFileSync(mirrorPath(name), 'utf8'); } catch (e) { return null; } };
  const mirrorWrite = (name, text) => writeAtomic(mirrorPath(name), text);
  // files: name → { id, md5 } as this computer last read or wrote it · list: the
  // profile list as last agreed with Drive · pending: saved here, not on Drive yet
  const index = () => idx || (idx = readJson(path.join(home(), 'sync.json')) || { files: {}, list: null, pending: {} });
  const saveIndex = () => writeAtomic(path.join(home(), 'sync.json'), JSON.stringify(idx));
  const remember = (name, id, text) => {
    index().files[name] = { id, md5: md5(text) };
    if (name === 'profiles.json') idx.list = text;
  };

  // ── Tokens ──
  async function tokenRequest(params) {
    const body = new URLSearchParams({ client_id: clientId, ...(clientSecret ? { client_secret: clientSecret } : {}), ...params });
    let res;
    try { res = await fetchImpl(E.token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body }); }
    catch (e) { throw new GoogleError('offline', e.message); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new GoogleError(j.error === 'invalid_grant' ? 'reauth' : 'http', j.error || String(res.status));
    return j;
  }
  async function accessToken() {
    if (access && access.until > Date.now()) return access.token;
    if (!refresh) throw new GoogleError('reauth');
    try {
      const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refresh });
      access = { token: t.access_token, until: Date.now() + ((t.expires_in || 3600) - 60) * 1000 };
      return access.token;
    } catch (e) {
      if (e.code === 'reauth') { refresh = null; access = null; tokenStore.clear(); }   // revoked or expired: the copy here stays, and syncs after the next sign-in
      throw e;
    }
  }

  // ── Drive ──
  async function call(method, url, { body, headers = {}, text = false } = {}, again = true) {
    const token = await accessToken();
    let res;
    try { res = await fetchImpl(url, { method, headers: { Authorization: `Bearer ${token}`, ...headers }, body }); }
    catch (e) { throw new GoogleError('offline', e.message); }
    if (again && res.status === 401) { access = null; return call(method, url, { body, headers, text }, false); }
    if (again && (res.status === 429 || res.status >= 500)) { await sleep(1000); return call(method, url, { body, headers, text }, false); }
    if (res.status === 404) return null;
    if (!res.ok) throw new GoogleError('http', `${method} ${res.status}`);
    return text ? res.text() : res.status === 204 ? true : res.json();
  }
  const quote = s => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const find = async name => (await call('GET', `${E.drive}/files?` + new URLSearchParams({
    spaces: 'appDataFolder', q: `name = '${quote(name)}' and trashed = false`, fields: `files(${FIELDS})`, pageSize: '10' })))?.files?.[0] || null;
  const meta = id => call('GET', `${E.drive}/files/${encodeURIComponent(id)}?fields=${FIELDS}`);
  const download = id => call('GET', `${E.drive}/files/${encodeURIComponent(id)}?alt=media`, { text: true });
  async function upload(name, text, id) {
    let r;
    if (id) r = await call('PATCH', `${E.upload}/files/${encodeURIComponent(id)}?uploadType=media&fields=${FIELDS}`,
      { body: text, headers: { 'Content-Type': 'application/octet-stream' } });
    else {
      const boundary = 'nexora' + crypto.randomBytes(12).toString('hex');
      r = await call('POST', `${E.upload}/files?uploadType=multipart&fields=${FIELDS}`, {
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body: `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: ['appDataFolder'] })}\r\n` +
              `--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n${text}\r\n--${boundary}--` });
    }
    if (!r?.id) return null;
    if (r.md5Checksum && r.md5Checksum !== md5(text)) throw new GoogleError('verify', name);   // Drive's own checksum of what it stored
    return r;
  }
  // The file on Drive if it isn't what this computer last saw (changed or made elsewhere)
  async function newerOnDrive(name) {
    const base = index().files[name];
    const f = base ? (await meta(base.id)) || await find(name) : await find(name);
    return { f, newer: !!f && (!base || f.md5Checksum !== base.md5) };
  }

  // ── Sign-in ──
  function cancelSignIn() { if (signing) signing(new GoogleError('cancelled')); }
  async function signIn(lang = 'en') {
    if (!clientId) throw new GoogleError('unavailable');
    cancelSignIn();
    const verifier = b64url(crypto.randomBytes(32)), state = b64url(crypto.randomBytes(16));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const server = http.createServer();
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const redirect = `http://127.0.0.1:${server.address().port}`;
    let code;
    try {
      code = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => signing?.(new GoogleError('timeout')), timeoutMs);
        signing = result => { clearTimeout(timer); signing = null; result instanceof Error ? reject(result) : resolve(result); };
        server.on('request', (req, res) => {
          const u = new URL(req.url, redirect);
          const ours = u.pathname === '/' && u.searchParams.get('state') === state;
          const got = ours && u.searchParams.get('code');
          res.writeHead(got ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(page(lang, !!got));
          if (!ours || !signing) return;                   // not this sign-in's answer: keep waiting
          signing(got || new GoogleError(u.searchParams.get('error') === 'access_denied' ? 'denied' : 'failed'));
        });
        const url = `${E.auth}?` + new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: SCOPES.join(' '),
          code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'select_account consent' });
        Promise.resolve().then(() => openBrowser(url)).catch(e => signing?.(new GoogleError('failed', e.message)));
      });
    } finally { server.close(); server.closeAllConnections?.(); }

    const t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier });
    // Google lets people untick the Drive permission on its page; without it there's nowhere to keep the data
    if (!String(t.scope || '').split(/\s+/).includes(DRIVE_SCOPE)) {
      await revokeToken(t.refresh_token || t.access_token);
      throw new GoogleError('no_drive_scope');
    }
    const c = idClaims(t.id_token, clientId);
    if (!c || !t.refresh_token) throw new GoogleError('failed', !c ? 'id_token' : 'no refresh token');
    if (account && account.sub !== c.sub) idx = null;
    account = { sub: c.sub, email: c.email || '', name: c.name || c.email || '', givenName: c.given_name || '' };
    refresh = t.refresh_token;
    access = { token: t.access_token, until: Date.now() + ((t.expires_in || 3600) - 60) * 1000 };
    tokenStore.save(refresh);
    writeAtomic(ACCOUNT_FILE, JSON.stringify(account));
    return status();
  }
  async function revokeToken(token) {
    if (!token) return;
    try { await fetchImpl(E.revoke, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }) }); }
    catch (e) {}
  }
  // Off this computer: the tokens are revoked and the copy here deleted. Refused
  // while saves are still waiting to reach Drive, unless `force`.
  async function signOut({ force = false } = {}) {
    if (!account) return { ok: true };
    if (!force && Object.keys(index().pending).length) return { ok: false, pending: true };
    await revokeToken(refresh);
    tokenStore.clear();
    try { fs.rmSync(home(), { recursive: true, force: true }); } catch (e) {}
    try { fs.unlinkSync(ACCOUNT_FILE); } catch (e) {}
    account = null; refresh = null; access = null; idx = null;
    return { ok: true };
  }
  // The sign-in itself, for the app to keep encrypted with the profile (main.js keeps
  // none of it on disk), and handed back after the next unlock. Checked with Google
  // when it can be: a revoked one is dropped and the app asks to sign in again.
  const exportToken = () => refresh;
  async function useToken(t) {
    if (!account || !t) return { ok: false };
    if (refresh === t && access) return { ok: true };
    refresh = t; access = null;
    try { await accessToken(); return { ok: true }; }
    catch (e) { return e.code === 'reauth' ? { ok: false, reauth: true } : { ok: true, offline: e.code === 'offline' }; }
  }
  function status() {
    return { available: !!clientId, signedIn: !!(account && refresh),
             account: account ? { email: account.email, name: account.name, givenName: account.givenName } : null,
             pending: account ? Object.keys(index().pending).length : 0 };
  }

  // ── Files ──
  // Saves made offline go up first. A file changed on Drive meanwhile isn't
  // overwritten: Drive's version comes down and this computer's goes to onKept
  // (main.js puts it in the local backups). The profile list is merged instead.
  async function flush() {
    for (const name of Object.keys(index().pending)) {
      const text = mirrorRead(name);
      if (text == null) { delete idx.pending[name]; saveIndex(); continue; }
      if (name === 'profiles.json') { delete idx.pending[name]; saveIndex(); await writeProfiles(text, true); continue; }
      const { f, newer } = await newerOnDrive(name);
      if (newer) {
        const raw = await download(f.id);
        onKept?.(name, text);
        mirrorWrite(name, raw); remember(name, f.id, raw);
      } else {
        const r = await upload(name, text, f?.id);
        if (r) remember(name, r.id, text);
      }
      delete idx.pending[name]; saveIndex();
    }
  }
  // Drive's copy (also kept here), or this computer's copy when Drive can't be
  // reached. null = no such file anywhere. Errors other than being offline throw.
  async function read(name) {
    if (!FILE_NAME.test(name) || !account) return null;
    try {
      await flush();
      const { f } = await newerOnDrive(name);
      if (!f) { if (index().files[name]) { delete idx.files[name]; saveIndex(); } return null; }
      const known = idx.files[name], here = mirrorRead(name);
      if (known && known.md5 === f.md5Checksum && here != null && md5(here) === f.md5Checksum) return here;
      const raw = await download(f.id);
      if (raw == null) return null;
      mirrorWrite(name, raw); remember(name, f.id, raw); saveIndex();
      return raw;
    } catch (e) {
      if (e.code === 'offline' || e.code === 'reauth') return mirrorRead(name);
      throw e;
    }
  }
  // { ok } · { ok, pending } (kept here, goes up later) · { conflict, raw } (Drive
  // has a newer copy, which is now this computer's too; nothing was written)
  async function write(name, text) {
    if (!FILE_NAME.test(name) || !account) return { ok: false };
    try {
      await flush();
      const { f, newer } = await newerOnDrive(name);
      if (newer) {
        const raw = await download(f.id);
        mirrorWrite(name, raw); remember(name, f.id, raw); saveIndex();
        return { ok: false, conflict: true, raw };
      }
      const r = await upload(name, text, f?.id) || await upload(name, text);   // gone since the check: make it again
      mirrorWrite(name, text); remember(name, r.id, text); saveIndex();
      return { ok: true };
    } catch (e) {
      if (e.code !== 'offline' && e.code !== 'reauth') throw e;
      mirrorWrite(name, text); index().pending[name] = true; saveIndex();
      return { ok: true, pending: true };
    }
  }
  // The profile list is merged rather than refused: a profile made or renamed on
  // another device must never drop off this one's list. Returns the merged list.
  async function writeProfiles(text, retrying = false) {
    for (let i = 0; i < 3; i++) {
      const base = index().list;
      const r = await write('profiles.json', text);
      if (!r.conflict) return { ...r, merged: text };
      text = mergeLists(base, text, r.raw);
    }
    if (retrying) throw new GoogleError('http', 'profile list kept changing');
    return { ok: false };
  }
  // Has Drive's copy changed since this computer last read or wrote it? Changes
  // nothing here: the caller reads it when it's ready to use it.
  async function check(name) {
    if (!FILE_NAME.test(name) || !account) return { changed: false };
    try { await flush(); return { changed: (await newerOnDrive(name)).newer }; }
    catch (e) { return { changed: false, offline: e.code === 'offline' }; }
  }
  async function remove(name) {
    if (!FILE_NAME.test(name) || !account) return false;
    const known = index().files[name];
    const f = known ? (await meta(known.id)) || await find(name) : await find(name);
    if (f) await call('DELETE', `${E.drive}/files/${encodeURIComponent(f.id)}`);
    delete idx.files[name]; delete idx.pending[name]; saveIndex();
    try { fs.unlinkSync(mirrorPath(name)); } catch (e) {}
    return true;
  }

  // One Drive operation at a time: a save and a background check must never
  // interleave their "what did this computer last see" bookkeeping.
  let chain = Promise.resolve();
  const serial = fn => (...args) => { const p = chain.then(() => fn(...args)); chain = p.catch(() => {}); return p; };
  return { status, signIn, cancelSignIn, exportToken, useToken: serial(useToken), signOut: serial(signOut), read: serial(read), write: serial(write),
           writeProfiles: serial(writeProfiles), check: serial(check), remove: serial(remove),
           hasAccount: () => !!account, mirrorPath: name => account ? mirrorPath(name) : null };
}

module.exports = { createGoogle, mergeLists, idClaims, GoogleError, SCOPES, md5 };
