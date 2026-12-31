import { CLOSED, STAGES, STATUS } from './constants.js';
import { getSetting, nextId } from './db.js';
import { now } from './clock.js';
import { DAY, fmtDT, fmtT, phone10, sod } from './format.js';
import { buildMessage } from './wa-templates.js';

export const WA_KEYS = {
  new: 'New leads',
  unq: 'Unqualified',
  pro: 'Prospects',
  opp: 'Opportunities',
  appt: 'Appointments',
  pipe: 'Pipeline (quotation and follow-ups)',
  won: 'Conversion',
  summary: 'Full summary (all stages)',
};

export const waConfigured = config => Boolean(config.waToken && config.waPhoneNumberId);
export const waKeyFor = status => (status === 'appt' ? 'appt' : STATUS[status].stage);
export const stLabel = (s, n) => STATUS[s].label + (n ? (s === 'followup' ? ' ' + n : s === 'rnr' ? ` (${n}${n === 1 ? ' try)' : ' tries)'}` : '') : '');
const fullLabel = (s, n) => `${stLabel(s, n)} (${STAGES[STATUS[s].stage].label})`;

/* ---------- Schedule ---------- */
const minutes = hhmm => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
const pad = n => String(n).padStart(2, '0');

export function waSlots(wa, cfg) {
  const a = minutes(wa.start);
  const b = minutes(wa.end);
  const n = Math.max(1, Math.min(12, +cfg.times || 1));
  return Array.from({ length: n }, (_, i) => {
    const m = Math.round(a + ((b - a) * (i + 1)) / n);
    return pad(Math.floor(m / 60)) + ':' + pad(m % 60);
  });
}

export function atTime(base, hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const x = new Date(base);
  x.setHours(h, m, 0, 0);
  return +x;
}

export function waNextSend(wa, cfg, t = now()) {
  const isWork = x => wa.days.includes(new Date(x).getDay());
  if (cfg.freq === 'instant') return t;
  if (cfg.freq === 'times') {
    const slots = waSlots(wa, cfg);
    if (isWork(t)) for (const s of slots) if (atTime(t, s) > t) return atTime(t, s);
    let x = sod(t) + DAY;
    for (let i = 0; i < 8 && !isWork(x); i++) x += DAY;
    return atTime(x, slots[0]);
  }
  if (cfg.freq === 'daily') {
    const x = atTime(t, cfg.time);
    return x > t ? x : atTime(t + DAY, cfg.time);
  }
  if (cfg.freq === 'weekly') {
    for (let i = 0; i < 8; i++) {
      const x = atTime(t + i * DAY, cfg.time);
      if (new Date(x).getDay() === +cfg.wday && x > t) return x;
    }
  }
  if (cfg.freq === 'monthly') {
    const x = new Date(t);
    x.setDate(+cfg.mday);
    let y = atTime(+x, cfg.time);
    if (y <= t) {
      const z = new Date(t);
      z.setMonth(z.getMonth() + 1, +cfg.mday);
      y = atTime(+z, cfg.time);
    }
    return y;
  }
  return t;
}

/* ---------- People ---------- */
export const ownerOf = lead => (['opp', 'pipe', 'won'].includes(STATUS[lead.status]?.stage) && lead.salesId) || lead.owner;
export const activeUsers = db => db.prepare('SELECT id, name, role, phone FROM users WHERE active = 1 ORDER BY rowid').all();

export function recipients(users, to, ownerId) {
  const admins = users.filter(u => u.role === 'admin');
  const owner = users.find(u => u.id === ownerId);
  if (to === 'admin' || !owner) return admins;
  if (to === 'owner') return [owner];
  return [owner, ...admins.filter(u => u.id !== owner.id)];
}

