// What Q2 Sync needs from Linux: finding, mounting and ejecting the card (lsblk, udisks, gio), and
// the desktop's font and window-button side. Windows has its own versions in main.js.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

function run(cmd, args, timeout = 15000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C.UTF-8' } },
      (err, stdout, stderr) => (err ? reject(new Error(String(stderr).trim() || err.message)) : resolve(stdout)));
  });
}

const FS_NAMES = { vfat: 'FAT32', exfat: 'exFAT', ntfs: 'NTFS', ntfs3: 'NTFS' };
const USER_MOUNT = /^\/(media|run\/media|mnt)(\/|$)/;

// The cards in lsblk's tree. A card is a partition (or a whole disk without partitions) with a file
// system, on a removable disk or an SD slot (mmcblk, which doesn't call itself removable). With all,
// any other disk mounted where people mount things too. A disk the system runs from is never listed.
function parseBlockDevices(tree, all) {
  const cards = [];
  const mounts = d => (d.mountpoints || [d.mountpoint]).filter(Boolean);
  const hasSystem = d => mounts(d).some(m => !USER_MOUNT.test(m)) || (d.children || []).some(hasSystem);
  for (const disk of tree.blockdevices || []) {
    if (disk.type !== 'disk' || !Number(disk.size)) continue;
    const removable = !!disk.rm || /^mmcblk\d+$/.test(disk.name);
    if ((!removable && !all) || hasSystem(disk)) continue;
    for (const p of disk.children && disk.children.length ? disk.children : [disk]) {
      if (!p.fstype || /^(swap|crypto_LUKS|LVM2_member|linux_raid_member|squashfs)$/.test(p.fstype)) continue;
      const root = mounts(p)[0] || '';
      if (!root && !removable) continue;
      if (/efi system/i.test(p.parttypename || '')) continue;
      cards.push({
        letter: p.uuid || p.path, dev: p.path, root, mounted: !!root, label: p.label || '',
        fs: FS_NAMES[p.fstype] || p.fstype, size: Number(p.size) || 0, free: 0, removable, readOnly: !!p.ro,
        id: p.uuid || '', usb: disk.tran === 'usb', model: [disk.vendor, disk.model].map(s => (s || '').trim()).filter(Boolean).join(' '),
      });
    }
  }
  return cards;
}

async function listDrives(all) {
  const out = await run('lsblk', ['-J', '-b', '-o', 'NAME,PATH,TYPE,SIZE,RM,RO,FSTYPE,LABEL,UUID,PARTTYPENAME,MOUNTPOINTS,TRAN,VENDOR,MODEL']);
  const cards = parseBlockDevices(JSON.parse(out), all);
  for (const c of cards) {
    if (!c.mounted) continue;
    try {
      const s = await fs.promises.statfs(c.root);
      c.size = s.blocks * s.bsize; c.free = s.bavail * s.bsize;
    } catch { /* unplugged just now */ }
    try { await fs.promises.access(c.root, fs.constants.W_OK); } catch { c.readOnly = true; }
  }
  return cards;
}

// Changes whenever a card is plugged in, mounted, unmounted or removed. Reads only /sys and /proc.
function signature() {
  let s = '';
  try {
    for (const n of fs.readdirSync('/sys/class/block').sort()) {
      if (/^(loop|ram|zram|dm-|sr)/.test(n)) continue;
      s += n + ':' + fs.readFileSync(`/sys/class/block/${n}/size`, 'utf8').trim() + ' ';
    }
  } catch { }
  try { s += fs.readFileSync('/proc/self/mounts', 'utf8').split('\n').filter(l => USER_MOUNT.test(l.split(' ')[1] || '')).join('\n'); } catch { }
  return s;
}

const isMounted = dev => fs.readFileSync('/proc/self/mounts', 'utf8').split('\n').some(l => l.split(' ')[0] === dev);

async function mount(card) {
  await run('udisksctl', ['mount', '-b', card.dev, '--no-user-interaction'], 30000);
}

// The way Files does it (gio, which also ejects the reader's card); plain unmounting when that can't.
// Both write what is still in memory first, which can take a while on a slow card.
async function eject(card) {
  let last;
  for (const [cmd, args] of [['gio', ['mount', '-e', card.root]], ['udisksctl', ['unmount', '-b', card.dev, '--no-user-interaction']]]) {
    try { await run(cmd, args, 300000); } catch (e) { last = e; }
    if (!isMounted(card.dev)) return true;
  }
  if (last) console.error('eject:', last.message);
  return false;
}

// {font, buttonsLeft} from GNOME's settings, so the window follows the desktop.
async function desktop() {
  const get = async (schema, key) => { try { return (await run('gsettings', ['get', schema, key], 3000)).trim().replace(/^'|'$/g, ''); } catch { return ''; } };
  const [font, layout] = await Promise.all([
    get('org.gnome.desktop.interface', 'font-name'), get('org.gnome.desktop.wm.preferences', 'button-layout')]);
  return { font: fontFamily(font), buttonsLeft: /close/.test(layout.split(':')[0]) };
}

// 'Inter Variable Medium 11 @wght=500' -> 'Inter Variable'
function fontFamily(pango) {
  return pango.replace(/\s+@.*$/, '').replace(/\s+[\d.]+$/, '')
    .replace(/(\s+(Thin|Light|Regular|Medium|Semi-?Bold|Bold|Heavy|Italic|Oblique))+$/i, '').replace(/,$/, '').trim();
}

function defaultLibrary(home, music) {
  for (const d of ['iCloud Drive/Music', 'iCloudDrive/Music', 'iCloud/Music']) {
    const p = path.join(home, d);
    try { if (fs.statSync(p).isDirectory()) return p; } catch { }
  }
  return music;
}

module.exports = { listDrives, parseBlockDevices, signature, mount, eject, desktop, fontFamily, defaultLibrary };
