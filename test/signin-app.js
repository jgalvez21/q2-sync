// Q2 Sync itself signing the card in from a pretend Firefox window of its own, with made-up cookies.
//   node test/signin-app.js APP SCREENSHOTS_DIR CARD      (E: on Windows, a folder in /mnt on Linux)
'use strict';
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright-core');
const { firefox, login, menu } = require('./fake-firefox');

const [exe, shots, card] = process.argv.slice(2);
const WIN = process.platform === 'win32';
const root = WIN ? card + '\\' : card;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'q2login-'));
const fake = path.join(work, 'fake'), sign = who => (who ? fs.writeFileSync(fake + '.login', who) : fs.rmSync(fake + '.login', { force: true }));
const windows = () => { try { return fs.readFileSync(fake + '.opened', 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } };
const on = n => fs.existsSync(path.join(root, '.ytmusic', n));

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  fs.rmSync(path.join(root, '.ytmusic'), { recursive: true, force: true });
  await require('../ytmusic-core').install(root);
  fs.rmSync(path.join(root, '.youtube'), { recursive: true, force: true });
  fs.mkdirSync(path.join(root, '.youtube')); fs.writeFileSync(path.join(root, '.youtube/q2-youtube'), 'pretend');
  const cfg = path.join(work, 'cfg'), roaming = path.join(work, 'Roaming');
  fs.mkdirSync(cfg);
  fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify({ source: work, ytmAuto: false, allDrives: true }));
  const env = { ...process.env, FAKE_FIREFOX: fake };
  if (WIN) {
    fs.writeFileSync(path.join(work, 'firefox.cmd'), `@"${process.execPath}" "${path.join(__dirname, 'fake-firefox.js')}" %*\r\n`);
    env.Q2SYNC_FIREFOX = path.join(work, 'firefox.cmd');      // Windows finds the installed Firefox before one in PATH
    env.APPDATA = roaming; env.LOCALAPPDATA = path.join(work, 'Local'); fs.mkdirSync(env.LOCALAPPDATA, { recursive: true }); } else {
    const tree = { blockdevices: [{ name: 'sdz', path: '/dev/sdz', type: 'disk', size: 1e9, rm: false, children: [{ name: 'sdz1', path: '/dev/sdz1', type: 'part', size: 1e9, fstype: 'exfat', label: 'Q2', uuid: 'TEST-CARD', mountpoints: [root] }] }] };
    fs.writeFileSync(path.join(work, 'lsblk'), `#!/bin/sh\necho '${JSON.stringify(tree)}'\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(work, 'firefox'), `#!/bin/sh\nexec '${process.execPath}' --no-warnings '${path.join(__dirname, 'fake-firefox.js')}' "$@"\n`, { mode: 0o755 });
    env.PATH = work + ':' + env.PATH; env.XDG_CONFIG_HOME = path.join(work, 'config');
  }
  const everyday = firefox(path.join(...(WIN ? [roaming, 'Mozilla', 'Firefox', 'Profiles'] : [work, 'config/mozilla/firefox']), 'x.default'), login('everyday'));
  const app = await _electron.launch({ executablePath: exe, args: [`--user-data-dir=${cfg}`, ...(process.getuid && process.getuid() === 0 ? ['--no-sandbox'] : [])], env });
  const page = await app.firstWindow();
  page.on('pageerror', e => { console.error(e); process.exit(1); });
  await app.evaluate((_e, answer) => {
    global.fetch = async (url, o) => (String(url).startsWith('https://music.youtube.com/') && o.headers.Cookie.includes('SAPISID=made-up-ana-SAPISID')
      ? new Response(JSON.stringify(answer), { status: 200 }) : new Response('{}', { status: 401 }));
  }, menu('Ana Example'));
  const letter = WIN ? card : 'TEST-CARD';
  await page.waitForFunction(l => [...document.querySelectorAll('#driveSelect option')].some(o => o.value === l), letter, { timeout: 30000 });
  await page.evaluate(l => { const s = document.getElementById('driveSelect'); s.value = l; s.dispatchEvent(new Event('change')); }, letter);
  if (WIN) await page.evaluate(async l => { await window.q2.setKind(l, 'card'); await refreshDrives(); }, letter);
  else await page.click('[data-view=youtube]');
  const button = t => page.waitForFunction(x => document.getElementById('ytmSignInBtn').textContent === x && document.getElementById('ytmSignInBtn').offsetParent, t, { timeout: 30000 });
  const toast = t => page.waitForFunction(x => document.getElementById('toastText').textContent.includes(x), t, { timeout: 30000 });
  const shot = n => page.screenshot({ path: path.join(shots, `signin-${n}.png`) });

  // An older app at the root, and the new one unzipped by hand in a folder the Q2 never looks in
  const stray = path.join(root, 'Q2-YouTube-Music-1.3-microSD');
  fs.cpSync(path.join(root, '.ytmusic'), path.join(stray, '.ytmusic'), { recursive: true });
  assert.match(await page.textContent('#ytmTitle'), /^YouTube Music 1\.7\.4 · /);
  const versions = require('../ytmusic/versions.json').app;
  assert.equal(versions.older.includes(versions.program), false);
  const r = await page.evaluate(() => window.q2.ytmInstall(chosen().letter));
  assert.deepEqual(r, { installed: true, version: versions.version, copies: 1 });
  assert.equal(fs.existsSync(stray), false);

  const waiting = () => page.waitForFunction(() => /goes on by itself/.test(document.getElementById('status').textContent), null, { timeout: 60000 });
  // The window and its profile, with the sign-in in it, are gone
  const clean = async () => {
    const dir = path.dirname(windows().at(-1)[windows().at(-1).indexOf('-profile') + 1]);
    for (let n = 0; fs.existsSync(dir) && n < 100; n++) await new Promise(r => setTimeout(r, 200));
    assert.equal(fs.existsSync(dir), false, 'the profile is gone');
  };

  // A Firefox window of its own opens, though the everyday one is signed in, and waiting can be stopped
  await button('Sign in');
  await shot('before');
  await page.click('#ytmSignInBtn');
  await waiting();
  await button('Stop waiting');
  await shot('waiting');
  assert.equal(windows()[0].at(-1), 'https://music.youtube.com');
  await page.click('#ytmSignInBtn');
  await button('Sign in');
  assert.equal(on('cookies.txt'), false);
  await clean();

  // Closing it without signing in
  await page.click('#ytmSignInBtn');
  await waiting();
  sign('close');
  await toast('the Firefox window was closed before signing in');
  await button('Sign in');
  await clean();
  sign('');

  // Signing in there is enough
  await page.click('#ytmSignInBtn');
  await waiting();
  sign('ana');
  await toast('Signed in as Ana Example');
  await button('Sign in again');
  await clean();
  assert.match(fs.readFileSync(path.join(root, '.ytmusic/cookies.txt'), 'utf8'), /made-up-ana-SID[^]*made-up-ana-LOGIN_INFO[^]*made-up-ana-SIDTS/, 'the whole sign-in');
  assert.ok(on('cookies.txt') && on('../.youtube/cookies.txt'));
  assert.match(await page.textContent('#ytmDesc'), /Your sign-in is on the card.*open YouTube Music and then YouTube\./);
  assert.equal((await page.content()).includes('made-up-ana'), false, 'the window never has the cookies');
  await shot('done');

  // The Q2 took it; signing in again replaces it
  fs.rmSync(path.join(root, '.ytmusic/cookies.txt')); fs.writeFileSync(path.join(root, '.ytmusic/auth.json'), '{}');
  await page.evaluate(() => refreshYtm());
  await button('Sign in again');
  await page.click('#ytmSignInBtn');
  // Not by the window's text: YouTube's sign-in is still waiting there, so it says the same before
  for (let n = 0; on('auth.json') && n < 300; n++) await new Promise(r => setTimeout(r, 200));
  assert.equal(on('auth.json'), false);
  assert.ok(on('cookies.txt'));
  await button('Sign in again');
  await clean();
  // Closing Q2 Sync meanwhile closes that Firefox too
  sign('');
  await page.click('#ytmSignInBtn');
  await waiting();
  await page.evaluate(() => window.close()).catch(() => {});
  await clean();
  for (const n of ['.ytmusic', '.youtube']) fs.rmSync(path.join(root, n), { recursive: true, force: true });
  await app.close().catch(() => {});
  everyday.close();
  console.log('OK');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
