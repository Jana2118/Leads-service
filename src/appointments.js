import { now } from './clock.js';
import { APPT_TYPES } from './constants.js';
import { bumpRev, getSetting, logChange, nextId } from './db.js';
import { fail } from './errors.js';
import { DAY, HOUR, MIN, fmtDT, fmtPhone, inWorkHours, phone10, sod, validPhone } from './format.js';
import { addHistory, apptFromRow, loadLead, saveLeadRow } from './records.js';
import { canEdit, canSeeAppt, canSeeLead, canSet, isClosed, isMgr } from './access.js';
import { applyStatus, nearestVisit, oneClickStatus, pickSales, requireLead } from './leads.js';
import { queueStatusChange } from './wa-queue.js';
import { touchLeadFamily } from './sync.js';

const LIVE = ['scheduled', 'rescheduled'];

function loadAppt(db, id) {
  const row = db.prepare('SELECT * FROM appointments WHERE id = ?').get(id);
  return row ? apptFromRow(row) : null;
}

function requireAppt(db, user, id) {
  const appt = loadAppt(db, id);
  const lead = appt ? loadLead(db, appt.leadId) : null;
  if (!appt || !canSeeAppt(db, user, appt, lead)) fail(404, 'not_found', 'That appointment was not found');
  return { appt, lead };
}

function clashRows(db, owner, start, dur, exceptId) {
  return db.prepare("SELECT * FROM appointments WHERE owner = ? AND status IN ('scheduled', 'rescheduled')").all(owner)
    .filter(a => a.id !== exceptId && a.start < start + dur * MIN && a.start + a.dur * MIN > start);
}

export function availability(db, user, query) {
  const owner = String(query.owner || '');
  const start = Number(query.start);
  const dur = Number(query.dur) || 60;
  const except = query.except || '';
  const wa = getSetting(db, 'wa');
  const clashes = clashRows(db, owner, start, dur, except).map(a => {
    const lead = loadLead(db, a.lead_id);
    return {
      type: a.type,
      start: a.start,
      dur: a.dur,
      leadName: lead && canSeeLead(db, user, lead) ? lead.name : null,
    };
  });
  return {
    free: clashes.length === 0,
    workingDay: (wa.days || []).includes(new Date(start).getDay()),
    workingHours: inWorkHours(wa, start, dur),
    clashes,
  };
}

function giveLead(db, user, lead, ownerId) {
  const person = db.prepare('SELECT * FROM users WHERE id = ?').get(ownerId);
  if (person && person.role === 'sales') lead.salesId = person.id;
  else if (person && isMgr(user) && person.role === 'employee') lead.owner = person.id;
}

function checkAhead(start) {
  if (start > now() + 366 * DAY) fail(400, 'invalid', 'Pick a date within the next 12 months', { fields: { start: 'Pick a date within the next 12 months' } });
}

/* A number typed for the visit is checked; the lead's own saved number is accepted as it is */
function checkContact(phone, ...known) {
  if (phone && !known.includes(phone) && !validPhone(phone)) {
    fail(400, 'invalid', 'Check the marked fields', { fields: { contactPhone: 'Enter a valid 10-digit number' } });
  }
}

function placeOk(body) {
  if (body.type === 'video') return Boolean(String(body.meetLink || '').trim());
  if (body.type === 'phone') return phone10(body.contactPhone).length === 10;
  return Boolean(String(body.location || '').trim());
}

function canGiveVisit(user, owner, person) {
  if (!person || !person.active) return false;
  if (isMgr(user)) return true;
  if (user.role === 'employee') return person.role === 'sales' || person.id === user.id;
  if (user.role === 'sales') return person.role === 'sales';
  return false;
}

