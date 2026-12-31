'use strict';
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('../store');
const { zip, app, theme, fakeStore } = require('./fake-store');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'q2store-'));
const put = (root, files) => { for (const [n, d] of Object.entries(files)) { const p = path.join(root, n); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, d); } };
const read = (root, n) => { try { return fs.readFileSync(path.join(root, n), 'utf8'); } catch { return null; } };
// Every file on the card, to compare it before and after
const all = (root, at = '') => Object.assign({}, ...fs.readdirSync(path.join(root, at), { withFileTypes: true }).map(e => (e.isDirectory() ? all(root, path.join(at, e.name)) : { [path.join(at, e.name).replaceAll('\\', '/')]: read(root, path.join(at, e.name)) })));
const item = (id, more = {}) => ({ key: id, id, kind: 'app', name: id, repo: `someone/q2-${id}`, dir: `.${id}`, bin: `.${id}/q2-${id}`, keep: [], ...more });
const themeItem = (id, version) => ({ key: 't:' + id, id, kind: 'theme', name: id, version, repo: 'DiamondBond/q2-pod-themes' });
const gh1 = (id, tag, z, more = {}) => fakeStore({ sources: `someone/q2-${id} ${id}\n`, releases: { [`someone/q2-${id}`]: { tag, zip: z, ...more } } });
const install = (root, it, gh, o = {}) => store.install(root, it, { fetchImpl: gh, ...o });

beforeEach(() => store.forget());

test('reads the official list as the Q2 does', () => {
  const items = store.parseSources(['# comment', 'DiamondBond/q2-rockbox Rockbox', 'a/q2-one First app\r', 'b/two', '-c/q2-gone Gone', 'x/q2-one Repeated', 'x/q2-rockbox Not it',
    'bad line here', 'a/q2-UPPER No', 'a/q2-coverflow Reserved', 'jgalvez21/q2-ytmusic YouTube Music', '[Games]', 'd/q2-doom Doom', '[Apps]', 'e/q2-manga Manga', '[Languages]', 'DiamondBond/q2-langs Languages'].join('\n'));
  assert.deepEqual(items.map(i => [i.id, i.kind, i.name, i.owner, !!i.dropped]), [
    ['rockbox', 'app', 'Rockbox', 'DiamondBond', false], ['one', 'app', 'First app', 'a', false], ['two', 'app', 'two', 'b', false],
    ['gone', 'app', 'Gone', 'c', true], ['doom', 'game', 'Doom', 'd', false], ['manga', 'app', 'Manga', 'e', false]]);
  assert.equal(items[0].bin, '.rockbox/rockbox');
  assert.equal(items[2].bin, '.two/q2-two');
});

test('reads the list of themes, newer levels too', () => {
  const t = store.parseThemes('# id  version  level  Name\npaper         2  4  Paper\ncupertino-32  4  4  Cupertino Compact\ncore  1  6  Core\nlater  1  7  Later\nmuch  1  12  Much later\n../x  1  4  Bad\none 1 4 Single spaces\n');
  assert.deepEqual(t.map(i => [i.key, i.version, i.name, i.needs]), [['t:paper', '2', 'Paper', undefined], ['t:cupertino-32', '4', 'Cupertino Compact', undefined],
    ['t:core', '1', 'Core', 'Q2 Pod 2.1.3 or later'], ['t:later', '1', 'Later', 'the newest Q2 Pod'], ['t:much', '1', 'Much later', 'the newest Q2 Pod']]);
});

test('new apps get their text from Q2 Pod’s own page', () => {
  const page = `<tr valign="top">\n    <td width="200"><b><a href="https://github.com/a/q2-new">New</a></b></td>\n    <td>Plays <b>this &amp; that</b>. In <b>Library → Apps</b>.</td>\n    <td></td>\n</tr>`;
  assert.deepEqual(store.parseTexts(page), { 'a/q2-new': { short: 'Plays this & that', desc: 'Plays this & that. In Library → Apps.' } });
  assert.deepEqual(store.parseTexts('404'), {});
});