/* ---------- Queue ---------- */
export function enqueue(db, config, rev, { kind, stage = '', person, leadId = '', sendAt = now(), message }) {
  const id = nextId(db, 'next_msg', 'W');
  let status = 'Queued';
  let error = '';
  if (!waConfigured(config)) status = 'Not sent';
  else if (phone10(person.phone).length !== 10) {
    status = 'Failed';
    error = 'This person has no valid phone number';
  }
  db.prepare(`
    INSERT INTO wa_messages (id, rev, at, kind, stage, to_name, to_phone, text, status, error, lead_id, send_after, payload)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, rev, sendAt, kind, stage, person.name, person.phone || '', message.text, status, error, leadId, sendAt,
    JSON.stringify({ template: message.template, params: message.params }));
  return id;
}

const serviceName = (db, id) => db.prepare('SELECT name FROM services WHERE id = ?').get(id)?.name || '';
const userName = (db, id) => (id === 'system' ? 'System' : db.prepare('SELECT name FROM users WHERE id = ?').get(id)?.name || '');
export const needs = (db, lead) => [serviceName(db, lead.service), lead.size].filter(Boolean).join(' ');
export const leadLine = (db, lead) => [lead.name, needs(db, lead), lead.city].filter(Boolean).join(', ');

function sendToAll(db, config, rev, people, msg) {
  const ids = people.map(person => enqueue(db, config, rev, { ...msg, person }));
  return { state: waConfigured(config) ? 'queued' : 'not_connected', at: msg.sendAt, to: people.map(p => p.name), ids };
}
const OFF = { state: 'off', at: null, to: [], ids: [] };

export function queueNewLead(db, config, rev, lead) {
  const wa = getSetting(db, 'wa');
  const cfg = wa.stages.new;
  if (!cfg?.on) return OFF;
  const message = buildMessage('ileads_new_lead', [lead.name, lead.phone, needs(db, lead), lead.city, lead.source, fmtDT(lead.next)]);
  return sendToAll(db, config, rev, recipients(activeUsers(db), cfg.to, ownerOf(lead)), {
    kind: 'New lead assigned', stage: 'new', leadId: lead.id, sendAt: waNextSend(wa, cfg), message,
  });
}

export function queueImport(db, config, rev, ownerId, leads, fileName) {
  const cfg = getSetting(db, 'wa').stages.new;
  if (!cfg?.on) return OFF;
  const first = leads.slice(0, 5).map(l => [l.name, l.phone, needs(db, l)].join(', '));
  const message = buildMessage('ileads_new_leads', [leads.length, fileName, { list: first, total: leads.length }]);
  return sendToAll(db, config, rev, recipients(activeUsers(db), 'owner', ownerId), {
    kind: 'New leads assigned', stage: 'new', leadId: leads[0].id, sendAt: now(), message,
  });
}

function updateMessage(db, lead, h) {
  return buildMessage('ileads_lead_update', [
    leadLine(db, lead),
    h.from ? fullLabel(h.from, h.nFrom) : 'New lead',
    fullLabel(h.to, h.nTo),
    h.note,
    lead.next && !CLOSED.includes(h.to) ? fmtDT(lead.next) : 'None',
    userName(db, ownerOf(lead)) || 'Unassigned',
    `${userName(db, h.by) || '—'}, ${fmtT(h.at)}`,
  ]);
}

export function queueStatusChange(db, config, rev, lead, h, holdUntil) {
  const wa = getSetting(db, 'wa');
  const key = waKeyFor(h.to);
  const cfg = wa.stages[key];
  if (!cfg?.on) return OFF;
  if (cfg.freq === 'instant') {
    return sendToAll(db, config, rev, recipients(activeUsers(db), cfg.to, ownerOf(lead)), {
      kind: 'Stage update', stage: key, leadId: lead.id, sendAt: holdUntil || now(), message: updateMessage(db, lead, h),
    });
  }
  const line = `${lead.name}: ${h.from ? stLabel(h.from, h.nFrom) : 'New lead'} → ${stLabel(h.to, h.nTo)}`;
  const historyId = db.prepare('SELECT MAX(id) AS id FROM lead_history WHERE lead_id = ?').get(lead.id).id;
  const r = db.prepare('INSERT INTO wa_pending (stage_key, lead_id, history_id, at, owner_id, change, hold_until) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(key, lead.id, historyId, now(), ownerOf(lead) || '', JSON.stringify({ line, ready: waConfigured(config) }), holdUntil || 0);
  return { ...OFF, ids: [`P${r.lastInsertRowid}`] };
}

/* A pick in the undo bar changes what happened */
export function refreshQueuedNote(db, ids, lead, h) {
  for (const id of ids || []) {
    if (id.startsWith('P')) continue;
    const m = updateMessage(db, lead, h);
    db.prepare("UPDATE wa_messages SET text = ?, payload = ?, rev = ? WHERE id = ? AND status IN ('Queued', 'Not sent') AND sending = 0")
      .run(m.text, JSON.stringify({ template: m.template, params: m.params }), lead.rev, id);
  }
}

function dropMessages(db, ids, rev) {
  for (const id of ids) {
    db.prepare('DELETE FROM wa_messages WHERE id = ?').run(id);
    db.prepare("INSERT INTO deleted (kind, id, rev) VALUES ('waLog', ?, ?) ON CONFLICT(kind, id) DO UPDATE SET rev = excluded.rev").run(id, rev);
  }
}

export function deleteUnsentForLead(db, leadId, rev) {
  db.prepare('DELETE FROM wa_pending WHERE lead_id = ?').run(leadId);
  dropMessages(db, db.prepare("SELECT id FROM wa_messages WHERE lead_id = ? AND status IN ('Queued', 'Not sent')").all(leadId).map(r => r.id), rev);
}

export function deleteMessages(db, ids, rev) {
  for (const id of ids || []) {
    if (id.startsWith('P')) db.prepare('DELETE FROM wa_pending WHERE id = ?').run(Number(id.slice(1)));
    else if (db.prepare("SELECT 1 AS n FROM wa_messages WHERE id = ? AND status IN ('Queued', 'Not sent')").get(id)) dropMessages(db, [id], rev);
  }
}
