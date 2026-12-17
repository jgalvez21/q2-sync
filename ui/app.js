const $ = id => document.getElementById(id);
let settings = {};
let drives = [];
let running = false;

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

function options() {
  return {
    source: settings.source,
    drive: $('driveSelect').value,
    subFolder: $('subFolder').value,
    musicOnly: $('musicOnly').checked,
    mirror: $('mirror').checked,
    allDrives: $('allDrives').checked,
  };
}
function persist() { settings = { ...settings, ...options() }; window.q2.saveSettings(settings); }

function setStatus(t) { $('status').textContent = t; }

let toastTimer;
function toast(text, isError) {
  $('toastText').textContent = text;
  $('toast').classList.toggle('error', !!isError);
  $('toast').classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.add('hidden'), isError ? 9000 : 6000);
}

// ---------------------------------------------------------------- drives
async function refreshDrives(prefer) {
  const want = prefer || $('driveSelect').value || settings.drive;
  drives = await window.q2.drives($('allDrives').checked);
  const sel = $('driveSelect');
  sel.innerHTML = '';
  for (const d of drives) {
    const o = document.createElement('option');
    o.value = d.letter;
    o.textContent = `${d.letter}  ${d.label || (d.removable ? 'Removable disk' : 'Local disk')}`;
    sel.appendChild(o);
  }
  if (drives.some(d => d.letter === want)) sel.value = want;
  renderDevice();
  await refreshYtm();
}

function renderDevice() {
  const d = drives.find(x => x.letter === $('driveSelect').value);
  const card = $('deviceCard');
  card.classList.toggle('empty', !d);
  $('driveSelect').disabled = !d || running;
  $('ejectBtn').disabled = !d || running;
  if (!d) {
    $('deviceTitle').textContent = 'Insert your Q2’s SD card';
    $('deviceSub').textContent = 'Use a card reader, or plug in the Q2 in USB storage mode.';
    $('storageFill').style.width = '0';
    $('storageText').innerHTML = '&nbsp;';
    updateButtons();
    return;
  }
  const used = d.size - d.free;
  const pct = d.size ? (used / d.size) * 100 : 0;
  $('deviceTitle').textContent = d.label || 'SD card';
  $('deviceSub').textContent = `${d.letter} · ${d.fs}${d.fs === 'FAT32' ? ' · files over 4 GB will be skipped' : ''}`;
  $('storageFill').style.width = pct.toFixed(1) + '%';
  $('storageFill').classList.toggle('full', pct > 95);
  $('storageText').textContent = `${fmt(d.free)} free of ${fmt(d.size)}`;
  updateButtons();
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
  const letter = $('driveSelect').value;
  ytm = letter ? await window.q2.ytmStatus(letter) : { present: false };
  $('ytmCard').classList.toggle('hidden', !letter);
  for (const id of ['ytmAutoRow', 'ytmBtn']) $(id).classList.toggle('hidden', !ytm.present);
  $('ytmFixBtn').classList.toggle('hidden', !ytm.misplaced);
  updateButtons();
  if (ytm.misplaced) {
    $('ytmTitle').textContent = 'q2-ytmusic is in a folder on the card';
    $('ytmDesc').textContent = `It’s in ${letter}\\${ytm.misplaced}, but the Q2 only finds it at the card’s root (${letter}\\.ytmusic).`;
    return;
  }
  if (!ytm.present) {
    $('ytmTitle').textContent = 'YouTube Music isn’t on this card';
    $('ytmDesc').textContent = 'To add it, copy the .ytmusic folder from the q2-ytmusic zip (1.2 or later) to the card’s root. Premium audio is set up here after that.';
    return;
  }
  const p = ytm.player;
  if (!p) {
    $('ytmTitle').textContent = 'Premium audio isn’t set up yet';
    $('ytmDesc').textContent = 'Update prepares YouTube’s player for the Q2 (needs internet).';
  } else {
    $('ytmTitle').textContent = `Player ${p.id} · prepared ${ago(p.made)}`;
    $('ytmDesc').textContent = p.current ? 'YouTube changes it every week or two: sync or Update to keep up.'
      : 'Made by an older Q2 Sync: press Update.';
  }
  updateButtons();
}

async function updateYtm(force, quiet) {
  const letter = $('driveSelect').value;
  if (!letter || !ytm.present) return null;
  $('ytmBtn').disabled = true;
  setStatus('YouTube Music: getting the player ready…');
  const r = await window.q2.ytmUpdate(letter, force);
  $('ytmBtn').disabled = running;
  await refreshYtm();
  if (r.error) { setStatus('Ready'); toast(`YouTube Music: ${r.error}`, true); return r; }
  const msg = r.status === 'updated' ? `YouTube Music: player ${r.id} is on the card. Premium songs play at 256 kbps.`
    : 'YouTube Music: the card already has YouTube’s current player.';
  setStatus(msg);
  if (!quiet || r.status === 'updated') toast(msg);
  return r;
}

