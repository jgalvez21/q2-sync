// On Windows, for GitHub's machines: compares wpd.cs with Microsoft's own headers (interface and class ids, the order of
// the methods, property keys) and runs it without a phone.   node test/wpd-check.js
'use strict';
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { helper } = require('../android');

const kits = 'C:\\Program Files (x86)\\Windows Kits\\10\\Include';
const sdk = fs.readdirSync(kits).filter(v => fs.existsSync(path.join(kits, v, 'um', 'PortableDeviceApi.h'))).sort().pop();
const read = f => fs.readFileSync(path.join(kits, sdk, 'um', f), 'latin1');
const headers = ['PortableDeviceApi.h', 'PortableDeviceTypes.h', 'PortableDevice.h'].map(read).join('\n');
const cs = fs.readFileSync(path.join(__dirname, '..', 'wpd.cs'), 'utf8');

let checked = 0;
for (const [, guid, name, body] of cs.matchAll(/Guid\("([^"]+)"\)[^\]]*\]\s*public interface (\w+) \{([\s\S]*?)\n  \}/g)) {
  const c = new RegExp(`MIDL_INTERFACE\\("([^"]+)"\\)\\s*${name} : public (\\w+)\\s*\\{([\\s\\S]*?)\\n    \\};`).exec(headers);
  assert.ok(c, name);
  assert.equal(guid.toLowerCase(), c[1].toLowerCase(), name);
  let real = [...c[3].matchAll(/STDMETHODCALLTYPE (\w+)\(/g)].map(m => m[1]);
  if (c[2] === 'IStream') real = ['Read', 'Write', 'Seek', 'SetSize', 'CopyTo', 'Commit', 'Revert', 'LockRegion', 'UnlockRegion', 'Stat', 'Clone', ...real];
  const mine = [...body.matchAll(/^\s+(?:\[PreserveSig\] int|void) (\w+)\(/gm)].map(m => m[1]);
  assert.deepEqual(mine, real.slice(0, mine.length), name);
  checked++;
}
assert.equal(checked, 10);
const hex = s => s.split(',').map(x => parseInt(x.trim(), 16));
const guidOf = n => { const h = (v, l) => v.toString(16).padStart(l, '0'); return `${h(n[0], 8)}-${h(n[1], 4)}-${h(n[2], 4)}-${n.slice(3, 5).map(x => h(x, 2)).join('')}-${n.slice(5, 11).map(x => h(x, 2)).join('')}`; };
const consts = Object.fromEntries([...cs.matchAll(/(\w+) = "([0-9A-F-]{36})"/g)].map(m => [m[1], m[2].toLowerCase()]));
for (const [, name, group, pid] of cs.matchAll(/(WPD_\w+) = new Key\(("[^"]+"|\w+), (\d+)\)/g)) {
  const d = new RegExp(`DEFINE_PROPERTYKEY\\(\\s*${name}\\s*,([^)]*)\\)`).exec(headers);
  assert.ok(d, name);
  const parts = d[1].split(','), key = hex(parts.slice(0, 11).join(','));
  assert.equal(group.startsWith('"') ? group.slice(1, -1).toLowerCase() : consts[group], guidOf(key), name);
  assert.equal(Number(pid), Number(parts[11]), name);
  checked++;
}
for (const [, name, guid] of cs.matchAll(/(WPD_\w+) = new Guid\("([^"]+)"\)/g)) {
  const d = new RegExp(`DEFINE_GUID\\(\\s*${name}\\s*,([^)]*)\\)`).exec(headers);
  assert.ok(d, name);
  assert.equal(guid.toLowerCase(), guidOf(hex(d[1])), name);
  checked++;
}
for (const name of ['PortableDeviceManager', 'PortableDeviceFTM', 'PortableDeviceValues', 'PortableDeviceKeyCollection', 'PortableDevicePropVariantCollection']) {
  const d = new RegExp(`class DECLSPEC_UUID\\("([^"]+)"\\)\\s*${name};`).exec(headers);
  assert.ok(d, name);
  assert.equal(consts[name], d[1].toLowerCase(), name);
  checked++;
}
console.log(`${checked} definitions match the Windows SDK ${sdk}`);

(async () => {
  const w = helper();
  assert.deepEqual((await w.ask(['test'])).map(l => l.join(' ')), ['T Björk 5000000000 True 3 1 7 True']);
  console.log('devices:', JSON.stringify(await w.ask(['devices'])));
  await assert.rejects(w.ask(['open', '\\\\?\\usb#vid_0000&pid_0000#nothing']));
  w.end();
  console.log('OK');
})().catch(e => { console.error(e); process.exit(1); });
