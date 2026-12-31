import { now } from './clock.js';
import { SOURCES, TEMPS } from './constants.js';
import { bumpRev, getMeta, getSetting, logChange, nextId, setMeta } from './db.js';
import { fail } from './errors.js';
import { fmtPhone, importPhone, isEmail, isPin, phone10, workTime } from './format.js';
import { addHistory, insertLead, loadLead, saveLeadRow } from './records.js';
import { isMgr } from './access.js';
import { deleteUnsentForLead, queueImport } from './wa-queue.js';
import { markDeleted, touchLeadFamily } from './sync.js';

const REQUIRED = [
  ['name', 'Full name'],
  ['phone', 'Mobile'],
  ['city', 'City'],
  ['service', 'Service'],
  ['source', 'Lead source'],
];
const TPL_KEYS = ['name', 'phone', 'alt', 'email', 'type', 'company', 'address', 'area', 'city', 'pin', 'service', 'size', 'budget', 'timeline', 'source', 'campaign', 'temp', 'owner', 'lang', 'bestTime', 'req', 'notes'];

function rowEmpty(r) {
  return !TPL_KEYS.some(k => String(r[k] || '').trim());
}

function servicesByName(db) {
  const map = new Map();
  for (const s of db.prepare('SELECT * FROM services').all()) map.set(s.name.toLowerCase(), s);
  return map;
}

export function rowCheck(db, r, find, svcMap) {
  if (rowEmpty(r)) return { st: 'empty', msg: '', bad: [] };
  const bad = [];
  const miss = [];
  for (const [k, t] of REQUIRED) {
    if (!String(r[k] || '').trim()) {
      bad.push(k);
      miss.push(t);
    }
  }
  let msg = miss.length ? 'Missing: ' + miss.join(', ') : '';
  const p = phone10(r.phone);
  if (r.phone && !importPhone(r.phone)) {
    bad.push('phone');
    msg = 'Invalid mobile number' + (msg ? ' · ' + msg : '');
  }
  if (r.service && !svcMap.has(String(r.service).toLowerCase().trim())) {
    bad.push('service');
    msg = (msg ? msg + ' · ' : '') + 'Unknown service';
  }
  if (r.email && !isEmail(r.email)) {
    bad.push('email');
    msg = (msg ? msg + ' · ' : '') + 'Invalid email';
  }
  if (String(r.pin || '').trim() && !isPin(r.pin)) {
    bad.push('pin');
    msg = (msg ? msg + ' · ' : '') + 'Invalid PIN code';
  }
  if (bad.length) return { st: 'bad', msg, bad, phoneBad: bad.includes('phone'), missing: miss.length > 0 };
  const ex = find.portal(p, r._id);
  if (ex) return { st: 'dup', msg: 'Already in portal: ' + ex.name, bad: ['phone'], dupId: ex.id };
  const j = find.file(p);
  if (j >= 0) return { st: 'dup', msg: 'Same number as row ' + (j + 1), bad: ['phone'], inFile: true };
  return { st: 'ok', msg: 'Ready', bad: [] };
}

function junkReason(ck) {
  if (ck.phoneBad) return 'Invalid number';
  if (ck.st === 'dup') return 'Duplicate lead';
  if (ck.st === 'ok') return 'Marked as junk during import';
  return ck.missing ? 'Missing details' : 'Invalid details';
}

