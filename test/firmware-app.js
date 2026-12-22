// Q2 Sync itself putting Q2 Pod's update on a card, with a pretend GitHub: a good one, a damaged one,
// stopped midway and offline.
//   node test/firmware-app.js APP SCREENSHOTS_DIR CARD      (E: on Windows, a folder in /mnt on Linux)
// UPDATE=2.0.7:FILE uses that update.tar instead of a small made-up one.
'use strict';
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright-core');
const { makeUpdate, release } = require('./fake-firmware');

const [exe, shots, card] = process.argv.slice(2);
const WIN = process.platform === 'win32';
const root = WIN ? card + '\\' : card;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'q2fw-'));
const [version, file] = process.env.UPDATE ? process.env.UPDATE.split(':') : ['2.0.7', path.join(work, 'served.tar')];
if (!process.env.UPDATE) fs.writeFileSync(file, makeUpdate('V2070'));
const tar = fs.readFileSync(file);
const bad = path.join(work, 'bad.tar');
fs.writeFileSync(bad, Buffer.concat([tar.subarray(0, -9000), Buffer.alloc(9000, 5)]));
const update = path.join(root, 'update.tar');

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  fs.rmSync(update, { force: true });
  fs.rmSync(path.join(root, '.q2sync'), { recursive: true, force: true });      // windows-card.js leaves the disk as a USB drive
  const cfg = path.join(work, 'cfg');
  fs.mkdirSync(cfg);
  fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify({ source: work, ytmAuto: false }));
  const env = { ...process.env };
  if (!WIN) {   // a card for lsblk to show; not removable, so it isn't listed before the pretend GitHub is in place
    // Looks are slow, as Windows' are, above all the first: it mustn't undo the one that finds the card
    const tree = { blockdevices: [{ name: 'sdz', path: '/dev/sdz', type: 'disk', size: 1e9, rm: false, children: [{ name: 'sdz1', path: '/dev/sdz1', type: 'part', size: 1e9, fstype: 'exfat', label: 'Q2', uuid: 'TEST-CARD', mountpoints: [root] }] }] };
    fs.writeFileSync(path.join(work, 'lsblk'), `#!/bin/sh\n[ -e '${work}/looked' ] || { touch '${work}/looked'; sleep 3; }\nsleep 1\necho '${JSON.stringify(tree)}'\n`, { mode: 0o755 });
    env.PATH = work + ':' + env.PATH;
  }
  const app = await _electron.launch({ executablePath: exe, args: [`--user-data-dir=${cfg}`, ...(process.getuid && process.getuid() === 0 ? ['--no-sandbox'] : [])], env });
  const page = await app.firstWindow();
  page.on('pageerror', e => { console.error(e); process.exit(1); });

  await app.evaluate((_e, o) => {
    global.pretend = { serve: null, slow: false, offline: true };
    global.fetch = async (url, { signal } = {}) => {
      if (global.pretend.offline) throw new TypeError('fetch failed');
      if (String(url).startsWith('https://api.github.com/repos/DiamondBond/q2-pod/')) return Response.json(o.release);
      if (url !== `https://github.com/DiamondBond/q2-pod/releases/download/${o.version}/update.tar`) throw new Error(url);
      const all = Buffer.from(global.pretend.serve, 'base64');
      return { ok: true, body: (async function* () {
        for (let at = 0; at < all.length; at += 1 << 20) {
          while (global.pretend.slow && at >= 3 << 20 && !signal.aborted) await new Promise(r => setTimeout(r, 50));      // stays there until stopped
          signal.throwIfAborted();
          yield all.subarray(at, at + (1 << 20));
        }
      })() };
    };
  }, { version, release: release(version, tar) });
  const pretend = o => app.evaluate((_e, x) => Object.assign(global.pretend, x), o);
  const title = t => page.waitForFunction(x => document.getElementById('fwTitle').textContent.includes(x), t, { timeout: 30000 })
    .catch(async e => { console.error(`wanted "${t}":`, await page.evaluate(() => ['fwTitle', 'fwDesc', 'driveSelect', 'status', 'toastText'].map(i => document.getElementById(i).value || document.getElementById(i).textContent))); throw e; });
  const idle = () => page.waitForFunction(() => document.getElementById('stopBtn').classList.contains('hidden'), null, { timeout: 60000 });
  const shot = async n => { await page.waitForTimeout(300); await page.locator('#fwCard').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(shots, `firmware-${n}.png`) }); };
  const left = () => fs.readdirSync(root).filter(n => /update/.test(n));

  await page.evaluate(() => document.getElementById('allDrives').click());
  // Other disks may be listed with it (GitHub's Windows has a D:)
  const letter = WIN ? card : 'TEST-CARD';
  await page.waitForFunction(l => [...document.querySelectorAll('#driveSelect option')].some(o => o.value === l), letter, { timeout: 30000 });
  await page.evaluate(l => { const s = document.getElementById('driveSelect'); s.value = l; s.dispatchEvent(new Event('change')); }, letter);
  if (!WIN) await page.click('#nav [data-view=firmware]');

  await title('Couldn’t check');
  await shot('offline');
  await pretend({ offline: false, serve: fs.readFileSync(bad).toString('base64') });
  await page.click('#fwBtn');
  await title(`Q2 Pod ${version} is the latest`);
  await shot('new');

  await page.click('#fwBtn');
  await page.waitForFunction(() => document.getElementById('toast').classList.contains('error'), null, { timeout: 60000 });
  assert.match(await page.textContent('#toastText'), /damaged/);
  assert.deepEqual(left(), []);
  await idle();

  await pretend({ serve: tar.toString('base64'), slow: true });
  await page.click('#fwBtn');
  await page.waitForFunction(() => /MB of/.test(document.getElementById('actMeta').textContent), null, { timeout: 30000 });
  assert.equal(await page.isDisabled('#syncBtn'), true);
  await page.evaluate(() => refreshDrives());      // a device plugged in meanwhile
  await page.waitForTimeout(500);
  assert.doesNotMatch(await page.textContent('#fwTitle'), /Don’t install/);
  await shot('downloading');
  await page.click('#stopBtn');
  await idle();
  assert.match(await page.textContent('#status'), /Stopped/);
  assert.deepEqual(left(), []);

  await pretend({ slow: false });
  await page.click('#fwBtn');
  await title(`The update to Q2 Pod ${version} is on the card`);
  await shot('ready');
  assert.ok(fs.readFileSync(update).equals(tar));
  assert.deepEqual(left(), ['update.tar']);

  // Changed on the card afterwards: noticed, and replaced
  const f = fs.openSync(update, 'r+');
  fs.writeSync(f, 'X', 5 << 20); fs.closeSync(f);
  await page.evaluate(() => refreshDrives());
  await title('Don’t install');
  assert.match(await page.textContent('#fwDesc'), /damaged or was changed/);
  assert.equal(await page.isVisible('#activity'), false);
  await shot('changed');
  await page.click('#fwBtn');
  await title('is on the card');
  assert.ok(fs.readFileSync(update).equals(tar));

  // A USB drive isn't the Q2's card: no update there
  await page.evaluate(async () => { const d = chosen(); await window.q2.setKind(d.letter, 'usb'); await refreshDrives(); });
  await page.waitForFunction(() => document.getElementById('fwBtn').classList.contains('hidden'));
  assert.match((await page.evaluate(() => window.q2.fwInstall(chosen().letter))).error, /no card/);
  await app.close();
  console.log('OK');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
