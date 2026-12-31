import { CLOSED, EMP_ST, SALES_ST, STATUS } from './constants.js';

export const isMgr = user => user.role === 'admin' || user.role === 'lead';
export const isAdmin = user => user.role === 'admin';
export const stageOf = status => STATUS[status]?.stage;
export const isClosed = lead => CLOSED.includes(lead.status);

export function handledBy(lead, user) {
  return user.role === 'sales' ? lead.salesId === user.id : lead.owner === user.id;
}

export function canSet(user, status) {
  if (isMgr(user)) return Boolean(STATUS[status]);
  if (user.role === 'sales') return SALES_ST.includes(status);
  return EMP_ST.includes(status);
}

export function canEdit(user, lead) {
  if (isMgr(user)) return true;
  if (user.role === 'sales') return ['opp', 'pipe', 'won'].includes(stageOf(lead.status)) || ['hold', 'notint'].includes(lead.status);
  return !['pipe', 'won'].includes(stageOf(lead.status));
}

export function canSeeLead(db, user, lead) {
  if (!lead) return false;
  if (isMgr(user)) return true;
  if (handledBy(lead, user)) return true;
  const appt = db.prepare('SELECT 1 AS n FROM appointments WHERE lead_id = ? AND owner = ? LIMIT 1').get(lead.id, user.id);
  if (appt) return true;
  const task = db.prepare('SELECT 1 AS n FROM tasks WHERE lead_id = ? AND (to_id = ? OR by_id = ?) LIMIT 1').get(lead.id, user.id, user.id);
  return Boolean(task);
}

export function canSeeAppt(db, user, appt, lead) {
  if (isMgr(user)) return true;
  if (appt.owner === user.id) return true;
  return canSeeLead(db, user, lead || { id: appt.leadId || appt.lead_id, owner: '', salesId: '' });
}

export function canSeeTask(db, user, task, lead) {
  if (isMgr(user)) return true;
  if (task.to === user.id || task.to_id === user.id || task.by === user.id || task.by_id === user.id) return true;
  if (!(task.leadId || task.lead_id)) return false;
  return canSeeLead(db, user, lead || { id: task.leadId || task.lead_id, owner: '', salesId: '' });
}

export function assignees(db, user) {
  const rows = db.prepare('SELECT * FROM users WHERE active = 1').all();
  if (isMgr(user)) return rows;
  return rows.filter(u => u.role === user.role);
}

export function visibleUsers(rows, viewer) {
  return rows.map(row => {
    const full = {
      id: row.id,
      rev: row.rev,
      name: row.name,
      role: row.role,
      phone: row.phone,
      email: row.email,
      active: Boolean(row.active),
      color: row.color,
      target: row.target || 0,
    };
    if (viewer.role === 'admin' || row.id === viewer.id) return full;
    return { id: full.id, rev: full.rev, name: full.name, role: full.role, active: full.active, color: full.color };
  });
}

export function visibleWa(wa, viewer) {
  if (viewer.role === 'admin') return wa;
  return { start: wa.start, end: wa.end, days: wa.days, stages: wa.stages };
}