function rowToLead(r, svcMap) {
  const phone = importPhone(r.phone) ? fmtPhone(r.phone) : String(r.phone || '');
  const source = String(r.source || '').trim();
  const s = svcMap.get(String(r.service || '').toLowerCase().trim());
  const t = String(r.temp || '').toLowerCase().trim();
  const out = {
    name: String(r.name || '').trim(),
    phone,
    alt: importPhone(r.alt) ? fmtPhone(r.alt) : '',
    wa: phone,
    email: r.email || '',
    type: r.type || (r.company ? 'Business' : 'Individual'),
    company: r.company || '',
    designation: '',
    address: r.address || '',
    area: r.area || '',
    district: '',
    city: r.city || '',
    state: /puducherry|ariyankuppam/i.test(r.city || '') ? 'Puducherry' : 'Tamil Nadu',
    pin: isPin(r.pin) ? r.pin : '',
    service: s ? s.id : [...svcMap.values()][0]?.id || 's1',
    size: r.size || '',
    budget: r.budget || '',
    timeline: r.timeline || '1–3 months',
    decision: 'Yes',
    source: SOURCES.find(x => x.toLowerCase() === source.toLowerCase()) || source || 'Google Sheets',
    campaign: r.campaign || '',
    temp: TEMPS[t] ? t : 'warm',
    lang: r.lang || 'Tamil',
    bestTime: r.bestTime || 'Any time',
    req: r.req || '',
    notes: r.notes || '',
    tags: [],
  };
  for (const k of Object.keys(out)) {
    if (typeof out[k] === 'string') out[k] = out[k].trim().slice(0, k === 'req' || k === 'notes' ? 2000 : 160);
  }
  return out;
}

function portalIndex(db) {
  const portal = new Map();
  for (const l of db.prepare("SELECT id, name, phone, status FROM leads WHERE status != 'junk'").all()) {
    const p = phone10(l.phone);
    if (!portal.has(p)) portal.set(p, []);
    portal.get(p).push(l);
  }
  return portal;
}

/* Counters stay in memory during an import and are saved at the end */
function counters(db, fallbackId) {
  const emps = db.prepare("SELECT id FROM users WHERE active = 1 AND role = 'employee' ORDER BY rowid").all();
  let turn = Number(getMeta(db, 'rr_turn') || 0);
  let n = Number(getMeta(db, 'next_lead') || 1);
  return {
    id: () => 'L' + n++,
    owner: () => (emps.length ? emps[turn++ % emps.length].id : fallbackId),
    save: () => { setMeta(db, 'rr_turn', turn); setMeta(db, 'next_lead', n); },
  };
}

