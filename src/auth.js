import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { now } from './clock.js';
import { fail } from './errors.js';

const derive = promisify(scrypt);
const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
export const IDLE_MS = 12 * HOUR;
export const MAX_SESSION_MS = 7 * DAY;
export const DEVICE_MS = 30 * DAY;
export const CODE_MS = 10 * MIN;
export const LINK_MS = 30 * MIN;

export const sha256 = v => createHash('sha256').update(String(v)).digest('hex');
export const newToken = () => randomBytes(32).toString('hex');
export const newCode = () => String(randomInt(0, 1000000)).padStart(6, '0');

export function newSetupCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 24 }, () => chars[randomInt(chars.length)]).join('');
}

export function sameText(a, b) {
  return timingSafeEqual(createHash('sha256').update(String(a)).digest(), createHash('sha256').update(String(b)).digest());
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, 64);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

export async function verifyPassword(password, saltHex, hashHex) {
  const hash = await derive(password, Buffer.from(saltHex, 'hex'), 64);
  const expected = Buffer.from(hashHex, 'hex');
  return hash.length === expected.length && timingSafeEqual(hash, expected);
}

/* Checked when there is no such user, so the answer takes equally long */
const FAKE = { salt: randomBytes(16).toString('hex'), hash: randomBytes(64).toString('hex') };
export async function checkUserPassword(user, password) {
  const ok = await verifyPassword(password, user ? user.pass_salt : FAKE.salt, user ? user.pass_hash : FAKE.hash);
  return Boolean(user && user.active && ok);
}

const COMMON = new Set([
  '1234567890', '0123456789', '0987654321', '9876543210', '1111111111', '0000000000', '12345678910', '1234512345',
  '1122334455', '123456789a', 'a123456789', 'password12', 'password123', 'password1234', 'password@123', 'password@1',
  'passw0rd123', 'p@ssw0rd123', 'p@ssword123', 'qwertyuiop', 'qwerty1234', 'qwerty12345', 'qwerty@123', 'asdfghjkl1',
  '1q2w3e4r5t', '1qaz2wsx3edc', 'zaq12wsxcde', 'abcdefghij', 'abc1234567', 'abcd123456', 'abcd@12345', 'iloveyou12',
  'iloveyou123', 'welcome123', 'welcome@123', 'welcome1234', 'admin12345', 'admin@1234', 'admin@12345', 'administrator',
  'letmein123', 'changeme123', 'india@1234', 'india12345', 'india@12345', 'football123', 'sunshine123', 'princess123',
  'computer123', 'superman123', 'monkey1234', 'dragon1234', 'ileads1234', 'ileads@123', 'solar12345', 'solar@1234',
  'test123456', 'testing123', 'default123', 'secret1234', 'krishna123', 'krishna@123', 'chennai123', 'chennai@123',
]);

export function checkPasswordRule(password, field = 'password', who = {}) {
  const bad = text => fail(400, 'invalid', 'Check the marked fields', { fields: { [field]: text } });
  if (typeof password !== 'string' || password.length < 10) bad('Use at least 10 characters');
  if (password.length > 200) bad('Use at most 200 characters');
  const p = password.toLowerCase().trim();
  const flat = s => String(s || '').toLowerCase().replace(/[\s._-]/g, '');
  const email = String(who.email || '').toLowerCase();
  if (who.name && flat(p) === flat(who.name)) bad('Do not use your name as the password');
  if (email && (p === email || flat(p) === flat(email.split('@')[0]))) bad('Do not use your email as the password');
  if (COMMON.has(p) || /^(.)\1+$/.test(p) || /^(password|qwerty|welcome|admin|letmein|iloveyou)[\W\d]*$/.test(p)) {
    bad('This password is too common. Choose another one');
  }
}

/* Cookies */
export const cookieName = (config, base) => (config.cookieSecure ? `__Host-${base}` : base);
const cookieOpts = config => ({ httpOnly: true, sameSite: 'strict', path: '/', secure: config.cookieSecure });

export function setCookie(reply, config, base, value, maxAgeMs) {
  reply.setCookie(cookieName(config, base), value, { ...cookieOpts(config), maxAge: Math.floor(maxAgeMs / 1000) });
}
export const clearCookie = (reply, config, base) => reply.clearCookie(cookieName(config, base), cookieOpts(config));
export const readCookie = (req, config, base) => req.cookies?.[cookieName(config, base)] || '';

