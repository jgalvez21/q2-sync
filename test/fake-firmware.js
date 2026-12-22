// A small update.tar laid out as Q2 Pod's, and a pretend GitHub that serves it.
'use strict';
const crypto = require('crypto');

const hash = (kind, d) => crypto.createHash(kind).update(d).digest('hex');

function entry(name, data) {
  const h = Buffer.alloc(512);
  h.write(name, 0);
  h.write('0000644\0', 100);
  h.write((data ? data.length : 0).toString(8).padStart(11, '0') + '\0', 124);
  h.write(data ? '0' : '5', 156);
  h.write('ustar  \0', 257);
  h.fill(' ', 148, 156);
  h.write(h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
  return Buffer.concat([h, data || Buffer.alloc(0), Buffer.alloc(data ? (512 - data.length % 512) % 512 : 0)]);
}

function makeUpdate(version, { device = 'Shanling Q2', spoil, noKernel, size = 9 << 20 } = {}) {
  const kernel = Buffer.alloc(5000, 7), rootfs = Buffer.alloc(size, 9);
  const info = `${device}\n${version}\n${hash('md5', kernel)}  recovery-update/xImage\n${hash('md5', rootfs)}  recovery-update/rootfs.squashfs\n`;
  if (spoil) rootfs[100] = 1;
  return Buffer.concat([
    entry('firmware_v20.info', Buffer.from(info)), entry('recovery-update/'),
    ...(noKernel ? [] : [entry('recovery-update/xImage', kernel)]), entry('recovery-update/rootfs.squashfs', rootfs), Buffer.alloc(1024)]);
}

const release = (tag, tar) => ({
  tag_name: tag, author: { login: 'DiamondBond' }, body: `- Fixes\n\nSHA-256 of update.tar: ${hash('sha256', tar)}`,
  assets: [{ name: 'update.tar', size: tar.length, digest: 'sha256:' + hash('sha256', tar), uploader: { login: 'DiamondBond' } }],
});

// A fetch() that knows one release. serve: what it really sends for the tar.
function fakeGitHub(tag, tar, { serve = tar, status = 200, ...changes } = {}) {
  return async url => (String(url).startsWith('https://api.github.com/')
    ? Response.json({ ...release(tag, tar), ...changes })
    : new Response(serve, { status }));
}

module.exports = { makeUpdate, fakeGitHub, release };
