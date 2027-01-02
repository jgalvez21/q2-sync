// A Firefox window of its own for the Q2's sign-in, with a new profile that goes afterwards. A sign-in
// copied from the Firefox someone uses every day stops working on the Q2, most likely because that Firefox goes on
// renewing it; nothing renews this one but the Q2.
'use strict';
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PREFIX = 'q2sync-signin-';
// Straight to the page: no welcome tabs, no question about the default browser, and nothing saved
const PREFS = { 'browser.aboutwelcome.enabled': false, 'browser.shell.checkDefaultBrowser': false, 'startup.homepage_welcome_url': '',
  'browser.startup.homepage_override.mstone': 'ignore', 'datareporting.policy.dataSubmissionEnabled': false,
  'signon.rememberSignons': false, 'browser.sessionstore.resume_from_crash': false };

// Where the profile can be: Ubuntu's snap only reads its own folder, and what the Microsoft Store's
// Firefox writes in AppData ends somewhere else, so on Windows it's the user's folder.
function base({ platform = process.platform, home = os.homedir(), exists = fs.existsSync } = {}) {
  if (platform === 'win32') return home;
  return exists('/snap/bin/firefox') || exists(path.join(home, 'snap/firefox')) ? path.join(home, 'snap/firefox/common') : os.tmpdir();
}

const wait = ms => new Promise(r => setTimeout(r, ms));
const quote = s => `'${s.replace(/'/g, "''")}'`;
const powershell = script => ['-NoProfile', '-NonInteractive', '-Command', script];

// Profiles a Q2 Sync that ended badly left: each has a sign-in.
function clearOld(dir = base()) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names) if (n.startsWith(PREFIX)) { try { fs.rmSync(path.join(dir, n), { recursive: true, force: true }); } catch { } }
}

// Opens url there: {folders, closed(), close(), wipe()}, or null when Firefox can't be opened. folders is
// for signin.js, closed says whether the window is gone, close ends that Firefox and wipe deletes its profile.
async function open(url, { dir = base(), command = process.env.Q2SYNC_FIREFOX || 'firefox' } = {}) {
  clearOld(dir);
  fs.mkdirSync(dir, { recursive: true });
  const parent = fs.mkdtempSync(path.join(dir, PREFIX)), profile = path.join(parent, 'profile');
  const wipe = () => fs.promises.rm(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }).catch(() => {});
  fs.mkdirSync(profile);
  fs.writeFileSync(path.join(profile, 'user.js'), Object.entries(PREFS).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});\n`).join(''));
  const args = ['-no-remote', '-profile', profile, url];
  const WIN = process.platform === 'win32';
  // On Windows "start" finds Firefox as Run does, and -wait-for-browser keeps what it starts until the window closes
  const child = WIN
    ? spawn('powershell.exe', powershell(`$ErrorActionPreference='Stop'; $p = Start-Process ${quote(command)} -PassThru -ArgumentList ${['-wait-for-browser', ...args].map(a => quote(/\s/.test(a) ? `"${a}"` : a)).join(',')}; $p.WaitForExit()`), { windowsHide: true, stdio: 'ignore' })
    : spawn(command, args, { detached: true, stdio: 'ignore' });
  let ended = false;
  const over = new Promise(r => { child.on('error', () => { ended = true; r(); }); child.on('exit', () => { ended = true; r(); }); });
  const kill = signal => { try { process.kill(-child.pid, signal); } catch { } };      // the snap's or a script's Firefox too
  const close = async () => {
    if (WIN) {
      // The one window asked to close, then what's left of it, known by the profile it was opened with
      const mine = `Get-CimInstance Win32_Process | Where-Object { $_.Name -notlike 'powershell*' -and $_.CommandLine -like ${quote(`*${path.basename(parent)}*`)} }`;
      await new Promise(r => execFile('powershell.exe', powershell(`${mine} | ForEach-Object { $null = (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).CloseMainWindow() }; for ($i = 0; $i -lt 20 -and (${mine}); $i++) { Start-Sleep -Milliseconds 250 }; ${mine} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`), { windowsHide: true, timeout: 30000 }, r));
      if (!ended) child.kill();
    } else {
      if (!ended) { kill('SIGTERM'); await Promise.race([over, wait(8000)]); }
      if (child.pid) kill('SIGKILL');
    }
  };
  // It opened once its profile has cookies.sqlite; the snap's first start can take long
  for (let n = 0; n < 300 && !ended && !fs.existsSync(path.join(profile, 'cookies.sqlite')); n++) await wait(200);
  if (!fs.existsSync(path.join(profile, 'cookies.sqlite'))) { await close(); await wipe(); return null; }
  return { folders: [parent], closed: () => ended, close, wipe };
}

module.exports = { open, base, clearOld };
