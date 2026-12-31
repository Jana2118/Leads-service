import { randomBytes } from 'node:crypto';
import { now } from './clock.js';
import { KEEP_REASON, MAX_STEP, PAY, STATUS, TEMPS, VISIT_CHOICES } from './constants.js';
import { bumpRev, getMeta, getSetting, logChange, nextId, setMeta } from './db.js';
import { fail } from './errors.js';
import { HOUR, MIN, fmtDT, inr, phone10, workDay, workTime } from './format.js';
import { dealVal, isEst } from './money.js';
import {
  addHistory,
  apptFromRow,
  insertLead,
  loadLead,
  replaceHistory,
  saveLeadRow,
} from './records.js';
import { canEdit, canSeeLead, canSet, isClosed, isMgr, stageOf } from './access.js';
import { deleteMessages, deleteUnsentForLead, queueNewLead, queueStatusChange, refreshQueuedNote } from './wa-queue.js';
import { markDeleted, touchLeadFamily } from './sync.js';
import { readLeadFields } from './lead-fields.js';

export const Q_NEXT = {
  new: () => now() + 30 * MIN,
  rnr: () => workDay(1, 10.5),
  reattempt: () => workDay(1, 11),
  interested: () => workDay(1, 11),
  callback: () => workDay(1, 17),
  hold: () => workDay(30, 10),
  hot: () => workDay(1, 11),
  quoted: () => workDay(2, 11),
  followup: () => workDay(2, 11),
};

function serviceOf(db, id) {
  return db.prepare('SELECT * FROM services WHERE id = ?').get(id);
}