test('knows the looks in a theme’s one download', () => {
  const names = raw => store.parseLooks(raw).map(l => [l.id, l.name]);
  assert.deepEqual(names('name Paper\nend\n'), []);
  assert.deepEqual(names('bundle neo\n'), [['', 'Dark'], ['light', 'Light']]);
  assert.deepEqual(names('variant summer Summer\nvariant ../x Bad\nvariant pond Old Pond\r\n'), [['', 'Summer'], ['pond', 'Old Pond']]);
  assert.deepEqual(names('bundle core\nvariant blue Blue\nvariant lime Lime\n'), [['', 'Blue'], ['light', 'Light'], ['lime', 'Lime']]);
});

test('the catalogue is kept for when there is no internet', async () => {
  const png = Buffer.from('\x89PNG\r\n\x1a\nicons', 'latin1');
  const icons = { png, list: `a/q2-zero\na/q2-one\n${crypto.createHash('sha256').update(png).digest('hex')}\n` };
  const gh = fakeStore({ sources: 'a/q2-one One\n[Games]\na/q2-two Two\n', themes: 'paper  2  4  Paper\n', icons }), cacheDir = tmp();
  const c = await store.catalogue({ cacheDir, fetchImpl: gh });
  assert.deepEqual(c.items.map(i => i.key), ['one', 'two', 't:paper']);
  assert.equal(c.items[0].icon, 2);          // the first square is the one for apps without their own
  assert.equal(c.items[1].icon, 0);
  assert.equal(c.sheet, 'data:image/png;base64,' + png.toString('base64'));
  assert.equal(c.offline, undefined);
  const n = gh.asked.length;
  await store.catalogue({ cacheDir, fetchImpl: gh });
  assert.equal(gh.asked.length, n);          // not asked again so soon
  store.forget();
  gh.offline = true;
  const later = await store.catalogue({ cacheDir, fetchImpl: gh });
  assert.deepEqual(later.items.map(i => i.key), ['one', 'two', 't:paper']);
  assert.equal(later.sheet, c.sheet);
  assert.match(later.offline, /couldn’t reach GitHub/);
  store.forget();
  await assert.rejects(store.catalogue({ cacheDir: tmp(), fetchImpl: gh }), /couldn’t reach GitHub/);
});

test('icons that don’t match their list aren’t used', async () => {
  const c = await store.catalogue({ cacheDir: tmp(), fetchImpl: fakeStore({ sources: 'a/q2-one One', icons: { png: Buffer.from('other'), list: `a/q2-one\n${'0'.repeat(64)}\n` } }) });
  assert.equal(c.sheet, null);
  assert.equal(c.items[0].icon, 0);
});

test('installs an app where the Q2 finds it, with the App Store’s records', async () => {
  const root = tmp(), steps = new Set();
  const r = await install(root, item('one', { kind: 'app' }), gh1('one', 'v1.2', app('one', { '.one/art/a.png': 'pic' }, 'name=One\nrow=library\nroot=1\nneeds=vault,two\n')), { onProgress: s => steps.add(s) });
  assert.deepEqual(r, { version: 'v1.2', row: 'library', root: true, needs: ['vault', 'two'] });
  assert.deepEqual(all(root), {
    '.one/q2app': 'name=One\nrow=library\nroot=1\nneeds=vault,two\n', '.one/run': '#!/bin/sh\n', '.one/q2-one': 'program of one', '.one/art/a.png': 'pic',
    '.q2/store/apps/one.tag': 'v1.2', '.q2/store/apps/one.files': '.one/q2app\n.one/run\n.one/q2-one\n.one/art/a.png\n' });
  assert.deepEqual([...steps], ['download', 'copy']);
  assert.deepEqual(await store.installed(root, [item('one'), item('two')]), { one: { version: 'v1.2', row: 'library', root: true } });
});

