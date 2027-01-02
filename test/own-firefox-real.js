// The Q2's own Firefox window with the real Firefox of this computer: it opens YouTube Music, its cookies can
// be read while it's open, and closing it leaves no Firefox and no profile. Nobody signs in.
//   node test/own-firefox-real.js [COMMAND]
'use strict';
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const own = require('../own-firefox');
const { rowsOf, sessions, MUSIC } = require('../signin');

const wait = ms => new Promise(r => setTimeout(r, ms));
const running = name => (process.platform === 'win32'
  ? execFileSync('powershell.exe', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process -Filter "Name='firefox.exe'" | Where-Object { $_.CommandLine -like '*${name}*' }).Count`]).toString().trim()
  : execFileSync('sh', ['-c', 'ps -eo args | grep -c "[-]profile.*$0" || true', name]).toString().trim());

let f = null;
(async () => {
  for (const by of ['us', 'hand']) {
    const t = Date.now();
    f = await own.open(MUSIC, { command: process.argv[2] || 'firefox' });
    assert.ok(f, 'Firefox opens');
    const dir = f.folders[0], name = path.basename(dir);
    console.log(`open after ${Date.now() - t} ms in ${path.dirname(dir)}`);
    let names = [];
    for (let n = 0; n < 60 && !names.length; n++) { await wait(1000); names = (await rowsOf(path.join(dir, 'profile/cookies.sqlite'))).map(r => r.name); }
    console.log(`cookies after ${Date.now() - t} ms:`, names.join(' '));
    assert.ok(names.length, 'YouTube’s cookies can be read while it’s open');
    assert.deepEqual((await sessions(f.folders)).list, [], 'nobody is signed in there');
    assert.equal(f.closed(), false);
    assert.notEqual(running(name), '0');
    if (by === 'hand') {      // someone closes the window
      if (process.platform === 'win32') execFileSync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='firefox.exe'" | Where-Object { $_.CommandLine -like '*${name}*' } | ForEach-Object { $null = (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).CloseMainWindow() }`]);
      else execFileSync('pkill', ['-TERM', '-f', `profile.*${name}`]);
      for (let n = 0; n < 60 && !f.closed(); n++) await wait(500);
      assert.equal(f.closed(), true, 'the window gone is seen');
    }
    const c = Date.now();
    await f.close();
    await f.wipe();
    console.log(`closed by ${by} in ${Date.now() - c} ms`);
    assert.equal(running(name), '0');
    assert.equal(fs.existsSync(dir), false);
  }
  console.log('OK');
  process.exit(0);
})().catch(async e => { console.error(e); if (f) { await f.close(); await f.wipe(); } process.exit(1); });
