import { hashPassword } from './auth.js';
import { setMeta } from './db.js';
import { insertLead, addHistory } from './records.js';
import { handOver } from './handover.js';

function maxNum(ids, prefix) {
  let n = 0;
  for (const id of ids) {
    const v = Number(String(id).replace(prefix, ''));
    if (v > n) n = v;
  }
  return n;
}

export async function fillDemo(db) {
  const { seed, upgrade } = await import('../../Frontend/src/data/seed.js');
  const D = upgrade(seed());
  const hashes = await Promise.all(D.users.map(u => hashPassword(u.pass || 'demo1234')));
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DELETE FROM lead_history');
    db.exec('DELETE FROM appointments');
    db.exec('DELETE FROM tasks');
    db.exec('DELETE FROM leads');
    db.exec('DELETE FROM users');
    db.exec('DELETE FROM services');
    db.exec('DELETE FROM imports');
    db.exec('DELETE FROM sheets');
    db.exec('DELETE FROM wa_messages');
    const rev = 1;
    for (const [i, u] of D.users.entries()) {
      const { salt, hash } = hashes[i];
      db.prepare(
        'INSERT INTO users (id, rev, name, role, phone, email, active, color, target, pass_salt, pass_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(u.id, rev, u.name, u.role, u.phone, u.email, u.active ? 1 : 0, u.color, u.target || 0, salt, hash);
    }
    for (const s of D.services) {
      db.prepare('INSERT INTO services (id, rev, name, desc, unit, rate, gst) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        s.id, rev, s.name, s.desc, s.unit, s.rate, s.gst,
      );
    }
    for (const l of D.leads) {
      insertLead(db, {
        id: l.id,
        rev,
        name: l.name,
        phone: l.phone,
        alt: l.alt || '',
        wa: l.wa || l.phone,
        email: l.email || '',
        lang: l.lang || '',
        bestTime: l.bestTime || '',
        type: l.type || '',
        company: l.company || '',
        designation: l.designation || '',
        address: l.address || '',
        area: l.area || '',
        district: l.district || '',
        city: l.city || '',
        state: l.state || '',
        pin: l.pin || '',
        service: l.service,
        size: l.size || '',
        req: l.req || '',
        budget: l.budget || '',
        timeline: l.timeline || '',
        decision: l.decision || '',
        source: l.source || '',
        campaign: l.campaign || '',
        tags: l.tags || [],
        notes: l.notes || '',
        temp: l.temp || 'warm',
        owner: l.owner || '',
        salesId: l.salesId || '',
        status: l.status,
        rnr: l.rnr || 0,
        fu: l.fu || 0,
        reason: l.reason || '',
        competitor: l.competitor || '',
        next: l.next ?? null,
        holdTill: l.holdTill ?? null,
        added: l.added,
        updated: l.updated,
        importId: l.importId || null,
        expValue: l.expValue ?? null,
        dealValue: l.dealValue ?? null,
        quotedAt: l.quotedAt ?? null,
        wonAt: l.wonAt ?? null,
        finalValue: l.finalValue ?? null,
        payment: l.payment || '',
        // Sample deals marked as advance have paid 30%.
        received: l.payment === 'full' ? l.finalValue || 0 : l.payment === 'advance' ? Math.round(((l.finalValue || 0) * 0.3) / 1000) * 1000 : 0,
        invoice: l.invoice || '',
      });
      for (const h of l.history || []) {
        addHistory(db, l.id, {
          at: h.at,
          by: h.by,
          from: h.from,
          to: h.to,
          note: h.note,
          nFrom: h.nFrom ?? null,
          nTo: h.nTo ?? null,
        });
      }
    }
    for (const a of D.appts) {
      db.prepare(`
        INSERT INTO appointments (
          id, rev, lead_id, type, title, start, dur, owner, location, map_link, meet_link, contact, contact_phone,
          agenda, carry, rem_cust, rem_staff, notes, status, outcome
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        a.id, rev, a.leadId, a.type, a.title, a.start, a.dur, a.owner, a.location || '', a.mapLink || '', a.meetLink || '',
        a.contact || '', a.contactPhone || '', a.agenda || '', JSON.stringify(a.carry || []), a.remCust ? 1 : 0, a.remStaff ? 1 : 0,
        a.notes || '', a.status, a.outcome || '',
      );
    }
    for (const t of D.tasks || []) {
      db.prepare('INSERT INTO tasks (id, rev, title, lead_id, to_id, by_id, due, done, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        t.id, rev, t.title, t.leadId || '', t.to, t.by, t.due, t.done, t.at,
      );
    }
    for (const imp of D.imports || []) {
      db.prepare(
        'INSERT INTO imports (id, rev, name, kind, at, by_id, rows, ok, dup, junk, lead_ids, undone) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)',
      ).run(imp.id, rev, imp.name, imp.kind, imp.at, imp.by, imp.rows, imp.ok, imp.dup, imp.junk, JSON.stringify(imp.leadIds || []));
    }
    for (const g of D.sheets || []) {
      db.prepare('INSERT INTO sheets (id, rev, name, url, every, last, rows, on_flag) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
        g.id, rev, g.name, g.url, g.every, g.last, g.rows, g.on ? 1 : 0,
      );
    }
    const wa = { ...D.wa, connected: false, number: '' };
    wa.reminders = (wa.reminders || []).map(r => ({ ...r, custom: Boolean(r.custom), status: r.status || '' }));
    db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify(wa), 'wa');
    db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify({ ...D.email, on: false }), 'email');
    db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify(D.company), 'company');
    setMeta(db, 'next_user', maxNum(D.users.map(u => u.id), 'u') + 1);
    setMeta(db, 'next_lead', maxNum(D.leads.map(l => l.id), 'L') + 1);
    setMeta(db, 'next_appt', maxNum(D.appts.map(a => a.id), 'A') + 1);
    const next = (list, prefix) => maxNum((list || []).map(x => x.id), prefix) + 1;
    setMeta(db, 'next_task', next(D.tasks, 'T'));
    setMeta(db, 'next_import', next(D.imports, 'I'));
    setMeta(db, 'next_sheet', next(D.sheets, 'G'));
    setMeta(db, 'next_service', next(D.services, 's'));
    const msg = db.prepare('INSERT INTO wa_messages (id, rev, at, kind, stage, to_name, text, status, lead_id) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)');
    [...(D.waLog || [])].reverse().forEach((m, i) => msg.run('W' + (i + 1), m.at, m.kind, m.stage || '', m.to, m.text, 'Not sent', m.leadId || ''));
    setMeta(db, 'next_msg', (D.waLog || []).length + 1);
    setMeta(db, 'wa_started', Date.now());
    const admin = db.prepare("SELECT * FROM users WHERE role = 'admin' AND active = 1").get();
    for (const u of db.prepare('SELECT * FROM users WHERE active = 0').all()) {
      const to = db.prepare('SELECT id FROM users WHERE active = 1 AND role = ? ORDER BY rowid').get(u.role)
        || db.prepare('SELECT id FROM users WHERE active = 1 ORDER BY rowid').get();
      if (admin && to) handOver(db, admin, u, to.id);
    }
    db.prepare("DELETE FROM meta WHERE key = 'setup_hash'").run();
    db.exec('COMMIT');
    return D.users.filter(u => u.active).map(u => ({ ...u, pass: u.pass || 'demo1234' }));
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
