import path from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import fastifyStatic from '@fastify/static';
import * as A from './auth.js';
import { authRoutes, ensureSetupCode, requireEmail, requirePhone, requireText } from './auth-routes.js';
import { bumpRev, logChange, nextId, openDb, withTx } from './db.js';
import { USER_COLORS } from './defaults.js';
import { errorBody, fail, HttpError } from './errors.js';
import { clientIp, ipAllowed, limitKey, parseAllowedIps } from './net.js';
import { now } from './clock.js';
import { makeLog } from './log.js';
import { schemas as V, validationError } from './schemas.js';
import { bootstrap, changes } from './sync.js';
import * as L from './leads.js';
import * as P from './appointments.js';
import { addTask, passTask, setTaskDone } from './tasks.js';
import { editImportLeads, runImport, undoImport } from './imports.js';
import * as G from './settings.js';
import { handOver } from './handover.js';
import { signatureOk, takeReports, waStatus } from './wa-meta.js';
import { makeScheduler } from './wa-scheduler.js';
import * as W from './wa-settings.js';

const MB = 1024 * 1024;
const ROLES = ['admin', 'lead', 'employee', 'sales'];
const err = (code, message) => ({ error: { code, message } });

function requireRole(value) {
  if (!ROLES.includes(value)) fail(400, 'invalid', 'Check the marked fields', { fields: { role: 'Choose a role' } });
  return value;
}

