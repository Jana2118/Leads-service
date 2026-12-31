import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { now } from './clock.js';
import { openDb, setMeta } from './db.js';

export const KEEP = 30;
const stamp = () => new Date(now() + 5.5 * 3600e3).toISOString().slice(0, 19).replace(/[:T]/g, '-');

function check(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const ok = db.prepare('PRAGMA integrity_check').get();
    if (Object.values(ok)[0] !== 'ok') throw new Error('The backup file is damaged');
    db.prepare('SELECT COUNT(*) FROM users').get();
    db.prepare('SELECT COUNT(*) FROM schema_migrations').get();
  } finally {
    db.close();
  }
}

async function copyTo(db, file) {
  const part = file + '.part';
  fs.rmSync(part, { force: true });
  await backup(db, part);
  const copy = new DatabaseSync(part);
  copy.exec('PRAGMA journal_mode = DELETE');
  copy.close();
  check(part);
  fs.chmodSync(part, 0o600);
  fs.renameSync(part, file);
  return file;
}

export function markBackupGood(config) {
  if (!fs.existsSync(config.dbFile)) throw new Error(`There is no database at ${config.dbFile}`);
  const db = openDb(config.dbFile);
  try { setMeta(db, 'last_backup', now()); } finally { db.close(); }
}

/* hold: the daily job marks it good only after the copy elsewhere is safe */
export async function makeBackup(config, { hold = false } = {}) {
  if (!fs.existsSync(config.dbFile)) throw new Error(`There is no database at ${config.dbFile}`);
  fs.mkdirSync(config.backupDir, { recursive: true, mode: 0o700 });
  const db = openDb(config.dbFile);
  try {
    const file = await copyTo(db, path.join(config.backupDir, `ileads-${stamp()}.db`));
    if (!hold) setMeta(db, 'last_backup', now());
    const all = fs.readdirSync(config.backupDir).filter(f => /^ileads-.*\.db$/.test(f)).sort();
    for (const old of all.slice(0, Math.max(0, all.length - KEEP))) fs.rmSync(path.join(config.backupDir, old));
    return file;
  } finally {
    db.close();
  }
}

export async function restoreBackup(config, source) {
  const file = path.resolve(source);
  if (!fs.existsSync(file)) throw new Error(`There is no file at ${file}`);
  if (file === path.resolve(config.dbFile)) throw new Error('That is the current database itself');
  try { check(file); } catch (err) { throw new Error(`This is not a usable backup: ${err.message}`); }

  fs.mkdirSync(config.backupDir, { recursive: true, mode: 0o700 });
  const incoming = config.dbFile + '.incoming';
  fs.copyFileSync(file, incoming);
  let saved = '';
  if (fs.existsSync(config.dbFile)) {
    const db = new DatabaseSync(config.dbFile);
    try {
      saved = path.join(config.backupDir, `before-restore-${stamp()}.db`);
      await backup(db, saved);
    } finally {
      db.close();
    }
  }
  for (const ext of ['', '-wal', '-shm']) fs.rmSync(config.dbFile + ext, { force: true });
  fs.renameSync(incoming, config.dbFile);
  const db = openDb(config.dbFile);
  // People sign in again, and old waiting messages do not go out.
  db.exec("DELETE FROM sessions; DELETE FROM login_codes; DELETE FROM reset_links; DELETE FROM wa_pending; UPDATE wa_messages SET status = 'Not sent', sending = 0 WHERE status = 'Queued';");
  setMeta(db, 'last_backup', now());
  setMeta(db, 'wa_summary_last', now());
  db.close();
  return saved;
}
