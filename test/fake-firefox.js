// A Firefox profile with made-up cookies, kept open and locked as Firefox does.
'use strict';
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const YEAR = 365 * 86400000;
// cookies: [{name, value, host, origin, expiry (ms), used}]. Returns {add, close}.
function firefox(dir, cookies = [], schema = 17) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'cookies.sqlite'));
  db.exec(`PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=WAL; PRAGMA user_version=${schema};
    CREATE TABLE IF NOT EXISTS moz_cookies (id INTEGER PRIMARY KEY, originAttributes TEXT NOT NULL DEFAULT '', name TEXT, value TEXT, host TEXT, path TEXT, expiry INTEGER, lastAccessed INTEGER, creationTime INTEGER, isSecure INTEGER, isHttpOnly INTEGER)`);
  const add = list => {
    for (const { name, value, host = '.youtube.com', origin = '', expiry = Date.now() + YEAR, used = Date.now(), at = '/' } of list) {
      db.prepare('INSERT INTO moz_cookies (originAttributes, name, value, host, path, expiry, lastAccessed, creationTime, isSecure, isHttpOnly) VALUES (?,?,?,?,?,?,?,?,1,1)')
        .run(origin, name, value, host, at, schema >= 16 ? expiry : Math.floor(expiry / 1000), BigInt(used) * 1000n, 0);
    }
  };
  add(cookies);
  return { add, close: () => db.close() };
}
const login = (who, more = {}) => ['SID', 'SAPISID', '__Secure-3PAPISID', 'LOGIN_INFO'].map(name => ({ name, value: `made-up-${who}-${name}`, ...more }));
const menu = name => ({ responseContext: { serviceTrackingParams: [{ params: [{ key: 'logged_in', value: name ? '1' : '0' }] }] },
  ...(name ? { actions: [{ openPopupAction: { popup: { header: { activeAccountHeaderRenderer: { accountName: { runs: [{ text: name }] } } } } } }] } : {}) });
module.exports = { firefox, login, menu };