export async function buildApp(config) {
  const rules = parseAllowedIps(config.allowedIps);
  const db = openDb(config.dbFile);
  const log = makeLog(config.logDir, { quiet: config.quiet });
  const pending = new Set();
  const app = Fastify({
    logger: false,
    bodyLimit: MB,
    trustProxy: false,
    requestTimeout: 120000,
    ajv: { customOptions: { coerceTypes: true, removeAdditional: true } },
  });
  const scheduler = makeScheduler(db, config, log);
  app.decorate('db', db);
  app.decorate('config', config);
  app.decorate('scheduler', scheduler);
  app.decorate('setupCode', ensureSetupCode(db));
  app.decorateRequest('addr', '');
  app.decorateRequest('session', null);
  app.decorateRequest('requestKey', '');

  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    if (!body || !body.trim()) return done(null, {});
    try {
      done(null, JSON.parse(body));
    } catch {
      done(new HttpError(400, 'invalid', 'This request is not valid'));
    }
  });
  app.addHook('preValidation', async req => {
    if (req.body === undefined && req.routeOptions.schema?.body) req.body = {};
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'style-src': ["'self'", "'unsafe-inline'"],
        'img-src': ["'self'", 'data:', 'blob:'],
        'font-src': ["'self'"],
        'connect-src': ["'self'", 'https://docs.google.com', 'https://*.googleusercontent.com'],
        'object-src': ["'none'"],
        'base-uri': ["'self'"],
        'form-action': ["'self'"],
        'frame-ancestors': ["'none'"],
      },
    },
    strictTransportSecurity: config.https ? { maxAge: 31536000, includeSubDomains: false } : false,
    referrerPolicy: { policy: 'no-referrer' },
    xFrameOptions: { action: 'deny' },
  });
  await app.register(cookie);

  function findReplay(req) {
    db.prepare('DELETE FROM request_ids WHERE at < ?').run(now() - 864e5);
    const row = db.prepare('SELECT * FROM request_ids WHERE id = ?').get(req.requestKey);
    if (row && (row.user_id !== req.session.user.id || row.method !== req.method || row.url !== req.url)) {
      fail(400, 'invalid', 'This request id was already used');
    }
    return row;
  }
  const remember = (req, body) =>
    db.prepare('INSERT INTO request_ids (id, user_id, method, url, status, body, at) VALUES (?, ?, ?, ?, 200, ?, ?)')
      .run(req.requestKey, req.session.user.id, req.method, req.url, JSON.stringify(body), now());

  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Robots-Tag', 'noindex, nofollow');
    const isApi = req.url.startsWith('/api') || req.routeOptions.url?.startsWith('/api');
    reply.header('Cache-Control', isApi ? 'no-store' : 'no-cache');

    const ip = clientIp(req, config.trustProxy);
    if (!ipAllowed(ip, rules)) return reply.code(403).send(err('network', 'This address is not allowed to open the portal'));
    req.addr = limitKey(ip);
    if (!req.routeOptions.url?.startsWith('/api')) return;

    const access = req.routeOptions.config?.access || 'session';
    if (access === 'open' || access === 'webhook') return;
    const writes = req.method !== 'GET' && req.method !== 'HEAD';
    if (access !== 'public') {
      req.session = A.loadSession(db, A.readCookie(req, config, 'ileads_sid'));
      if (!req.session) return reply.code(401).send(err('signed_out', 'Please sign in again'));
    }
    if (!writes) return;
    req.requestKey = String(req.headers['x-request-id'] || '').trim();
    if (!req.requestKey) return reply.code(400).send(err('invalid', 'This request is missing X-Request-Id'));
    if (req.requestKey.length > 128) return reply.code(400).send(err('invalid', 'X-Request-Id is too long'));
    if (access === 'public' || access === 'auth') return A.refuseIfLimited(db, 'addr', req.addr);
    if (access === 'read') return;
    if (req.headers['x-rev'] == null || req.headers['x-rev'] === '') return reply.code(400).send(err('invalid', 'This request is missing X-Rev'));
    const replay = findReplay(req);
    if (replay) return reply.code(replay.status).send(JSON.parse(replay.body));
  });

  app.setErrorHandler((e, req, reply) => {
    if (e instanceof HttpError) return reply.code(e.status).send(errorBody(e));
    if (e.validation) return reply.code(400).send(validationError(e.validation));
    if (e.statusCode === 413) return reply.code(413).send(err('too_large', 'This request is too large'));
    if (e.statusCode >= 400 && e.statusCode < 500) return reply.code(400).send(err('invalid', 'This request is not valid'));
    log.error(`Failed ${req.method} ${req.routeOptions.url || ''}`, e);
    return reply.code(500).send(err('server_error', 'Something went wrong. Please try again.'));
  });

  authRoutes(app, { db, config, log, pending });

  const syncFor = req => {
    const user = A.findUserById(db, req.session.user.id);
    return changes(db, user, Number(req.headers['x-rev']), req.session.role);
  };

  /* prepare() runs slow work before the transaction */
  function mutate(method, url, body, handler, { prepare, limit } = {}) {
    app.route({
      method, url,
      ...(limit ? { bodyLimit: limit } : {}),
      schema: { body: body || V.empty },
      handler: async req => {
        const extra = prepare ? await prepare(req, req.session.user) : undefined;
        if (prepare) {
          req.session = A.loadSession(db, A.readCookie(req, config, 'ileads_sid'));
          if (!req.session) fail(401, 'signed_out', 'Please sign in again');
        }
        return withTx(db, () => {
          const replay = findReplay(req);
          if (replay) return JSON.parse(replay.body);
          const data = handler(req, req.session.user, req.body || {}, extra);
          const out = { data, sync: syncFor(req) };
          remember(req, out);
          return out;
        });
      },
    });
  }
  const read = (url, handler) => app.get(url, async req => handler(req, req.session.user));
  const requireAdmin = user => { if (user.role !== 'admin') fail(403, 'role', 'Only an Admin can do this'); };

  read('/api/bootstrap', (req, user) => {
    A.rememberSessionRole(db, req.session.sid, user.role);
    return bootstrap(db, user);
  });
  read('/api/changes', (req, user) => changes(db, user, req.query.since, req.session.role));

  /* Users */
  const prehash = async (req, user) => {
    requireAdmin(user);
    const pw = req.body.password;
    return pw && pw.length >= 10 && pw.length <= 200 ? A.hashPassword(pw) : null;
  };

  mutate('POST', '/api/users', V.addUser, (req, admin, body, pw) => {
    requireAdmin(admin);
    const name = requireText(body, 'name', 'Name');
    const email = requireEmail(body);
    const phone = requirePhone(body);
    const role = requireRole(body.role);
    A.checkPasswordRule(body.password, 'password', { name, email });
    if (A.findUserByEmail(db, email)) fail(409, 'email_taken', 'That email is already used');
    const rev = bumpRev(db);
    const id = nextId(db, 'next_user', 'u');
    const color = USER_COLORS[(Number(id.slice(1)) - 1) % USER_COLORS.length];
    db.prepare('INSERT INTO users (id, rev, name, role, phone, email, active, color, target, pass_salt, pass_hash) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)')
      .run(id, rev, name, role, phone, email, color, Math.round(body.target || 0), pw.salt, pw.hash);
    logChange(db, admin.id, `Added user ${id}`);
    return A.publicUser(A.findUserById(db, id));
  }, { prepare: prehash });

  mutate('PATCH', '/api/users/:id', V.editUser, (req, admin, body, pw) => {
    requireAdmin(admin);
    const user = A.findUserById(db, req.params.id);
    if (!user) fail(404, 'not_found', 'That user was not found');
    const self = admin.id === user.id;
    const next = { ...user };
    if (body.name != null) next.name = requireText(body, 'name', 'Name');
    if (body.email != null) next.email = requireEmail(body);
    if (body.phone != null && body.phone !== user.phone) next.phone = requirePhone(body);
    if (body.role != null) next.role = requireRole(body.role);
    if (body.target != null) next.target = Math.round(body.target);
    if (body.active != null) next.active = body.active ? 1 : 0;
    const emailChanged = next.email !== user.email.toLowerCase();
    if (emailChanged && A.findUserByEmail(db, next.email)) fail(409, 'email_taken', 'That email is already used');
    if (user.role === 'admin' && user.active && !(next.role === 'admin' && next.active) && A.activeAdminCount(db) <= 1) {
      fail(409, 'last_admin', 'The last Admin cannot be turned off or changed');
    }
    if (self && (next.role !== user.role || next.active !== user.active)) fail(403, 'role', 'You cannot change your own role or turn yourself off');
    // Open work of a person who is switched off must go to someone who can sign in.
    if (!next.active && (user.active || body.reassignTo)) handOver(db, admin, user, body.reassignTo);
    const newPassword = Boolean(body.password);
    if (newPassword) A.checkPasswordRule(body.password, 'password', next);
    db.prepare('UPDATE users SET rev = ?, name = ?, role = ?, phone = ?, email = ?, active = ?, target = ?, pass_salt = ?, pass_hash = ? WHERE id = ?')
      .run(bumpRev(db), next.name, next.role, next.phone, next.email, next.active, next.target, newPassword ? pw.salt : user.pass_salt, newPassword ? pw.hash : user.pass_hash, user.id);
    if (!next.active || newPassword) A.endUserSessions(db, user.id, self ? req.session.sid : '');
    if (emailChanged) A.cancelLinksAndCodes(db, user.id);
    logChange(db, admin.id, `Updated user ${user.id}`);
    return A.publicUser(A.findUserById(db, user.id));
  }, { prepare: prehash });

  /* Leads */
  app.post('/api/leads/duplicate-check', { config: { access: 'read' }, schema: { body: V.dup } }, async req => L.duplicateCheck(db, req.session.user, req.body));
  mutate('POST', '/api/leads', V.addLead, (r, u, b) => L.addLead(db, config, u, b));
  mutate('PATCH', '/api/leads/:id', V.editLead, (r, u, b) => L.editLead(db, u, r.params.id, b));
  mutate('POST', '/api/leads/:id/status', V.status, (r, u, b) => L.oneClickStatus(db, config, u, r.params.id, b));
  mutate('POST', '/api/leads/:id/status-detail', V.detail, (r, u, b) => L.statusDetail(db, u, r.params.id, b));
  mutate('POST', '/api/leads/:id/undo', V.undo, (r, u, b) => L.undoStatus(db, u, r.params.id, b));
  mutate('POST', '/api/leads/:id/update', V.update, (r, u, b) => L.updateLead(db, config, u, r.params.id, b));
  mutate('POST', '/api/bulk/status', V.bulkStatus, (r, u, b) => L.bulkStatus(db, config, u, b));
  mutate('POST', '/api/bulk/pass', V.bulkPass, (r, u, b) => L.bulkPass(db, u, b));
  mutate('POST', '/api/leads/:id/notes', V.note, (r, u, b) => L.addNote(db, u, r.params.id, b.note));
  mutate('POST', '/api/leads/:id/pass', V.to, (r, u, b) => L.passLead(db, u, r.params.id, b.to));
  mutate('POST', '/api/leads/:id/temperature', V.temp, (r, u, b) => L.setTemp(db, u, r.params.id, b.temp));
  mutate('POST', '/api/leads/:id/value', V.value, (r, u, b) => L.setValue(db, u, r.params.id, b));
  mutate('POST', '/api/leads/:id/payment', V.payment, (r, u, b) => L.setPayment(db, u, r.params.id, b));
  mutate('DELETE', '/api/leads/:id', null, (r, u) => L.deleteLead(db, u, r.params.id));

  /* Appointments and tasks */
  read('/api/appointments/availability', (r, u) => P.availability(db, u, r.query || {}));
  mutate('POST', '/api/appointments', V.book, (r, u, b) => P.bookAppointment(db, config, u, b));
  mutate('PATCH', '/api/appointments/:id', V.editAppt, (r, u, b) => P.editAppointment(db, u, r.params.id, b));
  mutate('POST', '/api/appointments/:id/close', V.close, (r, u, b) => P.closeAppointment(db, u, r.params.id, b));
  mutate('POST', '/api/appointments/:id/complete', V.complete, (r, u, b) => P.completeAppointment(db, config, u, r.params.id, b));
  mutate('POST', '/api/tasks', V.task, (r, u, b) => addTask(db, u, b));
  mutate('POST', '/api/tasks/:id/done', V.done, (r, u, b) => setTaskDone(db, u, r.params.id, b.done));
  mutate('POST', '/api/tasks/:id/pass', V.to, (r, u, b) => passTask(db, u, r.params.id, b.to));

  /* Imports and settings */
  mutate('POST', '/api/imports', V.import, (r, u, b) => runImport(db, config, u, b), { limit: 10 * MB });
  mutate('PATCH', '/api/imports/:id/leads', V.editImport, (r, u, b) => editImportLeads(db, u, r.params.id, b), { limit: 10 * MB });
  mutate('POST', '/api/imports/:id/undo', null, (r, u) => undoImport(db, u, r.params.id));
  mutate('POST', '/api/sheets', V.sheet, (r, u, b) => G.addSheet(db, u, b));
  mutate('PATCH', '/api/sheets/:id', V.editSheet, (r, u, b) => G.editSheet(db, u, r.params.id, b));
  mutate('DELETE', '/api/sheets/:id', null, (r, u) => G.deleteSheet(db, u, r.params.id));
  mutate('POST', '/api/services', V.service, (r, u, b) => G.addService(db, u, b));
  mutate('PATCH', '/api/services/:id', V.service, (r, u, b) => G.editService(db, u, r.params.id, b));
  mutate('DELETE', '/api/services/:id', null, (r, u) => G.deleteService(db, u, r.params.id));
  mutate('PATCH', '/api/company', V.company, (r, u, b) => G.editCompany(db, u, b));
  mutate('PATCH', '/api/email', V.email, (r, u, b) => G.editEmail(db, u, b));

  /* WhatsApp */
  read('/api/whatsapp/status', (r, u) => { requireAdmin(u); return waStatus(db, config); });
  read('/api/whatsapp/log', (r, u) => W.waLog(db, u, r.query || {}));
  mutate('PATCH', '/api/whatsapp/settings', V.waSettings, (r, u, b) => W.editWaSettings(db, u, b));
  mutate('PATCH', '/api/whatsapp/stages/:key', V.waStage, (r, u, b) => W.editWaStage(db, u, r.params.key, b));
  mutate('POST', '/api/whatsapp/reminders', V.reminder, (r, u, b) => W.addReminder(db, u, b));
  mutate('PATCH', '/api/whatsapp/reminders/:id', V.editReminder, (r, u, b) => W.editReminder(db, u, r.params.id, b));
  mutate('DELETE', '/api/whatsapp/reminders/:id', null, (r, u) => W.deleteReminder(db, u, r.params.id));

  const testing = new Map();
  app.post('/api/whatsapp/test', { schema: { body: V.empty } }, async req => {
    requireAdmin(req.session.user);
    const running = testing.get(req.requestKey);
    if (running) {
      if (running.user !== req.session.user.id) fail(400, 'invalid', 'This request id was already used');
      return running.job;
    }
    const job = (async () => {
      const data = await W.sendTest(db, config, log, req.session.user);
      const out = { data, sync: syncFor(req) };
      remember(req, out);
      return out;
    })().finally(() => testing.delete(req.requestKey));
    testing.set(req.requestKey, { user: req.session.user.id, job });
    return job;
  });

  await app.register(async hook => {
    hook.removeAllContentTypeParsers();
    hook.addContentTypeParser('*', { parseAs: 'buffer' }, (req, body, done) => done(null, body));
    const opts = {
      bodyLimit: 3 * MB,
      config: { access: 'webhook' },
      preParsing: async (req, reply, payload) => {
        if (!config.waAppSecret || !config.waVerifyToken) fail(404, 'not_found', 'Not found');
        return payload;
      },
    };
    hook.get('/api/whatsapp/webhook', opts, async (req, reply) => {
      const q = req.query || {};
      if (q['hub.mode'] !== 'subscribe' || !A.sameText(q['hub.verify_token'] || '', config.waVerifyToken)) {
        return reply.code(403).send(err('role', 'Not allowed'));
      }
      return reply.type('text/plain; charset=utf-8').send(String(q['hub.challenge'] ?? ''));
    });
    hook.post('/api/whatsapp/webhook', opts, async (req, reply) => {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!signatureOk(config.waAppSecret, raw, req.headers['x-hub-signature-256'])) return reply.code(403).send(err('role', 'Not allowed'));
      let body = null;
      try { body = JSON.parse(raw.toString('utf8')); } catch { /* signed but unreadable: ignore */ }
      if (body) takeReports(db, config, body);
      return { ok: true };
    });
  });

  /* The built React app */
  if (config.webDir) {
    const assets = path.join(config.webDir, 'assets') + path.sep;
    await app.register(fastifyStatic, {
      root: config.webDir,
      cacheControl: false,
      dotfiles: 'deny',
      setHeaders: (res, file) => {
        const value = file.startsWith(assets) ? 'public, max-age=31536000, immutable' : 'no-cache';
        if (res.header) res.header('Cache-Control', value);
        else res.setHeader('Cache-Control', value);
      },
    });
  }
  app.setNotFoundHandler((req, reply) => reply.code(404).send(err('not_found', 'Not found')));

  if (config.scheduler) scheduler.start();
  app.addHook('onClose', async () => {
    await scheduler.stop();
    await Promise.allSettled([...pending]);
    db.close();
  });
  return app;
}
