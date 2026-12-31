import { CLEAN_ENV } from './helpers.js';
import './../src/tz.js';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/app.js';

const HASH_MARKERS = ['pass_hash', 'pass_salt', 'passwordHash'];

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ileads-test-'));
}

function assertNoSecrets(payload) {
  const text = JSON.stringify(payload);
  for (const mark of HASH_MARKERS) assert.equal(text.includes(mark), false, `response contained ${mark}`);
}

async function start(overrides = {}) {
  const dataDir = overrides.dataDir || tempDir();
  const config = loadConfig({ env: CLEAN_ENV,
    memory: false,
    dataDir,
    port: 8080,
    allowedIps: overrides.allowedIps ?? 'private',
    trustProxy: overrides.trustProxy ?? '',
    cookieSecure: false,
  });
  const app = await buildApp(config);
  return { app, dataDir, config };
}

function cookieFrom(res) {
  const raw = res.headers['set-cookie'];
  const line = Array.isArray(raw) ? raw[0] : raw;
  return line ? line.split(';')[0] : '';
}

async function call(app, opts) {
  const headers = { ...(opts.headers || {}) };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.mutate) {
    headers['x-request-id'] = opts.requestId || crypto.randomUUID();
    headers['content-type'] = 'application/json';
    if (opts.rev != null) headers['x-rev'] = String(opts.rev);
  }
  const res = await app.inject({
    method: opts.method,
    url: opts.url,
    headers,
    payload: opts.body,
    remoteAddress: opts.ip || '127.0.0.1',
  });
  let json = null;
  if (res.body) {
    try {
      json = JSON.parse(res.body);
    } catch {
      json = res.body;
    }
  }
  if (json && typeof json === 'object') assertNoSecrets(json);
  return { res, json, cookie: cookieFrom(res) };
}