export function runImport(db, config, user, body) {
  if (!isMgr(user)) fail(403, 'role', 'Only a manager can import leads');
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (rows.length > 5000) fail(400, 'invalid', 'An import can have at most 5,000 rows');
  if (rows.every(rowEmpty)) fail(400, 'invalid', 'There are no rows to import');
  const wa = getSetting(db, 'wa') || {};
  const opts = { dup: 'skip', assign: 'rr', ...(body.opts || {}) };
  body = { ...body, name: body.name || 'Import' };
  const svcMap = servicesByName(db);
  const portal = portalIndex(db);
  const first = new Map();
  rows.forEach((r, i) => {
    const p = phone10(r.phone);
    if (p && !first.has(p)) first.set(p, i);
  });
  const rev = bumpRev(db);
  const importId = nextId(db, 'next_import', 'I');
  const t = now();
  const res = { ok: 0, upd: 0, dup: 0, junk: 0, skip: 0, ids: [], owners: [] };
  const perOwner = {};
  const ownerLeads = {};
  const users = db.prepare('SELECT * FROM users').all();
  if (opts.assign === 'user' && !users.some(u => u.id === opts.user && u.active)) fail(400, 'invalid', 'Choose who gets these leads');

  const count = counters(db, user.id);
  rows.forEach((r, i) => {
    const ck = rowCheck(db, r, {
      portal: (p, id) => (portal.get(p) || []).find(l => l.id !== id),
      file: p => (first.get(p) < i ? first.get(p) : -1),
    }, svcMap);
    if (ck.st === 'empty') return;
    const act = r._act || 'import';
    if (act === 'skip') {
      res.skip++;
      return;
    }
    if (act === 'junk') {
      const fields = rowToLead(r, svcMap);
      const id = count.id();
      const reason = junkReason(ck);
      insertLead(db, {
        id, rev, ...fields, owner: '', salesId: '', status: 'junk', rnr: 0, fu: 0, reason, competitor: '',
        next: null, holdTill: null, added: t, updated: t, importId, expValue: null, dealValue: null,
        quotedAt: null, wonAt: null, finalValue: null, payment: '', invoice: '', temp: 'cold',
      });
      addHistory(db, id, { at: t, by: user.id, from: null, to: 'new', note: `Imported from ${body.name}`, nFrom: null, nTo: null });
      addHistory(db, id, { at: t, by: user.id, from: 'new', to: 'junk', note: reason + ' — sent to Junk during import', nFrom: null, nTo: null });
      res.junk++;
      return;
    }
    if (ck.st === 'bad') {
      res.skip++;
      return;
    }
    if (ck.st === 'dup' && !ck.inFile && ck.dupId) {
      if (opts.dup === 'skip') {
        res.dup++;
        return;
      }
      if (opts.dup === 'update') {
        const ex = loadLead(db, ck.dupId);
        const d = rowToLead(r, svcMap);
        for (const k of Object.keys(d)) {
          if (d[k] && !['temp', 'service', 'phone', 'wa', 'name'].includes(k) && !ex[k]) ex[k] = d[k];
        }
        ex.rev = rev;
        ex.updated = t;
        saveLeadRow(db, ex);
        addHistory(db, ex.id, { at: t, by: user.id, from: ex.status, to: ex.status, note: `Updated from import: ${body.name}`, nFrom: null, nTo: null });
        res.upd++;
        return;
      }
    }
    if (ck.st === 'dup' && ck.inFile && opts.dup !== 'import') {
      res.dup++;
      return;
    }
    let owner = opts.assign === 'user' ? opts.user : null;
    if (opts.assign === 'file' && r.owner) {
      const u = users.find(x => x.name.toLowerCase() === String(r.owner).toLowerCase().trim());
      if (u && u.active && u.role !== 'sales') owner = u.id;
    }
    if (!owner) owner = count.owner();
    const fields = rowToLead(r, svcMap);
    const id = count.id();
    insertLead(db, {
      id, rev, ...fields, owner, salesId: '', status: 'new', rnr: 0, fu: 0, reason: '', competitor: '',
      next: workTime(wa, t + (30 + res.ok * 5) * 60000, (30 + res.ok * 5) * 60000), holdTill: null, added: t, updated: t, importId,
      expValue: null, dealValue: null, quotedAt: null, wonAt: null, finalValue: null, payment: '', invoice: '',
    });
    addHistory(db, id, { at: t, by: user.id, from: null, to: 'new', note: `Imported from ${body.name} · Source: ${r.source || 'Google Sheets'}`, nFrom: null, nTo: null });
    const p = phone10(fields.phone);
    if (!portal.has(p)) portal.set(p, []);
    portal.get(p).push({ id, name: fields.name, phone: fields.phone, status: 'new' });
    res.ok++;
    res.ids.push(id);
    perOwner[owner] = (perOwner[owner] || 0) + 1;
    if (!ownerLeads[owner]) ownerLeads[owner] = [];
    ownerLeads[owner].push({ id, name: fields.name, phone: fields.phone, service: fields.service, size: fields.size });
  });

  count.save();
  res.owners = Object.entries(perOwner).map(([id, c]) => [(users.find(u => u.id === id) || {}).name || id, c]);
  for (const ownerId of Object.keys(perOwner)) queueImport(db, config, rev, ownerId, ownerLeads[ownerId], body.name);
  const nonempty = rows.filter(r => !rowEmpty(r)).length;
  db.prepare(
    'INSERT INTO imports (id, rev, name, kind, at, by_id, rows, ok, dup, junk, lead_ids, undone) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)',
  ).run(importId, rev, body.name || 'Import', body.kind || 'File', t, user.id, nonempty, res.ok, res.dup + res.upd, res.junk, JSON.stringify(res.ids));
  logChange(db, user.id, `Imported ${importId}`);
  return { importId, ok: res.ok, upd: res.upd, dup: res.dup, junk: res.junk, skip: res.skip, ids: res.ids, owners: res.owners };
}

