const $ = id => document.getElementById(id);
let settings = {};
let drives = [];
// What each device shows, by its letter: {on, status, act: {title, file, meta, pct}, summary, errors}. A card
// and an iPhone can sync at once; the window shows the chosen one's.
const runs = {};
const runOf = letter => runs[letter] || (runs[letter] = { on: false, status: 'Ready', act: null, summary: null, errors: null });
const current = () => runOf($('driveSelect').value);
const running = () => current().on;
const anyRunning = () => Object.values(runs).some(r => r.on);
const LINUX = document.documentElement.classList.contains('linux');
const chosen = () => drives.find(d => d.letter === $('driveSelect').value);
const isPhone = () => !!(chosen() && chosen().phone);
const isUsb = d => !!d && d.kind === 'usb';
const placeOf = d => (d && d.android ? 'phone' : d && d.phone ? 'iPhone' : isUsb(d) ? 'USB drive' : 'card');
const place = () => placeOf(chosen());
const cardLabel = d => (LINUX || d.phone ? d.label || (isUsb(d) ? 'USB drive' : 'SD card') : d.letter);

const fmt = b => {
  if (b >= 1024 ** 3) return (b / 1024 ** 3).toFixed(1) + ' GB';
  if (b >= 1024 ** 2) return (b / 1024 ** 2).toFixed(1) + ' MB';
  if (b >= 1024) return Math.round(b / 1024) + ' KB';
  return b + ' B';
};
const fmtTime = s => {
  if (s == null || !isFinite(s)) return '';
  if (s < 60) return 'less than a minute left';
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min left` : `${Math.floor(m / 60)} h ${m % 60} min left`;
};
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;

// What a device's own settings go by, as in main.js
const keyOf = d => (d ? d.id || d.letter : '');
const bothWays = d => !!d && !d.phone && !!(settings.twoWay || {})[keyOf(d)];
function options() {
  return {
    key: keyOf(chosen()),
    source: settings.source,
    drive: $('driveSelect').value,
    subFolder: $('subFolder').value,
    musicOnly: $('musicOnly').checked,
    mirror: $('mirror').checked,
    allDrives: $('allDrives').checked,
  };
}
// Each kind of device has a folder of its own. shownFor: the setting that is in the box.
const folderOf = d => (d && d.phone ? 'phoneFolder' : isUsb(d) ? 'usbFolder' : 'subFolder');
let shownFor = 'subFolder';
function persist() {
  const { subFolder, key, ...rest } = options();
  settings = { ...settings, ...rest, [shownFor]: subFolder };
  window.q2.saveSettings(settings);
}

function setStatus(t, letter = $('driveSelect').value) { runOf(letter).status = t; $('status').textContent = current().status; }

let toastTimer;
function toast(text, isError) {
  $('toastText').textContent = text;
  $('toast').classList.toggle('error', !!isError);
  $('toast').classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.add('hidden'), isError ? 9000 : 6000);
}

// ---------------------------------------------------------------- drives
let looks = 0;
async function refreshDrives(prefer) {
  const turn = ++looks;
  const found = await window.q2.drives($('allDrives').checked);
  if (turn !== looks) return;      // a newer look, maybe with other settings, is on its way
  const was = drives;
  drives = found;
  // One being synced stays, even just unplugged: the sync says what happened.
  for (const d of was) if (runOf(d.letter).on && !drives.some(x => x.letter === d.letter)) drives.push(d);
  const want = prefer || $('driveSelect').value || settings.drive;   // only now: it can be changed during the wait
  const sel = $('driveSelect');
  sel.innerHTML = '';
  for (const d of drives) {
    const o = document.createElement('option');
    o.value = d.letter;
    o.textContent = LINUX || d.phone ? cardLabel(d) : `${d.letter}  ${d.label || (isUsb(d) ? 'USB drive' : d.removable ? 'Removable disk' : 'Local disk')}`;
    sel.appendChild(o);
  }
  if (drives.some(d => d.letter === want)) sel.value = want;
  renderDevice();
  refreshAac();
  refreshFw();
  await Store.device();
  if (!running()) await refreshYtm();
}

function renderDevice() {
  const d = chosen();
  updateButtons();
  renderDeviceCard(d);
  renderRun();
}
function renderDeviceCard(d) {
  renderPlace(d);
  if (LINUX) renderLinux(d);
  const card = $('deviceCard');
  card.classList.toggle('empty', !d);
  $('driveSelect').disabled = !d;
  $('ejectBtn').disabled = !d || running();
  if (!d) {
    $('deviceTitle').textContent = 'Insert your Q2’s SD card';
    $('deviceSub').textContent = 'Use a card reader, or plug in the Q2 in USB storage mode. A USB drive, an iPhone with One Player or an Android phone works too.';
    $('storageFill').style.width = '0';
    $('storageText').innerHTML = '&nbsp;';
    updateButtons();
    return;
  }
  if (d.phone && !d.mounted) {
    $('deviceTitle').textContent = d.label;
    $('deviceSub').textContent = d.problem;
    $('storageFill').style.width = '0';
    $('storageText').innerHTML = '&nbsp;';
    updateButtons();
    return;
  }
  $('ejectBtn').lastChild.textContent = d.mounted ? 'Eject' : 'Mount';
  const name = d.label || (isUsb(d) ? 'USB drive' : 'SD card');
  if (!d.mounted) {
    $('deviceTitle').textContent = name;
    $('deviceSub').textContent = `${d.fs} · ${fmt(d.size)} · not mounted`;
    $('storageFill').style.width = '0';
    $('storageText').textContent = 'Safe to unplug. To use it again, press Mount.';
    updateButtons();
    return;
  }
  const used = d.size - d.free;
  const pct = d.size ? (used / d.size) * 100 : 0;
  $('deviceTitle').textContent = name;
  $('deviceSub').textContent = d.phone ? `Music goes to ${d.app.name}` : `${LINUX ? d.root : d.letter} · ${d.fs}${d.fs === 'FAT32' ? ' · files over 4 GB will be skipped' : ''}${d.readOnly ? ' · read-only' : ''}`;
  $('storageFill').style.width = pct.toFixed(1) + '%';
  $('storageFill').classList.toggle('full', pct > 95);
  $('storageText').textContent = `${fmt(d.free)} free of ${fmt(d.size)}`;
  updateButtons();
}

// Whether this device gets its FLACs as AAC. It's written on the device, so it's read from there.
async function refreshAac() {
  const d = chosen(), usable = !!d && d.mounted;
  $('aacRow').classList.toggle('hidden', !usable);
  if (!usable || running()) return;
  $('aacDesc').textContent = `Copies go to this ${place()} at 256 kbps, usually less than half the size. Your library stays as it is.${!d.phone && !isUsb(d) ? ' The Q2 plays FLAC, so it’s best left off here.' : ''}`;
  const on = await window.q2.getAac(d.letter);
  if (d.letter === $('driveSelect').value) $('aac').checked = on;
}

// The words and settings that depend on whether a card, a USB drive or a phone is chosen.
function renderPlace(d) {
  const phone = !!(d && d.phone), usb = isUsb(d);
  document.body.classList.toggle('phone', phone);
  document.body.classList.toggle('usb', usb);
  $('deviceEyebrow').textContent = phone ? (d.android ? 'Android phone' : 'iPhone') : usb ? 'USB drive' : 'SD card';
  $('statSameLabel').textContent = `already on ${place()}`;
  $('folderLabel').textContent = `Folder on the ${place()}`;
  $('folderDesc').textContent = phone ? `${d.android ? 'Music is where players look.' : 'Inside the app’s files.'} Leave empty to use no folder.` : `Leave empty to use the whole ${usb ? 'drive' : 'card'}.`;
  $('subFolder').placeholder = phone ? 'No folder' : usb ? 'Whole drive' : 'Card root';
  $('mirrorDesc').textContent = `Removes them from the ${place()} too. Songs from another computer stay unless you say so.`;
  $('twoWayRow').classList.toggle('hidden', !d || phone);
  $('twoWay').checked = bothWays(d);
  $('twoWayDesc').textContent = `Songs you add, change or delete on this ${place()} go to your library too. It asks before deleting, and they go to the ${LINUX ? 'trash' : 'Recycle Bin'}.`;
  $('mirrorRow').classList.toggle('hidden', bothWays(d));
  $('forgetDesc').textContent = `Songs you chose to keep or leave off this ${place()}. Reset to be asked again.`;
  const folder = folderOf(d);
  if (shownFor !== folder) { shownFor = folder; $('subFolder').value = settings[folder] || ''; }
  $('kindRow').classList.toggle('hidden', !d || phone || !d.id);
  $('kind').value = usb ? 'usb' : 'card';
  $('phoneAppRow').classList.toggle('hidden', !phone || d.apps.length < (d.android ? 2 : 1));
  if (!phone) return;
  $('phoneAppLabel').textContent = d.android ? 'Storage on the phone' : 'App on the iPhone';
  $('phoneAppDesc').textContent = d.android ? 'The phone’s own memory or its card.' : 'Where the music goes. Only apps that share files over USB are listed.';
  $('phoneApp').replaceChildren(...d.apps.map(a => new Option(a.name, a.id)));
  $('phoneApp').value = d.app ? d.app.id : '';
}

// ---------------------------------------------------------------- YouTube Music (q2-ytmusic)
const ago = iso => {
  const d = (Date.now() - Date.parse(iso)) / 86400000;
  if (!isFinite(d)) return '';
  if (d < 1) return 'today';
  if (d < 2) return 'yesterday';
  return `${Math.floor(d)} days ago`;
};
let ytm = { present: false };
async function refreshYtm() {
  const d = chosen();
  const usable = !!d && d.mounted && !d.phone && !isUsb(d);
  ytm = usable ? await window.q2.ytmStatus(d.letter) : { present: false };
  $('ytmCard').classList.toggle('hidden', !usable && !LINUX);
  for (const id of ['ytmAutoRow', 'ytmBtn']) $(id).classList.toggle('hidden', !ytm.present);
  $('ytmFixBtn').classList.toggle('hidden', !ytm.misplaced);
  $('ytmInstallBtn').classList.toggle('hidden', !usable || !!ytm.misplaced || (ytm.present && !ytm.older));
  $('ytmInstallBtn').textContent = ytm.present ? 'Update app' : 'Install';
  const at = s => Object.keys(ytm.signIn || {}).filter(n => ytm.signIn[n] === s), out = at('out'), waiting = at('waiting');
  $('ytmSignInBtn').classList.toggle('hidden', !Object.keys(ytm.signIn || {}).length);
  $('ytmSignInBtn').textContent = signingIn ? 'Stop waiting' : out.length ? 'Sign in' : 'Sign in again';
  $('ytmSignInBtn').classList.toggle('accent', out.length > 0 && ytm.present && !ytm.older);
  updateButtons();
  if (!usable) {
    $('ytmTitle').textContent = 'No card to set up';
    $('ytmDesc').textContent = isUsb(d) ? 'This is a USB drive. YouTube Music goes on your Q2’s microSD card.' : 'Insert your Q2’s microSD card to install YouTube Music on it.';
    return;
  }
  if (ytm.misplaced) {
    $('ytmTitle').textContent = 'q2-ytmusic is in a folder on the card';
    $('ytmDesc').textContent = `It’s in ${d.root}${LINUX ? '/' : ''}${ytm.misplaced}, but the Q2 only finds it at the card’s root.`;
    return;
  }
  if (!ytm.present) {
    $('ytmTitle').textContent = 'YouTube Music isn’t on this card';
    $('ytmDesc').textContent = 'Install puts q2-ytmusic on the card and sets up Premium audio. It shows on the Q2 in Streaming → YouTube Music.';
    return;
  }
  const p = ytm.player;
  if (ytm.older) {
    $('ytmTitle').textContent = 'There’s a newer q2-ytmusic for this card';
    $('ytmDesc').textContent = 'Update app replaces only the program: your sign-in and settings stay.';
  } else if (!p) {
    $('ytmTitle').textContent = `${ytm.version ? `YouTube Music ${ytm.version} · ` : ''}Premium audio isn’t set up yet`;
    $('ytmDesc').textContent = 'Update prepares YouTube’s player for the Q2 (needs internet).';
  } else {
    $('ytmTitle').textContent = `${ytm.version ? `YouTube Music ${ytm.version} · p` : 'P'}layer ${p.id} · prepared ${ago(p.made)}`;
    $('ytmDesc').textContent = p.current ? 'YouTube changes it every week or two: sync or Update to keep up.'
      : 'Made by an older Q2 Sync: press Update.';
  }
  if (!ytm.older && out.length) $('ytmDesc').textContent = `${out.join(' and ')}: not signed in yet. Press Sign in: a Firefox window opens, and you sign in to YouTube Music there.`;
  else if (!ytm.older && waiting.length) $('ytmDesc').textContent = openOnQ2(waiting);
  updateButtons();
}

const openOnQ2 = apps => `Your sign-in is on the card. On the Q2, with Wi-Fi on, open ${apps.join(' and then ')}.`;
let signingIn = false;
async function signInYtm() {
  const letter = $('driveSelect').value;
  if (signingIn) { await window.q2.ytmSignIn(letter); return; }
  signingIn = true;
  $('ytmSignInBtn').textContent = 'Stop waiting';
  setStatus('Opening a Firefox window for the Q2’s sign-in…', letter);
  const r = await window.q2.ytmSignIn(letter);
  signingIn = false;
  await refreshYtm();
  setStatus('Ready', letter);
  if (r.cancelled) return;
  if (r.error) { toast(`Couldn’t sign in: ${r.error}.`, true); return; }
  const note = r.everyday ? ' It’s a copy of your everyday Firefox’s, which may not last: a window of its own didn’t open.' : '';
  toast((r.name ? `Signed in as ${r.name}. ${openOnQ2(r.apps)}` : `${openOnQ2(r.apps)}${r.unchecked ? ' YouTube couldn’t be asked from here, so the Q2 will check it.' : ''}`) + note);
}

async function updateYtm(force, quiet, letter = $('driveSelect').value) {
  if (!letter) return null;
  $('ytmBtn').disabled = true;
  setStatus('YouTube Music: getting the player ready…', letter);
  const r = await window.q2.ytmUpdate(letter, force);
  $('ytmBtn').disabled = running();
  await refreshYtm();
  if (r.error) { setStatus('Ready', letter); toast(`YouTube Music: ${r.error}`, true); return r; }
  const msg = r.status === 'updated' ? `YouTube Music: player ${r.id} is on the card. Premium songs play at 256 kbps.`
    : 'YouTube Music: the card already has YouTube’s current player.';
  setStatus(msg, letter);
  if (!quiet || r.status === 'updated') toast(msg);
  return r;
}

// ---------------------------------------------------------------- Q2 Pod firmware
const FW_STEPS = 'On the Q2, with the battery charged: System settings → System Update → TF card update.';
let fwLatest = null;   // the release the button puts on the card
async function refreshFw() {
  const d = chosen(), letter = d && d.letter;
  const usable = !!d && d.mounted && !d.phone && !isUsb(d);
  $('fwCard').classList.toggle('hidden', !usable && !LINUX);
  if (!usable) {
    fwLatest = null;
    $('fwTitle').textContent = 'No card to put the update on';
    $('fwDesc').textContent = isUsb(d) ? 'This is a USB drive. The Q2 takes the update from its microSD card.' : 'Insert your Q2’s microSD card to get the latest Q2 Pod.';
    $('fwBtn').classList.add('hidden'); $('fwNotesBtn').classList.add('hidden');
    return;
  }
  if (!fwLatest) { $('fwTitle').textContent = 'Looking for the latest Q2 Pod…'; $('fwDesc').textContent = '\u00a0'; $('fwBtn').classList.add('hidden'); $('fwNotesBtn').classList.add('hidden'); }
  const { card, latest, ready, busy, error } = await window.q2.fwStatus(letter);
  if (letter !== $('driveSelect').value) return;   // another device was chosen meanwhile
  fwLatest = latest || null;
  $('fwBtn').classList.toggle('hidden', !latest && !error);
  $('fwBtn').classList.toggle('accent', !!latest && !ready);
  $('fwBtn').textContent = !latest ? 'Try again' : ready ? 'Copy again' : 'Put on card';
  $('fwNotesBtn').classList.toggle('hidden', !latest);
  if (!latest) {
    $('fwTitle').textContent = 'Couldn’t check for the latest Q2 Pod';
    $('fwDesc').textContent = `${error[0].toUpperCase()}${error.slice(1)}.${card && card.version ? ` The card has the update to ${card.version}.` : ''}`;
  } else if (busy) {
    $('fwTitle').textContent = `Q2 Pod ${latest.version} is the latest`;
    $('fwDesc').textContent = 'The update.tar on the card is checked when the current task ends.';
  } else if (ready) {
    $('fwTitle').textContent = `The update to Q2 Pod ${latest.version} is on the card`;
    $('fwDesc').textContent = `Eject the card and put it in the Q2. ${FW_STEPS} If About on the Q2 already says ${latest.version}, it’s installed.`;
  } else {
    const spoiled = !!card && card.version === latest.version;
    if (spoiled && runOf(letter).act && runOf(letter).act.firmware) { runOf(letter).act = null; renderRun(); }   // it said it was fine
    $('fwTitle').textContent = spoiled ? 'Don’t install the update on the card' : `Q2 Pod ${latest.version} is the latest`;
    $('fwDesc').textContent = (!card ? '' : spoiled ? 'It’s damaged or was changed: replace it. ' : card.version ? `The card has the update to ${card.version}; this replaces it. ` : 'The card’s update.tar isn’t a Q2 update; this replaces it. ')
      + `Downloads it (${fmt(latest.size)}), checks it’s complete and matches its author’s checksum, and puts it on the card. The Q2 doesn’t change until you install it there.`;
  }
  updateButtons();
}

async function putFirmware() {
  const device = chosen();
  if (!fwLatest) { $('fwBtn').classList.add('hidden'); await refreshFw(); return; }
  if (!device || running()) return;
  const letter = device.letter, run = runOf(letter);
  Object.assign(run, { on: true, summary: null, errors: null, status: 'Getting the Q2 Pod update…', act: { title: 'Downloading the update', file: `Q2 Pod ${fwLatest.version}` } });
  renderDevice();
  const r = await window.q2.fwInstall(letter);
  const ok = !r.error && !r.cancelled;
  Object.assign(run, { on: false,
    status: ok ? 'Eject the card before unplugging it.' : r.cancelled ? 'Stopped. The card is as it was.' : 'Ready',
    act: ok ? { title: 'The update is on the card', file: `Q2 Pod ${r.version}: complete, and it matches its author’s checksum.`, pct: 100, firmware: true } : null });
  renderDevice();
  if (r.error) toast(`Couldn’t put the update on the card: ${r.error}.`, true);
  else if (ok) toast(`Q2 Pod ${r.version} is ready on the card.`);
  await refreshDrives();
}

function renderSource() {
  $('sourcePath').textContent = settings.source || 'No folder chosen';
}

function updateButtons() {
  const on = running();
  const hasDrive = !!(chosen() && chosen().mounted);
  $('syncBtn').disabled = on || !hasDrive || !settings.source;
  $('previewBtn').disabled = on || !hasDrive || !settings.source;
  $('browseBtn').disabled = anyRunning();
  $('refreshBtn').disabled = on;
  $('stopBtn').classList.toggle('hidden', !on);
  $('previewBtn').classList.toggle('hidden', on);
  for (const id of ['subFolder', 'musicOnly', 'mirror', 'twoWay', 'allDrives', 'phoneApp', 'kind', 'aac']) $(id).disabled = on;
  $('ytmBtn').disabled = on || !hasDrive;
  $('ytmFixBtn').disabled = on || !hasDrive;
  $('ytmSignInBtn').disabled = (on && !signingIn) || !hasDrive;
  $('ytmInstallBtn').disabled = on || !hasDrive;
  $('fwBtn').disabled = on || !hasDrive;
  $('storeEject').disabled = on || !hasDrive || isPhone();
  $('forgetBtn').disabled = on || !hasDrive;
  if (LINUX) { $('toolEject').disabled = on || !hasDrive || isPhone(); $('sideRefresh').disabled = on; }
}

// ---------------------------------------------------------------- results
function renderRun() {
  const { on, act, summary, errors, status } = current();
  document.body.classList.toggle('busy', on);
  $('status').textContent = status;
  $('activity').classList.toggle('hidden', !act);
  if (act) {
    $('actTitle').textContent = act.title;
    $('actFile').textContent = act.file || '\u00a0';
    $('actMeta').textContent = act.meta || '';
    $('progressFill').style.width = (act.pct || 0).toFixed(2) + '%';
  }
  $('progressFill').parentElement.classList.toggle('indeterminate', on && !!act && act.pct == null);
  $('stats').classList.toggle('hidden', !summary);
  if (summary) {
    $('statCopy').textContent = summary.copyCount.toLocaleString();
    $('statCopySize').textContent = summary.copyCount ? fmt(summary.copyBytes) : '\u00a0';
    $('statDelete').textContent = summary.deleteCount.toLocaleString();
    $('statSame').textContent = summary.same.toLocaleString();
  }
  showDetails(summary, errors);
  for (const b of document.querySelectorAll('.card-item')) b.classList.toggle('syncing', runOf(b.dataset.letter).on);
}

let shownDetails = null;
function showDetails(s, errors) {
  if (shownDetails === (s || errors)) return;
  shownDetails = s || errors;
  const ul = $('detailList');
  ul.innerHTML = '';
  $('details').classList.add('hidden');
  if (!errors) return;
  const add = (cls, text) => { const li = document.createElement('li'); li.className = cls; li.textContent = text; li.title = text; ul.appendChild(li); };
  errors.forEach(e => add('warn', e));
  $('details').classList.toggle('hidden', !errors.length);
  $('details').open = errors.length > 0;
  if (!s) return;
  (s.skipped || []).forEach(e => add('warn', e));
  (s.notes || []).forEach(e => add('note', e));
  s.copyList.forEach(f => add('add', f));
  if (s.copyCount > s.copyList.length) add('', `…and ${(s.copyCount - s.copyList.length).toLocaleString()} more`);
  s.deleteList.forEach(f => add('del', f));
  if (s.deleteCount > s.deleteList.length) add('', `…and ${(s.deleteCount - s.deleteList.length).toLocaleString()} more`);
  $('details').classList.toggle('hidden', ul.children.length === 0);
}
function clearResults() { const run = current(); if (!run.on) Object.assign(run, { act: null, summary: null, errors: null }); renderRun(); }

async function go(previewOnly) {
  persist();
  const device = chosen(), opts = options(), letter = device.letter;
  const on = placeOf(device);
  const run = runOf(letter);
  // Another device may be showing when this one ends: then the message says whose it is.
  const tell = (text, bad) => toast(letter === $('driveSelect').value ? text : `${cardLabel(device)}: ${text}`, bad);
  const end = (status, change) => { Object.assign(run, { on: false, status }, change); renderDevice(); };

  Object.assign(run, { on: true, summary: null, errors: null, act: { title: previewOnly ? 'Checking what’s changed' : 'Syncing' },
    status: previewOnly ? `Comparing your library with the ${on}…` : 'Getting ready…' });
  renderDevice();
  const r = await (previewOnly ? window.q2.preview(opts) : window.q2.sync(opts));

  // It stays in the window: the message below goes away
  if (r.error) { end('Ready', { act: { title: previewOnly ? 'Couldn’t compare' : 'Couldn’t sync', file: r.error, pct: 0 }, summary: r.summary || null, errors: [r.error] }); tell(r.error, true); return; }
  if (r.cancelled) { end('Cancelled. Nothing else was changed.', { act: null }); return; }
  const s = r.summary, results = { summary: s, errors: r.errors || [] };

  if (r.preview) {
    const lib = [s.bringCount && `${plural(s.bringCount, 'file')} to copy`, s.libMoveCount && `${plural(s.libMoveCount, 'file')} to rename`, s.libDelCount && `${plural(s.libDelCount, 'file')} to delete`].filter(Boolean).join(', ');
    end(!s.copyCount && !s.deleteCount && !s.renameCount && !s.twinCount && !lib && !s.manyCount ? `Your ${on} is already up to date.`
      : `Preview: ${plural(s.copyCount, 'file')} to copy (${s.convertCount ? `about ${fmt(s.copyBytes)}, ${s.convertCount.toLocaleString()} converted to AAC` : fmt(s.copyBytes)}), ${s.renameCount ? `${plural(s.renameCount, 'file')} to rename, ` : ''}${s.twinCount ? `${plural(s.twinCount, 'song')} you have twice, ` : ''}${plural(s.deleteCount, 'file')} to remove.${lib ? ` In your library: ${lib}.` : ''}${s.manyCount ? ` ${plural(s.manyCount, 'song')} missing there, too many to count as deleted.` : ''} Nothing changed yet.${s.notes.length ? ' See Details.' : ''}`,
    { act: null, ...results });
    return;
  }

  if (r.upToDate) {
    end(`Your ${on} is already up to date.`, { ...results, act: { title: 'Up to date', file: s.manyCount || s.skipped.length ? 'Nothing was changed. See Details.' : `Everything in your library is already on the ${on}.`, pct: 100 } });
    tell(`Your ${on} is already up to date.`);
  } else {
    const parts = [];
    if (r.copied) parts.push(`copied ${plural(r.copied, 'file')}`);
    if (r.renamed) parts.push(`renamed ${plural(r.renamed, 'file')}`);
    if (r.removed) parts.push(`removed ${plural(r.removed, 'file')}`);
    if (r.lib) {
      const l = [r.lib.copied && `${plural(r.lib.copied, 'file')} copied`, r.lib.renamed && `${plural(r.lib.renamed, 'file')} renamed`, r.lib.removed && `${plural(r.lib.removed, 'file')} deleted`].filter(Boolean).join(', ');
      if (l) parts.push(`in your library: ${l}`);
    }
    let msg = parts.length ? parts.join(', ') : 'nothing changed';
    msg = msg[0].toUpperCase() + msg.slice(1);
    if (r.stopped) msg += ' (stopped early)';
    if (r.errors && r.errors.length) msg += ` · ${plural(r.errors.length, 'problem')}, see Details`;
    // Files copied over USB aren't in One Player's library until it scans them (its own guide says so).
    const scan = !r.app || !r.copied ? '' : /^one ?player\b/i.test(r.app) ? `To see them, open ${r.app} → Settings → Scan Local Audio Files.` : `If they don’t show up in ${r.app}, import them there.`;
    end(isUsb(device) ? 'Eject the USB drive before unplugging it.' : !device.phone ? 'Eject the card before unplugging it, then rescan the library on your Q2.' : scan || `You can unplug the ${on} now.`,
      { ...results, act: { title: r.stopped ? 'Stopped' : 'Done', file: msg, pct: 100 } });
    tell(msg + '.' + (scan ? ' ' + scan : ''), r.errors && r.errors.length > 0);
  }
  await refreshDrives();
  if (!r.stopped && !device.phone && !isUsb(device) && $('ytmAuto').checked && (await window.q2.ytmStatus(letter)).present) await updateYtm(false, true, letter);
}

// ---------------------------------------------------------------- events
window.q2.on('status', d => { if (!d.late || runOf(d.letter).on) setStatus(d.text, d.letter); });       // late: it can arrive after the result
window.q2.on('progress', p => {
  const run = runOf(p.letter);
  if (!run.on) return;   // the last one can arrive after the result
  const bits = [`${fmt(p.done)} of ${fmt(p.total)}`];
  if (p.speed) bits.push(fmt(p.speed) + '/s');
  const eta = fmtTime(p.eta); if (eta && p.done < p.total) bits.push(eta);
  run.act = { title: p.title ? p.title : p.count ? `Copying ${p.index.toLocaleString()} of ${p.count.toLocaleString()}` : 'Syncing', file: p.file, meta: bits.join(' · '), pct: p.total ? (p.done / p.total) * 100 : 0 };
  if (!p.title) run.status = 'Syncing… you can keep using your PC.';
  if (run === current()) renderRun();
});
$('copyReport').addEventListener('click', async () => {
  const lines = [$('actTitle').textContent, $('actFile').textContent, ...[...document.querySelectorAll('#detailList .warn, #detailList .note')].map(li => li.textContent)];
  await window.q2.copyReport(`${cardLabel(chosen())}: ${[...new Set(lines)].join('\n')}`);
  toast('Details copied.');
});
window.q2.on('drives-changed', () => refreshDrives());

$('phoneApp').addEventListener('change', () => { settings[chosen().android ? 'phoneStorage' : 'phoneApp'] = $('phoneApp').value; persist(); refreshDrives(); });
$('driveSelect').addEventListener('change', () => { persist(); renderDevice(); refreshAac(); refreshYtm(); refreshFw(); Store.device(); });
$('kind').addEventListener('change', async () => {
  const d = chosen();
  settings.kinds = { ...settings.kinds, [d.id]: $('kind').value };
  await window.q2.setKind(d.letter, $('kind').value);
  await refreshDrives();
});
$('aac').addEventListener('change', () => { window.q2.setAac($('driveSelect').value, $('aac').checked); clearResults(); });
$('twoWay').addEventListener('change', () => {
  settings.twoWay = { ...settings.twoWay, [keyOf(chosen())]: $('twoWay').checked };
  persist(); clearResults(); renderDevice();
});
$('refreshBtn').addEventListener('click', () => refreshDrives());
$('allDrives').addEventListener('change', () => { persist(); refreshDrives(); });
for (const id of ['musicOnly', 'mirror']) $(id).addEventListener('change', () => { persist(); clearResults(); });
$('subFolder').addEventListener('change', () => { persist(); clearResults(); });

$('browseBtn').addEventListener('click', async () => {
  const p = await window.q2.pickFolder(settings.source);
  if (p) { settings.source = p; persist(); renderSource(); updateButtons(); clearResults(); }
});
$('sourcePath').addEventListener('dblclick', () => settings.source && window.q2.openPath(settings.source));

$('ytmSignInBtn').addEventListener('click', signInYtm);
$('ytmBtn').addEventListener('click', () => updateYtm(false, false));
$('ytmFixBtn').addEventListener('click', async () => {
  const letter = $('driveSelect').value;
  $('ytmFixBtn').disabled = true;
  const r = await window.q2.ytmFix(letter);
  await refreshYtm();
  if (r.error) { toast(`Couldn’t move q2-ytmusic: ${r.error}`, true); return; }
  if (r.moved) {
    toast('q2-ytmusic is at the card’s root now.');
    if (ytm.present && !ytm.player) await updateYtm(false, false);
  }
});
$('ytmInstallBtn').addEventListener('click', async () => {
  $('ytmInstallBtn').disabled = true;
  setStatus('Copying q2-ytmusic to the card…');
  const r = await window.q2.ytmInstall($('driveSelect').value);
  await refreshYtm();
  if (r.error) { setStatus('Ready'); toast(`Couldn’t install YouTube Music: ${r.error}`, true); return; }
  await updateYtm(false, true);
  // Last, over what updateYtm says: the Q2 keeps an open app in memory, so it would go on with the old one
  toast(`YouTube Music ${r.version} is on the card.${r.copies ? ' The extra copy in another folder is gone.' : ''} Turn the Q2 off and on again before you open it.`);
  setStatus(`YouTube Music ${r.version} is on the card.`);
});
$('fwBtn').addEventListener('click', putFirmware);
$('fwNotesBtn').addEventListener('click', () => window.q2.fwNotes());
$('ytmAuto').addEventListener('change', () => { settings.ytmAuto = $('ytmAuto').checked; window.q2.saveSettings(settings); });
$('forgetBtn').addEventListener('click', async () => {
  const r = await window.q2.forgetAnswers($('driveSelect').value);
  if (r.error) toast(r.error, true);
  else toast(r.count ? `You’ll be asked again about ${plural(r.count, 'song')} on the next sync.` : `There are no answers to reset on this ${place()}.`);
});
$('previewBtn').addEventListener('click', () => go(true));
$('syncBtn').addEventListener('click', () => go(false));
$('stopBtn').addEventListener('click', () => { Store.stop(); window.q2.cancel($('driveSelect').value); setStatus('Stopping…'); });

async function ejectOrMount() {
  const d = chosen();
  if (!d || d.phone) return;
  $('ejectBtn').disabled = $('toolEject').disabled = true;
  const name = cardLabel(d);
  if (!d.mounted) {
    setStatus(`Mounting ${name}…`);
    const r = await window.q2.mount(d.letter);
    await refreshDrives(d.letter);
    setStatus('Ready');
    if (r.error) toast(`Couldn’t mount ${name}: ${r.error}`, true);
    return;
  }
  setStatus(`Ejecting ${name}… don’t unplug it yet.`);
  const ok = await window.q2.eject(d.letter);
  await refreshDrives();
  if (ok) { setStatus(`Safe to remove the ${placeOf(d)}.`); toast(`${name} ejected. You can unplug it now.`); }
  else { setStatus('Ready'); toast(`Couldn’t eject ${name}. Close any windows using it and try again.`, true); }
}
$('ejectBtn').addEventListener('click', ejectOrMount);

// ---------------------------------------------------------------- pages
// Linux: the sidebar's. Windows: the tabs', where Sync is everything but the store.
function showView(view) {
  document.body.dataset.view = view;
  for (const b of document.querySelectorAll('#nav .side-item, #tabs .tab')) {
    if (b.dataset.view === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  document.querySelector('main').scrollTop = 0;
  Store.show(view);
}
function startPages() {
  if (LINUX) document.querySelector('.pathbar').after($('searchBox')); else $('tabs').append($('searchBox'));
  Store.start();
  for (const b of document.querySelectorAll('#nav .side-item, #tabs .tab')) b.addEventListener('click', () => showView(b.dataset.view));
  showView('sync');
}

// ---------------------------------------------------------------- Linux window
function icon(id) { const i = $(id).cloneNode(true); i.removeAttribute('id'); i.removeAttribute('class'); return i; }
function renderLinux(d) {
  const sub = $('subFolder').value.trim();
  $('pathText').textContent = d ? [cardLabel(d), ...(d.app ? [d.app.name] : []), ...sub.split(/[\\/]+/).filter(Boolean)].join('  ›  ') : 'No device';
  $('pathCard').classList.toggle('hidden', !!(d && d.phone) || isUsb(d));
  $('pathUsb').classList.toggle('hidden', !isUsb(d));
  $('menuCard').textContent = isUsb(d) ? 'Open USB drive' : 'Open card';
  $('toolEject').title = `Eject the ${isUsb(d) ? 'USB drive' : 'card'}`;
  $('pathPhone').classList.toggle('hidden', !(d && d.phone));
  $('menuCard').disabled = !d || !d.mounted || d.phone;
  const list = $('cardList');
  list.innerHTML = '';
  for (const c of drives) {
    const b = document.createElement('button');
    b.className = 'side-item card-item';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(c === d));
    b.dataset.letter = c.letter;
    b.append(icon(c.phone ? 'pathPhone' : isUsb(c) ? 'pathUsb' : 'pathCard'), cardLabel(c));
    b.title = c.phone ? c.problem || c.app.name : c.root || 'Not mounted';
    b.addEventListener('click', () => { $('driveSelect').value = c.letter; $('driveSelect').dispatchEvent(new Event('change')); });
    list.appendChild(b);
  }
  if (!drives.length) { const p = document.createElement('div'); p.className = 'side-empty'; p.textContent = 'None connected'; list.appendChild(p); }
}

function startLinux(init) {
  if (init.desktop.font) document.documentElement.style.setProperty('--desktop-font', `"${init.desktop.font.replace(/["\\]/g, '')}"`);
  document.body.classList.toggle('buttons-left', init.desktop.buttonsLeft);
  const glass = on => document.body.classList.toggle('solid', !on);
  $('glass').checked = settings.glass !== false;
  glass($('glass').checked);
  $('glass').addEventListener('change', () => { settings.glass = $('glass').checked; glass(settings.glass); window.q2.saveSettings(settings); });
  $('ytmAutoRow').firstElementChild.textContent = 'Check for a newer player after every sync';
  for (const b of document.querySelectorAll('.light')) b.addEventListener('click', () => window.q2.windowButton(b.dataset.action));
  // The window's buttons turn grey while another window is in use
  const active = () => document.body.classList.toggle('inactive', !document.hasFocus());
  window.addEventListener('focus', active); window.addEventListener('blur', active);
  window.q2.on('maximized', on => document.body.classList.toggle('maximized', on));
  $('sideRefresh').addEventListener('click', () => refreshDrives());
  $('toolEject').addEventListener('click', ejectOrMount);
  $('subFolder').addEventListener('input', () => renderLinux(chosen()));

  const menu = open => { $('menu').classList.toggle('hidden', !open); $('menuBtn').setAttribute('aria-expanded', String(open)); };
  $('menuVersion').textContent = `Q2 Sync ${init.version}`;
  $('menuBtn').addEventListener('click', e => { e.stopPropagation(); menu($('menu').classList.contains('hidden')); });
  document.addEventListener('click', () => menu(false));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') menu(false); });
  $('menuLibrary').addEventListener('click', () => settings.source && window.q2.openPath(settings.source));
  $('menuCard').addEventListener('click', () => chosen() && window.q2.openPath(chosen().root));

  window.q2.on('ask', q => {
    $('sheetTitle').textContent = q.message;
    $('sheetText').textContent = q.detail || '';
    const answer = n => { $('sheet').classList.add('hidden'); document.removeEventListener('keydown', onKey); window.q2.answer(n); };
    const onKey = e => { if (e.key === 'Escape') answer(q.cancelId); };
    document.addEventListener('keydown', onKey);
    $('sheetButtons').replaceChildren(...q.buttons.map((label, n) => {
      const b = document.createElement('button');
      b.className = n === q.defaultId ? 'btn accent' : 'btn';
      b.textContent = label;
      b.addEventListener('click', () => answer(n));
      return b;
    }));
    $('sheet').classList.remove('hidden');
    $('sheetButtons').children[q.defaultId].focus();
  });
}

// ---------------------------------------------------------------- start
(async () => {
  const init = await window.q2.init();
  settings = init.settings;
  for (const v of document.querySelectorAll('.version')) v.textContent = init.version;
  if (init.accent) document.documentElement.style.setProperty('--accent', init.accent);
  if (!init.mica && !LINUX) document.body.classList.add('no-mica');
  $('subFolder').value = settings.subFolder || '';
  $('musicOnly').checked = !!settings.musicOnly;
  $('mirror').checked = !!settings.mirror;
  $('allDrives').checked = !!settings.allDrives;
  $('ytmAuto').checked = settings.ytmAuto !== false;
  if (LINUX) startLinux(init);
  startPages();
  renderSource();
  await refreshDrives(settings.drive);
})();
