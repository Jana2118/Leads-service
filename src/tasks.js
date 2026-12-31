import { now } from './clock.js';
import { bumpRev, logChange, nextId } from './db.js';
import { MIN } from './format.js';
import { fail } from './errors.js';
import { assignees, canSeeLead, canSeeTask, isMgr } from './access.js';
import { loadLead } from './records.js';
import { taskFromRow } from './records.js';
import { touchLeadFamily } from './sync.js';

function loadTask(db, id) {
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  return row ? taskFromRow(row) : null;
}

function requireTask(db, user, id) {
  const task = loadTask(db, id);
  const lead = task && task.leadId ? loadLead(db, task.leadId) : null;
  if (!task || !canSeeTask(db, user, task, lead)) fail(404, 'not_found', 'That task was not found');
  return task;
}

function canFinish(user, task) {
  return isMgr(user) || task.to === user.id || task.by === user.id;
}

function allowedTo(db, user, toId, lead) {
  if (toId === user.id) return true;
  if (assignees(db, user).some(u => u.id === toId)) return true;
  return false;
}

export function addTask(db, user, body) {
  const title = String(body.title || '').trim().slice(0, 160);
  if (!title) fail(400, 'invalid', 'Check the marked fields', { fields: { title: 'Write what needs to be done' } });
  const leadId = body.leadId ? String(body.leadId) : '';
  let lead = null;
  if (leadId) {
    lead = loadLead(db, leadId);
    if (!lead || !canSeeLead(db, user, lead)) fail(404, 'not_found', 'That lead was not found');
  }
  const to = String(body.to || '');
  if (!allowedTo(db, user, to, lead)) fail(403, 'role', 'You cannot give this task to that person');
  const due = Number(body.due);
  if (!due) fail(400, 'invalid', 'Check the marked fields', { fields: { due: 'Pick a due date' } });
  if (due < now() - 5 * MIN) fail(400, 'invalid', 'Pick a future date and time', { fields: { due: 'Pick a future date and time' } });
  const rev = bumpRev(db);
  const id = nextId(db, 'next_task', 'T');
  db.prepare('INSERT INTO tasks (id, rev, title, lead_id, to_id, by_id, due, done, at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)').run(
    id, rev, title, leadId, to, user.id, due, now(),
  );
  if (leadId) touchLeadFamily(db, leadId, rev);
  logChange(db, user.id, `Added task ${id}`);
  return { id };
}

export function setTaskDone(db, user, id, done) {
  const task = requireTask(db, user, id);
  if (!canFinish(user, task)) fail(403, 'role', 'You cannot change this task');
  const rev = bumpRev(db);
  db.prepare('UPDATE tasks SET done = ?, rev = ? WHERE id = ?').run(done ? now() : null, rev, id);
  return { id };
}

export function passTask(db, user, id, toId) {
  const task = requireTask(db, user, id);
  if (!canFinish(user, task)) fail(403, 'role', 'You cannot pass this task');
  if (!assignees(db, user).some(u => u.id === toId)) fail(403, 'role', 'You cannot pass this task to that person');
  const rev = bumpRev(db);
  db.prepare('UPDATE tasks SET to_id = ?, by_id = ?, rev = ? WHERE id = ?').run(toId, user.id, rev, id);
  if (task.leadId) touchLeadFamily(db, task.leadId, rev);
  return { id };
}