function userOf(db, id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

export function requireLead(db, user, id) {
  const lead = loadLead(db, id);
  if (!lead || !canSeeLead(db, user, lead)) fail(404, 'not_found', 'That lead was not found');
  return lead;
}

function assertRev(lead, rev) {
  if (Number(rev) !== Number(lead.rev)) fail(409, 'stale', 'Someone else just changed this. Check it and try again.', { current: lead });
}

export function pickSales(db, user) {
  if (user.role === 'sales') return user.id;
  const sales = db.prepare("SELECT * FROM users WHERE active = 1 AND role = 'sales'").all();
  if (!sales.length) return '';
  const leads = db.prepare('SELECT sales_id, status FROM leads').all();
  sales.sort((a, b) => {
    const ca = leads.filter(l => l.sales_id === a.id && !isClosed({ status: l.status })).length;
    const cb = leads.filter(l => l.sales_id === b.id && !isClosed({ status: l.status })).length;
    return ca - cb;
  });
  return sales[0].id;
}

function nextEmployee(db, fallbackId) {
  const emps = db.prepare("SELECT id FROM users WHERE active = 1 AND role = 'employee' ORDER BY rowid").all();
  if (!emps.length) return fallbackId;
  const turn = Number(getMeta(db, 'rr_turn') || 0);
  const id = emps[turn % emps.length].id;
  setMeta(db, 'rr_turn', turn + 1);
  return id;
}

function liveAppts(db, leadId) {
  return db.prepare("SELECT * FROM appointments WHERE lead_id = ? AND status IN ('scheduled', 'rescheduled') ORDER BY start").all(leadId);
}

export function freeSlot(db, owner) {
  const appts = db.prepare("SELECT start, dur FROM appointments WHERE owner = ? AND status IN ('scheduled', 'rescheduled')").all(owner);
  for (let d = 1; d < 15; d++) {
    for (const h of [11, 15, 12, 16, 10, 17]) {
      const t = workDay(d, h);
      const clash = appts.some(a => a.start < t + HOUR && a.start + a.dur * MIN > t);
      if (!clash) return t;
    }
  }
  return workDay(1, 11);
}

function saveUndo(db, user, lead, extra = {}) {
  const token = randomBytes(8).toString('hex');
  const expiresAt = now() + 30 * 1000;
  const appts = db.prepare('SELECT * FROM appointments WHERE lead_id = ?').all(lead.id).map(apptFromRow);
  const snap = {
    lead: { ...lead, history: lead.history },
    appts,
    messageIds: extra.messageIds || [],
    bookedId: extra.bookedId || null,
    baseNote: lead.history.length ? lead.history[lead.history.length - 1].note : '',
  };
  db.prepare('INSERT INTO undo (token, lead_id, user_id, expires_at, lead_rev, snapshot) VALUES (?, ?, ?, ?, ?, ?)').run(
    token, lead.id, user.id, expiresAt, 0, JSON.stringify(snap),
  );
  return { token, expiresAt };
}

function finishUndoRev(db, token, leadRev) {
  db.prepare('UPDATE undo SET lead_rev = ? WHERE token = ?').run(leadRev, token);
}

function loadUndo(db, user, lead, token) {
  const row = db.prepare('SELECT * FROM undo WHERE token = ?').get(token);
  if (!row || row.lead_id !== lead.id || row.user_id !== user.id || row.expires_at < now() || Number(row.lead_rev) !== Number(lead.rev)) {
    fail(409, 'undo_expired', 'Undo is no longer available');
  }
  return { row, snap: JSON.parse(row.snapshot) };
}

/* Start of the earliest live visit */
export function nearestVisit(db, leadId) {
  const live = liveAppts(db, leadId);
  return live.length ? live[0].start : null;
}

const firstCall = (db, wait) => workTime(getSetting(db, 'wa') || {}, now() + wait, wait);
const nextFor = (db, to) => (to === 'new' ? firstCall(db, 30 * MIN) : Q_NEXT[to]());
const isActive = (db, id) => Boolean(id && userOf(db, id)?.active);

/* Visits still ahead change only when the person chooses. Returns the ones left scheduled. */
function closeLiveOnLeave(db, lead, to, rev, extra) {
  if (to === 'appt') return [];
  const lost = ['notint', 'junk'].includes(to);
  const leaving = lead.status === 'appt';
  if (!leaving && !extra.closing && !lost && !['quoted', 'followup', 'won'].includes(to)) return [];
  const choice = extra.visits && extra.visits !== 'keep' ? extra.visits : '';
  const set = db.prepare('UPDATE appointments SET status = ?, rev = ? WHERE id = ?');
  const kept = [];
  for (const a of liveAppts(db, lead.id)) {
    if (a.start < now()) {
      if (choice) set.run(choice, rev, a.id);
      else if (leaving && !extra.closing) set.run(lost ? 'cancelled' : 'completed', rev, a.id);
    } else if (choice) set.run(choice, rev, a.id);
    else kept.push(a.id);
  }
  return kept;
}

function bookVisit(db, lead, owner, rev) {
  const start = freeSlot(db, owner);
  const id = nextId(db, 'next_appt', 'A');
  db.prepare(`
    INSERT INTO appointments (
      id, rev, lead_id, type, title, start, dur, owner, location, map_link, meet_link, contact, contact_phone,
      agenda, carry, rem_cust, rem_staff, notes, status, outcome
    ) VALUES (?, ?, ?, 'site', ?, ?, 60, ?, ?, '', '', ?, ?, ?, ?, 1, 1, '', 'scheduled', '')
  `).run(
    id, rev, lead.id, 'Site visit — ' + lead.name, start, owner,
    [lead.address, lead.area, lead.city].filter(Boolean).join(', '),
    lead.name, lead.phone,
    'Roof survey, shade check, measure area, confirm load',
    JSON.stringify(['Brochure', 'Measuring tape', 'Site survey form']),
  );
  return { id, start };
}

export function applyStatus(db, config, user, lead, to, note, extra, rev) {
  const from = lead.status;
  const nFrom = from === 'followup' ? lead.fu : from === 'rnr' ? lead.rnr : null;
  if (to === 'rnr') lead.rnr = (lead.rnr || 0) + 1;
  if (to === 'followup') lead.fu = Math.min(MAX_STEP, extra.step || (from === 'followup' ? (lead.fu || 1) + 1 : 1));
  if (!KEEP_REASON.includes(to)) {
    lead.reason = '';
    lead.competitor = '';
  }
  if (to !== 'hold') lead.holdTill = null;
  Object.assign(lead, extra.set || {});
  let salesAssigned = false;
  let moved = false;
  // A reopened lead does not go back to someone who can no longer sign in.
  if (!isClosed({ status: to })) {
    if (lead.salesId && !isActive(db, lead.salesId)) {
      lead.salesId = '';
      moved = true;
    }
    if (lead.owner && !isActive(db, lead.owner)) {
      lead.owner = user.role === 'sales' ? nextEmployee(db, '') || user.id : nextEmployee(db, user.id);
      moved = true;
    }
  }
  if (['opp', 'pipe', 'won'].includes(stageOf(to)) && !lead.salesId) {
    lead.salesId = pickSales(db, user);
    salesAssigned = Boolean(lead.salesId);
  }
  if (to === 'quoted') lead.quotedAt = now();
  const keptVisits = closeLiveOnLeave(db, lead, to, rev, extra);
  lead.status = to;
  lead.updated = now();
  if (extra.next !== undefined) lead.next = extra.next;
  else if (['notint', 'junk', 'won'].includes(to)) lead.next = null;
  const h = {
    at: now(),
    by: user.id,
    from,
    to,
    note,
    nFrom,
    nTo: to === 'followup' ? lead.fu : to === 'rnr' ? lead.rnr : null,
  };
  lead.history.push(h);
  lead.rev = rev;
  saveLeadRow(db, lead);
  addHistory(db, lead.id, h);
  if (salesAssigned || moved) touchLeadFamily(db, lead.id, rev);
  return { history: h, salesAssigned, keptVisits };
}

export function addLead(db, config, user, body) {
  if (user.role === 'sales') fail(403, 'role', 'Sales cannot add a lead');
  const fields = readLeadFields(db, body);
  if (body.next != null && Number(body.next) < now() - 5 * MIN) fail(400, 'invalid', 'Pick a future date and time', { fields: { next: 'Pick a future date and time' } });
  const rev = bumpRev(db);
  let owner = user.id;
  let salesId = '';
  if (user.role === 'employee') {
    owner = user.id;
  } else {
    salesId = body.salesId ? String(body.salesId) : '';
    if (body.owner === 'auto' || !body.owner) owner = nextEmployee(db, user.id);
    else {
      const u = userOf(db, body.owner);
      if (!u || !u.active) fail(400, 'invalid', 'Check the marked fields', { fields: { owner: 'Choose a person' } });
      owner = u.id;
    }
    if (salesId) {
      const s = userOf(db, salesId);
      if (!s || !s.active || s.role !== 'sales') fail(400, 'invalid', 'Check the marked fields', { fields: { salesId: 'Choose a sales person' } });
    }
  }
  const t = now();
  const lead = {
    id: nextId(db, 'next_lead', 'L'),
    rev,
    ...fields,
    district: '',
    owner,
    salesId,
    status: 'new',
    rnr: 0,
    fu: 0,
    reason: '',
    competitor: '',
    next: body.next != null ? Number(body.next) : firstCall(db, 15 * MIN),
    holdTill: null,
    added: t,
    updated: t,
    importId: null,
    expValue: null,
    dealValue: null,
    quotedAt: null,
    wonAt: null,
    finalValue: null,
    payment: '',
    invoice: '',
    history: [],
  };
  insertLead(db, lead);
  const note = `Lead added manually by ${user.name} · Source: ${lead.source}`;
  addHistory(db, lead.id, { at: t, by: user.id, from: null, to: 'new', note, nFrom: null, nTo: null });
  const wa = queueNewLead(db, config, rev, lead);
  logChange(db, user.id, `Added lead ${lead.id}`);
  return { id: lead.id, whatsapp: { state: wa.state, at: wa.at, to: wa.to } };
}

export function editLead(db, user, id, body) {
  const lead = requireLead(db, user, id);
  if (!canEdit(user, lead)) fail(403, 'role', 'This role cannot edit this lead');
  assertRev(lead, body.rev);
  const set = body.set || {};
  if (!isMgr(user) && (set.owner != null || set.salesId != null)) fail(403, 'role', 'Only a manager can change the owner');
  const fields = readLeadFields(db, set, { partial: true, current: lead });
  if (fields.wa === '') fields.wa = fields.phone || lead.phone;
  if (fields.temp === '') delete fields.temp;
  const changed = [];
  for (const [k, v] of Object.entries(fields)) {
    const before = k === 'tags' ? JSON.stringify(lead.tags) : String(lead[k] ?? '');
    const after = k === 'tags' ? JSON.stringify(v) : String(v ?? '');
    if (before !== after) changed.push(k);
    lead[k] = v;
  }
  if (isMgr(user) && set.owner != null && set.owner !== lead.owner) {
    const u = userOf(db, set.owner);
    if (!u || !u.active) fail(400, 'invalid', 'Check the marked fields', { fields: { owner: 'Choose a person' } });
    lead.owner = u.id;
    changed.push('owner');
  }
  if (isMgr(user) && set.salesId != null && set.salesId !== lead.salesId) {
    const s = set.salesId ? userOf(db, set.salesId) : null;
    if (set.salesId && (!s || !s.active || s.role !== 'sales')) fail(400, 'invalid', 'Check the marked fields', { fields: { salesId: 'Choose a sales person' } });
    lead.salesId = set.salesId;
    changed.push('salesId');
  }
  const rev = bumpRev(db);
  lead.rev = rev;
  lead.updated = now();
  saveLeadRow(db, lead);
  const names = changed.filter(k => k !== 'tags').slice(0, 5);
  addHistory(db, lead.id, {
    at: lead.updated,
    by: user.id,
    from: lead.status,
    to: lead.status,
    note: `Lead details edited${names.length ? ': ' + names.join(', ') : ''}`,
    nFrom: null,
    nTo: null,
  });
  if (changed.includes('owner') || changed.includes('salesId')) touchLeadFamily(db, lead.id, rev);
  logChange(db, user.id, `Edited lead ${lead.id}`);
  return { id: lead.id };
}

export function duplicateCheck(db, user, body) {
  const p = phone10(body.phone);
  if (p.length !== 10) return { match: null };
  const rows = db.prepare("SELECT * FROM leads WHERE status != 'junk'").all();
  const hit = rows.find(r => phone10(r.phone) === p && r.id !== body.exceptId);
  if (!hit) return { match: null };
  const lead = loadLead(db, hit.id);
  const canOpen = canSeeLead(db, user, lead);
  const owner = userOf(db, lead.owner);
  return {
    match: {
      id: canOpen ? lead.id : null,
      name: lead.name,
      status: lead.status,
      ownerName: owner ? owner.name : '',
      canOpen,
    },
  };
}

export function oneClickStatus(db, config, user, id, body, { closing = false } = {}) {
  const lead = requireLead(db, user, id);
  const to = body.to;
  if (!STATUS[to]) fail(400, 'invalid', 'Unknown status');
  if (!canSet(user, to) || !canEdit(user, lead)) fail(403, 'role', 'This step belongs to another role');
  assertRev(lead, body.rev);
  if (to === lead.status && to !== 'rnr' && to !== 'followup') fail(409, 'already', 'Already ' + STATUS[to].label);
  if (to === 'followup' && lead.status === 'followup' && body.step && Number(body.step) === Number(lead.fu)) {
    fail(409, 'already', 'Already at follow-up ' + body.step);
  }
  const fromStatus = lead.status;
  const fromN = fromStatus === 'followup' ? lead.fu : fromStatus === 'rnr' ? lead.rnr : null;
  const undo = saveUndo(db, user, lead);
  const rev = bumpRev(db);
  const extra = { set: {}, visits: body.visits, closing };
  let note = 'Moved to ' + STATUS[to].label;
  let appointmentId = null;
  const hadSales = Boolean(lead.salesId);
  if (Q_NEXT[to]) extra.next = nextFor(db, to);
  if (to === 'appt') {
    if (!isActive(db, lead.salesId)) lead.salesId = pickSales(db, user);
    const owner = lead.salesId || (isActive(db, lead.owner) ? lead.owner : user.id);
    const live = liveAppts(db, lead.id);
    if (!live.length) {
      const booked = bookVisit(db, lead, owner, rev);
      appointmentId = booked.id;
      extra.next = booked.start;
    } else extra.next = live[0].start;
    note = 'Site visit booked for ' + fmtDT(extra.next);
  }
  if (to === 'junk' || to === 'notint') {
    extra.set.reason = 'Reason not given';
    note = STATUS[to].label;
    if (to === 'junk') extra.set.temp = 'cold';
    extra.next = null;
  }
  if (to === 'hold') {
    extra.set.holdTill = extra.next;
    extra.set.reason = 'Reason not given';
  }
  if (to === 'hot') extra.set.temp = 'hot';
  if (to === 'followup') {
    const n = Math.min(MAX_STEP, body.step || (lead.status === 'followup' ? (lead.fu || 1) + 1 : 1));
    extra.step = n;
    note = 'Moved to follow-up ' + n;
  }
  let estimated = false;
  let paymentKept = false;
  if (to === 'quoted') {
    note = 'Quotation shared · ' + inr(dealVal(lead, serviceOf(db, lead.service)));
  }
  if (to === 'won') {
    // A deal that was won before keeps its payment record.
    paymentKept = Boolean(lead.payment && lead.finalValue);
    estimated = !paymentKept && isEst(lead);
    extra.set.finalValue = paymentKept ? lead.finalValue : dealVal(lead, serviceOf(db, lead.service));
    extra.set.wonAt = now();
    extra.set.payment = paymentKept ? lead.payment : 'pending';
    if (!paymentKept) extra.set.received = 0;
    extra.next = null;
    note = 'Deal won · ' + inr(extra.set.finalValue) + (paymentKept ? ' · Payment kept: ' + PAY[lead.payment] : '');
  }
  const applied = applyStatus(db, config, user, lead, to, note, extra, rev);
  const wa = queueStatusChange(db, config, rev, lead, applied.history, undo.expiresAt);
  const snap = JSON.parse(db.prepare('SELECT snapshot FROM undo WHERE token = ?').get(undo.token).snapshot);
  snap.messageIds = wa.ids;
  snap.bookedId = appointmentId;
  snap.baseNote = note;
  snap.keptVisits = applied.keptVisits;
  db.prepare('UPDATE undo SET snapshot = ? WHERE token = ?').run(JSON.stringify(snap), undo.token);
  finishUndoRev(db, undo.token, rev);
  const salesAssigned = !hadSales && Boolean(lead.salesId);
  if (appointmentId || salesAssigned) touchLeadFamily(db, lead.id, rev);
  logChange(db, user.id, `Status ${lead.id} to ${to}`);
  const fresh = loadLead(db, lead.id);
  return {
    id: lead.id,
    from: { status: fromStatus, n: fromN },
    to: { status: to, n: to === 'followup' ? fresh.fu : to === 'rnr' ? fresh.rnr : null },
    next: fresh.next,
    estimated,
    paymentKept,
    keptVisits: applied.keptVisits.length,
    salesAssigned,
    appointmentId,
    undo: { token: undo.token, expiresAt: undo.expiresAt },
  };
}

export function statusDetail(db, user, id, body) {
  const lead = requireLead(db, user, id);
  const { snap } = loadUndo(db, user, lead, body.token);
  const last = db.prepare('SELECT * FROM lead_history WHERE lead_id = ? ORDER BY id DESC LIMIT 1').get(lead.id);
  if (!last) fail(409, 'undo_expired', 'Undo is no longer available');
  const kind = body.kind;
  const value = String(body.value || '').trim();
  if (!value) fail(400, 'invalid', 'Pick an answer');
  if (kind === 'reason' && !KEEP_REASON.includes(lead.status)) fail(400, 'invalid', 'This status has no reason');
  if (kind === 'payment' && lead.status !== 'won') fail(400, 'invalid', 'Payment is only for a won deal');
  let note = snap.picked || snap.baseNote;
  if (kind === 'visits') {
    if (!VISIT_CHOICES.includes(value) || !snap.keptVisits?.length) fail(400, 'invalid', 'There are no visits to change');
    const before = new Map((snap.appts || []).map(a => [a.id, a.status]));
    const rev = bumpRev(db);
    for (const vid of snap.keptVisits) {
      db.prepare('UPDATE appointments SET status = ?, rev = ? WHERE id = ?').run(value === 'keep' ? before.get(vid) || 'scheduled' : value, rev, vid);
    }
    snap.visitNote = value === 'keep' ? '' : ` · ${snap.keptVisits.length === 1 ? 'Visit' : snap.keptVisits.length + ' visits'} ${value}`;
    lead.rev = rev;
    saveLeadRow(db, lead);
    db.prepare('UPDATE lead_history SET note = ? WHERE id = ?').run(note + snap.visitNote, last.id);
    db.prepare('UPDATE undo SET lead_rev = ?, snapshot = ? WHERE token = ?').run(rev, JSON.stringify(snap), body.token);
    refreshQueuedNote(db, snap.messageIds, lead, { at: last.at, by: last.by, from: last.from_status, to: last.to_status, note: note + snap.visitNote, nFrom: last.n_from, nTo: last.n_to });
    return { id: lead.id };
  }
  if (kind === 'reason') {
    lead.reason = value;
    note = snap.baseNote + ': ' + value;
  } else if (kind === 'outcome') {
    note = snap.baseNote + ' · ' + value;
  } else if (kind === 'payment') {
    if (!PAY[value]) fail(400, 'invalid', 'Choose a payment status');
    lead.received = value === 'full' ? lead.finalValue || 0 : value === 'advance' && lead.payment === 'advance' ? lead.received : 0;
    lead.payment = value;
    note = snap.baseNote + ' · ' + PAY[value];
  } else fail(400, 'invalid', 'Unknown pick');
  const rev = bumpRev(db);
  lead.rev = rev;
  saveLeadRow(db, lead);
  snap.picked = note;
  note += snap.visitNote || '';
  db.prepare('UPDATE lead_history SET note = ? WHERE id = ?').run(note, last.id);
  db.prepare('UPDATE undo SET lead_rev = ?, snapshot = ? WHERE token = ?').run(rev, JSON.stringify(snap), body.token);
  refreshQueuedNote(db, snap.messageIds, lead, { at: last.at, by: last.by, from: last.from_status, to: last.to_status, note, nFrom: last.n_from, nTo: last.n_to });
  return { id: lead.id };
}

export function undoStatus(db, user, id, body) {
  const lead = requireLead(db, user, id);
  const { snap } = loadUndo(db, user, lead, body.token);
  const rev = bumpRev(db);
  const old = snap.lead;
  old.rev = rev;
  saveLeadRow(db, old);
  replaceHistory(db, lead.id, old.history || []);
  db.prepare('DELETE FROM appointments WHERE lead_id = ?').run(lead.id);
  for (const a of snap.appts || []) {
    db.prepare(`
      INSERT INTO appointments (
        id, rev, lead_id, type, title, start, dur, owner, location, map_link, meet_link, contact, contact_phone,
        agenda, carry, rem_cust, rem_staff, notes, status, outcome
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      a.id, rev, a.leadId, a.type, a.title, a.start, a.dur, a.owner, a.location, a.mapLink, a.meetLink, a.contact,
      a.contactPhone, a.agenda, JSON.stringify(a.carry || []), a.remCust ? 1 : 0, a.remStaff ? 1 : 0, a.notes, a.status, a.outcome,
    );
  }
  if (snap.bookedId) markDeleted(db, 'appts', snap.bookedId, rev);
  deleteMessages(db, snap.messageIds, rev);
  db.prepare('DELETE FROM undo WHERE token = ?').run(body.token);
  touchLeadFamily(db, lead.id, rev);
  logChange(db, user.id, `Undid status on ${lead.id}`);
  return { id: lead.id };
}

export function updateLead(db, config, user, id, body) {
  const lead = requireLead(db, user, id);
  const status = body.status;
  if (status === 'won') fail(403, 'role', 'Won is not set from this form');
  if (status === 'appt' && lead.status !== 'appt') fail(403, 'role', 'Book a visit to set Appointment');
  if (!STATUS[status]) fail(400, 'invalid', 'Unknown status');
  if (!canEdit(user, lead) || !canSet(user, status)) fail(403, 'role', 'This step belongs to another role');
  assertRev(lead, body.rev);
  if (body.next != null) {
    const next = Number(body.next);
    const unchanged = lead.next && Math.abs(next - lead.next) < 60000;
    if (!unchanged && next < now() - 5 * MIN) fail(400, 'invalid', 'Pick a future date and time');
  }
  const same = status === lead.status && (status !== 'followup' || !body.step || Number(body.step) === Number(lead.fu));
  const step = status === 'followup' ? Number(body.step) || lead.fu || 1 : null;
  const reason = KEEP_REASON.includes(status) ? String(body.reason || '').trim() || 'Reason not given' : '';
  const outcome = status === 'followup' ? String(body.outcome || '') : '';
  const typed = String(body.note || '').trim();
  const note = [status === 'followup' ? `Follow-up ${step}` : '', reason, outcome, typed].filter(Boolean).join(' · ') || 'Details updated';
  const rev = bumpRev(db);
  if (same) {
    if (body.next != null) lead.next = Number(body.next);
    if (status === 'hold') lead.holdTill = lead.next;
    if (KEEP_REASON.includes(status)) lead.reason = reason;
    if (status === 'notint' && body.competitor != null) lead.competitor = String(body.competitor);
    if (status === 'interested') {
      if (body.budget != null) lead.budget = String(body.budget);
      if (body.timeline != null) lead.timeline = String(body.timeline);
    }
    if (['hot', 'appt', 'quoted', 'followup'].includes(status) && Number(body.dealValue) > 0) lead.dealValue = Math.round(Number(body.dealValue));
    lead.updated = now();
    lead.rev = rev;
    saveLeadRow(db, lead);
    addHistory(db, lead.id, { at: lead.updated, by: user.id, from: lead.status, to: lead.status, note, nFrom: null, nTo: null });
    return { id: lead.id };
  }
  const extra = { set: {}, step, visits: body.visits };
  if (body.next != null) extra.next = Number(body.next);
  else if (Q_NEXT[status]) extra.next = nextFor(db, status);
  if (KEEP_REASON.includes(status)) extra.set.reason = reason;
  if (status === 'notint') extra.set.competitor = String(body.competitor || '');
  if (status === 'hold') extra.set.holdTill = extra.next ?? lead.next;
  if (status === 'interested') {
    if (body.budget != null) extra.set.budget = String(body.budget);
    if (body.timeline != null) extra.set.timeline = String(body.timeline);
  }
  if (['hot', 'appt', 'quoted', 'followup'].includes(status) && Number(body.dealValue) > 0) extra.set.dealValue = Math.round(Number(body.dealValue));
  if (status === 'quoted') extra.set.quotedAt = now();
  const applied = applyStatus(db, config, user, lead, status, note, extra, rev);
  queueStatusChange(db, config, rev, lead, applied.history, now());
  return { id: lead.id };
}

function applyGroupStatus(db, config, user, lead, to, rev, visits) {
  const extra = { set: {}, visits };
  let note = `Moved to ${STATUS[to].label} (group update)`;
  if (Q_NEXT[to]) extra.next = nextFor(db, to);
  if (['notint', 'junk', 'hold', 'reattempt'].includes(to)) extra.set.reason = 'Reason not given';
  if (to === 'hold') extra.set.holdTill = extra.next;
  if (to === 'junk') extra.set.temp = 'cold';
  if (to === 'hot') extra.set.temp = 'hot';
  if (['notint', 'junk', 'won'].includes(to)) extra.next = null;
  if (to === 'followup') extra.step = lead.status === 'followup' ? (lead.fu || 1) + 1 : 1;
  const applied = applyStatus(db, config, user, lead, to, note, extra, rev);
  queueStatusChange(db, config, rev, lead, applied.history, now());
}

export function bulkStatus(db, config, user, body) {
  const ids = Array.isArray(body.ids) ? body.ids : [];
  if (ids.length > 500) fail(400, 'invalid', 'Choose at most 500 leads');
  const to = body.to;
  if (to === 'appt' || to === 'won') fail(400, 'invalid', 'That status cannot be set for a group');
  if (!canSet(user, to)) fail(403, 'role', 'This step belongs to another role');
  const rev = bumpRev(db);
  let moved = 0;
  let skipped = 0;
  for (const id of ids) {
    const lead = loadLead(db, id);
    if (!lead || !canSeeLead(db, user, lead) || !canEdit(user, lead) || lead.status === to) {
      skipped++;
      continue;
    }
    applyGroupStatus(db, config, user, lead, to, rev, body.visits);
    moved++;
  }
  logChange(db, user.id, `Group status ${to}`);
  return { moved, skipped };
}

export function passLead(db, user, id, toId) {
  const lead = requireLead(db, user, id);
  const target = userOf(db, toId);
  const allowed = db.prepare('SELECT * FROM users WHERE active = 1').all();
  const list = isMgr(user) ? allowed : allowed.filter(u => u.role === user.role);
  if (!target || !list.some(u => u.id === target.id)) fail(403, 'role', 'You cannot pass this lead to that person');
  const rev = bumpRev(db);
  const gone = [lead.owner, lead.salesId].filter(x => x && !isActive(db, x));
  if (target.role === 'sales') {
    lead.salesId = target.id;
    if (gone.includes(lead.owner)) lead.owner = target.id;
  } else {
    lead.owner = target.id;
    if (gone.includes(lead.salesId)) lead.salesId = '';
  }
  // Open tasks and visits of someone who left go along with the lead.
  for (const x of gone) {
    db.prepare('UPDATE tasks SET to_id = ?, rev = ? WHERE lead_id = ? AND to_id = ? AND done IS NULL').run(target.id, rev, lead.id, x);
    db.prepare("UPDATE appointments SET owner = ?, rev = ? WHERE lead_id = ? AND owner = ? AND status IN ('scheduled', 'rescheduled')").run(target.id, rev, lead.id, x);
  }
  lead.updated = now();
  lead.rev = rev;
  saveLeadRow(db, lead);
  addHistory(db, lead.id, {
    at: lead.updated,
    by: user.id,
    from: lead.status,
    to: lead.status,
    note: 'Passed to ' + target.name + (target.role === 'sales' ? ' (Sales)' : ''),
    nFrom: null,
    nTo: null,
  });
  touchLeadFamily(db, lead.id, rev);
  logChange(db, user.id, `Passed lead ${lead.id}`);
  return { id: lead.id };
}

export function bulkPass(db, user, body) {
  const ids = Array.isArray(body.ids) ? body.ids : [];
  if (ids.length > 500) fail(400, 'invalid', 'Choose at most 500 leads');
  let passed = 0;
  for (const id of ids) {
    const lead = loadLead(db, id);
    if (!lead || !canSeeLead(db, user, lead)) continue;
    passLead(db, user, id, body.to);
    passed++;
  }
  return { passed };
}

export function addNote(db, user, id, note) {
  const lead = requireLead(db, user, id);
  const text = String(note || '').trim().slice(0, 1000);
  if (!text) fail(400, 'invalid', 'Write a note');
  const rev = bumpRev(db);
  const at = now();
  lead.updated = at;
  lead.rev = rev;
  saveLeadRow(db, lead);
  addHistory(db, lead.id, { at, by: user.id, from: lead.status, to: lead.status, note: text, nFrom: null, nTo: null });
  return { id: lead.id };
}

export function setTemp(db, user, id, temp) {
  const lead = requireLead(db, user, id);
  if (!canEdit(user, lead)) fail(403, 'role', 'This role cannot edit this lead');
  if (!TEMPS[temp]) fail(400, 'invalid', 'Choose a temperature');
  const rev = bumpRev(db);
  lead.temp = temp;
  lead.rev = rev;
  saveLeadRow(db, lead);
  return { id: lead.id };
}

export function setValue(db, user, id, body) {
  const lead = requireLead(db, user, id);
  if (!canEdit(user, lead)) fail(403, 'role', 'This role cannot edit this lead');
  assertRev(lead, body.rev);
  const value = Math.round(Number(body.value));
  if (!(value > 0)) fail(400, 'invalid', 'Enter a value above zero');
  const rev = bumpRev(db);
  if (lead.status === 'won') {
    if (lead.payment === 'advance' && lead.received >= value) fail(400, 'invalid', 'The value must be more than the ' + inr(lead.received) + ' already received');
    lead.finalValue = value;
    if (lead.payment === 'full') lead.received = value;
  }
  else lead.dealValue = value;
  lead.updated = now();
  lead.rev = rev;
  saveLeadRow(db, lead);
  addHistory(db, lead.id, {
    at: lead.updated, by: user.id, from: lead.status, to: lead.status,
    note: 'Deal value set to ' + inr(value), nFrom: null, nTo: null,
  });
  return { id: lead.id };
}

export function setPayment(db, user, id, body) {
  const lead = requireLead(db, user, id);
  if (!canEdit(user, lead) || lead.status !== 'won') fail(403, 'role', 'Payment is only for a won deal');
  assertRev(lead, body.rev);
  if (!PAY[body.payment]) fail(400, 'invalid', 'Choose a payment status');
  const value = Math.round(Number(body.finalValue) || 0);
  let received = body.payment === 'full' ? value : 0;
  if (body.payment === 'advance') {
    if (body.received != null) {
      received = Math.round(Number(body.received));
      if (!(received > 0) || received >= value) {
        fail(400, 'invalid', 'Check the marked fields', { fields: { received: 'Enter an amount above zero and below the deal value' } });
      }
    } else if (lead.payment === 'advance' && lead.received < value) received = lead.received;
  }
  const rev = bumpRev(db);
  lead.finalValue = value;
  lead.payment = body.payment;
  lead.received = received;
  lead.invoice = String(body.invoice || '');
  lead.updated = now();
  lead.rev = rev;
  saveLeadRow(db, lead);
  const extra = body.note ? ' · ' + String(body.note) : '';
  addHistory(db, lead.id, {
    at: lead.updated, by: user.id, from: lead.status, to: lead.status,
    note: `Payment: ${PAY[lead.payment]} · ${inr(lead.finalValue)}${lead.payment === 'advance' && received ? ' · ' + inr(received) + ' received' : ''}${extra}`, nFrom: null, nTo: null,
  });
  return { id: lead.id };
}

export function deleteLead(db, user, id) {
  if (user.role !== 'admin') fail(403, 'role', 'Only an Admin can delete a lead');
  const lead = loadLead(db, id);
  if (!lead) fail(404, 'not_found', 'That lead was not found');
  const rev = bumpRev(db);
  const appts = db.prepare('SELECT id FROM appointments WHERE lead_id = ?').all(id);
  const tasks = db.prepare('SELECT id FROM tasks WHERE lead_id = ?').all(id);
  deleteUnsentForLead(db, id, rev);
  db.prepare('DELETE FROM undo WHERE lead_id = ?').run(id);
  db.prepare('DELETE FROM tasks WHERE lead_id = ?').run(id);
  db.prepare('DELETE FROM appointments WHERE lead_id = ?').run(id);
  db.prepare('DELETE FROM lead_history WHERE lead_id = ?').run(id);
  db.prepare('DELETE FROM leads WHERE id = ?').run(id);
  markDeleted(db, 'leads', id, rev);
  for (const a of appts) markDeleted(db, 'appts', a.id, rev);
  for (const t of tasks) markDeleted(db, 'tasks', t.id, rev);
  logChange(db, user.id, `Deleted lead ${id}`);
  return { id };
}