export function bookAppointment(db, config, user, body) {
  const lead = requireLead(db, user, body.leadId);
  if (!canEdit(user, lead) || isClosed(lead)) fail(403, 'role', 'This lead cannot take a visit');
  if (!APPT_TYPES[body.type]) fail(400, 'invalid', 'Choose an appointment type');
  const start = Number(body.start);
  const dur = Number(body.dur);
  if (!start || !dur) fail(400, 'invalid', 'Check the marked fields', { fields: { start: 'Pick a time' } });
  if (start < now() - 10 * MIN) fail(400, 'invalid', 'Pick a time that is not in the past');
  checkAhead(start);
  checkContact(body.contactPhone, lead.phone, lead.wa, lead.alt);
  if (!String(body.agenda || '').trim()) fail(400, 'invalid', 'Check the marked fields', { fields: { agenda: 'Agenda is required' } });
  if (!placeOk(body)) fail(400, 'invalid', 'Add the place for this visit');
  const owner = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(body.owner);
  if (!canGiveVisit(user, body.owner, owner)) fail(400, 'invalid', 'Choose who will go');

  const rev = bumpRev(db);
  const id = nextId(db, 'next_appt', 'A');
  const title = `${APPT_TYPES[body.type].label} — ${lead.name}`;
  db.prepare(`
    INSERT INTO appointments (
      id, rev, lead_id, type, title, start, dur, owner, location, map_link, meet_link, contact, contact_phone,
      agenda, carry, rem_cust, rem_staff, notes, status, outcome
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', '')
  `).run(
    id, rev, lead.id, body.type, title, start, dur, owner.id,
    String(body.location || ''), String(body.mapLink || ''), String(body.meetLink || ''),
    String(body.contact || lead.name), body.contactPhone ? fmtPhone(body.contactPhone) || String(body.contactPhone) : lead.phone,
    String(body.agenda).trim(), JSON.stringify(Array.isArray(body.carry) ? body.carry : []),
    body.remCust === false ? 0 : 1, body.remStaff === false ? 0 : 1, String(body.notes || ''),
  );
  giveLead(db, user, lead, owner.id);
  const where = body.type === 'video' ? 'video call' : body.type === 'phone' ? 'phone call' : `at ${body.location}`;
  const extra = body.extraNote ? ` · ${body.extraNote}` : '';
  const note = `${APPT_TYPES[body.type].label} booked for ${fmtDT(start)} ${where} · ${body.agenda}${extra}`;
  const nearest = nearestVisit(db, lead.id) ?? start;
  if (lead.status !== 'appt') {
    applyStatus(db, config, user, lead, 'appt', note, {
      next: nearest,
      set: { temp: lead.temp === 'cold' || lead.temp === 'cool' ? 'warm' : lead.temp },
    }, rev);
    const fresh = loadLead(db, lead.id);
    queueStatusChange(db, config, rev, fresh, fresh.history[fresh.history.length - 1], now());
  } else {
    lead.next = nearest;
    lead.updated = now();
    lead.rev = rev;
    saveLeadRow(db, lead);
    addHistory(db, lead.id, { at: lead.updated, by: user.id, from: lead.status, to: lead.status, note, nFrom: null, nTo: null });
    const fresh = loadLead(db, lead.id);
    queueStatusChange(db, config, rev, fresh, fresh.history[fresh.history.length - 1], now());
  }
  touchLeadFamily(db, lead.id, rev);
  logChange(db, user.id, `Booked appointment ${id}`);
  return { id };
}

export function editAppointment(db, user, id, body) {
  const { appt, lead } = requireAppt(db, user, id);
  if (!LIVE.includes(appt.status)) fail(403, 'role', 'This appointment can no longer be changed');
  if (Number(body.rev) !== Number(appt.rev)) fail(409, 'stale', 'Someone else just changed this. Check it and try again.', { current: appt });
  const set = body.set || {};
  const next = { ...appt };
  for (const k of ['type', 'start', 'dur', 'owner', 'location', 'mapLink', 'meetLink', 'contact', 'contactPhone', 'agenda', 'carry', 'remCust', 'remStaff', 'notes']) {
    if (set[k] != null) next[k] = set[k];
  }
  if (!APPT_TYPES[next.type]) fail(400, 'invalid', 'Choose an appointment type');
  if (!String(next.agenda || '').trim()) fail(400, 'invalid', 'Check the marked fields', { fields: { agenda: 'Agenda is required' } });
  if (!placeOk(next)) fail(400, 'invalid', 'Add the place for this visit');
  if (next.owner !== appt.owner) {
    const person = db.prepare('SELECT * FROM users WHERE id = ?').get(next.owner);
    if (!canGiveVisit(user, next.owner, person)) fail(400, 'invalid', 'Choose who will go');
  }
  checkContact(set.contactPhone, appt.contactPhone, lead.phone, lead.wa, lead.alt);
  if (set.contactPhone && validPhone(set.contactPhone)) next.contactPhone = fmtPhone(set.contactPhone);
  // The form works in whole minutes.
  const moved = set.start != null && Math.abs(Number(set.start) - appt.start) >= MIN;
  if (!moved) next.start = appt.start;
  else checkAhead(Number(set.start));
  const rev = bumpRev(db);
  if (moved && appt.status === 'scheduled') next.status = 'rescheduled';
  next.start = Number(next.start);
  next.dur = Number(next.dur);
  next.title = `${APPT_TYPES[next.type].label} — ${lead.name}`;
  db.prepare(`
    UPDATE appointments SET rev=?, type=?, title=?, start=?, dur=?, owner=?, location=?, map_link=?, meet_link=?,
      contact=?, contact_phone=?, agenda=?, carry=?, rem_cust=?, rem_staff=?, notes=?, status=?
    WHERE id=?
  `).run(
    rev, next.type, next.title, next.start, next.dur, next.owner, next.location || '', next.mapLink || '', next.meetLink || '',
    next.contact || '', next.contactPhone || '', next.agenda || '', JSON.stringify(next.carry || []),
    next.remCust ? 1 : 0, next.remStaff ? 1 : 0, next.notes || '', next.status, id,
  );
  giveLead(db, user, lead, next.owner);
  if (moved && !isClosed(lead)) lead.next = lead.status === 'appt' || lead.next === appt.start ? nearestVisit(db, lead.id) : next.start;
  lead.updated = now();
  lead.rev = rev;
  saveLeadRow(db, lead);
  addHistory(db, lead.id, {
    at: lead.updated, by: user.id, from: lead.status, to: lead.status,
    note: `Appointment updated: ${APPT_TYPES[next.type].label} on ${fmtDT(next.start)}`, nFrom: null, nTo: null,
  });
  touchLeadFamily(db, lead.id, rev);
  return { id };
}

