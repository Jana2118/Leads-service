import '../src/tz.js';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/app.js';

export const PASS = 'Monsoon-roof-42';
export const PASS2 = 'Terrace-panel-77';

export const CLEAN_ENV = {
  SITE_URL: 'http://localhost:8080', PORT: '8080', HOST: '127.0.0.1', ALLOWED_IPS: 'private', TRUST_PROXY: '',
  COOKIE_SECURE: 'false', DATA_DIR: '', BACKUP_DIR: '', PRIVACY_URL: '', EMAIL_API_KEY: '', EMAIL_FROM: '',
  EMAIL_API_URL: 'http://127.0.0.1:9', WA_TOKEN: '', WA_PHONE_NUMBER_ID: '', WA_APP_SECRET: '', WA_VERIFY_TOKEN: '',
  WA_API_VERSION: 'v27.0', WA_LANGUAGE: 'en', WA_API_URL: 'http://127.0.0.1:9',
};

export const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ileads-t-'));

export async function start(env = {}, extra = {}) {
  const dataDir = extra.dataDir || tempDir();
  const config = loadConfig({ dataDir, env: { ...CLEAN_ENV, ...env }, ...extra.config });
  const app = await buildApp(config);
  return {
    app, dataDir, config,
    async stop(keep) {
      await app.close();
      if (!keep) fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export function cookies(res) {
  const raw = res.headers['set-cookie'];
  return (Array.isArray(raw) ? raw : raw ? [raw] : []).map(c => c.split(';')[0]);
}

export async function call(app, method, url, { cookie, body, ip, id, headers = {}, rev = 1 } = {}) {
  const h = { ...headers };
  if (cookie) h.cookie = cookie;
  if (method !== 'GET') {
    if (id !== null) h['x-request-id'] = id || crypto.randomUUID();
    h['x-rev'] = String(rev);
    if (body !== undefined) h['content-type'] = 'application/json';
  }
  const res = await app.inject({ method, url, headers: h, payload: body, remoteAddress: ip || '127.0.0.1' });
  let json = null;
  try { json = res.body ? JSON.parse(res.body) : null; } catch { json = res.body; }
  const all = cookies(res);
  return { status: res.statusCode, json, res, all, cookie: all.find(c => c.includes('ileads_sid=')) || '' };
}

export const setupBody = (app, more = {}) => ({
  code: app.setupCode, name: 'Asha Menon', email: 'asha@example.com', phone: '9876500001', password: PASS, companyName: 'Example Solar', ...more,
});

export async function setup(app, more) {
  const r = await call(app, 'POST', '/api/setup', { body: setupBody(app, more) });
  if (r.status !== 200) throw new Error('setup failed ' + JSON.stringify(r.json));
  return r.cookie;
}

let n = 10;
export async function addUser(app, cookie, role, name = 'Ravi Shah', email = `${role}${++n}@example.com`) {
  const r = await call(app, 'POST', '/api/users', { cookie, body: { name, email, phone: '98765000' + String(++n % 90 + 10), role, target: 0, password: PASS } });
  if (r.status !== 200) throw new Error('add user failed ' + JSON.stringify(r.json));
  return r.json.data;
}

export const login = (app, email, password = PASS, more = {}) => call(app, 'POST', '/api/auth/login', { body: { email, password }, ...more });

export async function addLead(app, cookie, more = {}) {
  const r = await call(app, 'POST', '/api/leads', {
    cookie, body: { name: 'Kavitha Ramesh', phone: '98765' + String(10000 + ++n), city: 'Puducherry', service: 's1', source: 'Website', size: '3 kW', ...more },
  });
  if (r.status !== 200) throw new Error('add lead failed ' + JSON.stringify(r.json));
  return r.json.sync.set.leads.find(l => l.id === r.json.data.id);
}

export async function leadOf(app, cookie, id) {
  return (await call(app, 'GET', '/api/bootstrap', { cookie })).json.leads.find(l => l.id === id);
}

export async function move(app, cookie, id, to, step) {
  const l = await leadOf(app, cookie, id);
  const r = await call(app, 'POST', `/api/leads/${id}/status`, { cookie, body: { rev: l.rev, to, ...(step ? { step } : {}) } });
  if (r.status !== 200) throw new Error('move failed ' + JSON.stringify(r.json));
  return r.json.data;
}

/* A small fake of an outside service */
export async function fakeServer(handler) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', c => parts.push(c));
    req.on('end', async () => {
      const text = Buffer.concat(parts).toString();
      const item = { method: req.method, url: req.url, headers: req.headers, body: text ? JSON.parse(text) : null };
      calls.push(item);
      const out = (await handler(item, calls.length)) || {};
      if (out.drop) return req.socket.destroy();
      res.writeHead(out.status || 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.body || {}));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return {
    calls,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }),
  };
}

export async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise(r => setTimeout(r, 15));
  }
  throw new Error('timed out waiting');
}
