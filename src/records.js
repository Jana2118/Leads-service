export function leadFromRow(row, history = []) {
  return {
    id: row.id,
    rev: row.rev,
    name: row.name,
    phone: row.phone,
    alt: row.alt,
    wa: row.wa,
    email: row.email,
    lang: row.lang,
    bestTime: row.best_time,
    type: row.type,
    company: row.company,
    designation: row.designation,
    address: row.address,
    area: row.area,
    district: row.district,
    city: row.city,
    state: row.state,
    pin: row.pin,
    service: row.service,
    size: row.size,
    req: row.req,
    budget: row.budget,
    timeline: row.timeline,
    decision: row.decision,
    source: row.source,
    campaign: row.campaign,
    tags: JSON.parse(row.tags || '[]'),
    notes: row.notes,
    temp: row.temp,
    owner: row.owner,
    salesId: row.sales_id,
    status: row.status,
    rnr: row.rnr,
    fu: row.fu,
    reason: row.reason,
    competitor: row.competitor,
    next: row.next,
    holdTill: row.hold_till,
    added: row.added,
    updated: row.updated,
    importId: row.import_id,
    expValue: row.exp_value,
    dealValue: row.deal_value,
    quotedAt: row.quoted_at,
    wonAt: row.won_at,
    finalValue: row.final_value,
    payment: row.payment,
    received: row.received || 0,
    invoice: row.invoice,
    history,
  };
}

export function historyFromRow(row) {
  return {
    at: row.at,
    by: row.by,
    from: row.from_status,
    to: row.to_status,
    note: row.note,
    nFrom: row.n_from,
    nTo: row.n_to,
  };
}

export function apptFromRow(row) {
  return {
    id: row.id,
    rev: row.rev,
    leadId: row.lead_id,
    type: row.type,
    title: row.title,
    start: row.start,
    dur: row.dur,
    owner: row.owner,
    location: row.location,
    mapLink: row.map_link,
    meetLink: row.meet_link,
    contact: row.contact,
    contactPhone: row.contact_phone,
    agenda: row.agenda,
    carry: JSON.parse(row.carry || '[]'),
    remCust: Boolean(row.rem_cust),
    remStaff: Boolean(row.rem_staff),
    notes: row.notes,
    status: row.status,
    outcome: row.outcome,
  };
}

export function taskFromRow(row) {
  return {
    id: row.id,
    rev: row.rev,
    title: row.title,
    leadId: row.lead_id,
    to: row.to_id,
    by: row.by_id,
    due: row.due,
    done: row.done,
    at: row.at,
  };
}

export function serviceFromRow(row) {
  return { id: row.id, rev: row.rev, name: row.name, desc: row.desc, unit: row.unit, rate: row.rate, gst: row.gst };
}

export function importFromRow(row) {
  return {
    id: row.id,
    rev: row.rev,
    name: row.name,
    kind: row.kind,
    at: row.at,
    by: row.by_id,
    rows: row.rows,
    ok: row.ok,
    dup: row.dup,
    junk: row.junk,
    leadIds: JSON.parse(row.lead_ids || '[]'),
    undone: Boolean(row.undone),
  };
}

export function sheetFromRow(row) {
  return {
    id: row.id,
    rev: row.rev,
    name: row.name,
    url: row.url,
    every: row.every,
    last: row.last,
    rows: row.rows,
    on: Boolean(row.on_flag),
  };
}

export function messageFromRow(row) {
  return {
    id: row.id,
    at: row.at,
    kind: row.kind,
    stage: row.stage,
    to: row.to_name,
    text: row.text,
    status: row.status,
    error: row.error,
    leadId: row.lead_id,
  };
}

export function loadHistory(db, leadId) {
  return db.prepare('SELECT * FROM lead_history WHERE lead_id = ? ORDER BY at, id').all(leadId).map(historyFromRow);
}

export function loadLead(db, id) {
  const row = db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
  return row ? leadFromRow(row, loadHistory(db, id)) : null;
}

export function saveLeadRow(db, lead) {
  db.prepare(`
    UPDATE leads SET
      rev=?, name=?, phone=?, alt=?, wa=?, email=?, lang=?, best_time=?, type=?, company=?, designation=?,
      address=?, area=?, district=?, city=?, state=?, pin=?, service=?, size=?, req=?, budget=?, timeline=?,
      decision=?, source=?, campaign=?, tags=?, notes=?, temp=?, owner=?, sales_id=?, status=?, rnr=?, fu=?,
      reason=?, competitor=?, next=?, hold_till=?, added=?, updated=?, import_id=?, exp_value=?, deal_value=?,
      quoted_at=?, won_at=?, final_value=?, payment=?, received=?, invoice=?
    WHERE id=?
  `).run(
    lead.rev, lead.name, lead.phone, lead.alt, lead.wa, lead.email, lead.lang, lead.bestTime, lead.type, lead.company,
    lead.designation, lead.address, lead.area, lead.district, lead.city, lead.state, lead.pin, lead.service, lead.size,
    lead.req, lead.budget, lead.timeline, lead.decision, lead.source, lead.campaign, JSON.stringify(lead.tags || []),
    lead.notes, lead.temp, lead.owner, lead.salesId, lead.status, lead.rnr, lead.fu, lead.reason, lead.competitor,
    lead.next, lead.holdTill, lead.added, lead.updated, lead.importId, lead.expValue, lead.dealValue, lead.quotedAt,
    lead.wonAt, lead.finalValue, lead.payment, lead.received || 0, lead.invoice, lead.id,
  );
}

/* Large imports run these thousands of times */
const prepared = new WeakMap();
function reuse(db, sql) {
  let map = prepared.get(db);
  if (!map) prepared.set(db, (map = new Map()));
  if (!map.has(sql)) map.set(sql, db.prepare(sql));
  return map.get(sql);
}

export function insertLead(db, lead) {
  reuse(db, `
    INSERT INTO leads (
      id, rev, name, phone, alt, wa, email, lang, best_time, type, company, designation, address, area, district,
      city, state, pin, service, size, req, budget, timeline, decision, source, campaign, tags, notes, temp, owner,
      sales_id, status, rnr, fu, reason, competitor, next, hold_till, added, updated, import_id, exp_value, deal_value,
      quoted_at, won_at, final_value, payment, received, invoice
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    lead.id, lead.rev, lead.name, lead.phone, lead.alt, lead.wa, lead.email, lead.lang, lead.bestTime, lead.type,
    lead.company, lead.designation, lead.address, lead.area, lead.district || '', lead.city, lead.state, lead.pin,
    lead.service, lead.size, lead.req, lead.budget, lead.timeline, lead.decision, lead.source, lead.campaign,
    JSON.stringify(lead.tags || []), lead.notes, lead.temp, lead.owner, lead.salesId, lead.status, lead.rnr, lead.fu,
    lead.reason, lead.competitor, lead.next, lead.holdTill, lead.added, lead.updated, lead.importId, lead.expValue,
    lead.dealValue, lead.quotedAt, lead.wonAt, lead.finalValue, lead.payment, lead.received || 0, lead.invoice,
  );
}

export function addHistory(db, leadId, h) {
  reuse(
    db, 'INSERT INTO lead_history (lead_id, at, by, from_status, to_status, note, n_from, n_to) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(leadId, h.at, h.by, h.from, h.to, h.note, h.nFrom ?? null, h.nTo ?? null);
}

export function replaceHistory(db, leadId, history) {
  db.prepare('DELETE FROM lead_history WHERE lead_id = ?').run(leadId);
  for (const h of history) addHistory(db, leadId, h);
}
