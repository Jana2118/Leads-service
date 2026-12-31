import { cleanOld } from './auth.js';
import { now } from './clock.js';
import { APPT_TYPES, GROUPS, STATUS } from './constants.js';
import { bumpRev, getMeta, getSetting, setMeta, withTx } from './db.js';
import { DAY, HOUR, MIN, fmtD, fmtDT } from './format.js';
import { apptFromRow, leadFromRow, loadLead, taskFromRow } from './records.js';
import { checkConnection, deliver, recoverInterrupted } from './wa-meta.js';
import { WA_KEYS, activeUsers, atTime, enqueue, leadLine, ownerOf, recipients, stLabel, waConfigured, waNextSend } from './wa-queue.js';
import { buildMessage } from './wa-templates.js';

export const UNITS = {
  'min before': -MIN,
  'hour before': -HOUR,
  'hours before': -HOUR,
  'day before': -DAY,
  'hours after': HOUR,
  'days after': DAY,
  "o'clock daily": 0,
};

const BUILT_IN = {
  r1: { statuses: ['callback'], from: 'next' },
  r2: { appt: true },
  r3: { appt: true },
  r4: { statuses: ['followup'], from: 'next' },
  r5: { statuses: ['reattempt', 'rnr'], from: 'next' },
  r6: { statuses: ['hold'], from: 'holdTill' },
  r8: { statuses: ['hot'], from: 'updated' },
  r9: { tasks: true },
  r10: { statuses: ['won'], from: 'wonAt', pending: true },
};

const period = (a, b) => `${fmtDT(a)} to ${fmtDT(b)}`;

/* ---------- Roll-ups and summary ---------- */
function rollups(db, config, wa, t) {
  const groups = db.prepare('SELECT stage_key, MIN(at) AS first FROM wa_pending GROUP BY stage_key').all();
  for (const g of groups) {
    const cfg = wa.stages[g.stage_key];
    if (!cfg?.on) {
      db.prepare('DELETE FROM wa_pending WHERE stage_key = ?').run(g.stage_key);
      continue;
    }
    const due = waNextSend(wa, cfg, g.first);
    if (due > t) continue;
    // Changes that can still be undone wait for the next roll-up.
    const rows = db.prepare('SELECT * FROM wa_pending WHERE stage_key = ? AND hold_until <= ? ORDER BY at, id').all(g.stage_key, t);
    if (!rows.length) continue;
    const users = activeUsers(db);
    const perPerson = new Map();
    for (const row of rows) {
      const change = JSON.parse(row.change);
      db.prepare('DELETE FROM wa_pending WHERE id = ?').run(row.id);
      for (const person of recipients(users, cfg.to, row.owner_id)) {
        const key = `${person.id}|${change.ready ? 1 : 0}`;
        if (!perPerson.has(key)) perPerson.set(key, { person, ready: change.ready, lines: [] });
        perPerson.get(key).lines.push(change.line);
      }
    }
    for (const { person, ready, lines } of perPerson.values()) {
      enqueue(db, ready ? config : {}, bumpRev(db), {
        kind: 'Roll-up', stage: g.stage_key, person, sendAt: t,
        message: buildMessage('ileads_rollup', [WA_KEYS[g.stage_key], period(rows[0].at, t), lines.length, { list: lines }]),
      });
    }
  }
}

function summary(db, config, wa, t) {
  const cfg = wa.stages.summary;
  if (!cfg?.on || cfg.freq === 'instant') return;
  const last = Number(getMeta(db, 'wa_summary_last'));
  if (!last) return setMeta(db, 'wa_summary_last', t);
  const due = waNextSend(wa, cfg, last);
  if (due > t) return;
  setMeta(db, 'wa_summary_last', t);
  if (t - due >= DAY) return;
  const count = {};
  for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM leads GROUP BY status').all()) count[r.status] = r.n;
  const stage = k => GROUPS[k].reduce((n, s) => n + (count[s] || 0), 0);
  const won = db.prepare("SELECT COUNT(*) AS n FROM leads WHERE status = 'won' AND won_at > ?").get(last).n;
  const dates = fmtD(last) === fmtD(t) ? period(last, t) : `${fmtD(last)} – ${fmtD(t)}`;
  const message = buildMessage('ileads_summary', [dates, stage('new'), stage('unq'), stage('pro'), stage('opp'), stage('pipe'), won]);
  for (const person of activeUsers(db).filter(u => u.role === 'admin')) {
    enqueue(db, config, bumpRev(db), { kind: 'Summary', stage: 'summary', person, sendAt: t, message });
  }
}

