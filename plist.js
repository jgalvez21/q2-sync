// Property lists, the format iPhones talk in: enough of them for iphone.js. Reads XML and binary ones, writes XML.
'use strict';

const unescape = s => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) =>
  (hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[name] || all));
const escape = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function parseXml(text) {
  const re = /<!--[\s\S]*?-->|<[?!][^>]*>|<(\/?)(\w+)[^>]*?(\/?)>|<!\[CDATA\[([\s\S]*?)\]\]>|([^<]+)/g;
  const root = [];
  const stack = [{ tag: 'plist', value: root }];
  let leaf = null, body = '', key = null;
  const keys = [];
  const add = v => {
    const top = stack[stack.length - 1];
    if (top.tag === 'dict') top.value[key] = v; else top.value.push(v);
  };
  for (const [, close, tag, selfClosed, cdata, str] of text.matchAll(re)) {
    if (cdata !== undefined || str !== undefined) { if (leaf) body += cdata !== undefined ? cdata : unescape(str); continue; }
    if (!tag || tag === 'plist') continue;
    if (tag === 'dict' || tag === 'array') {
      if (close) { stack.pop(); key = keys.pop(); continue; }
      const value = tag === 'dict' ? Object.create(null) : [];
      add(value);
      if (!selfClosed) { stack.push({ tag, value }); keys.push(key); }
      continue;
    }
    if (!close && !selfClosed) { leaf = tag; body = ''; continue; }
    if (selfClosed) body = '';
    leaf = null;
    switch (tag) {
      case 'key': key = body; break;
      case 'true': case 'false': add(tag === 'true'); break;
      case 'integer': case 'real': add(Number(body)); break;
      case 'data': add(Buffer.from(body, 'base64')); break;
      default: add(body);
    }
  }
  return root[0];
}

function parseBinary(buf) {
  const t = buf.length - 32;
  const offsetSize = buf[t + 6], refSize = buf[t + 7];
  const uint = (at, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + buf[at + i]; return v; };
  const table = uint(t + 24, 8);
  const read = (ref, depth) => {
    if (depth > 64) throw new Error('This property list is nested too deep.');
    let at = uint(table + ref * offsetSize, offsetSize);
    const type = buf[at] >> 4;
    let n = buf[at++] & 15;
    if (type === 0) return n === 9 ? true : n === 8 ? false : null;
    if (type === 1) return n > 3 ? Number(buf.readBigInt64BE(at + 8)) : n === 3 ? Number(buf.readBigInt64BE(at)) : uint(at, 1 << n);
    if (type === 2) return n === 2 ? buf.readFloatBE(at) : buf.readDoubleBE(at);
    if (type === 3) return new Date(978307200000 + buf.readDoubleBE(at) * 1000).toISOString();
    if (n === 15) { const size = 1 << (buf[at++] & 15); n = uint(at, size); at += size; }
    const list = from => Array.from({ length: n }, (_, i) => read(uint(from + i * refSize, refSize), depth + 1));
    switch (type) {
      case 4: return Buffer.from(buf.subarray(at, at + n));
      case 5: return buf.toString('latin1', at, at + n);
      case 6: return Buffer.from(buf.subarray(at, at + n * 2)).swap16().toString('utf16le');
      case 10: case 12: return list(at);
      case 13: { const keys = list(at), values = list(at + n * refSize), o = Object.create(null); keys.forEach((k, i) => { o[k] = values[i]; }); return o; }
      default: return null;
    }
  };
  return read(uint(t + 16, 8), 0);
}

const parse = buf => (buf.toString('latin1', 0, 8) === 'bplist00' ? parseBinary(buf) : parseXml(buf.toString('utf8')));

function node(v) {
  if (Buffer.isBuffer(v)) return `<data>${v.toString('base64')}</data>`;
  if (Array.isArray(v)) return `<array>${v.map(node).join('')}</array>`;
  if (typeof v === 'boolean') return `<${v}/>`;
  if (typeof v === 'number') return Number.isInteger(v) ? `<integer>${v}</integer>` : `<real>${v}</real>`;
  if (v && typeof v === 'object') return `<dict>${Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `<key>${escape(k)}</key>${node(x)}`).join('')}</dict>`;
  return `<string>${escape(v)}</string>`;
}
const build = v => Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
  + `"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">${node(v)}</plist>\n`);

module.exports = { parse, build };