function renderSource() {
  const p = $('sourcePath');
  p.textContent = settings.source || 'No folder chosen';
}

function updateButtons() {
  const hasDrive = !!$('driveSelect').value;
  $('syncBtn').disabled = running || !hasDrive || !settings.source;
  $('previewBtn').disabled = running || !hasDrive || !settings.source;
  $('browseBtn').disabled = running;
  $('refreshBtn').disabled = running;
  $('stopBtn').classList.toggle('hidden', !running);
  $('previewBtn').classList.toggle('hidden', running);
  for (const id of ['subFolder', 'musicOnly', 'mirror', 'allDrives']) $(id).disabled = running;
  $('ytmBtn').disabled = running || !hasDrive;
  $('ytmFixBtn').disabled = running || !hasDrive;
}

// ---------------------------------------------------------------- results
function showSummary(s) {
  $('stats').classList.remove('hidden');
  $('statCopy').textContent = s.copyCount.toLocaleString();
  $('statCopySize').textContent = s.copyCount ? fmt(s.copyBytes) : ' ';
  $('statDelete').textContent = s.deleteCount.toLocaleString();
  $('statSame').textContent = s.same.toLocaleString();
}

function showDetails(s, extraErrors) {
  const ul = $('detailList');
  ul.innerHTML = '';
  const add = (cls, text) => { const li = document.createElement('li'); li.className = cls; li.textContent = text; li.title = text; ul.appendChild(li); };
  (extraErrors || []).forEach(e => add('warn', e));
  (s.skipped || []).forEach(e => add('warn', e));
  s.copyList.forEach(f => add('add', f));
  if (s.copyCount > s.copyList.length) add('', `…and ${(s.copyCount - s.copyList.length).toLocaleString()} more`);
  s.deleteList.forEach(f => add('del', f));
  if (s.deleteCount > s.deleteList.length) add('', `…and ${(s.deleteCount - s.deleteList.length).toLocaleString()} more`);
  $('details').classList.toggle('hidden', ul.children.length === 0);
}

function setRunning(on, title) {
  running = on;
  document.body.classList.toggle('busy', on);
  if (on) {
    $('activity').classList.remove('hidden');
    $('actTitle').textContent = title;
    $('actFile').innerHTML = '&nbsp;';
    $('actMeta').textContent = '';
    $('progressFill').style.width = '0';
    $('progressFill').parentElement.classList.add('indeterminate');
  } else {
    $('progressFill').parentElement.classList.remove('indeterminate');
  }
  renderDevice();
}

async function go(previewOnly) {
  persist();
  setRunning(true, previewOnly ? 'Checking what’s changed' : 'Syncing');
  setStatus(previewOnly ? 'Comparing your library with the card…' : 'Getting ready…');
  const r = await (previewOnly ? window.q2.preview(options()) : window.q2.sync(options()));
  setRunning(false);

  if (r.error) {
    $('activity').classList.add('hidden');
    setStatus('Ready');
    toast(r.error, true);
    if (r.summary) showSummary(r.summary);
    return;
  }
  if (r.cancelled) {
    $('activity').classList.add('hidden');
    setStatus('Cancelled. Nothing else was changed.');
    return;
  }
  if (r.summary) { showSummary(r.summary); showDetails(r.summary, r.errors); }

  if (r.preview) {
    $('activity').classList.add('hidden');
    const s = r.summary;
    if (!s.copyCount && !s.deleteCount) setStatus('Your card is already up to date.');
    else setStatus(`Preview: ${plural(s.copyCount, 'file')} to copy (${fmt(s.copyBytes)}), ${plural(s.deleteCount, 'file')} to remove. Nothing changed yet.`);
    return;
  }

  $('progressFill').style.width = '100%';
  if (r.upToDate) {
    $('actTitle').textContent = 'Up to date';
    $('actFile').textContent = 'Everything in your library is already on the card.';
    $('actMeta').textContent = '';
    setStatus('Your card is already up to date.');
    toast('Your card is already up to date.');
  } else {
    const parts = [];
    if (r.copied) parts.push(`copied ${plural(r.copied, 'file')}`);
    if (r.removed) parts.push(`removed ${plural(r.removed, 'file')}`);
    let msg = parts.length ? parts.join(', ') : 'nothing changed';
    msg = msg[0].toUpperCase() + msg.slice(1);
    if (r.stopped) msg += ' (stopped early)';
    if (r.errors && r.errors.length) msg += ` · ${plural(r.errors.length, 'problem')}, see Details`;
    $('actTitle').textContent = r.stopped ? 'Stopped' : 'Done';
    $('actFile').textContent = msg;
    $('actMeta').textContent = '';
    setStatus('Eject the card before unplugging it, then rescan the library on your Q2.');
    toast(msg + '.', r.errors && r.errors.length > 0);
  }
  await refreshDrives();
  if (!r.stopped && ytm.present && $('ytmAuto').checked) await updateYtm(false, true);
}