test('an update replaces the app’s files and keeps the rest', async () => {
  const root = tmp(), it = item('one');
  await install(root, it, gh1('one', 'v1', app('one')));
  put(root, { '.one/userdata/login': 'secret', 'Music/a.flac': 'song' });
  store.forget();
  await install(root, it, gh1('one', 'v2', app('one', { '.one/run': 'new run', '.one/new': 'n' })));
  const now = all(root);
  assert.equal(now['.one/run'], 'new run');
  assert.equal(now['.one/new'], 'n');
  assert.equal(now['.one/userdata/login'], 'secret');
  assert.equal(now['Music/a.flac'], 'song');
  assert.equal(now['.q2/store/apps/one.tag'], 'v2');
  assert.deepEqual(fs.readdirSync(path.join(root, '.q2/store')), ['apps']);
});

test('an app the Q2 moved to .q2/apps is updated and removed there', async () => {
  const root = tmp(), it = item('one'), m = 'name=One\nrelocatable=1\n';
  put(root, { '.q2/apps/one/q2-one': 'old', '.q2/apps/one/q2app': m, '.q2/apps/one/userdata': 'u', '.q2/store/apps/one.tag': 'v1' });
  await install(root, it, gh1('one', 'v2', app('one', {}, m)));
  assert.equal(read(root, '.q2/apps/one/q2-one'), 'program of one');
  assert.equal(read(root, '.q2/apps/one/userdata'), 'u');
  assert.ok(!fs.existsSync(path.join(root, '.one')));
  assert.equal((await store.installed(root, [it])).one.version, 'v2');
  // A release that can't live there goes back to the root, with its data
  store.forget();
  await install(root, it, gh1('one', 'v3', app('one')));
  assert.equal(read(root, '.one/q2-one'), 'program of one');
  assert.equal(read(root, '.one/userdata'), 'u');
  assert.ok(!fs.existsSync(path.join(root, '.q2/apps/one')));
  await store.remove(root, it, [it]);
  assert.deepEqual(all(root), {});
});

test('a bad download never touches the card’s app', async () => {
  const good = app('one'), z = files => app('one', files);
  const cases = [
    [gh1('one', 'v2', good, { serve: Buffer.concat([good.subarray(0, 60), Buffer.from([1]), good.subarray(61)]) }), /damaged/],
    [gh1('one', 'v2', zip({ '.one/q2app': 'x', '.one/q2-one': 'p' }, { spoil: '.one/q2-one' })), /damaged/],
    [gh1('one', 'v2', z({ '.one/../../evil': 'x' })), /unsafe/],
    [gh1('one', 'v2', z({ '.one/a\\b': 'x' })), /unsafe/],
    [gh1('one', 'v2', z({ '.one/a:b': 'x' })), /unsafe/],
    [gh1('one', 'v2', z({ '.one/RUN': 'x' })), /unsafe/],
    [gh1('one', 'v2', zip({ '.two/q2-two': 'x' })), /isn’t an app/],
    [gh1('one', 'v2', zip({ '.one/q2app': 'x' })), /isn’t an app/],
    [gh1('one', 'v2', Buffer.from('<html>')), /isn’t an app/],
    [fakeStore({ sources: 'someone/q2-one One' }), /no download/],
    [fakeStore({ sources: '-someone/q2-one One' }), /taken off/],
    [fakeStore({ sources: 'other/q2-one One' }), /taken off/],
  ];
  for (const [gh, wanted] of cases) {
    const root = tmp();
    put(root, { '.one/q2-one': 'old', '.one/q2app': 'old', '.q2/store/apps/one.tag': 'v1' });
    const before = all(root);
    store.forget();
    await assert.rejects(install(root, item('one'), gh), wanted);
    assert.deepEqual(all(root), before);
  }
});

test('GitHub’s limit and no internet are told apart', async () => {
  const gh = gh1('one', 'v1', app('one'));
  gh.busy = true;
  await assert.rejects(install(tmp(), item('one'), gh), /busy/);
  gh.offline = true;
  await assert.rejects(install(tmp(), item('one'), gh), /couldn’t reach GitHub/);
});

