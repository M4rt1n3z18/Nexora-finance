// google-drive.js against the stand-in for Google: two "devices" (two copies of
// the module with their own folders) signing in to the same Google account.
// Run: node test/google-drive.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createGoogle, mergeLists } = require('../google-drive');
const { startStandIn, approve } = require('./google-stand-in');

const results = [];
async function test(name, fn) {
  try { await fn(); results.push(['ok', name]); }
  catch (e) { results.push(['FAIL', name, e.stack || String(e)]); }
}

(async () => {
  const S = await startStandIn();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-google-test-'));
  const device = (name, extra = {}) => {
    const dir = path.join(tmp, name), store = { t: null };
    const kept = [];
    const g = createGoogle({
      clientId: S.clientId, clientSecret: S.clientSecret, dir,
      endpoints: { auth: `${S.base}/auth`, token: `${S.base}/token`, revoke: `${S.base}/revoke`, drive: `${S.base}/drive/v3`, upload: `${S.base}/upload/drive/v3` },
      tokenStore: { load: () => store.t, save: t => { store.t = t; }, clear: () => { store.t = null; } },
      openBrowser: approve, onKept: (n, text) => kept.push({ n, text }), ...extra,
    });
    return { g, store, kept, dir };
  };
  const A = device('laptop'), B = device('desktop');

  await test('sign-in: PKCE and the client are accepted, the person comes back', async () => {
    const s = await A.g.signIn('pt');
    assert.strictEqual(s.signedIn, true);
    assert.deepStrictEqual(s.account, { email: 'alex.rivera.demo@gmail.com', name: 'Alex Rivera', givenName: 'Alex' });
    assert.ok(A.store.t && A.store.t.startsWith('rt-'), 'refresh token handed to the token store');
    assert.ok(!fs.readFileSync(path.join(A.dir, 'account.json'), 'utf8').includes('rt-'), 'no token in account.json');
  });

  await test('an answer with the wrong state is ignored, the right one still signs in', async () => {
    const C = device('third', { openBrowser: async url => {
      const back = new URL(url).searchParams.get('redirect_uri');
      const r = await fetch(`${back}/?code=stolen&state=wrong`);
      assert.strictEqual(r.status, 400);
      await approve(url);
    } });
    assert.strictEqual((await C.g.signIn()).signedIn, true);
  });

  await test('files go to the app area and read back the same on another device', async () => {
    assert.deepStrictEqual(await A.g.write('u01.nexora', '{"v":1}'), { ok: true });
    const f = [...S.files.values()].find(x => x.name === 'u01.nexora');
    assert.deepStrictEqual(f.parents, ['appDataFolder']);
    await B.g.signIn();
    assert.strictEqual(await B.g.read('u01.nexora'), '{"v":1}');
    assert.strictEqual(await B.g.read('none.nexora'), null);
    assert.strictEqual(await A.g.read('../evil'), null, 'only Nexora file names');
  });

  await test('a newer copy on Drive is never written over; it comes back instead', async () => {
    assert.deepStrictEqual(await B.g.write('u01.nexora', '{"v":2,"by":"desktop"}'), { ok: true });
    const r = await A.g.write('u01.nexora', '{"v":2,"by":"laptop"}');
    assert.strictEqual(r.conflict, true);
    assert.strictEqual(r.raw, '{"v":2,"by":"desktop"}');
    assert.strictEqual(S.read('u01.nexora'), '{"v":2,"by":"desktop"}', 'Drive still has the desktop version');
    assert.deepStrictEqual(await A.g.write('u01.nexora', '{"v":3,"by":"laptop"}'), { ok: true }, 'having seen it, the laptop can save');
  });

  await test('check() sees a change from elsewhere and changes nothing until read', async () => {
    assert.deepStrictEqual(await B.g.check('u01.nexora'), { changed: true });
    assert.deepStrictEqual(await B.g.check('u01.nexora'), { changed: true }, 'still unseen');
    assert.strictEqual(await B.g.read('u01.nexora'), '{"v":3,"by":"laptop"}');
    assert.deepStrictEqual(await B.g.check('u01.nexora'), { changed: false });
  });

  await test('offline: saved on this computer, read from it, sent when back', async () => {
    S.offline = true;
    assert.deepStrictEqual(await A.g.write('u01.nexora', '{"v":4,"offline":true}'), { ok: true, pending: true });
    assert.strictEqual(await A.g.read('u01.nexora'), '{"v":4,"offline":true}');
    assert.strictEqual(A.g.status().pending, 1);
    assert.deepStrictEqual(await A.g.check('u01.nexora'), { changed: false, offline: true });
    S.offline = false;
    await A.g.check('u01.nexora');
    assert.strictEqual(S.read('u01.nexora'), '{"v":4,"offline":true}');
    assert.strictEqual(A.g.status().pending, 0);
  });

  await test('offline save meets a newer copy: Drive wins here, this one is kept, nothing lost', async () => {
    await B.g.read('u01.nexora');
    S.offline = true;
    await A.g.write('u01.nexora', '{"v":5,"laptop-offline":true}');
    S.offline = false;
    await B.g.write('u01.nexora', '{"v":5,"desktop":true}');
    await A.g.check('u01.nexora');
    assert.deepStrictEqual(A.kept.map(k => k.text), ['{"v":5,"laptop-offline":true}']);
    assert.strictEqual(S.read('u01.nexora'), '{"v":5,"desktop":true}');
    assert.strictEqual(await A.g.read('u01.nexora'), '{"v":5,"desktop":true}');
  });

  await test('profile list: a profile added on each device keeps both', async () => {
    const list = ps => JSON.stringify({ format: 'nexora-profiles', version: 1, profiles: ps });
    await A.g.writeProfiles(list([{ id: 'u1', name: 'Alex' }]));
    await B.g.read('profiles.json');
    await A.g.writeProfiles(list([{ id: 'u1', name: 'Alex' }, { id: 'u2', name: 'Sam' }]));
    const r = await B.g.writeProfiles(list([{ id: 'u1', name: 'Alex' }, { id: 'u3', name: 'Kim' }]));
    assert.deepStrictEqual(JSON.parse(r.merged).profiles.map(p => p.id), ['u1', 'u2', 'u3']);
    assert.deepStrictEqual(JSON.parse(S.read('profiles.json')).profiles.map(p => p.id), ['u1', 'u2', 'u3']);
  });

  await test('profile list merge: removed stays removed, edits on both sides both survive', () => {
    const L = ps => JSON.stringify({ profiles: ps });
    const base = L([{ id: 'a', name: 'A', color: 'blue' }, { id: 'b', name: 'B' }]);
    const mine = L([{ id: 'a', name: 'Alexandra', color: 'blue' }]);                 // renamed a, removed b
    const theirs = L([{ id: 'a', name: 'A', color: 'mint' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }]);
    assert.deepStrictEqual(JSON.parse(mergeLists(base, mine, theirs)).profiles,
      [{ id: 'a', name: 'Alexandra', color: 'mint' }, { id: 'c', name: 'C' }]);
    const edited = L([{ id: 'b', name: 'B, renamed' }]);                              // b edited there after being removed here
    assert.deepStrictEqual(JSON.parse(mergeLists(base, L([]), edited)).profiles.map(p => p.id), ['b']);
  });

  await test('removing a file takes it off Drive and off this computer', async () => {
    await A.g.write('u09.nexora', '{"x":1}');
    assert.strictEqual(await A.g.remove('u09.nexora'), true);
    assert.strictEqual(S.read('u09.nexora'), null);
    assert.ok(!fs.existsSync(A.g.mirrorPath('u09.nexora')));
  });

  await test('cancelled, refused or without the Drive permission: nothing is kept', async () => {
    const C = device('cancel', { openBrowser: () => setTimeout(() => C.g.cancelSignIn(), 50) });
    await assert.rejects(C.g.signIn(), e => e.code === 'cancelled');
    S.deny = true;
    const D = device('deny');
    await assert.rejects(D.g.signIn(), e => e.code === 'denied');
    S.deny = false; S.noDrive = true;
    const before = S.revoked.length;
    await assert.rejects(D.g.signIn(), e => e.code === 'no_drive_scope');
    assert.strictEqual(S.revoked.length, before + 1, 'the partial permission is given back');
    assert.strictEqual(D.g.status().signedIn, false);
    S.noDrive = false;
    const T = device('slow', { openBrowser: () => {}, timeoutMs: 200 });
    await assert.rejects(T.g.signIn(), e => e.code === 'timeout');
  });

  await test('a revoked sign-in: the copy here still opens, sign in again to sync', async () => {
    S.revokeAll();
    const r = await B.g.read('u01.nexora');
    assert.strictEqual(r, '{"v":5,"desktop":true}', 'from this computer');
    assert.strictEqual(B.g.status().signedIn, false);
    assert.strictEqual(B.store.t, null, 'the dead token is dropped');
    assert.deepStrictEqual(await B.g.write('u01.nexora', '{"v":6}'), { ok: true, pending: true });
    await B.g.signIn();
    await B.g.check('u01.nexora');
    assert.strictEqual(S.read('u01.nexora'), '{"v":6}');
  });

  await test('the sign-in is handed out to be kept, back after a restart, refused once revoked', async () => {
    const H = device('handback');
    await H.g.signIn();
    const t = H.g.exportToken();
    assert.ok(t && t.startsWith('rt-'));
    const again = () => createGoogle({ clientId: S.clientId, clientSecret: S.clientSecret, dir: H.dir, openBrowser: approve,
      endpoints: { auth: `${S.base}/auth`, token: `${S.base}/token`, revoke: `${S.base}/revoke`, drive: `${S.base}/drive/v3`, upload: `${S.base}/upload/drive/v3` },
      tokenStore: { load: () => null, save: () => {}, clear: () => {} } });
    const R = again();                                    // a restart: the account is known, the sign-in isn't
    assert.strictEqual(R.status().signedIn, false);
    assert.ok(R.status().account);
    assert.deepStrictEqual(await R.useToken(t), { ok: true });
    assert.strictEqual(R.status().signedIn, true);
    await R.write('u07.nexora', '{"after":"restart"}');
    assert.strictEqual(S.read('u07.nexora'), '{"after":"restart"}');
    S.revokeAll();
    const R2 = again();
    assert.deepStrictEqual(await R2.useToken(t), { ok: false, reauth: true });
    assert.strictEqual(R2.status().signedIn, false);
  });

  await test('sign-out: refused while saves wait, then revokes and clears this computer', async () => {
    await A.g.signIn();                                   // the revoke above signed every device out
    await A.g.read('u01.nexora');
    S.offline = true;
    await A.g.write('u01.nexora', '{"v":7}');
    S.offline = false;
    assert.deepStrictEqual(await A.g.signOut(), { ok: false, pending: true });
    await A.g.check('u01.nexora');
    const mirror = path.dirname(A.g.mirrorPath('u01.nexora'));
    assert.deepStrictEqual(await A.g.signOut(), { ok: true });
    assert.strictEqual(A.store.t, null);
    assert.ok(!fs.existsSync(mirror));
    assert.strictEqual(A.g.status().account, null);
    assert.strictEqual(S.read('u01.nexora'), '{"v":7}', 'Drive keeps the data');
  });

  await S.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const [r, n, e] of results) console.log(`${r === 'ok' ? '  ok  ' : 'FAIL  '} ${n}${e ? '\n' + e : ''}`);
  const failed = results.filter(r => r[0] !== 'ok').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
