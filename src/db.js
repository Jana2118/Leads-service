import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { COMPANY, EMAIL, SERVICES, WA } from './defaults.js';
import { now } from './clock.js';

const MIG_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  migrate(db);
  seedIfEmpty(db);
  return db;
}

function migrate(db) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const applied = new Set(db.prepare('SELECT id FROM schema_migrations').all().map(r => r.id));
  const files = fs.readdirSync(MIG_DIR).filter(f => /^\d+\.sql$/.test(f)).sort();
  for (const file of files) {
    const id = Number(file.slice(0, 3));
    if (applied.has(id)) continue;
    const sql = fs.readFileSync(path.join(MIG_DIR, file), 'utf8');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)').run(id, now());
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

function seedIfEmpty(db) {
  const hasMeta = db.prepare('SELECT value FROM meta WHERE key = ?').get('rev');
  if (hasMeta) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const put = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
    put.run('rev', '1');
    put.run('next_user', '1');
    put.run('next_lead', '1001');
    put.run('next_appt', '1');
    put.run('next_task', '1');
    put.run('next_import', '1');
    put.run('next_sheet', '1');
    put.run('next_service', '11');
    put.run('next_msg', '1');
    put.run('next_reminder', '11');
    put.run('rr_turn', '0');
    const svc = db.prepare('INSERT INTO services (id, rev, name, desc, unit, rate, gst) VALUES (?, 1, ?, ?, ?, ?, ?)');
    for (const s of SERVICES) svc.run(s.id, s.name, s.desc, s.unit, s.rate, s.gst);
    const set = db.prepare('INSERT INTO settings (key, rev, value) VALUES (?, 1, ?)');
    set.run('wa', JSON.stringify(WA));
    set.run('email', JSON.stringify(EMAIL));
    set.run('company', JSON.stringify(COMPANY));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/* One rev for each transaction */
const txRev = new WeakMap();

export function withTx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  txRev.set(db, 0);
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* already rolled back */
    }
    throw err;
  } finally {
    txRev.delete(db);
  }
}

export function getMeta(db, key) {
  return db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? '';
}

export function setMeta(db, key, value) {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
}

export function currentRev(db) {
  return Number(getMeta(db, 'rev') || 0);
}

export function bumpRev(db) {
  if (txRev.get(db)) return txRev.get(db);
  const next = currentRev(db) + 1;
  setMeta(db, 'rev', next);
  if (txRev.has(db)) txRev.set(db, next);
  return next;
}

export function nextId(db, key, prefix) {
  const n = Number(getMeta(db, key) || 1);
  setMeta(db, key, n + 1);
  return prefix + n;
}

export function logChange(db, byId, what) {
  db.prepare('INSERT INTO change_log (at, by_id, what) VALUES (?, ?, ?)').run(now(), byId || null, what);
}

export function getSetting(db, key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : null;
}

export function setSetting(db, key, value, rev) {
  db.prepare('UPDATE settings SET rev = ?, value = ? WHERE key = ?').run(rev, JSON.stringify(value), key);
}
