import { bumpRev, getSetting, logChange, nextId, setSetting } from './db.js';
import { fail } from './errors.js';
import { fmtPhone, isEmail, phone10 } from './format.js';
import { isMgr } from './access.js';
import { now } from './clock.js';

function requireAdmin(user) {
  if (user.role !== 'admin') fail(403, 'role', 'Only an Admin can do this');
}

const sameName = s => String(s).trim().replace(/\s+/g, ' ').toLowerCase();
const nameTaken = (db, name, except = '') => db.prepare('SELECT id, name FROM services').all().some(s => s.id !== except && sameName(s.name) === sameName(name));

function serviceName(db, value, except) {
  const name = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!name) fail(400, 'invalid', 'Enter a name for the service', { fields: { name: 'Enter a name for the service' } });
  if (nameTaken(db, name, except)) fail(409, 'name_taken', 'A service with this name already exists', { fields: { name: 'A service with this name already exists' } });
  return name;
}

function freeName(db) {
  let name = 'New service';
  for (let i = 2; nameTaken(db, name); i++) name = 'New service ' + i;
  return name;
}

export function addService(db, user, body) {
  requireAdmin(user);
  const name = body.name == null ? freeName(db) : serviceName(db, body.name);
  const rev = bumpRev(db);
  const id = nextId(db, 'next_service', 's');
  db.prepare('INSERT INTO services (id, rev, name, desc, unit, rate, gst) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    id, rev, name, String(body.desc || ''), String(body.unit || 'Nos'), Math.round(Number(body.rate) || 0), body.gst == null ? 18 : Math.round(Number(body.gst) || 0),
  );
  logChange(db, user.id, `Added service ${id}`);
  return { id };
}

export function editService(db, user, id, body) {
  requireAdmin(user);
  const row = db.prepare('SELECT * FROM services WHERE id = ?').get(id);
  if (!row) fail(404, 'not_found', 'That service was not found');
  const name = body.name != null ? serviceName(db, body.name, id) : row.name;
  const rev = bumpRev(db);
  db.prepare('UPDATE services SET rev=?, name=?, desc=?, unit=?, rate=?, gst=? WHERE id=?').run(
    rev,
    name,
    body.desc != null ? String(body.desc) : row.desc,
    body.unit != null ? String(body.unit) : row.unit,
    body.rate != null ? Math.round(Number(body.rate) || 0) : row.rate,
    body.gst != null ? Math.round(Number(body.gst) || 0) : row.gst,
    id,
  );
  return { id };
}

export function deleteService(db, user, id) {
  requireAdmin(user);
  const row = db.prepare('SELECT * FROM services WHERE id = ?').get(id);
  if (!row) fail(404, 'not_found', 'That service was not found');
  if (db.prepare('SELECT 1 AS n FROM leads WHERE service = ? LIMIT 1').get(id)) fail(409, 'service_in_use', 'This service is used by leads');
  const rev = bumpRev(db);
  db.prepare('DELETE FROM services WHERE id = ?').run(id);
  db.prepare('INSERT INTO deleted (kind, id, rev) VALUES (?, ?, ?)').run('services', id, rev);
  return { id };
}

export function editCompany(db, user, body) {
  requireAdmin(user);
  const rev = bumpRev(db);
  const company = getSetting(db, 'company') || {};
  for (const k of ['name', 'address', 'phone', 'email', 'gstin']) {
    if (body[k] != null) company[k] = String(body[k]);
  }
  if (company.phone && phone10(company.phone).length === 10) company.phone = fmtPhone(company.phone);
  if (company.email && !isEmail(company.email)) fail(400, 'invalid', 'Enter a valid email');
  setSetting(db, 'company', company, rev);
  return company;
}

export function editEmail(db, user, body) {
  requireAdmin(user);
  const rev = bumpRev(db);
  const email = getSetting(db, 'email') || {};
  if (body.on != null) email.on = Boolean(body.on);
  if (body.to != null) email.to = Array.isArray(body.to) ? body.to : String(body.to).split(',').map(s => s.trim()).filter(Boolean);
  if (body.to != null && !email.to.every(isEmail)) fail(400, 'invalid', 'Enter valid email addresses');
  if (body.day != null) email.day = Number(body.day);
  if (body.time != null) email.time = String(body.time);
  if (body.parts != null) email.parts = { ...email.parts, ...body.parts };
  if (body.csv != null) email.csv = Boolean(body.csv);
  setSetting(db, 'email', email, rev);
  return email;
}

export function addSheet(db, user, body) {
  if (!isMgr(user)) fail(403, 'role', 'Only a manager can keep sheets');
  if (!/^https?:\/\//i.test(String(body.url || ''))) fail(400, 'invalid', 'Enter a valid link');
  const rev = bumpRev(db);
  const id = nextId(db, 'next_sheet', 'G');
  db.prepare('INSERT INTO sheets (id, rev, name, url, every, last, rows, on_flag) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    id, rev, String(body.name || ''), String(body.url || ''), 15, now(), Number(body.rows) || 0, body.on === false ? 0 : 1,
  );
  return { id };
}

export function editSheet(db, user, id, body) {
  if (!isMgr(user)) fail(403, 'role', 'Only a manager can keep sheets');
  const row = db.prepare('SELECT * FROM sheets WHERE id = ?').get(id);
  if (!row) fail(404, 'not_found', 'That sheet was not found');
  const rev = bumpRev(db);
  db.prepare('UPDATE sheets SET rev=?, on_flag=?, last=?, rows=? WHERE id=?').run(
    rev,
    body.on == null ? row.on_flag : body.on ? 1 : 0,
    body.last !== undefined ? body.last : row.last,
    body.rows != null ? Number(body.rows) : row.rows,
    id,
  );
  return { id };
}

export function deleteSheet(db, user, id) {
  if (!isMgr(user)) fail(403, 'role', 'Only a manager can keep sheets');
  const row = db.prepare('SELECT * FROM sheets WHERE id = ?').get(id);
  if (!row) fail(404, 'not_found', 'That sheet was not found');
  const rev = bumpRev(db);
  db.prepare('DELETE FROM sheets WHERE id = ?').run(id);
  db.prepare('INSERT INTO deleted (kind, id, rev) VALUES (?, ?, ?)').run('sheets', id, rev);
  return { id };
}
