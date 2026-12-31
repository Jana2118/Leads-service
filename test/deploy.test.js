import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { CLEAN_ENV, PASS, PASS2, tempDir, until } from './helpers.js';
import { ROOT } from '../src/config.js';
import { collect, zip } from '../scripts/package.js';
import { makeBackup, markBackupGood } from '../src/backups.js';
import { getMeta, openDb } from '../src/db.js';

const freePort = () => new Promise(resolve => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

async function install(more = {}) {
  const port = await freePort();
  const dir = tempDir();
  const env = { ...process.env, ...CLEAN_ENV, PORT: String(port), SITE_URL: `http://127.0.0.1:${port}`, DATA_DIR: dir, ...more };
  const child = spawn(process.execPath, ['src/index.js'], { cwd: ROOT, env });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  const code = await until(() => /First setup code: (\S+)/.exec(out)?.[1], 15000);
  await until(() => out.includes('is running'), 5000);
  const call = async (method, url, { cookie, body } = {}) => {
    const headers = { 'x-request-id': crypto.randomUUID(), 'x-rev': '1' };
    if (cookie) headers.cookie = cookie;
    if (body) headers['content-type'] = 'application/json';
    const res = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers, body: body && JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null, cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
  };
  return {
    code, call, env,
    async stop() {
      const gone = new Promise(r => child.once('exit', r));
      child.kill();
      await gone;
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

test('two separate installations do not accept each other\'s session, link or record', async () => {
  const a = await install({ PRIVACY_URL: 'https://one.example.com/privacy' });
  const b = await install({ PRIVACY_URL: 'https://two.example.com/privacy' });
  try {
    const admin = { code: a.code, name: 'Asha Menon', email: 'asha@example.com', phone: '9876500001', password: PASS, companyName: 'One Solar' };
    assert.notEqual(a.code, b.code);
    assert.equal((await b.call('GET', '/api/health')).json.privacyUrl, 'https://two.example.com/privacy');
    assert.notEqual((await b.call('POST', '/api/setup', { body: admin })).status, 200);
    const ca = (await a.call('POST', '/api/setup', { body: admin })).cookie;
    const cb = (await b.call('POST', '/api/setup', { body: { ...admin, code: b.code, companyName: 'Two Solar' } })).cookie;
    assert.ok(ca && cb);

    assert.equal((await a.call('GET', '/api/bootstrap', { cookie: ca })).status, 200);
    assert.equal((await b.call('GET', '/api/bootstrap', { cookie: ca })).status, 401);

    const lead = { name: 'Kavitha Ramesh', phone: '9876512345', city: 'Puducherry', service: 's1', source: 'Website' };
    const { id } = (await a.call('POST', '/api/leads', { cookie: ca, body: lead })).json.data;
    assert.equal((await b.call('POST', `/api/leads/${id}/notes`, { cookie: cb, body: { note: 'hello' } })).status, 404);
    assert.equal((await a.call('POST', `/api/leads/${id}/notes`, { cookie: ca, body: { note: 'hello' } })).status, 200);

    const printed = spawnSync(process.execPath, ['src/reset-link.js', admin.email], { cwd: ROOT, env: a.env, encoding: 'utf8' });
    const token = /token=(\S+)/.exec(printed.stdout)[1];
    assert.equal((await b.call('POST', '/api/auth/reset', { body: { token, password: PASS2 } })).status, 409);
    assert.equal((await a.call('POST', '/api/auth/reset', { body: { token, password: PASS2 } })).status, 200);
  } finally {
    await a.stop();
    await b.stop();
  }
});

test('a held backup counts only after it is confirmed', async () => {
  const dir = tempDir();
  const config = { dbFile: path.join(dir, 'ileads.db'), backupDir: path.join(dir, 'backups') };
  const last = () => { const db = openDb(config.dbFile); const v = getMeta(db, 'last_backup'); db.close(); return v; };
  try {
    assert.equal(last(), '');
    await makeBackup(config, { hold: true });
    assert.equal(last(), '');
    markBackupGood(config);
    assert.ok(Number(last()) > 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the package holds the server and the app, and nothing private', () => {
  const dist = tempDir();
  try {
    fs.writeFileSync(path.join(dist, 'index.html'), '<html></html>');
    for (const bad of ['.env', 'x.db', 'x.db-wal', 'server.log']) fs.writeFileSync(path.join(dist, bad), 'no');
    const files = collect(ROOT, dist);
    const names = files.map(f => f.name);
    for (const n of ['src/index.js', 'src/migrations/001.sql', 'public/index.html', 'package-lock.json', 'deploy/update.sh', 'SETUP.md']) assert.ok(names.includes(n), n);
    assert.deepEqual(names.filter(n => /\.env|\.db|\.log|node_modules|^test\/|^e2e\/|demo/.test(n)), []);
    for (const f of files.filter(f => f.name.endsWith('.sh'))) assert.ok(!f.data.includes('\r'), f.name);

    const buf = zip(files);
    const end = buf.length - 22;
    assert.equal(buf.readUInt32LE(end), 0x06054b50);
    assert.equal(buf.readUInt16LE(end + 10), files.length);
    const size = buf.readUInt32LE(18), start = 30 + buf.readUInt16LE(26);
    assert.deepEqual(zlib.inflateRawSync(buf.subarray(start, start + size)), files[0].data);
  } finally { fs.rmSync(dist, { recursive: true, force: true }); }
});

test('.env.example lists every setting with an empty value', () => {
  const lines = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8').split(/\r?\n/).filter(l => l && !l.startsWith('#'));
  assert.deepEqual(lines.sort(), Object.keys(CLEAN_ENV).map(k => `${k}=`).sort());
});

const DIST = path.resolve(ROOT, '..', 'Frontend', 'dist');
test('the built app holds no demo people or passwords', { skip: !fs.existsSync(DIST) }, async () => {
  const { seed, upgrade } = await import('../../Frontend/src/data/seed.js');
  const D = upgrade(seed());
  const built = fs.readdirSync(DIST, { recursive: true }).map(f => path.join(DIST, f))
    .filter(f => /\.(js|html|css)$/.test(f)).map(f => fs.readFileSync(f, 'utf8')).join('\n');
  const words = new Set([...D.users.flatMap(u => [u.name, u.email, u.pass]), ...D.leads.map(l => l.name)].filter(Boolean));
  assert.deepEqual([...words].filter(w => built.includes(w)), []);
});