import { now } from './clock.js';
import { STATUS } from './constants.js';
import { bumpRev, getSetting, nextId, setMeta, setSetting, withTx } from './db.js';
import { fail } from './errors.js';
import { fmtDT } from './format.js';
import { messageFromRow } from './records.js';
import { deliver } from './wa-meta.js';
import { WA_KEYS, enqueue, waConfigured } from './wa-queue.js';
import { UNITS, markRuleOn } from './wa-scheduler.js';
import { buildMessage } from './wa-templates.js';

const admin = user => { if (user.role !== 'admin') fail(403, 'role', 'Only an Admin can do this'); };
const bad = msg => fail(400, 'invalid', msg);
const isTime = v => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const TO = ['owner', 'admin', 'both'];
const FREQS = ['instant', 'times', 'daily', 'weekly', 'monthly'];
const intIn = (v, a, b) => Number.isInteger(v) && v >= a && v <= b;

function save(db, wa) {
  setSetting(db, 'wa', wa, bumpRev(db));
  return wa;
}

export function editWaSettings(db, user, body) {
  admin(user);
  const wa = getSetting(db, 'wa');
  for (const k of ['start', 'end']) {
    if (body[k] == null) continue;
    if (!isTime(body[k])) bad('Enter a time');
    wa[k] = body[k];
  }
  if (wa.end <= wa.start) bad('End time must be after start time');
  if (body.days != null) {
    if (!body.days.length || !body.days.every(d => intIn(d, 0, 6))) bad('Choose at least one day');
    wa.days = [...new Set(body.days)].sort();
  }
  return save(db, wa);
}

export function editWaStage(db, user, key, body) {
  admin(user);
  if (!Object.hasOwn(WA_KEYS, key)) fail(404, 'not_found', 'That stage was not found');
  const wa = getSetting(db, 'wa');
  const old = wa.stages[key];
  const c = { ...old };
  for (const k of ['on', 'freq', 'times', 'time', 'wday', 'mday', 'to']) if (body[k] != null) c[k] = body[k];
  if (!FREQS.includes(c.freq)) bad('Choose how often');
  if (key === 'summary' && c.freq === 'instant') bad('The summary cannot be sent instantly');
  if (!intIn(c.times, 1, 12)) bad('Choose 1 to 12 times a day');
  if (!isTime(c.time)) bad('Enter a time');
  if (!intIn(c.wday, 0, 6) || !intIn(c.mday, 1, 28)) bad('Choose a day');
  if (!TO.includes(c.to)) bad('Choose who gets it');
  wa.stages[key] = c;
  if (!c.on) db.prepare('DELETE FROM wa_pending WHERE stage_key = ?').run(key);
  if (key === 'summary' && JSON.stringify(old) !== JSON.stringify(c)) setMeta(db, 'wa_summary_last', now());
  save(db, wa);
  return c;
}

function checkWhen(when, unit) {
  if (unit === "o'clock daily") {
    if (!intIn(when, 0, 23)) bad('Enter an hour from 0 to 23');
  } else if (!(when > 0 && when <= 10000)) bad('Enter a number above zero');
}

export function addReminder(db, user, body) {
  admin(user);
  const name = String(body.name || '').trim();
  if (!name) fail(400, 'invalid', 'Check the marked fields', { fields: { name: 'Name is required' } });
  if (!Object.hasOwn(STATUS, body.status)) bad('Choose a status');
  if (!Object.hasOwn(UNITS, body.unit) || !UNITS[body.unit]) bad('Choose a unit');
  if (!TO.includes(body.to)) bad('Choose who gets it');
  checkWhen(body.when, body.unit);
  const wa = getSetting(db, 'wa');
  const rule = { id: nextId(db, 'next_reminder', 'r'), name, when: body.when, unit: body.unit, to: body.to, on: true, cust: false, custom: true, status: body.status };
  wa.reminders.push(rule);
  markRuleOn(db, rule.id);
  save(db, wa);
  return rule;
}

function findRule(wa, id) {
  const rule = wa.reminders.find(r => r.id === id);
  if (!rule) fail(404, 'not_found', 'That reminder was not found');
  return rule;
}

export function editReminder(db, user, id, body) {
  admin(user);
  const wa = getSetting(db, 'wa');
  const rule = findRule(wa, id);
  if (body.when != null) checkWhen(body.when, rule.unit);
  if (body.to != null && !TO.includes(body.to)) bad('Choose who gets it');
  if (body.cust && !['r2', 'r3'].includes(id)) bad('Only appointment reminders go to customers');
  const restarts = (body.on && !rule.on) || (body.when != null && body.when !== rule.when) || (body.to != null && body.to !== rule.to) || (body.cust && !rule.cust);
  for (const k of ['on', 'when', 'to', 'cust']) if (body[k] != null) rule[k] = body[k];
  if (restarts) markRuleOn(db, id);
  save(db, wa);
  return rule;
}

export function deleteReminder(db, user, id) {
  admin(user);
  const wa = getSetting(db, 'wa');
  if (!findRule(wa, id).custom) fail(403, 'role', 'Only reminders you added can be removed');
  wa.reminders = wa.reminders.filter(r => r.id !== id);
  save(db, wa);
  return { id };
}

export function waLog(db, user, query) {
  admin(user);
  const limit = Math.min(200, Math.max(1, Math.floor(Number(query.limit)) || 80));
  let rows;
  if (query.before) {
    const ref = db.prepare('SELECT rowid AS n FROM wa_messages WHERE id = ?').get(String(query.before));
    rows = ref ? db.prepare('SELECT * FROM wa_messages WHERE rowid < ? ORDER BY rowid DESC LIMIT ?').all(ref.n, limit) : [];
  } else rows = db.prepare('SELECT * FROM wa_messages ORDER BY rowid DESC LIMIT ?').all(limit);
  return { messages: rows.map(messageFromRow), total: db.prepare('SELECT COUNT(*) AS n FROM wa_messages').get().n };
}

export async function sendTest(db, config, log, user) {
  admin(user);
  if (!waConfigured(config)) bad('WhatsApp is not set up yet');
  const id = withTx(db, () => {
    const made = enqueue(db, config, bumpRev(db), {
      kind: 'Test message', person: user, message: buildMessage('ileads_test', [user.name, fmtDT(now())]),
    });
    db.prepare("UPDATE wa_messages SET sending = 1 WHERE id = ? AND status = 'Queued'").run(made);
    return made;
  });
  const read = () => db.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
  const msg = read();
  if (msg.status === 'Queued') await deliver(db, config, log, msg, { retry: false });
  const done = read();
  return { status: done.status, error: done.error };
}
