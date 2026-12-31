// Q2 Sync itself with a pretend GitHub's store: installs, waits, stops, updates and removes on a card.
//   node test/store-app.js APP SCREENSHOTS_DIR CARD      (E: on Windows, a folder in /mnt on Linux)
// REAL=1 looks at the real store instead, and only takes pictures.
'use strict';
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright-core');
const { app: makeApp, theme, fakeStore } = require('./fake-store');

const [exe, shots, card] = process.argv.slice(2);
const WIN = process.platform === 'win32';
const root = WIN ? card + '\\' : card;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'q2store-'));
const read = n => { try { return fs.readFileSync(path.join(root, n), 'utf8'); } catch { return null; } };
const on = n => fs.existsSync(path.join(root, n));

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqGeoBwAChwGAbcXSOgAAAABJRU5ErkJggg==', 'base64');
const gh = fakeStore({
  sources: 'DiamondBond/q2-radio Internet Radio\nhadad95/q2-podcasts Podcasts\njs-surya/q2-vault Vault\njs-surya/q2-snapify Snapify\n[Games]\nCarbon-66/q2-doom Doom\n',
  themes: 'zune  4  3  Zune\ncore  1  6  Core\n', icons: { png, list: `Carbon-66/q2-doom\n${crypto.createHash('sha256').update(png).digest('hex')}\n` },
  releases: {
    'DiamondBond/q2-radio': { tag: 'v1', zip: makeApp('radio', {}, 'name=Internet Radio\n') },
    'hadad95/q2-podcasts': { tag: 'v2', zip: makeApp('podcasts', {}, 'name=Podcasts\nrow=library\n') },
    'js-surya/q2-vault': { tag: 'v3', zip: makeApp('vault', {}, 'name=Vault\nrow=library\n') },
    'js-surya/q2-snapify': { tag: 'v4', zip: makeApp('snapify', {}, 'name=Snapify\nneeds=vault\n') },
    'Carbon-66/q2-doom': { tag: 'v5', zip: makeApp('doom', { '.doom/big.wad': crypto.randomBytes(6 << 20) }, 'name=Doom\nrow=games\nrelocatable=1\n') },
  },
  themeZips: { 'zune-4': theme('zune', '4'), 'core-1': theme('core', '1') },
});
// Every answer it can give, for the app's own fetch
async function answers() {
  const raw = 'https://raw.githubusercontent.com/DiamondBond/', out = {};
  const urls = [raw + 'q2-pod/main/sources.list', raw + 'q2-pod-themes/main/themes.list', raw + 'q2-pod/main/assets/icons/store.list', raw + 'q2-pod/main/assets/icons/store.png',
    ...['zune-4', 'core-1'].flatMap(t => { const id = t.slice(0, -2); return [`${raw}q2-pod-themes/main/screenshots/${id}.png`, `https://api.github.com/repos/DiamondBond/q2-pod-themes/releases/tags/${t}`, `https://github.com/DiamondBond/q2-pod-themes/releases/download/${t}/${id}.zip`]; }),
    ...Object.entries(gh.releases).flatMap(([r, { tag }]) => [`https://api.github.com/repos/${r}/releases/latest`, `https://github.com/${r}/releases/latest`, `https://github.com/${r}/releases/download/${tag}/app.zip`])];
  for (const u of urls) { const r = await gh(u); out[u] = { status: r.status, location: r.headers.get('location'), body: Buffer.from(await r.arrayBuffer()).toString('base64') }; }
  for (const id of ['zune', 'core']) out[`${raw}q2-pod-themes/main/screenshots/${id}.png`].body = png.toString('base64');
  return out;
}

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  for (const n of fs.readdirSync(root)) if (/^\.(q2|q2sync|radio|podcasts|vault|snapify|doom|ytmusic)$/.test(n)) fs.rmSync(path.join(root, n), { recursive: true, force: true });
  // Podcasts is there in an older version, with something of its own
  for (const [n, d] of Object.entries({ '.podcasts/q2-podcasts': 'old', '.podcasts/userdata/shows': 'mine', '.q2/store/apps/podcasts.tag': 'v1' })) { fs.mkdirSync(path.dirname(path.join(root, n)), { recursive: true }); fs.writeFileSync(path.join(root, n), d); }
  const cfg = path.join(work, 'cfg');
  fs.mkdirSync(cfg);
  fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify({ source: work, ytmAuto: false }));
  const env = { ...process.env };
  if (!WIN) {
    const tree = { blockdevices: [{ name: 'sdz', path: '/dev/sdz', type: 'disk', size: 1e9, rm: false, children: [{ name: 'sdz1', path: '/dev/sdz1', type: 'part', size: 1e9, fstype: 'exfat', label: 'Q2', uuid: 'TEST-CARD', mountpoints: [root] }] }] };
    fs.writeFileSync(path.join(work, 'lsblk'), `#!/bin/sh\necho '${JSON.stringify(tree)}'\n`, { mode: 0o755 });
    env.PATH = work + ':' + env.PATH;
  }
  const app = await _electron.launch({ executablePath: exe, args: [`--user-data-dir=${cfg}`, ...(process.getuid && process.getuid() === 0 ? ['--no-sandbox'] : [])], env });
  const page = await app.firstWindow();
  page.on('pageerror', e => { console.error(e); process.exit(1); });
  page.on('console', m => { if (m.type() === 'error') { console.error(m.text()); process.exit(1); } });

  if (!process.env.REAL) await app.evaluate(({ dialog }, o) => {
    global.pretend = { slow: false, offline: true };
    dialog.showMessageBox = async (_w, q) => { global.asked = q.message; return { response: 0 }; };
    global.fetch = async (url, { signal } = {}) => {
      const a = o[String(url)];
      if (global.pretend.offline) throw new TypeError('fetch failed');
      if (!a) return new Response('', { status: 404 });
      const all = Buffer.from(a.body, 'base64');
      if (!/\/download\//.test(url)) return new Response(all.length ? all : null, { status: a.status, headers: a.location ? { location: a.location } : {} });
      return { ok: true, body: (async function* () {
        for (let at = 0; at < all.length; at += 1 << 20) {
          while (global.pretend.slow && at >= 2 << 20 && !signal.aborted) await new Promise(r => setTimeout(r, 50));      // stays there until stopped
          signal.throwIfAborted();
          yield all.subarray(at, at + (1 << 20));
        }
      })() };
    };
  }, await answers());
  const pretend = o => app.evaluate((_e, x) => Object.assign(global.pretend, x), o);
  const shot = async n => { await page.waitForTimeout(500); await page.screenshot({ path: path.join(shots, `store-${n}.png`) }); };
  const view = v => page.click(`${WIN ? '#tabs' : '#nav'} [data-view=${v}]`);
  const text = t => page.waitForFunction(x => document.getElementById('store').innerText.includes(x), t, { timeout: 30000 }).catch(async e => { console.error(`wanted "${t}":`, await page.innerText('#store'), await page.innerText('#status')); throw e; });
  const toast = t => page.waitForFunction(x => document.getElementById('toastText').textContent.includes(x), t, { timeout: 25000 }).catch(async e => { console.error(`wanted "${t}":`, await page.textContent('#toastText')); throw e; });
  const pill = (key, t) => page.waitForFunction(([k, x]) => { const b = document.querySelector(`#store [data-pill="${k}"]`); return b && b.textContent === x; }, [key, t], { timeout: 25000 }).catch(async e => { console.error(`wanted ${key} "${t}":`, await page.innerText('#store')); throw e; });
  const press = key => page.click(`#store [data-pill="${key}"]`);
  const idle = () => page.waitForFunction(() => document.getElementById('stopBtn').classList.contains('hidden'), null, { timeout: 25000 });

  if (process.env.REAL) {
    await page.waitForTimeout(1500);
    for (const v of ['discover', 'apps', 'games', 'themes', 'installed']) { await view(v); await page.waitForTimeout(v === 'themes' ? 9000 : 4000); await shot('real-' + v); }
    await app.close();
    process.exit(0);
  }

  // Without a card and without internet: it can be looked at, not installed from
  await view('discover');
  await text('Connect your Q2 to install');
  await text('Couldn’t reach GitHub');
  assert.equal(await page.isDisabled('#store [data-pill=ytmusic]'), true);
  await shot('offline');
  await page.evaluate(() => { document.getElementById('allDrives').click(); });
  const letter = WIN ? card : 'TEST-CARD';
  await page.waitForFunction(l => [...document.querySelectorAll('#driveSelect option')].some(o => o.value === l), letter, { timeout: 30000 });
  await page.evaluate(l => { const s = document.getElementById('driveSelect'); s.value = l; s.dispatchEvent(new Event('change')); }, letter);
  if (WIN) await page.evaluate(async l => { await window.q2.setKind(l, 'card'); await refreshDrives(); }, letter);
  await pretend({ offline: false });
  await page.click('#store .s-note .btn');
  await pill('radio', 'Install');
  await page.waitForFunction(() => !document.querySelector('#store .s-connect'));
  await pill('podcasts', 'Update');
  await page.waitForFunction(() => document.querySelector('.s-badge:not(.hidden)')?.textContent === '1');
  await shot('discover');

  // Three at once: one goes, the others wait, and one of them is taken out
  await pretend({ slow: true });
  await press('doom');
  await page.waitForFunction(() => /Downloading \d+%/.test(document.querySelector('#store [data-line=doom]').textContent), null, { timeout: 30000 });
  await press('radio'); await press('podcasts');
  assert.equal(await page.textContent('#store [data-line=podcasts]'), 'Waiting…');
  assert.equal(await page.isDisabled('#storeEject'), true);
  await shot('installing');
  await press('radio');
  await pill('radio', 'Install');
  await press('doom');
  await pill('doom', 'Install');
  await toast('Podcasts is up to date');
  await idle();
  assert.equal(on('.doom'), false);
  assert.equal(on('.radio'), false);
  assert.equal(read('.podcasts/q2-podcasts'), 'program of podcasts');
  assert.equal(read('.podcasts/userdata/shows'), 'mine');
  assert.equal(read('.q2/store/apps/podcasts.tag'), 'v2');
  await page.waitForFunction(() => !document.querySelector('.s-badge:not(.hidden)'));

  // Stop is for all of them
  await press('doom');
  await page.waitForFunction(() => /Downloading \d+%/.test(document.querySelector('#store [data-line=doom]').textContent), null, { timeout: 30000 });
  await press('radio');
  await page.click('#stopBtn');
  await idle();
  await pill('radio', 'Install');
  assert.equal(on('.radio') || on('.doom') || on('.q2/store/staging'), false);

  await pretend({ slow: false });
  await press('doom');
  await toast('Doom is on your Q2. Find it in Library → Games → Doom.');
  await pill('doom', 'Installed');
  assert.equal(fs.statSync(path.join(root, '.doom/big.wad')).size, 6 << 20);
  await shot('done');

  // Snapify needs Vault, which follows it
  await page.fill('#storeSearch', 'snap');
  await press('snapify');
  await toast('Vault is on your Q2');
  await idle();
  assert.equal(read('.q2/store/apps/vault.tag'), 'v3');

  await view('themes');
  await press('t:zune');
  await toast('Zune is on your Q2. Choose it in System settings → Appearance → Theme.');
  assert.match(read('.q2/themes/zune/theme.txt'), /version 4/);
  // One for newer firmware says so; and one that comes out later appears by itself
  await press('t:core');
  await toast('It needs Q2 Pod 2.1.3 or later.');
  assert.match(read('.q2/themes/core/theme.txt'), /version 1/);
  await app.evaluate(() => {
    const was = global.fetch, now = Date.now;
    Date.now = () => now() + 11 * 60000;
    global.fetch = async (url, o) => (/themes\.list$/.test(url) ? new Response('zune  4  3  Zune\ncore  1  6  Core\nfresh  1  7  Fresh\n') : was(url, o));
  });
  await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 11 * 60000; window.dispatchEvent(new Event('focus')); });
  await pill('t:fresh', 'Install');
  await shot('themes');
  await idle();

  await view('installed');
  await text('Doom');
  await shot('installed');
  await page.click('#store .s-open[aria-label^=Doom]');
  await text('Safety');
  await shot('detail');
  await page.click('#store [data-remove]');
  if (!WIN) { await page.waitForSelector('#sheet:not(.hidden)'); await shot('remove'); await page.click('#sheetButtons .btn:first-child'); }
  await toast('Doom was removed');
  assert.equal(on('.doom'), false);
  assert.equal(on('.q2/store/apps/doom.tag'), false);
  await pill('doom', 'Install');

  // Another way to the same YouTube Music that Q2 Sync installs
  await view('sync');
  assert.equal(await page.isVisible('#deviceCard'), true);
  assert.equal(await page.isVisible('#store'), false);
  assert.equal(await page.isVisible('#syncBtn'), true);
  await view('discover');
  await press('ytmusic');
  await pill('ytmusic', 'Installed');
  assert.ok(on('.ytmusic/q2-ytmusic'));
  await idle();
  // A USB drive isn't the Q2's card
  await page.evaluate(async () => { await window.q2.setKind(chosen().letter, 'usb'); await refreshDrives(); });
  await text('isn’t your Q2’s card');
  assert.match((await page.evaluate(() => window.q2.storeInstall(chosen().letter, 'radio'))).error, /no Q2 card/);
  await page.evaluate(async () => { await window.q2.setKind(chosen().letter, 'card'); });
  await app.close();
  console.log('OK');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
