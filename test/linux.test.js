'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseBlockDevices, fontFamily } = require('../linux');

const part = o => ({ type: 'part', fstype: 'exfat', size: 100, rm: false, ro: false, uuid: 'U', path: '/dev/x1', mountpoints: [null], ...o });
const tree = {
  blockdevices: [
    { name: 'loop0', type: 'loop', size: 5, rm: false, fstype: 'squashfs', mountpoints: ['/snap/x'] },
    { name: 'nvme0n1', type: 'disk', size: 900, rm: false, children: [
      part({ path: '/dev/nvme0n1p1', fstype: 'vfat', mountpoints: ['/boot/efi'] }), part({ path: '/dev/nvme0n1p2', fstype: 'ext4', mountpoints: ['/'] }), part({ path: '/dev/nvme0n1p3', fstype: 'ntfs' })] },
    { name: 'sda', type: 'disk', size: 900, rm: false, children: [part({ uuid: 'BACKUP', path: '/dev/sda1', fstype: 'ext4', mountpoints: ['/media/jo/Backup'] })] },
    { name: 'sdb', type: 'disk', size: 0, rm: true, fstype: null, mountpoints: [null] },
    { name: 'sdc', type: 'disk', size: 100, rm: true, children: [part({ uuid: 'Q2', label: 'SHANLING', path: '/dev/sdc1', mountpoints: ['/media/jo/SHANLING'] })] },
    { name: 'sdd', type: 'disk', size: 100, rm: true, fstype: 'vfat', uuid: 'WHOLE', path: '/dev/sdd', mountpoints: [null] },
    { name: 'mmcblk0', type: 'disk', size: 100, rm: false, children: [part({ uuid: 'SLOT', path: '/dev/mmcblk0p1', fstype: 'vfat', mountpoints: ['/run/media/jo/CARD'] })] },
  ],
};

test('only cards are listed: never the system disk, an empty reader or a snap', () => {
  const cards = parseBlockDevices(tree, false);
  assert.deepEqual(cards.map(c => [c.letter, c.fs, c.root, c.mounted]), [
    ['Q2', 'exFAT', '/media/jo/SHANLING', true], ['WHOLE', 'FAT32', '', false], ['SLOT', 'FAT32', '/run/media/jo/CARD', true]]);
});

test('all drives adds other mounted disks, still not the system’s', () => {
  assert.deepEqual(parseBlockDevices(tree, true).map(c => c.letter), ['BACKUP', 'Q2', 'WHOLE', 'SLOT']);
});

test('a system on an SD card or USB stick is left alone', () => {
  const t = { blockdevices: [{ name: 'mmcblk0', type: 'disk', size: 9, rm: true, children: [part({ mountpoints: ['/boot/firmware'], fstype: 'vfat' }), part({ mountpoints: ['/'], fstype: 'ext4' })] }] };
  assert.deepEqual(parseBlockDevices(t, true), []);
});

test('font names from GNOME', () => {
  assert.equal(fontFamily('Inter Variable Medium 11 @wght=500'), 'Inter Variable');
  assert.equal(fontFamily('Ubuntu Sans 11'), 'Ubuntu Sans');
  assert.equal(fontFamily('SF Pro Display Semi-Bold 10.5'), 'SF Pro Display');
});
