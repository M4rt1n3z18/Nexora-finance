// A stand-in for Google's sign-in and Drive servers, on 127.0.0.1, to test
// google-drive.js and the app without a Google account. It checks what the real
// ones check and Nexora relies on: the OAuth client, PKCE (the code only works
// with the verifier that made the challenge), the redirect, an access token on
// every Drive call, and files only in the app's own area (appDataFolder).
// Never part of the app (package.json's build.files leaves test/ out).
'use strict';
const http = require('http');
const crypto = require('crypto');

const b64url = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const md5 = text => crypto.createHash('md5').update(text, 'utf8').digest('hex');
const rnd = () => crypto.randomBytes(9).toString('hex');

function startStandIn({ clientId = 'test-client.apps.googleusercontent.com', clientSecret = 'test-secret',
                        user = { sub: '1001', email: 'alex.rivera.demo@gmail.com', name: 'Alex Rivera', given_name: 'Alex' } } = {}) {
  const S = {
    clientId, clientSecret, user,
    offline: false,      // every connection is dropped, as with no internet
    deny: false,         // the person presses Cancel on Google's page
    noDrive: false,      // the person unticks the Drive permission
    files: new Map(),    // id → { name, parents, text }
    revoked: [], calls: [],
  };
  const codes = new Map(), access = new Map(), refresh = new Map();
  const idToken = () => ['{"alg":"none"}', JSON.stringify({ iss: 'https://accounts.google.com', aud: clientId, sub: user.sub, email: user.email,
    email_verified: true, name: user.name, given_name: user.given_name, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 }), 'sig']
    .map((p, i) => i < 2 ? b64url(p) : p).join('.');
  const meta = (id, f) => ({ id, name: f.name, md5Checksum: md5(f.text) });

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      if (S.offline) { req.socket.destroy(); return; }
      const u = new URL(req.url, 'http://stand-in');
      S.calls.push(`${req.method} ${u.pathname}`);
      const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };

      if (u.pathname === '/auth') {
        const q = u.searchParams, back = q.get('redirect_uri'), state = encodeURIComponent(q.get('state') || '');
        if (q.get('client_id') !== clientId || q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge') || !/^http:\/\/127\.0\.0\.1:\d+$/.test(back || ''))
          return json(400, { error: 'invalid_request' });
        if (S.deny) { res.writeHead(302, { Location: `${back}/?error=access_denied&state=${state}` }); return res.end(); }
        const code = 'code-' + rnd();
        codes.set(code, { challenge: q.get('code_challenge'), back, scope: q.get('scope') });
        res.writeHead(302, { Location: `${back}/?code=${code}&state=${state}` }); return res.end();
      }
      if (u.pathname === '/token') {
        const p = new URLSearchParams(body);
        if (p.get('client_id') !== clientId || p.get('client_secret') !== clientSecret) return json(401, { error: 'invalid_client' });
        if (p.get('grant_type') === 'authorization_code') {
          const c = codes.get(p.get('code')); codes.delete(p.get('code'));
          if (!c || c.back !== p.get('redirect_uri') || b64url(crypto.createHash('sha256').update(p.get('code_verifier') || '').digest()) !== c.challenge)
            return json(400, { error: 'invalid_grant' });
          const scope = S.noDrive ? c.scope.split(' ').filter(s => !s.includes('drive')).join(' ') : c.scope;
          const at = 'at-' + rnd(), rt = 'rt-' + rnd();
          access.set(at, true); refresh.set(rt, scope);
          return json(200, { access_token: at, expires_in: 3600, refresh_token: rt, scope, token_type: 'Bearer', id_token: idToken() });
        }
        if (p.get('grant_type') === 'refresh_token') {
          const scope = refresh.get(p.get('refresh_token'));
          if (!scope) return json(400, { error: 'invalid_grant' });
          const at = 'at-' + rnd(); access.set(at, true);
          return json(200, { access_token: at, expires_in: 3600, scope, token_type: 'Bearer' });
        }
        return json(400, { error: 'unsupported_grant_type' });
      }
      if (u.pathname === '/revoke') {
        const t = new URLSearchParams(body).get('token');
        S.revoked.push(t); refresh.delete(t); access.delete(t);
        return json(200, {});
      }

      if (!access.has((req.headers.authorization || '').replace(/^Bearer /, ''))) return json(401, { error: { code: 401 } });
      let m;
      if (req.method === 'GET' && u.pathname === '/drive/v3/files') {
        if (u.searchParams.get('spaces') !== 'appDataFolder') return json(400, { error: 'only appDataFolder' });
        const name = (u.searchParams.get('q') || '').match(/name = '((?:\\.|[^'\\])*)'/)?.[1]?.replace(/\\(.)/g, '$1');
        const files = [...S.files].filter(([, f]) => f.parents.includes('appDataFolder') && (name == null || f.name === name)).map(([id, f]) => meta(id, f));
        return json(200, { files });
      }
      if ((m = u.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/))) {
        const id = decodeURIComponent(m[1]), f = S.files.get(id);
        if (!f) return json(404, { error: { code: 404 } });
        if (req.method === 'DELETE') { S.files.delete(id); res.writeHead(204); return res.end(); }
        if (u.searchParams.get('alt') === 'media') { res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); return res.end(f.text); }
        return json(200, meta(id, f));
      }
      if (req.method === 'POST' && u.pathname === '/upload/drive/v3/files' && u.searchParams.get('uploadType') === 'multipart') {
        const boundary = (req.headers['content-type'] || '').match(/boundary=(\S+)/)?.[1];
        const parts = body.split(`--${boundary}`).slice(1, -1).map(p => p.replace(/^\r\n/, '').replace(/\r\n$/, '').split('\r\n\r\n'));
        const md = JSON.parse(parts[0][1]), text = parts[1].slice(1).join('\r\n\r\n');
        if (!(md.parents || []).includes('appDataFolder')) return json(400, { error: 'only appDataFolder' });
        const id = 'f' + rnd();
        S.files.set(id, { name: md.name, parents: md.parents, text });
        return json(200, meta(id, S.files.get(id)));
      }
      if (req.method === 'PATCH' && (m = u.pathname.match(/^\/upload\/drive\/v3\/files\/([^/]+)$/))) {
        const id = decodeURIComponent(m[1]), f = S.files.get(id);
        if (!f) return json(404, { error: { code: 404 } });
        f.text = body;
        return json(200, meta(id, f));
      }
      return json(404, { error: 'not handled by the stand-in' });
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    S.base = `http://127.0.0.1:${server.address().port}`;
    S.close = () => new Promise(r => { server.closeAllConnections?.(); server.close(r); });
    // What another device does: change a file in Drive directly
    S.edit = (name, text) => { for (const f of S.files.values()) if (f.name === name) f.text = text; };
    S.read = name => [...S.files.values()].find(f => f.name === name)?.text ?? null;
    S.revokeAll = () => { refresh.clear(); access.clear(); };
    resolve(S);
  }));
}

// The browser, in tests: follow the stand-in's answer back to the waiting sign-in
async function approve(url) {
  const r = await fetch(url, { redirect: 'manual' });
  const back = r.headers.get('location');
  if (back) await fetch(back);
}

module.exports = { startStandIn, approve, md5 };