export function editImportLeads(db, user, id, body) {
  if (!isMgr(user)) fail(403, 'role', 'Only a manager can edit an import');
  const imp = db.prepare('SELECT * FROM imports WHERE id = ?').get(id);
  if (!imp || imp.undone) fail(404, 'not_found', 'That import was not found');
  const rows = Array.isArray(body.rows) ? body.rows : [];
  const svcMap = servicesByName(db);
  const portal = portalIndex(db);
  const rev = bumpRev(db);
  let changed = 0;
  rows.forEach((r, i) => {
    const lead = loadLead(db, r._id);
    if (!lead || lead.importId !== id) return;
    const ck = rowCheck(db, r, {
      portal: (p, except) => (portal.get(p) || []).find(l => l.id !== except),
      file: () => -1,
    }, svcMap);
    if (ck.st === 'bad' || ck.st === 'empty') return;
    const before = JSON.stringify(TPL_KEYS.map(k => lead[k]));
    const oldOwner = lead.owner;
    const fields = rowToLead(r, svcMap);
    for (const k of TPL_KEYS) if (k !== 'owner' && r[k] != null) lead[k] = fields[k];
    const u = db.prepare('SELECT * FROM users WHERE lower(name) = lower(?) AND active = 1').get(String(r.owner || '').trim());
    if (u && u.role !== 'sales') lead.owner = u.id;
    if (JSON.stringify(TPL_KEYS.map(k => lead[k])) === before) return;
    if (lead.owner !== oldOwner) touchLeadFamily(db, lead.id, rev);
    lead.rev = rev;
    lead.updated = now();
    saveLeadRow(db, lead);
    addHistory(db, lead.id, { at: lead.updated, by: user.id, from: lead.status, to: lead.status, note: 'Edited after import', nFrom: null, nTo: null });
    changed++;
  });
  db.prepare('UPDATE imports SET rev = ? WHERE id = ?').run(rev, id);
  return { changed };
}

export function undoImport(db, user, id) {
  if (!isMgr(user)) fail(403, 'role', 'Only a manager can undo an import');
  const imp = db.prepare('SELECT * FROM imports WHERE id = ?').get(id);
  if (!imp) fail(404, 'not_found', 'That import was not found');
  if (imp.undone) fail(409, 'already', 'This import was already undone');
  const rev = bumpRev(db);
  const leads = db.prepare('SELECT id FROM leads WHERE import_id = ?').all(id);
  for (const l of leads) {
    const appts = db.prepare('SELECT id FROM appointments WHERE lead_id = ?').all(l.id);
    const tasks = db.prepare('SELECT id FROM tasks WHERE lead_id = ?').all(l.id);
    deleteUnsentForLead(db, l.id, rev);
    db.prepare('DELETE FROM tasks WHERE lead_id = ?').run(l.id);
    db.prepare('DELETE FROM appointments WHERE lead_id = ?').run(l.id);
    db.prepare('DELETE FROM lead_history WHERE lead_id = ?').run(l.id);
    db.prepare('DELETE FROM leads WHERE id = ?').run(l.id);
    markDeleted(db, 'leads', l.id, rev);
    for (const a of appts) markDeleted(db, 'appts', a.id, rev);
    for (const t of tasks) markDeleted(db, 'tasks', t.id, rev);
  }
  db.prepare('UPDATE imports SET undone = 1, ok = 0, junk = 0, rev = ? WHERE id = ?').run(rev, id);
  logChange(db, user.id, `Undid import ${id}`);
  return { removed: leads.length };
}
