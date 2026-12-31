import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { addLead, addUser, call, login, setup, start } from './helpers.js';

const dbBytes = dir => fs.readdirSync(dir).filter(f => f.startsWith('ileads.db')).map(f => fs.readFileSync(path.join(dir, f)).toString('latin1')).join('');

test('repair 1: a used request id on login gives no session', async () => {
  const t = await start();
  try {
    await setup(t.app);
    const ok = await login(t.app, 'asha@example.com', undefined, { id: 'used-login-id' });
    assert.equal(ok.status, 200);
    const bad = await login(t.app, 'asha@example.com', 'wrong-password-x', { id: 'used-login-id' });
    assert.equal(bad.status, 401);
    assert.equal(bad.cookie, '');
    const cols = t.app.db.prepare('PRAGMA table_info(request_ids)').all().map(c => c.name);
    assert.ok(!cols.includes('set_cookie'));
  } finally { await t.stop(); }
});

test('repair 2: stored results need the same person, method and address', async () => {
  const t = await start();
  try {
    const admin = await setup(t.app);
    const u = await addUser(t.app, admin, 'employee');
    const other = (await login(t.app, u.email)).cookie;
    const body = { title: 'Call back', leadId: '', to: 'u1', due: Date.now() + 1e6 };
    assert.equal((await call(t.app, 'POST', '/api/tasks', { cookie: admin, id: 'rid-1', body })).status, 200);
    assert.equal((await call(t.app, 'POST', '/api/tasks', { id: 'rid-1', body })).status, 401);
    assert.equal((await call(t.app, 'POST', '/api/tasks', { cookie: other, id: 'rid-1', body })).status, 400);
    assert.equal((await call(t.app, 'POST', '/api/services', { cookie: admin, id: 'rid-1', body: {} })).status, 400);
    assert.equal((await call(t.app, 'POST', '/api/tasks', { cookie: admin, id: 'rid-1', body })).status, 200);
    const userBody = { name: 'Meena S', email: 'm@example.com', phone: '9876500009', role: 'employee', password: 'Monsoon-roof-42' };
    await call(t.app, 'POST', '/api/users', { cookie: admin, id: 'rid-2', body: userBody });
    assert.equal((await call(t.app, 'POST', '/api/users', { id: 'rid-2', body: userBody })).status, 401);
  } finally { await t.stop(); }
});

test('repair 3: only hashes of session keys and the setup code are stored', async () => {
  const t = await start();
  try {
    assert.ok(!dbBytes(t.dataDir).includes(t.app.setupCode));
    assert.match(t.app.setupCode, /^[A-Za-z0-9]{20,}$/);
    const cookie = await setup(t.app);
    assert.ok(!dbBytes(t.dataDir).includes(cookie.split('=')[1]));
  } finally { await t.stop(); }
});

test('repair 4: unknown email takes about as long as a wrong password', async () => {
  const t = await start();
  try {
    await setup(t.app);
    const time = async email => {
      const a = performance.now();
      await login(t.app, email, 'wrong-password-x');
      return performance.now() - a;
    };
    await time('warm@example.com');
    const known = Math.min(await time('asha@example.com'), await time('asha@example.com'));
    const unknown = Math.max(await time('nobody1@example.com'), await time('nobody2@example.com'));
    assert.ok(unknown > known / 4, `known ${known} unknown ${unknown}`);
  } finally { await t.stop(); }
});

test('repair 5: wrong tries from a stranger do not lock the real person out', async () => {
  const t = await start();
  try {
    await setup(t.app);
    for (let i = 0; i < 5; i++) await login(t.app, 'asha@example.com', 'wrong-password-x', { ip: '10.0.0.9' });
    assert.equal((await login(t.app, 'asha@example.com', undefined, { ip: '10.0.0.9' })).status, 429);
    assert.equal((await login(t.app, 'asha@example.com', undefined, { ip: '10.0.0.5' })).status, 200);
  } finally { await t.stop(); }
});

test('repair 6: one address is stopped after 30 wrong tries', async () => {
  const t = await start();
  try {
    await setup(t.app);
    for (let i = 0; i < 30; i++) assert.equal((await login(t.app, `x${i}@example.com`, 'wrong-password-x', { ip: '10.0.0.9' })).status, 401);
    assert.equal((await login(t.app, 'asha@example.com', undefined, { ip: '10.0.0.9' })).status, 429);
    assert.equal((await login(t.app, 'asha@example.com', undefined, { ip: '10.0.0.8' })).status, 200);
  } finally { await t.stop(); }
});

