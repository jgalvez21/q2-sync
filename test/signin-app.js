// Q2 Sync itself signing the card in from a pretend Firefox, with made-up cookies.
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
  const env = { ...process.env };
  if (WIN) { env.APPDATA = roaming; env.LOCALAPPDATA = path.join(work, 'Local'); fs.mkdirSync(env.LOCALAPPDATA, { recursive: true }); } else {
    const tree = { blockdevices: [{ name: 'sdz', path: '/dev/sdz', type: 'disk', size: 1e9, rm: false, children: [{ name: 'sdz1', path: '/dev/sdz1', type: 'part', size: 1e9, fstype: 'exfat', label: 'Q2', uuid: 'TEST-CARD', mountpoints: [root] }] }] };
    fs.writeFileSync(path.join(work, 'lsblk'), `#!/bin/sh\necho '${JSON.stringify(tree)}'\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(work, 'firefox'), `#!/bin/sh\necho "$1" > '${work}/opened'\n`, { mode: 0o755 });
    env.PATH = work + ':' + env.PATH; env.XDG_CONFIG_HOME = path.join(work, 'config');
  }
  const ff = firefox(path.join(...(WIN ? [roaming, 'Mozilla', 'Firefox', 'Profiles'] : [work, 'config/mozilla/firefox']), 'x.default'));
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
  assert.match(await page.textContent('#ytmTitle'), /^YouTube Music 1\.5\.3 · /);
  const versions = require('../ytmusic/versions.json').app;
  assert.equal(versions.older.includes(versions.program), false);
  const r = await page.evaluate(() => window.q2.ytmInstall(chosen().letter));
  assert.deepEqual(r, { installed: true, version: versions.version, copies: 1 });
  assert.equal(fs.existsSync(stray), false);

  // Nobody signed in to Firefox: it opens there, and waiting can be stopped
  await button('Sign in');
  await shot('before');
  await page.click('#ytmSignInBtn');
  await page.waitForFunction(() => /goes on by itself/.test(document.getElementById('status').textContent), null, { timeout: 30000 });
  await button('Stop waiting');
  await shot('waiting');
  if (!WIN) assert.equal(fs.readFileSync(path.join(work, 'opened'), 'utf8').trim(), 'https://music.youtube.com');
  await page.click('#ytmSignInBtn');
  await button('Sign in');
  assert.equal(on('cookies.txt'), false);

  // Signing in there is enough
  await page.click('#ytmSignInBtn');
  await page.waitForFunction(() => /goes on by itself/.test(document.getElementById('status').textContent), null, { timeout: 30000 });
  ff.add(login('ana'));
  await toast('Signed in as Ana Example');
  await button('Sign in again');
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
  for (let n = 0; on('auth.json') && n < 100; n++) await new Promise(r => setTimeout(r, 200));
  assert.equal(on('auth.json'), false);
  assert.ok(on('cookies.txt'));
  await button('Sign in again');
  for (const n of ['.ytmusic', '.youtube']) fs.rmSync(path.join(root, n), { recursive: true, force: true });
  await app.close();
  ff.close();
  console.log('OK');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