export function closeAppointment(db, user, id, body) {
  const { appt, lead } = requireAppt(db, user, id);
  if (!LIVE.includes(appt.status)) fail(403, 'role', 'This appointment can no longer be changed');
  if (Number(body.rev) !== Number(appt.rev)) fail(409, 'stale', 'Someone else just changed this. Check it and try again.', { current: appt });
  if (!['noshow', 'cancelled'].includes(body.status)) fail(400, 'invalid', 'Choose no-show or cancelled');
  const rev = bumpRev(db);
  db.prepare('UPDATE appointments SET status = ?, rev = ? WHERE id = ?').run(body.status, rev, id);
  const label = APPT_TYPES[appt.type].label;
  const nearest = nearestVisit(db, lead.id);
  if (body.status === 'noshow') {
    const call = sod() + DAY + 11 * HOUR;
    if (!isClosed(lead)) lead.next = nearest ? Math.min(call, nearest) : call;
    addHistory(db, lead.id, {
      at: now(), by: user.id, from: lead.status, to: lead.status,
      note: `No-show for ${label.toLowerCase()} on ${fmtDT(appt.start)} · Call to rebook`, nFrom: null, nTo: null,
    });
  } else {
    if (nearest && !isClosed(lead) && (lead.status === 'appt' || lead.next === appt.start)) lead.next = nearest;
    addHistory(db, lead.id, {
      at: now(), by: user.id, from: lead.status, to: lead.status,
      note: `${label} on ${fmtDT(appt.start)} cancelled`, nFrom: null, nTo: null,
    });
  }
  lead.updated = now();
  lead.rev = rev;
  saveLeadRow(db, lead);
  touchLeadFamily(db, lead.id, rev);
  return { id };
}

export function completeAppointment(db, config, user, id, body) {
  const { appt, lead } = requireAppt(db, user, id);
  if (!LIVE.includes(appt.status)) fail(403, 'role', 'This appointment can no longer be changed');
  if (Number(body.rev) !== Number(appt.rev)) fail(409, 'stale', 'Someone else just changed this. Check it and try again.', { current: appt });
  const nextStatus = body.next;
  if (!['quoted', 'hot', 'notint'].includes(nextStatus)) fail(400, 'invalid', 'Choose the next step');
  const outcome = String(body.outcome || '').trim() || 'Visit done';
  const rev = bumpRev(db);
  db.prepare("UPDATE appointments SET status = 'completed', outcome = ?, rev = ? WHERE id = ?").run(outcome, rev, id);
  addHistory(db, lead.id, {
    at: now(), by: user.id, from: lead.status, to: lead.status,
    note: `${APPT_TYPES[appt.type].label} completed: ${outcome}`, nFrom: null, nTo: null,
  });
  const stays = !canSet(user, nextStatus) || !canEdit(user, lead) || lead.status === nextStatus;
  if (stays && !isClosed(lead)) {
    if (['completed', 'cancelled'].includes(body.visits)) {
      db.prepare("UPDATE appointments SET status = ?, rev = ? WHERE lead_id = ? AND status IN ('scheduled', 'rescheduled')").run(body.visits, rev, lead.id);
    }
    const nearest = nearestVisit(db, lead.id);
    if (nearest && (lead.status === 'appt' || lead.next === appt.start)) lead.next = nearest;
  }
  lead.updated = now();
  lead.rev = rev;
  saveLeadRow(db, lead);
  touchLeadFamily(db, lead.id, rev);
  if (stays) return { id, statusChanged: false };
  const data = oneClickStatus(db, config, user, lead.id, { rev, to: nextStatus, visits: body.visits }, { closing: true });
  return { ...data, statusChanged: true };
}

export { pickSales };