/* ---------- Reminders ---------- */
function once(db, rule, personId, target, eventAt, t) {
  return db.prepare('INSERT OR IGNORE INTO reminders_sent (reminder_id, person_id, target_id, event_at, sent_at) VALUES (?, ?, ?, ?, ?)')
    .run(rule.id, personId, target, eventAt, t).changes > 0;
}

function isDue(fireAt, eventAt, before, since, t) {
  if (fireAt > t || fireAt < since) return false;
  return before ? eventAt > t : t - fireAt < DAY;
}

function placeOf(a) {
  if (a.type === 'video') return a.meetLink || 'Video call';
  if (a.type === 'phone') return 'Phone call';
  return a.location;
}

function visitReminders(db, config, rule, users, since, t) {
  const offset = UNITS[rule.unit] * rule.when;
  const rows = db.prepare("SELECT * FROM appointments WHERE status IN ('scheduled', 'rescheduled') AND start > ? AND start <= ?").all(t, t - offset);
  const company = getSetting(db, 'company');
  for (const a of rows.map(apptFromRow)) {
    if (!isDue(a.start + offset, a.start, true, since, t)) continue;
    const lead = loadLead(db, a.leadId);
    if (!lead) continue;
    const type = APPT_TYPES[a.type]?.label || a.type;
    const base = { kind: 'Reminder', stage: 'appt', leadId: lead.id, sendAt: t };
    if (a.remStaff) {
      const message = buildMessage('ileads_visit_staff', [type, a.contact || lead.name, a.contactPhone || lead.phone, fmtDT(a.start), placeOf(a), a.carry.join(', ')]);
      for (const person of recipients(users, rule.to, a.owner)) {
        if (once(db, rule, person.id, a.id, a.start, t)) enqueue(db, config, bumpRev(db), { ...base, person, message });
      }
    }
    if (a.remCust && rule.cust && once(db, rule, 'customer', a.id, a.start, t)) {
      const staff = users.find(u => u.id === a.owner);
      const message = buildMessage('ileads_visit_customer', [
        a.contact || lead.name, company.name, type, fmtDT(a.start), placeOf(a), staff?.name, company.phone || staff?.phone,
      ]);
      enqueue(db, config, bumpRev(db), { ...base, kind: 'Customer reminder', person: { name: lead.name, phone: lead.wa || lead.phone }, message });
    }
  }
}

function enteredAt(db, lead) {
  return db.prepare('SELECT at FROM lead_history WHERE lead_id = ? AND to_status = ? AND (from_status IS NULL OR from_status != to_status) ORDER BY at DESC, id DESC LIMIT 1')
    .get(lead.id, lead.status)?.at ?? lead.added;
}

function leadReminders(db, config, rule, spec, users, since, t) {
  const offset = UNITS[rule.unit] * rule.when;
  const before = offset < 0;
  for (const status of spec.statuses) {
    if (!STATUS[status]) continue;
    for (const row of db.prepare('SELECT * FROM leads WHERE status = ?').all(status)) {
      const lead = leadFromRow(row);
      if (spec.pending && lead.payment !== 'pending') continue;
      const eventAt = spec.from === 'entered' ? enteredAt(db, lead) : lead[spec.from];
      if (!eventAt || !isDue(eventAt + offset, eventAt, before, since, t)) continue;
      const people = recipients(users, rule.to, ownerOf(lead)).filter(p => once(db, rule, p.id, lead.id, eventAt, t));
      if (!people.length) continue;
      const last = db.prepare('SELECT note FROM lead_history WHERE lead_id = ? ORDER BY at DESC, id DESC LIMIT 1').get(lead.id)?.note;
      const n = lead.status === 'followup' ? lead.fu : lead.status === 'rnr' ? lead.rnr : null;
      const message = buildMessage('ileads_reminder', [rule.name, leadLine(db, lead), lead.phone, fmtDT(eventAt), stLabel(lead.status, n), last]);
      for (const person of people) {
        enqueue(db, config, bumpRev(db), { kind: 'Reminder', stage: STATUS[lead.status].stage, leadId: lead.id, person, sendAt: t, message });
      }
    }
  }
}

