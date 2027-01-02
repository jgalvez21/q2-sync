'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const signin = require('../signin');
const { firefox, login, menu } = require('./fake-firefox');

const place = t => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'q2signintest-')), open = [];
  t.after(() => { for (const f of open) f.close(); fs.rmSync(d, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(d, 'card/.ytmusic'), { recursive: true });
  fs.writeFileSync(path.join(d, 'card/.ytmusic/q2app'), '');
  return { card: path.join(d, 'card'), folders: [path.join(d, 'none'), path.join(d, 'ff')], has: n => fs.existsSync(path.join(d, 'card/.ytmusic', n)),
    read: n => fs.readFileSync(path.join(d, 'card/.ytmusic', n), 'utf8'), profile: (n, ...a) => { const f = firefox(path.join(d, 'ff', n), ...a); open.push(f); return f; } };
};
// YouTube Music, which knows these people. asked: the headers of each question.
const music = (people, asked = []) => async (url, o) => {
  asked.push(o.headers);
  const who = people.find(p => o.headers.Cookie.includes(`SAPISID=made-up-${p}-SAPISID`));
  return new Response(JSON.stringify(menu(who)), { status: 200 });
};

test('takes only YouTube’s cookies, from an open Firefox, and leaves them as the Q2 reads them', async t => {
  const p = place(t), asked = [];
  p.profile('a.default-release', [...login('ana'), { name: 'SID', value: 'google', host: '.google.com' }, { name: 'x', value: 'other', host: '.notyoutube.com' },
    { name: 'OLD', value: 'expired', expiry: Date.now() - 1000 }, { name: 'EMBED', value: 'part', origin: '^partitionKey=%28https%2Cexample.com%29' }]);
  fs.writeFileSync(path.join(p.card, '.ytmusic/auth.json'), '{"cookie":"before"}');
  assert.deepEqual(signin.onCard(p.card), { 'YouTube Music': 'in' });
  assert.deepEqual(await signin.signIn(p.card, { folders: p.folders, fetchImpl: music(['ana'], asked) }), { done: true, name: 'ana', apps: ['YouTube Music'] });
  const lines = p.read('cookies.txt').trim().split('\n');
  assert.equal(lines[0], '# Netscape HTTP Cookie File');
  assert.deepEqual(lines.slice(1).map(l => l.split('\t').length), [7, 7, 7, 7]);
  assert.deepEqual(lines.slice(1).map(l => l.split('\t')[5]).sort(), ['LOGIN_INFO', 'SAPISID', 'SID', '__Secure-3PAPISID']);
  assert.ok(Number(lines[1].split('\t')[4]) < 1e11, 'expiry in seconds');
  assert.equal(p.has('auth.json'), false);
  assert.equal(p.has('cookies.txt.tmp'), false);
  assert.deepEqual(signin.onCard(p.card), { 'YouTube Music': 'waiting' });
  assert.match(asked[0].Authorization, /^SAPISIDHASH \d{10}_[0-9a-f]{40} SAPISID3PHASH \d{10}_[0-9a-f]{40}$/);
});

test('an older Firefox, whose dates are in seconds', async t => {
  const p = place(t);
  p.profile('a', [...login('ana'), { name: 'OLD', value: 'x', expiry: Date.now() - 5000 }], 15);
  assert.equal((await signin.sessions(p.folders)).list[0].cookies.length, 4);
});

test('the sign-in last used comes first, and a refused one gives way to the next', async t => {
  const p = place(t), asked = [], refused = new Set();
  p.profile('a', login('ana', { used: Date.now() - 1e6 }));
  p.profile('b', [...login('old', { used: Date.now() - 2e6 }), ...login('box', { origin: '^userContextId=2' })]);
  const o = { folders: p.folders, refused, fetchImpl: music(['ana'], asked) };
  assert.equal((await signin.signIn(p.card, o)).name, 'ana');
  assert.equal(asked.length, 2);
  assert.match(asked[0].Cookie, /made-up-box/);
  await signin.signIn(p.card, o);
  assert.equal(asked.length, 3, 'the refused one isn’t asked about again');
});

test('nobody signed in changes nothing on the card, and signing in is seen', async t => {
  const p = place(t), o = { folders: p.folders, refused: new Set(), fetchImpl: music(['ana']) };
  assert.deepEqual(await signin.signIn(p.card, o), { done: false, firefox: false, unread: null });
  const f = p.profile('a', login('gone'));
  fs.writeFileSync(path.join(p.card, '.ytmusic/auth.json'), 'before');
  assert.deepEqual(await signin.signIn(p.card, o), { done: false, firefox: true, unread: null });
  assert.equal(p.read('auth.json'), 'before');
  assert.equal(p.has('cookies.txt'), false);
  f.add(login('ana', { origin: '^userContextId=1' }));
  assert.equal((await signin.signIn(p.card, o)).name, 'ana');
});

test('the YouTube app gets it too, in either folder, and only an app that’s there', async t => {
  for (const dir of ['.youtube', '.q2/apps/youtube']) {
    const p = place(t), at = path.join(p.card, dir);
    p.profile('a', login('ana'));
    fs.mkdirSync(path.join(at, 'userdata'), { recursive: true });
    fs.writeFileSync(path.join(at, 'q2-youtube'), ''); fs.writeFileSync(path.join(at, 'userdata/auth.json'), 'before'); fs.writeFileSync(path.join(at, 'userdata/history.json'), 'mine');
    assert.deepEqual(signin.onCard(p.card), { 'YouTube Music': 'out', YouTube: 'in' });
    assert.deepEqual((await signin.signIn(p.card, { folders: p.folders, fetchImpl: music(['ana']) })).apps, ['YouTube Music', 'YouTube']);
    assert.equal(fs.readFileSync(path.join(at, 'cookies.txt'), 'utf8'), p.read('cookies.txt'));
    assert.deepEqual(fs.readdirSync(path.join(at, 'userdata')), ['history.json']);
    assert.deepEqual(signin.onCard(p.card), { 'YouTube Music': 'waiting', YouTube: 'waiting' });
  }
});

test('without internet the Q2 checks it', async t => {
  const p = place(t);
  p.profile('a', login('ana'));
  const r = await signin.signIn(p.card, { folders: p.folders, fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  assert.deepEqual(r, { done: true, name: '', unchecked: true, apps: ['YouTube Music'] });
  assert.ok(p.has('cookies.txt'));
});

test('no copy of the cookies stays on the computer, also when Firefox’s file is damaged', async t => {
  const p = place(t), left = () => fs.readdirSync(os.tmpdir()).filter(n => /^q2signin-/.test(n));
  p.profile('a', login('ana'));
  fs.mkdirSync(path.join(p.folders[1], 'bad'));
  fs.writeFileSync(path.join(p.folders[1], 'bad/cookies.sqlite'), 'not a database at all, but long enough to look at');
  const s = await signin.sessions(p.folders);
  assert.equal(s.list.length, 1);
  assert.ok(s.unread);
  assert.deepEqual(left(), []);
});

test('Firefox’s folders on Windows and Linux', () => {
  assert.equal(signin.profileFolders({ platform: 'win32', env: { APPDATA: 'R', LOCALAPPDATA: 'L' }, home: 'h' })[0], path.join('R', 'Mozilla', 'Firefox', 'Profiles'));
  assert.ok(signin.profileFolders({ platform: 'linux', env: {}, home: '/h' }).includes(path.join('/h', 'snap/firefox/common/.mozilla/firefox')));
});

test('a sign-in still being made isn’t whole', () => {
  const c = (...names) => names.map(name => ({ name, value: 'x' }));
  assert.equal(signin.whole(c('SID', 'SAPISID')), false);
  assert.equal(signin.whole(c('SID', 'SAPISID', 'LOGIN_INFO')), false);
  assert.equal(signin.whole(c('SID', 'SAPISID', 'LOGIN_INFO', '__Secure-1PSIDTS')), true);
});