// ---------------------------------------------------------------- events
window.q2.on('status', d => { setStatus(d.text); });
window.q2.on('progress', p => {
  $('progressFill').parentElement.classList.remove('indeterminate');
  $('progressFill').style.width = (p.total ? (p.done / p.total) * 100 : 0).toFixed(2) + '%';
  $('actTitle').textContent = p.count ? `Copying ${p.index.toLocaleString()} of ${p.count.toLocaleString()}` : 'Syncing';
  $('actFile').textContent = p.file || ' ';
  const bits = [`${fmt(p.done)} of ${fmt(p.total)}`];
  if (p.speed) bits.push(fmt(p.speed) + '/s');
  const eta = fmtTime(p.eta); if (eta && p.done < p.total) bits.push(eta);
  $('actMeta').textContent = bits.join(' · ');
  setStatus('Syncing… you can keep using your PC.');
});
window.q2.on('drives-changed', () => { if (!running) refreshDrives(); });

$('driveSelect').addEventListener('change', () => { persist(); renderDevice(); refreshYtm(); $('stats').classList.add('hidden'); });
$('refreshBtn').addEventListener('click', () => refreshDrives());
$('allDrives').addEventListener('change', () => { persist(); refreshDrives(); });
for (const id of ['musicOnly', 'mirror']) $(id).addEventListener('change', () => { persist(); $('stats').classList.add('hidden'); });
$('subFolder').addEventListener('change', () => { persist(); $('stats').classList.add('hidden'); });

$('browseBtn').addEventListener('click', async () => {
  const p = await window.q2.pickFolder(settings.source);
  if (p) { settings.source = p; persist(); renderSource(); updateButtons(); $('stats').classList.add('hidden'); }
});
$('sourcePath').addEventListener('dblclick', () => settings.source && window.q2.openPath(settings.source));

$('ytmBtn').addEventListener('click', () => updateYtm(false, false));
$('ytmFixBtn').addEventListener('click', async () => {
  const letter = $('driveSelect').value;
  $('ytmFixBtn').disabled = true;
  const r = await window.q2.ytmFix(letter);
  await refreshYtm();
  if (r.error) { toast(`Couldn’t move q2-ytmusic: ${r.error}`, true); return; }
  if (r.moved) {
    toast(`q2-ytmusic is at ${letter}\\.ytmusic now.`);
    if (ytm.present && !ytm.player) await updateYtm(false, false);
  }
});
$('ytmAuto').addEventListener('change', () => { settings.ytmAuto = $('ytmAuto').checked; window.q2.saveSettings(settings); });
$('previewBtn').addEventListener('click', () => go(true));
$('syncBtn').addEventListener('click', () => go(false));
$('stopBtn').addEventListener('click', () => { window.q2.cancel(); setStatus('Stopping…'); });

$('ejectBtn').addEventListener('click', async () => {
  const letter = $('driveSelect').value;
  if (!letter) return;
  $('ejectBtn').disabled = true;
  setStatus(`Ejecting ${letter}…`);
  const ok = await window.q2.eject(letter);
  await refreshDrives();
  if (ok) { setStatus('Safe to remove the card.'); toast(`${letter} ejected. You can unplug it now.`); }
  else { setStatus('Ready'); toast(`Couldn’t eject ${letter}. Close any windows using it and try again.`, true); }
});

// ---------------------------------------------------------------- start
(async () => {
  const init = await window.q2.init();
  settings = init.settings;
  document.documentElement.style.setProperty('--accent', init.accent);
  if (!init.mica) document.body.classList.add('no-mica');
  $('subFolder').value = settings.subFolder || '';
  $('musicOnly').checked = !!settings.musicOnly;
  $('mirror').checked = !!settings.mirror;
  $('allDrives').checked = !!settings.allDrives;
  $('ytmAuto').checked = settings.ytmAuto !== false;
  renderSource();
  await refreshDrives(settings.drive);
})();