test('when a file can’t be replaced, the app goes back to how it was', async () => {
  const root = tmp();
  put(root, { '.one/q2-one': 'old', '.one/q2app': 'old', '.one/run': 'old', '.one/zzz/in the way': 'x', '.q2/store/apps/one.tag': 'v1', '.q2/store/apps/one.files': 'old' });
  const before = all(root);
  await assert.rejects(install(root, item('one'), gh1('one', 'v2', app('one', { '.one/new': 'n', '.one/zzz': 'a file where the card has a folder' }))));
  assert.deepEqual(all(root), before);
});

test('stopping leaves the card as it was', async () => {
  const root = tmp(), stop = new AbortController();
  put(root, { '.one/q2-one': 'old' });
  await assert.rejects(install(root, item('one'), gh1('one', 'v2', app('one')), { signal: stop.signal, onProgress: s => { if (s === 'copy') stop.abort(); } }));
  assert.deepEqual(all(root), { '.one/q2-one': 'old' });
});

test('a backup left by an interrupted update isn’t written over', async () => {
  const root = tmp();
  put(root, { '.one/q2-one': 'half', '.q2/store/one.app-old/.one/q2-one': 'old' });
  await assert.rejects(install(root, item('one'), gh1('one', 'v2', app('one'))), /one\.app-old/);
  assert.equal(read(root, '.q2/store/one.app-old/.one/q2-one'), 'old');
});

test('the card needs room for it', async () => {
  await assert.rejects(install(tmp(), item('one'), gh1('one', 'v1', app('one')), { statfs: async () => ({ bavail: 10, bsize: 1 << 20 }) }), /needs \d+ MB free and has 10 MB/);
});

test('says which installed apps have an update', async () => {
  const root = tmp(), items = [item('one'), item('two'), item('three'), item('four'), themeItem('paper', '3')];
  put(root, { '.q2/store/apps/one.tag': '\nv1', '.one/q2-one': 'x', '.q2/store/apps/two.tag': 'v5', '.two/q2-two': 'x', '.three/q2-three': 'by hand', '.q2/themes/paper/theme.txt': 'q2theme 1\nversion 2\n' });
  const gh = fakeStore({ releases: { 'someone/q2-one': { tag: 'v2' }, 'someone/q2-two': { tag: 'v5' }, 'someone/q2-three': { tag: 'v9' } } });
  const got = await store.updates(await store.installed(root, items), items, { fetchImpl: gh });
  assert.deepEqual(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, [v.version, v.update]])), { one: ['v1', 'v2'], two: ['v5', undefined], three: [null, 'v9'], 't:paper': ['2', '3'] });
  assert.ok(gh.asked.every(u => !u.includes('api.github.com')));      // those are few an hour
  store.forget();
  gh.offline = true;
  const off = await store.updates(await store.installed(root, items), items, { fetchImpl: gh });
  assert.equal(off.one.update, undefined);
});

test('removes an app with its data, its own extra folder and its records', async () => {
  const root = tmp(), it = item('toolbox');
  await install(root, it, gh1('toolbox', 'v1', app('toolbox', {}, 'name=T\nremoves=toolbox-apply\r\n')));
  put(root, { '.toolbox/userdata/x': '1', '.toolbox-apply/y': '2', '.other/q2-other': 'x', 'Music/a.flac': 'song' });
  await store.remove(root, it, [it]);
  assert.deepEqual(all(root), { '.other/q2-other': 'x', 'Music/a.flac': 'song' });
});

test('an app can’t have another’s folder removed with it', async () => {
  const root = tmp(), it = item('one');
  put(root, { '.one/q2-one': 'x', '.one/q2app': 'removes=../Music', '.one-two/q2-one-two': 'x', 'Music/a': 'song' });
  await store.remove(root, it, [it, item('one-two')]);
  assert.deepEqual(all(root), { '.one-two/q2-one-two': 'x', 'Music/a': 'song' });
  put(root, { '.one/q2-one': 'x', '.one/q2app': 'removes=one-two' });
  await store.remove(root, it, [it, item('one-two')]);
  assert.deepEqual(all(root), { '.one-two/q2-one-two': 'x', 'Music/a': 'song' });
});