test('repair 7: the last X-Forwarded-For address is used', async () => {
  const t = await start({ TRUST_PROXY: '127.0.0.1' });
  try {
    const r = await call(t.app, 'GET', '/api/health', { headers: { 'x-forwarded-for': '192.168.1.5, 8.8.8.8' } });
    assert.equal(r.status, 403);
    const ok = await call(t.app, 'GET', '/api/health', { headers: { 'x-forwarded-for': '8.8.8.8, 192.168.1.5' } });
    assert.equal(ok.status, 200);
  } finally { await t.stop(); }
});

test('repair 8: ALLOWED_IPS=any allows IPv4 and IPv6', async () => {
  const t = await start({ ALLOWED_IPS: 'any' });
  try {
    assert.equal((await call(t.app, 'GET', '/api/health', { ip: '8.8.8.8' })).status, 200);
    assert.equal((await call(t.app, 'GET', '/api/health', { ip: '2001:db8::1' })).status, 200);
  } finally { await t.stop(); }
  const v4 = await start({ ALLOWED_IPS: '0.0.0.0/0' });
  try {
    assert.equal((await call(v4.app, 'GET', '/api/health', { ip: '8.8.8.8' })).status, 200);
  } finally { await v4.stop(); }
  const v6 = await start({ ALLOWED_IPS: '2001:db8::/32' });
  try {
    assert.equal((await call(v6.app, 'GET', '/api/health', { ip: '2001:db8::7' })).status, 200);
    assert.equal((await call(v6.app, 'GET', '/api/health', { ip: '2001:db9::7' })).status, 403);
  } finally { await v6.stop(); }
});

test('repair 9: checking a password does not block the server', async () => {
  const t = await start();
  try {
    await setup(t.app);
    let ticks = 0;
    const timer = setInterval(() => ticks++, 2);
    await login(t.app, 'asha@example.com');
    clearInterval(timer);
    assert.ok(ticks >= 2, `ticks ${ticks}`);
    assert.ok(!fs.readFileSync(new URL('../src/auth.js', import.meta.url), 'utf8').includes('scryptSync'));
  } finally { await t.stop(); }
});

test('repair 10: security headers on every answer', async () => {
  const t = await start();
  try {
    for (const r of [await call(t.app, 'GET', '/api/health'), await call(t.app, 'GET', '/api/bootstrap'), await call(t.app, 'GET', '/api/health', { ip: '8.8.8.8' })]) {
      const h = r.res.headers;
      assert.match(h['content-security-policy'] || '', /default-src 'self'/);
      assert.match(h['content-security-policy'], /frame-ancestors 'none'/);
      assert.ok(!h['content-security-policy'].includes('upgrade-insecure-requests'));
      assert.equal(h['x-content-type-options'], 'nosniff');
      assert.equal(h['referrer-policy'], 'no-referrer');
      assert.equal(h['x-robots-tag'], 'noindex, nofollow');
      assert.equal(h['cache-control'], 'no-store');
      assert.equal(h['strict-transport-security'], undefined);
    }
  } finally { await t.stop(); }
});

function chunked(port, url, bytes, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method: 'POST', headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked', 'x-request-id': 'big', 'x-rev': '1', ...headers } }, res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', err => (err.code === 'ECONNRESET' || err.code === 'EPIPE' ? resolve(413) : reject(err)));
    req.write('{"email":"');
    const chunk = 'a'.repeat(64 * 1024);
    for (let sent = 0; sent < bytes; sent += chunk.length) req.write(chunk);
    req.end('"}');
  });
}

test('repair 11: each call has its own size limit, also without Content-Length', async () => {
  const t = await start();
  try {
    const admin = await setup(t.app);
    await addLead(t.app, admin);
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = t.app.server.address();
    assert.equal(await chunked(port, '/api/auth/login', 20 * 1024), 413);
    assert.equal(await chunked(port, '/api/tasks', 1.2 * 1024 * 1024, { cookie: admin }), 413);
    assert.equal(await chunked(port, '/api/imports', 2 * 1024 * 1024), 401);
    assert.notEqual(await chunked(port, '/api/imports', 1.2 * 1024 * 1024, { cookie: admin }), 413);
  } finally { await t.stop(); }
});