function overdueTasks(db, config, rule, users, since, t) {
  let slot = atTime(t, `${Math.min(23, Math.floor(rule.when))}:00`);
  if (slot > t) slot -= DAY;
  if (slot < since) return;
  const tasks = db.prepare('SELECT * FROM tasks WHERE done IS NULL AND due IS NOT NULL AND due < ? ORDER BY due').all(t).map(taskFromRow);
  const perPerson = new Map();
  for (const task of tasks) {
    for (const person of recipients(users, rule.to, task.to)) {
      if (!perPerson.has(person.id)) perPerson.set(person.id, { person, lines: [] });
      const who = users.find(u => u.id === task.to)?.name || 'Someone';
      perPerson.get(person.id).lines.push(`${task.title} (${who}, due ${fmtD(task.due)})`);
    }
  }
  for (const { person, lines } of perPerson.values()) {
    if (!once(db, rule, person.id, 'tasks', slot, t)) continue;
    enqueue(db, config, bumpRev(db), {
      kind: 'Overdue tasks', person, sendAt: t,
      message: buildMessage('ileads_overdue_tasks', [fmtD(slot), lines.length, { list: lines }]),
    });
  }
}

export const ruleSince = (db, id) => Number(getMeta(db, `wa_rule_${id}`)) || 0;
export const markRuleOn = (db, id) => setMeta(db, `wa_rule_${id}`, now());

function reminders(db, config, wa, t) {
  const users = activeUsers(db);
  if (!users.length) return;
  if (!getMeta(db, 'wa_started')) setMeta(db, 'wa_started', t);
  const started = Number(getMeta(db, 'wa_started'));
  for (const rule of wa.reminders) {
    if (!rule.on || !(rule.unit in UNITS)) continue;
    const since = ruleSince(db, rule.id) || started;
    const spec = rule.custom
      ? { statuses: [rule.status], from: UNITS[rule.unit] < 0 ? 'next' : 'entered' }
      : BUILT_IN[rule.id];
    if (!spec) continue;
    if (spec.tasks) overdueTasks(db, config, rule, users, since, t);
    else if (spec.appt) visitReminders(db, config, rule, users, since, t);
    else leadReminders(db, config, rule, spec, users, since, t);
  }
}

export function makeDue(db, config) {
  const t = now();
  withTx(db, () => {
    const wa = getSetting(db, 'wa');
    rollups(db, config, wa, t);
    summary(db, config, wa, t);
    reminders(db, config, wa, t);
  });
}

/* ---------- The one scheduler ---------- */
export function makeScheduler(db, config, log) {
  let running = null;
  let stopped = false;
  let timer = null;
  let cleaned = 0;

  async function work() {
    const t = now();
    if (t - cleaned > HOUR) {
      cleaned = t;
      withTx(db, () => {
        cleanOld(db);
        db.prepare('DELETE FROM reminders_sent WHERE sent_at < ? AND event_at < ?').run(t - 90 * DAY, t - 90 * DAY);
      });
    }
    makeDue(db, config);
    if (!waConfigured(config)) {
      withTx(db, () => {
        if (db.prepare("SELECT 1 AS n FROM wa_messages WHERE status = 'Queued' AND sending = 0 LIMIT 1").get()) {
          db.prepare("UPDATE wa_messages SET status = 'Not sent', error = '', rev = ? WHERE status = 'Queued' AND sending = 0").run(bumpRev(db));
        }
      });
      return;
    }
    while (!stopped) {
      const msg = db.prepare("SELECT * FROM wa_messages WHERE status = 'Queued' AND sending = 0 AND send_after <= ? ORDER BY send_after, rowid LIMIT 1").get(now());
      if (!msg) break;
      await deliver(db, config, log, msg);
      if (config.sendPause) await new Promise(r => setTimeout(r, config.sendPause));
    }
  }

  const tick = () => {
    if (!running) running = work().finally(() => { running = null; });
    return running;
  };

  recoverInterrupted(db);
  if (!waConfigured(config)) checkConnection(db, config, log);

  return {
    tick,
    check: () => checkConnection(db, config, log),
    start() {
      const run = () => tick().catch(err => log.error('Scheduler failed', err));
      this.checking = checkConnection(db, config, log).catch(err => log.error('WhatsApp check failed', err)).then(run);
      timer = setInterval(run, 15000);
      timer.unref();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      await this.checking;
      await running?.catch(() => {});
    },
  };
}
