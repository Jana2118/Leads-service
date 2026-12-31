import { currentRev, getSetting } from './db.js';
import { now } from './clock.js';
import { canSeeAppt, canSeeLead, canSeeTask, isMgr, visibleUsers, visibleWa } from './access.js';
import { apptFromRow, historyFromRow, importFromRow, leadFromRow, messageFromRow, serviceFromRow, sheetFromRow, taskFromRow } from './records.js';

const TOO_OLD = 20000;

function leadsSince(db, since) {
  const history = new Map();
  const rows = since
    ? db.prepare('SELECT h.* FROM lead_history h JOIN leads l ON l.id = h.lead_id WHERE l.rev > ? ORDER BY h.at, h.id').all(since)
    : db.prepare('SELECT * FROM lead_history ORDER BY at, id').all();
  for (const row of rows) {
    if (!history.has(row.lead_id)) history.set(row.lead_id, []);
    history.get(row.lead_id).push(historyFromRow(row));
  }
  return db.prepare('SELECT * FROM leads WHERE rev > ? ORDER BY rowid').all(since).map(row => leadFromRow(row, history.get(row.id) || []));
}

const apptsSince = (db, since) => db.prepare('SELECT * FROM appointments WHERE rev > ? ORDER BY rowid').all(since).map(apptFromRow);
const tasksSince = (db, since) => db.prepare('SELECT * FROM tasks WHERE rev > ? ORDER BY rowid').all(since).map(taskFromRow);

export function openCounts(db) {
  const tally = sql => new Map(db.prepare(sql).all().map(r => [r.who, r.n]));
  const owned = tally("SELECT owner AS who, COUNT(*) AS n FROM leads WHERE status NOT IN ('won', 'notint', 'junk') GROUP BY owner");
  const sold = tally("SELECT sales_id AS who, COUNT(*) AS n FROM leads WHERE status NOT IN ('won', 'notint', 'junk') GROUP BY sales_id");
  const out = {};
  for (const u of db.prepare('SELECT id, role FROM users WHERE active = 1 ORDER BY rowid').all()) {
    out[u.id] = (u.role === 'sales' ? sold : owned).get(u.id) || 0;
  }
  return out;
}

function leadLookup(db) {
  const stmt = db.prepare('SELECT id, owner, sales_id AS salesId FROM leads WHERE id = ?');
  return id => (id ? stmt.get(id) || null : null);
}

const messageTotal = db => db.prepare('SELECT COUNT(*) AS n FROM wa_messages').get().n;

export function bootstrap(db, user) {
  const mgr = isMgr(user);
  const admin = user.role === 'admin';
  const leads = leadsSince(db, 0).filter(l => canSeeLead(db, user, l));
  const seen = new Map(leads.map(l => [l.id, l]));
  return {
    rev: currentRev(db),
    now: now(),
    me: user.id,
    users: visibleUsers(db.prepare('SELECT * FROM users ORDER BY rowid').all(), user),
    services: db.prepare('SELECT * FROM services ORDER BY rowid').all().map(serviceFromRow),
    leads,
    appts: apptsSince(db, 0).filter(a => mgr || a.owner === user.id || seen.has(a.leadId)),
    tasks: tasksSince(db, 0).filter(t => mgr || t.to === user.id || t.by === user.id || seen.has(t.leadId)),
    imports: mgr ? db.prepare('SELECT * FROM imports ORDER BY at DESC, rowid DESC').all().map(importFromRow) : [],
    sheets: mgr ? db.prepare('SELECT * FROM sheets ORDER BY rowid').all().map(sheetFromRow) : [],
    wa: visibleWa(getSetting(db, 'wa'), user),
    waLog: admin ? db.prepare('SELECT * FROM wa_messages ORDER BY rowid DESC LIMIT 80').all().map(messageFromRow) : [],
    waLogTotal: admin ? messageTotal(db) : 0,
    email: admin ? getSetting(db, 'email') : null,
    emailLog: [],
    company: getSetting(db, 'company'),
    openCounts: openCounts(db),
  };
}

const settingRev = (db, key) => db.prepare('SELECT rev FROM settings WHERE key = ?').get(key)?.rev || 0;

export function changes(db, user, since, sessionRole) {
  const rev = currentRev(db);
  const n = Number(since);
  if (!Number.isFinite(n) || n < 1 || n > rev || rev - n > TOO_OLD || (sessionRole && sessionRole !== user.role)) {
    return { rev, full: true, set: {}, gone: {}, openCounts: openCounts(db) };
  }
  if (n === rev) return { rev, full: false, set: {}, gone: {}, openCounts: openCounts(db) };

  const admin = user.role === 'admin';
  const set = {};
  const gone = { leads: [], appts: [], tasks: [] };
  const put = (key, rows) => { if (rows.length) set[key] = rows; };
  const split = (key, rows, visible) => {
    const keep = [];
    for (const r of rows) visible(r) ? keep.push(r) : gone[key].push(r.id);
    put(key, keep);
  };
  const lookup = leadLookup(db);

  put('users', visibleUsers(db.prepare('SELECT * FROM users WHERE rev > ? ORDER BY rowid').all(n), user));
  put('services', db.prepare('SELECT * FROM services WHERE rev > ? ORDER BY rowid').all(n).map(serviceFromRow));
  split('leads', leadsSince(db, n), l => canSeeLead(db, user, l));
  split('appts', apptsSince(db, n), a => canSeeAppt(db, user, a, lookup(a.leadId)));
  split('tasks', tasksSince(db, n), t => canSeeTask(db, user, t, lookup(t.leadId)));

  for (const row of db.prepare('SELECT kind, id FROM deleted WHERE rev > ?').all(n)) {
    if ((row.kind === 'sheets' && !isMgr(user)) || (row.kind === 'waLog' && !admin)) continue;
    (gone[row.kind] ||= []).push(row.id);
  }

  if (isMgr(user)) {
    put('imports', db.prepare('SELECT * FROM imports WHERE rev > ? ORDER BY at DESC, rowid DESC').all(n).map(importFromRow));
    put('sheets', db.prepare('SELECT * FROM sheets WHERE rev > ? ORDER BY rowid').all(n).map(sheetFromRow));
  }
  if (settingRev(db, 'wa') > n) set.wa = visibleWa(getSetting(db, 'wa'), user);
  if (settingRev(db, 'company') > n) set.company = getSetting(db, 'company');
  if (admin) {
    if (settingRev(db, 'email') > n) set.email = getSetting(db, 'email');
    put('waLog', db.prepare('SELECT * FROM wa_messages WHERE rev > ? ORDER BY rowid DESC').all(n).map(messageFromRow));
    if (set.waLog || gone.waLog) set.waLogTotal = messageTotal(db);
  }
  return { rev, full: false, set, gone, openCounts: openCounts(db) };
}

export function touchLeadFamily(db, leadId, rev) {
  db.prepare('UPDATE leads SET rev = ? WHERE id = ?').run(rev, leadId);
  db.prepare('UPDATE appointments SET rev = ? WHERE lead_id = ?').run(rev, leadId);
  db.prepare('UPDATE tasks SET rev = ? WHERE lead_id = ?').run(rev, leadId);
}

export function markDeleted(db, kind, id, rev) {
  db.prepare('INSERT INTO deleted (kind, id, rev) VALUES (?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET rev = excluded.rev').run(kind, id, rev);
}
