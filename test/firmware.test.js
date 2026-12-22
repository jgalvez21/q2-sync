'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const fw = require('../firmware');
const { makeUpdate, fakeGitHub, release } = require('./fake-firmware');

const card = () => fs.mkdtempSync(path.join(os.tmpdir(), 'q2fw-'));
const left = root => fs.readdirSync(root).sort();
const latest = gh => { fw.forget(); return fw.latest({ fetchImpl: gh }); };

test('puts the latest update on the card, over an older one', async () => {
  const root = card(), tar = makeUpdate('V2070'), gh = fakeGitHub('2.0.7', tar);
  assert.equal(await fw.onCard(root), null);
  fs.writeFileSync(path.join(root, 'update.tar'), makeUpdate('V2061'));
  assert.equal((await fw.onCard(root)).version, '2.0.6 beta 1');
  const steps = new Set();
  const r = await fw.install(root, await latest(gh), { fetchImpl: gh, onProgress: s => steps.add(s) });
  assert.equal(r.version, '2.0.7');
  assert.deepEqual([...steps], ['download', 'copy']);
  assert.ok(fs.readFileSync(path.join(root, 'update.tar')).equals(tar));
  assert.deepEqual(await fw.onCard(root), { version: '2.0.7', size: tar.length });
  assert.deepEqual(left(root), ['update.tar']);
});

test('a bad update never replaces the one on the card', async () => {
  const good = makeUpdate('V2070');
  const cases = [
    [fakeGitHub('2.0.7', good, { serve: Buffer.concat([good.subarray(0, 600), Buffer.from([1]), good.subarray(601)]) }), /damaged/],
    [fakeGitHub('2.0.7', good, { serve: good.subarray(0, 2000) }), /damaged/],
    [fakeGitHub('2.0.7', good, { serve: Buffer.concat([good, good]) }), /damaged/],
    [fakeGitHub('2.0.7', makeUpdate('V2070', { device: 'Shanling Q1' })), /isn’t an update for the Shanling Q2/],
    [fakeGitHub('2.0.7', makeUpdate('V2070', { spoil: true })), /rootfs.squashfs is damaged/],
    [fakeGitHub('2.0.7', makeUpdate('V2070', { noKernel: true })), /xImage is damaged/],
    [fakeGitHub('2.0.8', good), /says it’s 2.0.7, not 2.0.8/],
    [fakeGitHub('2.0.7', Buffer.from('<html>')), /can’t be used/],
    [fakeGitHub('2.0.7', good, { status: 404 }), /404/],
  ];
  for (const [gh, error] of cases) {
    const root = card(), old = makeUpdate('V2060');
    fs.writeFileSync(path.join(root, 'update.tar'), old);
    await assert.rejects(async () => fw.install(root, await latest(gh), { fetchImpl: gh }), error);
    assert.ok(fs.readFileSync(path.join(root, 'update.tar')).equals(old));
    assert.deepEqual(left(root), ['update.tar']);
  }
});

test('stopping while it copies leaves the card as it was', async () => {
  const root = card(), gh = fakeGitHub('2.0.7', makeUpdate('V2070')), stop = new AbortController();
  await assert.rejects(async () => fw.install(root, await latest(gh), { fetchImpl: gh, signal: stop.signal, onProgress: s => s === 'copy' && stop.abort() }));
  assert.deepEqual(left(root), []);
});

test('a release without a checksum, or a beta tag, is refused', () => {
  const good = release('2.0.7', Buffer.from('x')), asset = good.assets[0];
  assert.equal(fw.parseRelease(good).url, 'https://github.com/DiamondBond/q2-pod/releases/download/2.0.7/update.tar');
  for (const r of [{ ...good, assets: [] }, { ...good, assets: [{ ...asset, digest: null }] }, { ...good, tag_name: '../x' }, {}]) {
    assert.throws(() => fw.parseRelease(r), /no update this app can check/);
  }
});

test('an update changed by someone else is refused', () => {
  const good = release('2.0.7', Buffer.from('x')), other = release('2.0.7', Buffer.from('y'));
  assert.throws(() => fw.parseRelease({ ...good, assets: other.assets }), /doesn’t match its author’s checksum/);
  assert.throws(() => fw.parseRelease({ ...good, body: 'Fixes' }), /doesn’t list/);
  assert.throws(() => fw.parseRelease({ ...good, author: { login: 'someone' } }), /published by its author/);
  assert.throws(() => fw.parseRelease({ ...good, assets: [{ ...good.assets[0], uploader: { login: 'someone' } }] }), /published by its author/);
});

test('notices when the copy on the card changes', async () => {
  const root = card(), gh = fakeGitHub('2.0.7', makeUpdate('V2070')), r = await latest(gh);
  await fw.install(root, r, { fetchImpl: gh });
  assert.equal(await fw.matches(root, r), true);
  const f = fs.openSync(path.join(root, 'update.tar'), 'r+');
  const { atime, mtime } = fs.fstatSync(f);
  fs.writeSync(f, 'X', 5 << 20); fs.closeSync(f);
  fs.utimesSync(path.join(root, 'update.tar'), atime, mtime);      // the same date, as exFAT can leave it
  assert.equal((await fw.onCard(root)).version, '2.0.7');
  assert.equal(await fw.matches(root, r), false);
});

test('GitHub busy or out of reach', async () => {
  await assert.rejects(latest(async () => new Response('', { status: 403 })), /busy/);
  await assert.rejects(latest(async () => { throw new TypeError('fetch failed'); }), /internet/);
});

test('names versions, and other files called update.tar', async () => {
  assert.deepEqual(['V2070', 'V2082', 'V1.39'].map(fw.versionName), ['2.0.7', '2.0.8 beta 2', 'V1.39']);
  const root = card();
  fs.writeFileSync(path.join(root, 'update.tar'), 'x');
  assert.deepEqual(await fw.onCard(root), { version: null, size: 1 });
});