/* Users */
export const userCount = db => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
export const findUserByEmail = (db, email) => db.prepare('SELECT * FROM users WHERE lower(email) = lower(?)').get(email);
export const findUserById = (db, id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
export const activeAdminCount = db => db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n;

export function publicUser(row) {
  return {
    id: row.id, rev: row.rev, name: row.name, role: row.role, phone: row.phone, email: row.email,
    active: Boolean(row.active), color: row.color, target: row.target,
  };
}

/* Sessions */
export function createSession(db, userId) {
  const token = newToken();
  const user = findUserById(db, userId);
  db.prepare('INSERT INTO sessions (id, user_id, last_seen, role, created_at) VALUES (?, ?, ?, ?, ?)').run(sha256(token), userId, now(), user.role, now());
  return token;
}

export function loadSession(db, token) {
  if (!token) return null;
  const id = sha256(token);
  const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
  if (!row) return null;
  const t = now();
  const user = findUserById(db, row.user_id);
  if (t - row.last_seen > IDLE_MS || t - row.created_at > MAX_SESSION_MS || !user || !user.active) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return null;
  }
  if (t - row.last_seen > 30000) db.prepare('UPDATE sessions SET last_seen = ? WHERE id = ?').run(t, id);
  return { user, sid: id, role: row.role };
}

export const rememberSessionRole = (db, sid, role) => db.prepare('UPDATE sessions SET role = ? WHERE id = ?').run(role, sid);
export const endSession = (db, sid) => db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);

export function cancelLinksAndCodes(db, userId) {
  db.prepare('DELETE FROM login_codes WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM reset_links WHERE user_id = ?').run(userId);
}

/* Ends sessions, remembered browsers and open codes or links */
export function endUserSessions(db, userId, keepSid = '') {
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(userId, keepSid);
  db.prepare('DELETE FROM devices WHERE user_id = ?').run(userId);
  cancelLinksAndCodes(db, userId);
}

/* The code is hashed together with the ticket, which only the browser holds */
export const codeHash = (ticket, code) => sha256(`${ticket}:${code}`);

export function createLoginCode(db, userId) {
  const ticket = newToken();
  const code = newCode();
  db.prepare('INSERT INTO login_codes (ticket, user_id, code, expires_at) VALUES (?, ?, ?, ?)').run(sha256(ticket), userId, codeHash(ticket, code), now() + CODE_MS);
  return { ticket, code };
}

export function rememberDevice(db, userId) {
  const token = newToken();
  db.prepare('INSERT INTO devices (id, user_id, expires_at) VALUES (?, ?, ?)').run(sha256(token), userId, now() + DEVICE_MS);
  return token;
}

export function knownDevice(db, userId, token) {
  if (!token) return false;
  return Boolean(db.prepare('SELECT 1 AS n FROM devices WHERE id = ? AND user_id = ? AND expires_at > ?').get(sha256(token), userId, now()));
}

export function createResetLink(db, config, userId) {
  const token = newToken();
  db.prepare('DELETE FROM reset_links WHERE user_id = ?').run(userId);
  db.prepare('INSERT INTO reset_links (token, user_id, expires_at) VALUES (?, ?, ?)').run(sha256(token), userId, now() + LINK_MS);
  return `${config.siteUrl}/#/reset?token=${token}`;
}

/* Limits: [how many, in what time] */
export const LIMITS = {
  pair: [5, 15 * MIN],
  addr: [30, 15 * MIN],
  email: [50, DAY],
  mailUser: [5, HOUR],
  mailAddr: [20, HOUR],
};

export function noteTry(db, kind, key) {
  return db.prepare('INSERT INTO tries (kind, key, at) VALUES (?, ?, ?)').run(kind, key, now()).lastInsertRowid;
}
export const dropTry = (db, rowid) => db.prepare('DELETE FROM tries WHERE rowid = ?').run(rowid);
export const clearTries = (db, kind, key) => db.prepare('DELETE FROM tries WHERE kind = ? AND key = ?').run(kind, key);

/* Minutes to wait, or 0 */
export function waitFor(db, kind, key) {
  const [max, span] = LIMITS[kind];
  const rows = db.prepare('SELECT at FROM tries WHERE kind = ? AND key = ? AND at > ? ORDER BY at DESC LIMIT ?').all(kind, key, now() - span, max);
  if (rows.length < max) return 0;
  return Math.max(1, Math.ceil((rows[max - 1].at + span - now()) / MIN));
}

export function refuseIfLimited(db, kind, key) {
  const wait = waitFor(db, kind, key);
  if (wait) fail(429, 'too_many_tries', `Too many tries. Wait ${wait} minute${wait === 1 ? '' : 's'} and try again`);
}

export function cleanOld(db) {
  const t = now();
  db.prepare('DELETE FROM tries WHERE at < ?').run(t - DAY);
  db.prepare('DELETE FROM sessions WHERE last_seen < ? OR created_at < ?').run(t - IDLE_MS, t - MAX_SESSION_MS);
  db.prepare('DELETE FROM login_codes WHERE expires_at < ?').run(t);
  db.prepare('DELETE FROM devices WHERE expires_at < ?').run(t);
  db.prepare('DELETE FROM reset_links WHERE expires_at < ?').run(t);
  db.prepare('DELETE FROM request_ids WHERE at < ?').run(t - DAY);
  db.prepare('DELETE FROM undo WHERE expires_at < ?').run(t - HOUR);
}