describe('step 1', () => {
  let ctx;

  before(async () => {
    ctx = await start();
  });

  after(async () => {
    await ctx.app.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  test('allows office and local addresses, refuses others', async () => {
    const local = await call(ctx.app, { method: 'GET', url: '/api/health', ip: '127.0.0.1' });
    assert.equal(local.res.statusCode, 200);
    assert.equal(local.json.ok, true);
    assert.equal(local.json.setupNeeded, true);

    const lan = await call(ctx.app, { method: 'GET', url: '/api/health', ip: '192.168.1.20' });
    assert.equal(lan.res.statusCode, 200);

    const ten = await call(ctx.app, { method: 'GET', url: '/api/health', ip: '10.0.0.8' });
    assert.equal(ten.res.statusCode, 200);

    const pub = await call(ctx.app, { method: 'GET', url: '/api/health', ip: '8.8.8.8' });
    assert.equal(pub.res.statusCode, 403);
    assert.equal(pub.json.error.code, 'network');
  });

  test('ignores a faked X-Forwarded-For unless the proxy is trusted', async () => {
    const spoof = await call(ctx.app, {
      method: 'GET',
      url: '/api/health',
      ip: '8.8.8.8',
      headers: { 'x-forwarded-for': '192.168.1.20' },
    });
    assert.equal(spoof.res.statusCode, 403);

    const trusted = await start({ trustProxy: '10.0.0.2' });
    try {
      const viaProxy = await call(trusted.app, {
        method: 'GET',
        url: '/api/health',
        ip: '10.0.0.2',
        headers: { 'x-forwarded-for': '192.168.1.20' },
      });
      assert.equal(viaProxy.res.statusCode, 200);

      const notProxy = await call(trusted.app, {
        method: 'GET',
        url: '/api/health',
        ip: '8.8.8.8',
        headers: { 'x-forwarded-for': '192.168.1.20' },
      });
      assert.equal(notProxy.res.statusCode, 403);
    } finally {
      await trusted.app.close();
      fs.rmSync(trusted.dataDir, { recursive: true, force: true });
    }
  });

  test('setup, sign-in, password limit, sessions and last admin', async () => {
    const setup = await call(ctx.app, {
      method: 'POST',
      url: '/api/setup',
      mutate: true,
      body: {
        code: ctx.app.setupCode,
        name: 'Asha Menon',
        email: 'asha@example.com',
        phone: '9876500001',
        password: 'admin123-terrace',
        companyName: 'Example Solar',
      },
    });
    assert.equal(setup.res.statusCode, 200);
    assert.equal(setup.json.data.me, 'u1');
    const adminCookie = setup.cookie;
    assert.match(adminCookie, /^ileads_sid=/);

    const health = await call(ctx.app, { method: 'GET', url: '/api/health' });
    assert.equal(health.json.setupNeeded, false);

    const again = await call(ctx.app, {
      method: 'POST',
      url: '/api/setup',
      mutate: true,
      body: {
        code: 'NOPE',
        name: 'Other',
        email: 'other@example.com',
        phone: '9876500002',
        password: 'admin123-terrace',
        companyName: 'Other Co',
      },
    });
    assert.equal(again.res.statusCode, 409);
    assert.equal(again.json.error.code, 'setup_done');

    for (let i = 0; i < 5; i++) {
      const bad = await call(ctx.app, {
        method: 'POST',
        url: '/api/auth/login',
        mutate: true,
        body: { email: 'asha@example.com', password: 'wrong-password' },
      });
      assert.equal(bad.res.statusCode, 401);
      assert.equal(bad.json.error.message, 'Email or password is wrong');
    }
    const locked = await call(ctx.app, {
      method: 'POST',
      url: '/api/auth/login',
      mutate: true,
      body: { email: 'asha@example.com', password: 'admin123-terrace' },
    });
    assert.equal(locked.res.statusCode, 429);
    assert.equal(locked.json.error.code, 'too_many_tries');

    const other = await start();
    try {
      const made = await call(other.app, {
        method: 'POST',
        url: '/api/setup',
        mutate: true,
        body: {
          code: other.app.setupCode,
          name: 'Asha Menon',
          email: 'asha@example.com',
          phone: '9876500001',
          password: 'admin123-terrace',
          companyName: 'Example Solar',
        },
      });
      const cookie = made.cookie;

      const added = await call(other.app, {
        method: 'POST',
        url: '/api/users',
        mutate: true,
        rev: 1,
        cookie,
        body: {
          name: 'Ravi Shah',
          email: 'ravi@example.com',
          phone: '9876500003',
          role: 'employee',
          target: 0,
          password: 'ravi1234-terrace',
        },
      });
      assert.equal(added.res.statusCode, 200);
      assert.equal(added.json.data.id, 'u2');
      assert.equal(added.json.data.email, 'ravi@example.com');

      const empLogin = await call(other.app, {
        method: 'POST',
        url: '/api/auth/login',
        mutate: true,
        body: { email: 'ravi@example.com', password: 'ravi1234-terrace' },
      });
      assert.equal(empLogin.res.statusCode, 200);
      const empCookie = empLogin.cookie;

      const off = await call(other.app, {
        method: 'PATCH',
        url: '/api/users/u2',
        mutate: true,
        rev: 2,
        cookie,
        body: { active: false },
      });
      assert.equal(off.res.statusCode, 200);
      const afterOff = await call(other.app, {
        method: 'POST',
        url: '/api/auth/password',
        mutate: true,
        cookie: empCookie,
        body: { current: 'ravi1234-terrace', next: 'ravi5678-terrace' },
      });
      assert.equal(afterOff.res.statusCode, 401);

      await call(other.app, {
        method: 'PATCH',
        url: '/api/users/u2',
        mutate: true,
        rev: 3,
        cookie,
        body: { active: true },
      });
      const empLogin2 = await call(other.app, {
        method: 'POST',
        url: '/api/auth/login',
        mutate: true,
        body: { email: 'ravi@example.com', password: 'ravi1234-terrace' },
      });
      const empCookie2 = empLogin2.cookie;
      const changed = await call(other.app, {
        method: 'PATCH',
        url: '/api/users/u2',
        mutate: true,
        rev: 4,
        cookie,
        body: { password: 'ravi9999-terrace' },
      });
      assert.equal(changed.res.statusCode, 200);
      const afterPass = await call(other.app, {
        method: 'POST',
        url: '/api/auth/password',
        mutate: true,
        cookie: empCookie2,
        body: { current: 'ravi1234-terrace', next: 'ravi0000-terrace' },
      });
      assert.equal(afterPass.res.statusCode, 401);

      const last = await call(other.app, {
        method: 'PATCH',
        url: '/api/users/u1',
        mutate: true,
        rev: 5,
        cookie,
        body: { active: false },
      });
      assert.equal(last.res.statusCode, 409);
      assert.equal(last.json.error.code, 'last_admin');

      const demote = await call(other.app, {
        method: 'PATCH',
        url: '/api/users/u1',
        mutate: true,
        rev: 5,
        cookie,
        body: { role: 'employee' },
      });
      assert.equal(demote.res.statusCode, 409);
      assert.equal(demote.json.error.code, 'last_admin');
    } finally {
      await other.app.close();
      fs.rmSync(other.dataDir, { recursive: true, force: true });
    }
  });
});
