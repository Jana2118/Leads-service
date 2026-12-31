import { now } from './clock.js';
import { CLOSED } from './constants.js';
import { bumpRev, logChange } from './db.js';
import { fail } from './errors.js';
import { addHistory } from './records.js';
import { touchLeadFamily } from './sync.js';

const OPEN = `status NOT IN (${CLOSED.map(s => `'${s}'`).join(', ')})`;
const LIVE = "status IN ('scheduled', 'rescheduled')";

/* Open work that belongs to one person */
export function openWork(db, id) {
  return {
    leads: db.prepare(`SELECT id, owner, sales_id, status FROM leads WHERE ${OPEN} AND (owner = ? OR sales_id = ?)`).all(id, id),
    tasks: db.prepare('SELECT id, lead_id FROM tasks WHERE to_id = ? AND done IS NULL').all(id),
    appts: db.prepare(`SELECT id, lead_id FROM appointments WHERE owner = ? AND ${LIVE}`).all(id),
  };
}

export const hasWork = w => w.leads.length + w.tasks.length + w.appts.length > 0;

/* Gives all open work of one person to another */
export function handOver(db, admin, from, toId) {
  const work = openWork(db, from.id);
  if (!hasWork(work)) return { leads: 0, tasks: 0, appts: 0 };
  const to = toId ? db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(toId) : null;
  if (!to || to.id === from.id) {
    fail(409, 'needs_handover', `${from.name} still has open work. Choose who takes it over.`, { fields: { reassignTo: 'Choose who takes over the open work' } });
  }
  const rev = bumpRev(db);
  const t = now();
  const touched = new Set();
  const put = db.prepare('UPDATE leads SET owner = ?, sales_id = ?, updated = ?, rev = ? WHERE id = ?');
  for (const l of work.leads) {
    let owner = l.owner === from.id ? to.id : l.owner;
    let sales = l.sales_id;
    if (sales === from.id) {
      // Only a sales person can hold the sales place; anyone else takes the lead as its owner.
      sales = to.role === 'sales' ? to.id : '';
      if (!sales) owner = to.id;
    }
    put.run(owner, sales, t, rev, l.id);
    addHistory(db, l.id, { at: t, by: admin.id, from: l.status, to: l.status, note: `Handed over from ${from.name} to ${to.name}`, nFrom: null, nTo: null });
    touched.add(l.id);
  }
  db.prepare('UPDATE tasks SET to_id = ?, rev = ? WHERE to_id = ? AND done IS NULL').run(to.id, rev, from.id);
  db.prepare(`UPDATE appointments SET owner = ?, rev = ? WHERE owner = ? AND ${LIVE}`).run(to.id, rev, from.id);
  for (const x of [...work.tasks, ...work.appts]) if (x.lead_id) touched.add(x.lead_id);
  for (const id of touched) touchLeadFamily(db, id, rev);
  logChange(db, admin.id, `Handed over work of ${from.id} to ${to.id}`);
  return { leads: work.leads.length, tasks: work.tasks.length, appts: work.appts.length };
}
