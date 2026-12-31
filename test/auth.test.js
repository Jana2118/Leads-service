import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { CLEAN_ENV, PASS, PASS2, addLead, addUser, call, fakeServer, login, setup, start, tempDir, until } from './helpers.js';
import { resetClock, setNow } from '../src/clock.js';
import { loadConfig } from '../src/config.js';
import { limitKey } from '../src/net.js';
import { sha256 } from '../src/auth.js';
import { makeBackup, restoreBackup } from '../src/backups.js';
import { makeLog } from '../src/log.js';

const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const T0 = +new Date('2026-12-30T10:00:00+05:30');
const HTTPS = { SITE_URL: 'https://portal.example.com', HOST: '127.0.0.1', TRUST_PROXY: '127.0.0.1', COOKIE_SECURE: 'true', ALLOWED_IPS: 'any', EMAIL_API_KEY: 'test-key', EMAIL_FROM: 'I Leads <no-reply@example.com>' };

describe('sign-in with email', () => {
  let mail, t, admin, fail = false;
  const post = (url, body, more = {}) => call(t.app, 'POST', url, { body, ...more });
  const last = () => mail.calls.at(-1).body;
  const lastCode = () => last().text.match(/\b\d{6}\b/)[0];
  const lastToken = () => last().text.match(/token=([0-9a-f]+)/)[1];
  const wrong = c => (c === '000000' ? '111111' : '000000');
  const alive = async cookie => (await call(t.app, 'GET', '/api/bootstrap', { cookie })).status === 200;
  const forgot = async (email = 'asha@example.com', more) => {
    const n = mail.calls.length;
    await post('/api/auth/forgot', { email }, more);
    await until(() => mail.calls.length > n);
    return lastToken();
  };

  before(async () => { mail = await fakeServer(() => (fail ? { status: 500 } : { body: { id: 'e1' } })); });
  after(() => mail.close());
  beforeEach(async () => {
    setNow(T0);
    fail = false;
    mail.calls.length = 0;
    const dataDir = tempDir();
    t = await start({ ...HTTPS, EMAIL_API_URL: mail.url }, { dataDir, config: { logDir: path.join(dataDir, 'logs'), quiet: true } });
    admin = await setup(t.app);
  });
  afterEach(async () => { resetClock(); await t.stop(); });

  test('https cookies and headers', async () => {
    const h = await call(t.app, 'GET', '/api/health');
    assert.deepEqual(h.json, { ok: true, setupNeeded: false, resetByEmail: true, privacyUrl: '' });
    assert.equal(h.res.headers['strict-transport-security'], 'max-age=31536000');
    assert.equal(h.res.headers['access-control-allow-origin'], undefined);
    const { ticket } = (await login(t.app, 'asha@example.com')).json.data;
    const r = await post('/api/auth/code', { ticket, code: lastCode(), remember: true });
    const lines = [].concat(r.res.headers['set-cookie']);
    assert.equal(lines.length, 2);
    for (const c of lines) {
      assert.match(c, /^__Host-ileads_(sid|device)=/);
      for (const part of [/Secure/, /HttpOnly/, /SameSite=Strict/, /Path=\//]) assert.match(c, part);
      assert.doesNotMatch(c, /Domain/i);
    }
  });

  test('code: wrong, right, used twice', async () => {
    const r = await login(t.app, 'asha@example.com');
    assert.equal(r.cookie, '');
    assert.equal(r.json.data.codeNeeded, true);
    const m = mail.calls[0];
    assert.equal(m.url, '/emails');
    assert.equal(m.headers.authorization, 'Bearer test-key');
    assert.ok(m.headers['idempotency-key']);
    for (const k of ['from', 'to', 'subject', 'text', 'html']) assert.ok(m.body[k]);
    const { ticket } = r.json.data;
    const code = lastCode();
    assert.equal((await post('/api/auth/code', { ticket, code: wrong(code) })).status, 400);
    const ok = await post('/api/auth/code', { ticket, code });
    assert.equal(ok.json.data.me, 'u1');
    assert.equal((await post('/api/auth/code', { ticket, code })).status, 401);
  });

  test('code: too old, and tried 6 times', async () => {
    let { ticket } = (await login(t.app, 'asha@example.com')).json.data;
    setNow(T0 + 11 * MIN);
    assert.equal((await post('/api/auth/code', { ticket, code: lastCode() })).status, 401);
    ({ ticket } = (await login(t.app, 'asha@example.com')).json.data);
    const code = lastCode();
    for (let i = 0; i < 5; i++) await post('/api/auth/code', { ticket, code: wrong(code) });
    assert.equal((await post('/api/auth/code', { ticket, code })).status, 401);
  });

  test('remembered browser works only for its own person', async () => {
    await addUser(t.app, admin, 'lead', 'Divya S', 'divya@example.com');
    const { ticket } = (await login(t.app, 'asha@example.com')).json.data;
    const r = await post('/api/auth/code', { ticket, code: lastCode(), remember: true });
    const device = r.all.find(c => c.includes('ileads_device'));
    assert.equal((await login(t.app, 'asha@example.com', PASS, { cookie: device })).json.data.me, 'u1');
    assert.equal((await login(t.app, 'divya@example.com', PASS, { cookie: device })).json.data.codeNeeded, true);
    await post('/api/auth/password', { current: PASS, next: PASS2 }, { cookie: admin });
    assert.equal((await login(t.app, 'asha@example.com', PASS2, { cookie: device })).json.data.codeNeeded, true);
  });

  test('email failure is shown and logged without secrets', async () => {
    const { ticket } = (await login(t.app, 'asha@example.com')).json.data;
    const code = lastCode();
    const stored = t.app.db.prepare('SELECT * FROM login_codes').get();
    assert.notEqual(stored.code, code);
    assert.notEqual(stored.ticket, ticket);
    const r = await post('/api/auth/code', { ticket, code, remember: true });
    const token = await forgot();
    const bytes = fs.readdirSync(t.dataDir).filter(f => f.startsWith('ileads.db')).map(f => fs.readFileSync(path.join(t.dataDir, f)).toString('latin1')).join('');
    const secrets = [ticket, token, ...r.all.map(c => c.split('=')[1]), PASS];
    for (const s of secrets) assert.ok(!bytes.includes(s));
    fail = true;
    const bad = await login(t.app, 'asha@example.com');
    assert.equal(bad.status, 500);
    assert.match(bad.json.error.message, /could not be sent/);
    const failedCode = lastCode();
    assert.deepEqual((await post('/api/auth/forgot', { email: 'asha@example.com' })).json, { data: { ok: true } });
    await until(() => mail.calls.length === 4);
    const failedToken = lastToken();
    const logFile = path.join(t.dataDir, 'logs', 'server.log');
    await until(() => fs.readFileSync(logFile, 'utf8').includes('(link)'));
    const logs = fs.readFileSync(logFile, 'utf8');
    for (const s of [...secrets, failedCode, failedToken, 'test-key', 'asha@example.com']) assert.ok(!logs.includes(s));
  });

  test('forgot answers the same for everyone', async () => {
    const u = await addUser(t.app, admin, 'employee', 'Off Person', 'off@example.com');
    await call(t.app, 'PATCH', `/api/users/${u.id}`, { cookie: admin, body: { active: false } });
    for (const email of ['nobody@example.com', 'off@example.com', 'asha@example.com']) {
      const r = await post('/api/auth/forgot', { email });
      assert.equal(r.status, 200);
      assert.deepEqual(r.json, { data: { ok: true } });
    }
    await until(() => mail.calls.length === 1);
    assert.deepEqual(last().to, ['asha@example.com']);
    assert.match(last().text, /https:\/\/portal\.example\.com\/#\/reset\?token=/);
  });

  test('reset link: replaced, too old, used twice, ends sessions', async () => {
    const first = await forgot();
    const second = await forgot();
    const reset = (token, password = PASS2) => post('/api/auth/reset', { token, password });
    assert.equal((await reset(first)).json.error.code, 'link_expired');
    setNow(T0 + 31 * MIN);
    assert.equal((await reset(second)).json.error.code, 'link_expired');
    const third = await forgot();
    assert.equal((await reset(third, 'short')).status, 400);
    const ok = await reset(third);
    assert.equal(ok.json.data.me, 'u1');
    assert.ok(await alive(ok.cookie));
    assert.ok(!(await alive(admin)));
    assert.equal((await reset(third)).status, 409);
  });

  test('a new email cancels open links', async () => {
    const token = await forgot();
    await call(t.app, 'PATCH', '/api/users/u1', { cookie: admin, body: { email: 'new@example.com' } });
    assert.equal((await post('/api/auth/reset', { token, password: PASS2 })).status, 409);
  });

  test('email limits per person and per address', async () => {
    for (let i = 0; i < 5; i++) assert.equal((await login(t.app, 'asha@example.com')).status, 200);
    assert.equal((await login(t.app, 'asha@example.com')).status, 429);
    assert.deepEqual((await post('/api/auth/forgot', { email: 'asha@example.com' })).json, { data: { ok: true } });
    for (let i = 0; i < 4; i++) await addUser(t.app, admin, 'lead', `Lead ${i}`, `l${i}@example.com`);
    for (let i = 0; i < 15; i++) assert.equal((await login(t.app, `l${i % 4}@example.com`)).status, 200);
    assert.equal((await login(t.app, 'l3@example.com')).status, 429);
    assert.equal(mail.calls.length, 20);
  });

  test('50 wrong tries from everywhere force a code for employees', async () => {
    await addUser(t.app, admin, 'employee', 'Ravi Shah', 'ravi@example.com');
    assert.ok((await login(t.app, 'ravi@example.com')).cookie);
    const ins = t.app.db.prepare("INSERT INTO tries (kind, key, at) VALUES ('email', ?, ?)");
    for (let i = 0; i < 45; i++) ins.run(sha256('ravi@example.com'), T0);
    for (let i = 0; i < 5; i++) await login(t.app, 'ravi@example.com', 'wrong-password', { headers: { 'x-forwarded-for': `8.8.8.${i}` } });
    const r = await login(t.app, 'ravi@example.com', PASS, { headers: { 'x-forwarded-for': '9.9.9.9' } });
    assert.equal(r.json.data.codeNeeded, true);
  });

  test('health reports an old backup', async () => {
    setNow(T0 + 49 * HOUR);
    const h = await call(t.app, 'GET', '/api/health');
    assert.equal(h.status, 503);
    assert.equal(h.json.ok, false);
    await makeBackup(t.config);
    assert.equal((await call(t.app, 'GET', '/api/health')).status, 200);
  });
});

describe('sessions, passwords and settings', () => {
  afterEach(resetClock);

  test('sessions end after 12 idle hours and after 7 days', async () => {
    setNow(T0);
    const t = await start();
    try {
      let cookie = await setup(t.app);
      const alive = async () => (await call(t.app, 'GET', '/api/changes?since=1', { cookie })).status === 200;
      setNow(T0 + 13 * HOUR);
      assert.ok(!(await alive()));
      cookie = (await login(t.app, 'asha@example.com')).cookie;
      let at = T0 + 13 * HOUR;
      for (let i = 0; i < 16; i++) { at += 10 * HOUR; setNow(at); assert.ok(await alive()); }
      setNow(at + 10 * HOUR);
      assert.ok(!(await alive()));
    } finally { await t.stop(); }
  });

  test('password rule, own change, logout, limits expire', async () => {
    setNow(T0);
    const t = await start();
    try {
      const admin = await setup(t.app);
      const change = (next, cookie = admin) => call(t.app, 'POST', '/api/auth/password', { cookie, body: { current: PASS, next } });
      for (const bad of ['short', 'password123', 'asha@example.com', 'Asha Menon']) assert.equal((await change(bad)).status, 400, bad);
      const other = (await login(t.app, 'asha@example.com')).cookie;
      assert.equal((await change(PASS2)).status, 200);
      assert.equal((await call(t.app, 'GET', '/api/bootstrap', { cookie: other })).status, 401);
      assert.equal((await call(t.app, 'POST', '/api/auth/logout', { cookie: admin })).status, 204);
      assert.equal((await call(t.app, 'GET', '/api/bootstrap', { cookie: admin })).status, 401);
      assert.equal((await login(t.app, 'asha@example.com', PASS2, { id: null })).status, 400);
      for (let i = 0; i < 5; i++) await login(t.app, 'asha@example.com', 'wrong-password');
      assert.equal((await login(t.app, 'asha@example.com', PASS2)).status, 429);
      setNow(T0 + 16 * MIN);
      assert.equal((await login(t.app, 'asha@example.com', PASS2)).status, 200);
    } finally { await t.stop(); }
  });

  test('IPv6 /64 is one visitor', () => {
    assert.equal(limitKey('2001:db8:1:2::5'), limitKey('2001:db8:1:2:aaaa::9'));
    assert.notEqual(limitKey('2001:db8:1:2::5'), limitKey('2001:db8:1:3::5'));
  });

  test('start-up checks', () => {
    const load = more => loadConfig({ memory: true, env: { ...CLEAN_ENV, ...HTTPS, ...more } });
    assert.ok(load({}).https);
    for (const [k, v] of [['COOKIE_SECURE', 'false'], ['HOST', '0.0.0.0'], ['TRUST_PROXY', ''], ['EMAIL_API_KEY', ''], ['EMAIL_FROM', '']]) {
      assert.throws(() => load({ [k]: v }), new RegExp(k));
    }
  });

  test('reset-link command, backup and restore', async () => {
    const t = await start();
    try {
      const admin = await setup(t.app);
      const out = execFileSync(process.execPath, ['src/reset-link.js', 'asha@example.com'], { env: { ...process.env, ...CLEAN_ENV, DATA_DIR: t.dataDir }, encoding: 'utf8' });
      const token = out.match(/token=([0-9a-f]+)/)[1];
      const cookie = (await call(t.app, 'POST', '/api/auth/reset', { body: { token, password: PASS2 } })).cookie;
      assert.ok(admin && cookie);
      await addLead(t.app, cookie);
      const file = await makeBackup(t.config);
      await addLead(t.app, cookie);
      await t.stop(true);
      const saved = await restoreBackup(t.config, file);
      assert.ok(fs.existsSync(saved));
      const again = await start({}, { dataDir: t.dataDir });
      assert.equal(again.app.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
      await again.stop();
    } finally { fs.rmSync(t.dataDir, { recursive: true, force: true }); }
  });

  test('logs rotate and hide private data', () => {
    const dir = tempDir();
    const log = makeLog(dir, { quiet: true, maxBytes: 200 });
    for (let i = 0; i < 10; i++) log.warn('check', 'a@example.com +91 98765 43210');
    assert.ok(fs.existsSync(path.join(dir, 'server.log.1')));
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'server.log'), 'utf8'), /example|98765/);
    fs.rmSync(dir, { recursive: true });
  });
});
