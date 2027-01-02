import * as A from './auth.js';
import { isMgr } from './access.js';
import { now } from './clock.js';
import { bumpRev, getMeta, getSetting, logChange, nextId, setMeta, setSetting, withTx } from './db.js';
import { codeEmail, emailOn, linkEmail, sendEmail } from './email.js';
import { fail } from './errors.js';
import { fmtPhone, isEmail, validPhone } from './format.js';
import { schemas } from './schemas.js';

const AUTH_LIMIT = 10 * 1024;
const field = (key, text) => fail(400, 'invalid', 'Check the marked fields', { fields: { [key]: text } });

export function requireText(body, key, label) {
  const v = String(body[key] ?? '').trim();
  return v || field(key, `${label} is required`);
}
export function requirePhone(body, key = 'phone') {
  return validPhone(body[key]) ? fmtPhone(body[key]) : field(key, 'Enter a valid 10-digit number');
}
export function requireEmail(body, key = 'email') {
  const v = String(body[key] ?? '').trim().toLowerCase();
  return isEmail(v) ? v : field(key, 'Enter a valid email');
}

export function ensureSetupCode(db) {
  if (A.userCount(db) > 0) return '';
  const code = A.newSetupCode();
  setMeta(db, 'setup_hash', A.sha256(code));
  return code;
}

export function health(db, config) {
  const base = { resetByEmail: emailOn(config), privacyUrl: config.privacyUrl };
  try {
    const users = A.userCount(db);
    let ok = true;
    if (config.https) {
      const last = Number(getMeta(db, 'last_backup') || getMeta(db, 'setup_at')) || 0;
      if (last && now() - last > 48 * 3600 * 1000) ok = false;
    }
    return { ok, setupNeeded: users === 0, ...base };
  } catch {
    return { ok: false, setupNeeded: false, ...base };
  }
}