test('Rockbox and its themes share a folder: settings stay and each takes its own files', async () => {
  const root = tmp();
  const gh = fakeStore({ sources: 'DiamondBond/q2-rockbox Rockbox\nDiamondBond/q2-rockbox-themes Rockbox Themes', releases: {
    'DiamondBond/q2-rockbox': { tag: '1', zip: zip({ '.rockbox/rockbox': 'p', '.rockbox/q2app': 'row=library', '.rockbox/config.cfg': 'default', '.rockbox/fonts/both': 'f' }) },
    'DiamondBond/q2-rockbox-themes': { tag: '2', zip: zip({ '.rockbox/fonts/both': 'f', '.rockbox/wps/a': 'w' }) } } });
  const items = store.parseSources('DiamondBond/q2-rockbox Rockbox\nDiamondBond/q2-rockbox-themes Rockbox Themes');
  await assert.rejects(install(root, items[1], gh), /Install Rockbox first/);
  put(root, { '.rockbox/config.cfg': 'mine' });
  await install(root, items[0], gh);
  await install(root, items[1], gh);
  assert.equal(read(root, '.rockbox/config.cfg'), 'mine');
  await store.remove(root, items[1], items);
  assert.equal(read(root, '.rockbox/fonts/both'), 'f');
  assert.equal(read(root, '.rockbox/wps/a'), null);
  await install(root, items[1], gh);
  await store.remove(root, items[0], items);
  assert.deepEqual(all(root), { '.rockbox/config.cfg': 'mine' });
});

test('installs, updates and removes a theme', async () => {
  const root = tmp(), two = themeItem('paper', '2'), three = themeItem('paper', '3');
  const gh = fakeStore({ themeZips: { 'paper-2': theme('paper', '2', { 'Q2Pod/themes/paper/old.png': 'o' }), 'paper-3': theme('paper', '3') } });
  await install(root, two, gh);
  assert.equal((await store.installed(root, [two]))['t:paper'].version, '2');
  await install(root, three, gh);
  assert.deepEqual(Object.keys(all(root)), ['.q2/themes/paper/a.ttf', '.q2/themes/paper/theme.txt']);
  await store.remove(root, three, []);
  assert.deepEqual(all(root), {});
});

test('a theme copied by hand to the older folder is updated there', async () => {
  const root = tmp();
  put(root, { 'Q2Pod/themes/paper/theme.txt': 'q2theme 1\nversion 1\n' });
  await install(root, themeItem('paper', '2'), fakeStore({ themeZips: { 'paper-2': theme('paper', '2') } }));
  assert.deepEqual(Object.keys(all(root)), ['Q2Pod/themes/paper/a.ttf', 'Q2Pod/themes/paper/theme.txt']);
});

test('a theme that isn’t the version listed leaves the old one', async () => {
  const root = tmp();
  put(root, { '.q2/themes/paper/theme.txt': 'version 1\n' });
  await assert.rejects(install(root, themeItem('paper', '2'), fakeStore({ themeZips: { 'paper-2': theme('paper', '9') } })), /isn’t the theme/);
  assert.deepEqual(all(root), { '.q2/themes/paper/theme.txt': 'version 1\n' });
});

test('a theme’s picture is downloaded once', async () => {
  const gh = fakeStore(), cacheDir = tmp();
  const a = await store.screenshot(themeItem('paper', '2'), { cacheDir, fetchImpl: gh });
  assert.match(a, /^data:image\/png;base64,/);
  assert.equal(await store.screenshot(themeItem('paper', '2'), { cacheDir, fetchImpl: gh }), a);
  assert.equal(gh.asked.length, 1);
});
