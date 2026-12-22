'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { looksLike, kindOf } = require('../kind');
const { parseBlockDevices } = require('../linux');
const card = require('../card');

test('USB drives are told from card readers and slots', () => {
  for (const model of ['SanDisk Ultra', 'Kingston DataTraveler 3.0', 'Samsung Flash Drive FIT', 'SanDisk Cruzer Blade USB Device', 'USB DISK 3.0', ''])
    assert.equal(looksLike({ usb: true, model }), 'usb', model);
  for (const model of ['Generic STORAGE DEVICE', 'Generic MassStorageClass', 'Generic- SD/MMC/MS PRO', 'Realtek USB3.0 Card Reader', 'SDXC Card', 'Mass Storage SD Device'])
    assert.equal(looksLike({ usb: true, model }), 'card', model);
  assert.equal(looksLike({ usb: false, model: 'Samsung SSD 990' }), 'card');
});

test('your choice comes first, then what the drive says, then what it looks like', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'q2kind-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stick = { usb: true, model: 'SanDisk Ultra', root };
  assert.equal(await kindOf(stick), 'usb');
  const state = await card.load(root);
  await card.save(root, state);
  assert.equal(await kindOf(stick), 'card', 'synced by a version that only knew cards');
  state.kind = 'usb';
  await card.save(root, state);
  assert.equal((await card.load(root)).kind, 'usb');
  assert.equal(await kindOf({ ...stick, usb: false }), 'usb');
  assert.equal(await kindOf(stick, 'card'), 'card');
});

test('lsblk says what is on the USB port', () => {
  const disk = o => ({ name: 'sdb', type: 'disk', size: 9, rm: true, tran: 'usb', vendor: 'SanDisk ', model: 'Ultra', children: [{ type: 'part', fstype: 'vfat', uuid: 'A', path: '/dev/sdb1', mountpoints: ['/media/jo/A'] }], ...o });
  const [d] = parseBlockDevices({ blockdevices: [disk()] }, false);
  assert.deepEqual([d.id, d.usb, d.model], ['A', true, 'SanDisk Ultra']);
  assert.equal(parseBlockDevices({ blockdevices: [disk({ tran: null, vendor: null })] }, false)[0].usb, false);
});