export function authRoutes(app, { db, config, log, pending }) {
  const route = (url, body, handler, signedIn = false) =>
    app.post(url, { bodyLimit: AUTH_LIMIT, schema: { body }, config: { access: signedIn ? 'auth' : 'public' } }, handler);

  const signIn = (reply, userId, what) => {
    const token = withTx(db, () => {
      logChange(db, userId, what);
      return A.createSession(db, userId);
    });
    A.setCookie(reply, config, 'ileads_sid', token, A.MAX_SESSION_MS);
    return { data: { me: userId } };
  };

  const mailWait = (userId, addr) => A.waitFor(db, 'mailUser', userId) || A.waitFor(db, 'mailAddr', addr);
  const noteMail = (userId, addr) => {
    A.noteTry(db, 'mailUser', userId);
    A.noteTry(db, 'mailAddr', addr);
  };

  app.get('/api/health', { config: { access: 'open' } }, async (req, reply) => {
    const h = health(db, config);
    return reply.code(h.ok ? 200 : 503).send(h);
  });

  route('/api/setup', schemas.setup, async (req, reply) => {
    const body = req.body;
    if (A.userCount(db) > 0) fail(409, 'setup_done', 'The portal is already set up');
    const stored = getMeta(db, 'setup_hash');
    if (!stored || !A.sameText(A.sha256(body.code.trim()), stored)) {
      A.noteTry(db, 'addr', req.addr);
      field('code', 'This setup code is wrong');
    }
    const name = requireText(body, 'name', 'Name');
    const email = requireEmail(body);
    const phone = requirePhone(body);
    A.checkPasswordRule(body.password, 'password', { name, email });
    const companyName = requireText(body, 'companyName', 'Company name');
    const { salt, hash } = await A.hashPassword(body.password);
    const id = withTx(db, () => {
      if (A.userCount(db) > 0) fail(409, 'setup_done', 'The portal is already set up');
      const rev = bumpRev(db);
      const uid = nextId(db, 'next_user', 'u');
      db.prepare('INSERT INTO users (id, rev, name, role, phone, email, active, color, target, pass_salt, pass_hash) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 0, ?, ?)')
        .run(uid, rev, name, 'admin', phone, email, '#3E9BE1', salt, hash);
      setSetting(db, 'company', { ...getSetting(db, 'company'), name: companyName }, rev);
      db.prepare("DELETE FROM meta WHERE key = 'setup_hash'").run();
      setMeta(db, 'setup_at', now());
      setMeta(db, 'wa_started', now());
      setMeta(db, 'wa_summary_last', now());
      return uid;
    });
    app.setupCode = '';
    return signIn(reply, id, 'First Admin created');
  });

  route('/api/auth/login', schemas.login, async (req, reply) => {
    const email = req.body.email.trim().toLowerCase();
    const pair = `${A.sha256(email)}|${req.addr}`;
    const emailKey = A.sha256(email);
    A.refuseIfLimited(db, 'pair', pair);
    // Counted before the slow check, so many tries at once cannot slip past.
    const tries = [A.noteTry(db, 'pair', pair), A.noteTry(db, 'addr', req.addr), A.noteTry(db, 'email', emailKey)];
    const user = A.findUserByEmail(db, email);
    if (!(await A.checkUserPassword(user, req.body.password))) fail(401, 'signed_out', 'Email or password is wrong');
    for (const t of tries) A.dropTry(db, t);
    A.clearTries(db, 'pair', pair);

    const fresh = A.findUserById(db, user.id);
    if (!fresh.active || fresh.pass_hash !== user.pass_hash) fail(401, 'signed_out', 'Email or password is wrong');

    const attacked = A.waitFor(db, 'email', emailKey) > 0;
    const needsCode = emailOn(config) && (attacked || (isMgr(fresh) && !A.knownDevice(db, fresh.id, A.readCookie(req, config, 'ileads_device'))));
    if (!needsCode) return signIn(reply, fresh.id, 'Signed in');

    A.refuseIfLimited(db, 'mailUser', fresh.id);
    A.refuseIfLimited(db, 'mailAddr', req.addr);
    const { ticket, code } = withTx(db, () => {
      noteMail(fresh.id, req.addr);
      return A.createLoginCode(db, fresh.id);
    });
    if (!(await sendEmail(config, log, fresh.email, codeEmail(fresh.name, code)))) {
      db.prepare('DELETE FROM login_codes WHERE ticket = ?').run(A.sha256(ticket));
      fail(500, 'server_error', 'The email with your code could not be sent. Please try again.');
    }
    return { data: { codeNeeded: true, ticket } };
  });

  const codeGone = () => fail(401, 'signed_out', 'This code no longer works. Please sign in again');

  route('/api/auth/code', schemas.code, async (req, reply) => {
    const { ticket, code, remember } = req.body;
    const key = A.sha256(ticket);
    const row = db.prepare('SELECT * FROM login_codes WHERE ticket = ?').get(key);
    const user = row && A.findUserById(db, row.user_id);
    if (!row || row.expires_at < now() || !user?.active) {
      db.prepare('DELETE FROM login_codes WHERE ticket = ?').run(key);
      A.noteTry(db, 'addr', req.addr);
      codeGone();
    }
    if (!A.sameText(A.codeHash(ticket, code.replace(/\s/g, '')), row.code)) {
      A.noteTry(db, 'addr', req.addr);
      if (row.tries + 1 >= 5) {
        db.prepare('DELETE FROM login_codes WHERE ticket = ?').run(key);
        fail(401, 'signed_out', 'Too many wrong codes. Please sign in again');
      }
      db.prepare('UPDATE login_codes SET tries = tries + 1 WHERE ticket = ?').run(key);
      field('code', 'This code is wrong');
    }
    db.prepare('DELETE FROM login_codes WHERE ticket = ?').run(key);
    if (remember) A.setCookie(reply, config, 'ileads_device', A.rememberDevice(db, user.id), A.DEVICE_MS);
    return signIn(reply, user.id, 'Signed in with a code');
  });

  route('/api/auth/forgot', schemas.forgot, async (req, reply) => {
    const email = req.body.email.trim().toLowerCase();
    const addr = req.addr;
    if (emailOn(config)) {
      const job = new Promise(resolve => setImmediate(resolve)).then(async () => {
        const user = A.findUserByEmail(db, email);
        if (!user?.active || mailWait(user.id, addr)) return;
        const link = withTx(db, () => {
          noteMail(user.id, addr);
          return A.createResetLink(db, config, user.id);
        });
        await sendEmail(config, log, user.email, linkEmail(user.name, link));
      }).catch(err => log.error('Password link failed', err)).finally(() => pending.delete(job));
      pending.add(job);
    }
    return reply.send({ data: { ok: true } });
  });

  const linkGone = () => fail(409, 'link_expired', 'This link no longer works. Ask for a new one');
  const findLink = token => {
    const row = db.prepare('SELECT * FROM reset_links WHERE token = ? AND expires_at > ?').get(A.sha256(token), now());
    const user = row && A.findUserById(db, row.user_id);
    return user?.active ? user : null;
  };

  route('/api/auth/reset', schemas.reset, async (req, reply) => {
    const user = findLink(req.body.token);
    if (!user) {
      A.noteTry(db, 'addr', req.addr);
      linkGone();
    }
    A.checkPasswordRule(req.body.password, 'password', user);
    const { salt, hash } = await A.hashPassword(req.body.password);
    withTx(db, () => {
      if (!findLink(req.body.token)) linkGone();
      db.prepare('UPDATE users SET pass_salt = ?, pass_hash = ?, rev = ? WHERE id = ?').run(salt, hash, bumpRev(db), user.id);
      A.endUserSessions(db, user.id);
    });
    return signIn(reply, user.id, 'Reset password');
  });

  route('/api/auth/logout', schemas.empty, async (req, reply) => {
    withTx(db, () => {
      A.endSession(db, req.session.sid);
      logChange(db, req.session.user.id, 'Signed out');
    });
    A.clearCookie(reply, config, 'ileads_sid');
    return reply.code(204).send();
  }, true);

  route('/api/auth/password', schemas.password, async (req, reply) => {
    const { user, sid } = req.session;
    const pair = `${A.sha256(user.email.toLowerCase())}|${req.addr}`;
    A.refuseIfLimited(db, 'pair', pair);
    const tries = [A.noteTry(db, 'pair', pair), A.noteTry(db, 'addr', req.addr)];
    if (!(await A.verifyPassword(req.body.current, user.pass_salt, user.pass_hash))) field('current', 'Current password is wrong');
    for (const t of tries) A.dropTry(db, t);
    A.checkPasswordRule(req.body.next, 'next', user);
    const { salt, hash } = await A.hashPassword(req.body.next);
    withTx(db, () => {
      if (!A.loadSession(db, A.readCookie(req, config, 'ileads_sid'))) fail(401, 'signed_out', 'Please sign in again');
      db.prepare('UPDATE users SET pass_salt = ?, pass_hash = ?, rev = ? WHERE id = ?').run(salt, hash, bumpRev(db), user.id);
      A.endUserSessions(db, user.id, sid);
      logChange(db, user.id, 'Changed own password');
    });
    return { data: { ok: true } };
  }, true);
}
