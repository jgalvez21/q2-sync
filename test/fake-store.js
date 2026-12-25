// Small card apps and themes in ZIPs, and a pretend GitHub that lists and serves them.
'use strict';
const crypto = require('crypto');
const zlib = require('zlib');

const sha256 = d => crypto.createHash('sha256').update(d).digest('hex');

// files: {name: text or Buffer}. store: names kept uncompressed. spoil: a name whose bytes are damaged.
function zip(files, { store = [], spoil } = {}) {
  const parts = [], dir = [];
  let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content), n = Buffer.from(name), method = store.includes(name) ? 0 : 8;
    const packed = method ? zlib.deflateRawSync(data) : Buffer.from(data);
    const h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(method, 8); h.writeUInt32LE(zlib.crc32(data), 14);
    h.writeUInt32LE(packed.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(method, 10); c.writeUInt32LE((zlib.crc32(data) ^ (name === spoil ? 1 : 0)) >>> 0, 16);
    c.writeUInt32LE(packed.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, n, packed); dir.push(c, n);
    at += 30 + n.length + packed.length;
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(22), count = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10);
  end.writeUInt32LE(d.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, end]);
}

const app = (id, more = {}, manifest = `name=${id}\n`) => zip({ [`.${id}/q2app`]: manifest, [`.${id}/run`]: '#!/bin/sh\n', [`.${id}/q2-${id}`]: `program of ${id}`, 'INSTALL.txt': 'x', [`__MACOSX/.${id}/._run`]: 'x', ...more });
const theme = (id, version, more = {}) => zip({ [`Q2Pod/themes/${id}/theme.txt`]: `q2theme 1\nname ${id}\nversion ${version}\n`, [`Q2Pod/themes/${id}/a.ttf`]: 'font', ...more });

// releases: {'owner/repo': {tag, zip, ...}}, themes: {'id-version': zip}. asked: the addresses asked for.
function fakeStore({ sources = '', themes = '', releases = {}, themeZips = {}, icons } = {}) {
  const asked = [], answer = (tag, name, base, data) => Response.json({ tag_name: tag, assets: [
    { name: 'notes.txt', size: 1, digest: null, browser_download_url: `${base}/notes.txt` },
    { name, size: data.length, digest: 'sha256:' + sha256(data), browser_download_url: `${base}/${name}` }] });
  const none = () => new Response('', { status: 404 });
  const f = async url => {
    asked.push(url = String(url));
    if (f.offline) throw new TypeError('fetch failed');
    if (f.busy && url.startsWith('https://api.')) return new Response('', { status: 403 });
    const raw = 'https://raw.githubusercontent.com/DiamondBond/';
    if (url === raw + 'q2-pod/main/sources.list') return new Response(sources);
    if (url === raw + 'q2-pod-themes/main/themes.list') return new Response(themes);
    if (icons && url === raw + 'q2-pod/main/assets/icons/store.list') return new Response(icons.list);
    if (icons && url === raw + 'q2-pod/main/assets/icons/store.png') return new Response(icons.png);
    if (url.startsWith(raw + 'q2-pod-themes/main/screenshots/')) return new Response(Buffer.from('\x89PNG\r\n\x1a\nshot', 'latin1'));
    let m = /^https:\/\/api\.github\.com\/repos\/DiamondBond\/q2-pod-themes\/releases\/tags\/(.+)$/.exec(url);
    if (m) return themeZips[m[1]] ? answer(m[1], m[1].replace(/-[^-]+$/, '') + '.zip', `https://github.com/DiamondBond/q2-pod-themes/releases/download/${m[1]}`, themeZips[m[1]]) : none();
    m = /^https:\/\/github\.com\/DiamondBond\/q2-pod-themes\/releases\/download\/([^/]+)\//.exec(url);
    if (m) return new Response(themeZips[m[1]]);
    m = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases\/latest$/.exec(url);
    if (m) { const r = releases[m[1]]; return r ? answer(r.tag, 'app.zip', `https://github.com/${m[1]}/releases/download/${r.tag}`, r.zip) : none(); }
    m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/latest$/.exec(url);
    if (m) return releases[m[1]] ? new Response(null, { status: 302, headers: { location: `https://github.com/${m[1]}/releases/tag/${releases[m[1]].tag}` } }) : none();
    m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/download\//.exec(url);
    if (m) return new Response(releases[m[1]].serve || releases[m[1]].zip);
    throw new Error(url);
  };
  return Object.assign(f, { asked, releases, themeZips });
}

module.exports = { zip, app, theme, fakeStore };
