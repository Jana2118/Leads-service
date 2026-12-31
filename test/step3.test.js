import { CLEAN_ENV } from './helpers.js';
import '../src/tz.js';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/app.js';
import { setNow, resetClock } from '../src/clock.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ileads-s3-'));
}

async function start() {
  const dataDir = tempDir();
  const app = await buildApp(loadConfig({ env: CLEAN_ENV, dataDir, port: 8080, allowedIps: 'private', cookieSecure: false }));
  return { app, dataDir };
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
    headers['x-rev'] = String(opts.rev ?? 1);
  }
  const res = await app.inject({
    method: opts.method,
    url: opts.url,
    headers,
    payload: opts.body,
    remoteAddress: '127.0.0.1',
  });
  let json = null;
  if (res.body) {
    try { json = JSON.parse(res.body); } catch { json = res.body; }
  }
  return { res, json, cookie: cookieFrom(res) };
}

async function boot(app, cookie) {
  return (await call(app, { method: 'GET', url: '/api/bootstrap', cookie })).json;
}

describe('step 3', () => {
  let ctx;
  let admin;
  let employee;

  before(async () => {
    setNow(+new Date('2026-12-30T10:00:00+05:30'));
    ctx = await start();
    const setup = await call(ctx.app, {
      method: 'POST', url: '/api/setup', mutate: true,
      body: { code: ctx.app.setupCode, name: 'Asha Menon', email: 'asha@example.com', phone: '9876500001', password: 'admin1234-terrace', companyName: 'Example Solar' },
    });
    admin = setup.cookie;
    await call(ctx.app, {
      method: 'POST', url: '/api/users', mutate: true, cookie: admin,
      body: { name: 'Ravi Shah', email: 'ravi@example.com', phone: '9876500011', role: 'employee', target: 0, password: 'ravi1234-terrace' },
    });
    await call(ctx.app, {
      method: 'POST', url: '/api/users', mutate: true, cookie: admin,
      body: { name: 'Rahul Dev', email: 'rahul@example.com', phone: '9876500012', role: 'sales', target: 0, password: 'rahul1234-terrace' },
    });
    employee = (await call(ctx.app, { method: 'POST', url: '/api/auth/login', mutate: true, body: { email: 'ravi@example.com', password: 'ravi1234-terrace' } })).cookie;
  });

  after(async () => {
    resetClock();
    await ctx.app.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  async function addLead(phone, name = 'Visit Lead') {
    const added = await call(ctx.app, {
      method: 'POST', url: '/api/leads', mutate: true, cookie: admin,
      body: { name, phone, city: 'Puducherry', service: 's1', source: 'Website', owner: 'u2', address: '12 First Street', area: 'Lawspet' },
    });
    assert.equal(added.res.statusCode, 200);
    return added.json.data.id;
  }

  test('booking, clash warning, reschedule, no-show, cancel and complete', async () => {
    const id = await addLead('9876500101');
    const start = +new Date('2026-12-31T11:00:00+05:30');
    const booked = await call(ctx.app, {
      method: 'POST', url: '/api/appointments', mutate: true, cookie: admin,
      body: {
        leadId: id, type: 'site', start, dur: 60, owner: 'u3', location: '12 First Street, Lawspet, Puducherry',
        agenda: 'Roof survey', carry: ['Brochure'], remCust: true, remStaff: true,
      },
    });
    assert.equal(booked.res.statusCode, 200, JSON.stringify(booked.json));
    const apptId = booked.json.data.id;
    let data = await boot(ctx.app, admin);
    assert.equal(data.leads.find(l => l.id === id).status, 'appt');
    assert.equal(data.appts.find(a => a.id === apptId).status, 'scheduled');

    const clash = await call(ctx.app, {
      method: 'GET',
      url: `/api/appointments/availability?owner=u3&start=${start}&dur=60`,
      cookie: admin,
    });
    assert.equal(clash.json.free, false);
    assert.equal(clash.json.clashes.length, 1);

    const appt = data.appts.find(a => a.id === apptId);
    const moved = start + 2 * 60 * 60 * 1000;
    const edited = await call(ctx.app, {
      method: 'PATCH', url: `/api/appointments/${apptId}`, mutate: true, cookie: admin,
      body: { rev: appt.rev, set: { start: moved, type: 'site', dur: 60, owner: 'u3', location: appt.location, agenda: appt.agenda } },
    });
    assert.equal(edited.res.statusCode, 200, JSON.stringify(edited.json));
    data = await boot(ctx.app, admin);
    assert.equal(data.appts.find(a => a.id === apptId).status, 'rescheduled');

    const id2 = await addLead('9876500102', 'No Show Lead');
    const booked2 = await call(ctx.app, {
      method: 'POST', url: '/api/appointments', mutate: true, cookie: admin,
      body: { leadId: id2, type: 'office', start, dur: 60, owner: 'u3', location: 'Office', agenda: 'Discuss quote' },
    });
    data = await boot(ctx.app, admin);
    const a2 = data.appts.find(a => a.id === booked2.json.data.id);
    const noshow = await call(ctx.app, {
      method: 'POST', url: `/api/appointments/${a2.id}/close`, mutate: true, cookie: admin,
      body: { rev: a2.rev, status: 'noshow' },
    });
    assert.equal(noshow.res.statusCode, 200);
    data = await boot(ctx.app, admin);
    assert.equal(data.appts.find(a => a.id === a2.id).status, 'noshow');
    assert.equal(data.leads.find(l => l.id === id2).next, +new Date('2026-12-31T11:00:00+05:30'));

    const id3 = await addLead('9876500103', 'Cancel Lead');
    const booked3 = await call(ctx.app, {
      method: 'POST', url: '/api/appointments', mutate: true, cookie: admin,
      body: { leadId: id3, type: 'site', start, dur: 45, owner: 'u3', location: 'Site', agenda: 'Measure' },
    });
    data = await boot(ctx.app, admin);
    const a3 = data.appts.find(a => a.id === booked3.json.data.id);
    const cancelled = await call(ctx.app, {
      method: 'POST', url: `/api/appointments/${a3.id}/close`, mutate: true, cookie: admin,
      body: { rev: a3.rev, status: 'cancelled' },
    });
    assert.equal(cancelled.res.statusCode, 200);

    const id4 = await addLead('9876500104', 'Done Lead');
    const booked4 = await call(ctx.app, {
      method: 'POST', url: '/api/appointments', mutate: true, cookie: admin,
      body: { leadId: id4, type: 'site', start, dur: 60, owner: 'u3', location: 'Site', agenda: 'Survey' },
    });
    data = await boot(ctx.app, admin);
    const a4 = data.appts.find(a => a.id === booked4.json.data.id);
    const done = await call(ctx.app, {
      method: 'POST', url: `/api/appointments/${a4.id}/complete`, mutate: true, cookie: admin,
      body: { rev: a4.rev, outcome: 'Roof measured', next: 'quoted' },
    });
    assert.equal(done.res.statusCode, 200, JSON.stringify(done.json));
    assert.equal(done.json.data.statusChanged, true);
    data = await boot(ctx.app, admin);
    assert.equal(data.leads.find(l => l.id === id4).status, 'quoted');
    assert.equal(data.appts.find(a => a.id === a4.id).status, 'completed');

    const id5 = await addLead('9876500105', 'Emp Complete');
    const booked5 = await call(ctx.app, {
      method: 'POST', url: '/api/appointments', mutate: true, cookie: employee,
      body: { leadId: id5, type: 'site', start, dur: 60, owner: 'u2', location: 'Site', agenda: 'Survey' },
    });
    assert.equal(booked5.res.statusCode, 200, JSON.stringify(booked5.json));
    data = await boot(ctx.app, admin);
    const a5 = data.appts.find(a => a.id === booked5.json.data.id);
    const empDone = await call(ctx.app, {
      method: 'POST', url: `/api/appointments/${a5.id}/complete`, mutate: true, cookie: employee,
      body: { rev: a5.rev, outcome: '', next: 'quoted' },
    });
    assert.equal(empDone.res.statusCode, 200, JSON.stringify(empDone.json));
    assert.equal(empDone.json.data.statusChanged, false);
    data = await boot(ctx.app, admin);
    assert.equal(data.appts.find(a => a.id === a5.id).status, 'completed');
    assert.equal(data.leads.find(l => l.id === id5).status, 'appt');
  });

  test('import good, bad, repeated and junk rows, then undo', async () => {
    await call(ctx.app, {
      method: 'POST', url: '/api/leads', mutate: true, cookie: admin,
      body: { name: 'Existing', phone: '9876500201', city: 'Puducherry', service: 's1', source: 'Website', owner: 'u2' },
    });
    const imported = await call(ctx.app, {
      method: 'POST', url: '/api/imports', mutate: true, cookie: admin,
      body: {
        name: 'mix.csv',
        kind: 'CSV file',
        opts: { dup: 'skip', assign: 'rr' },
        rows: [
          { name: 'Good One', phone: '9876500202', city: 'Cuddalore', service: 'On-grid rooftop solar', source: 'Google Ads', _act: 'import' },
          { name: 'Bad City', phone: '9876500203', city: '', service: 'On-grid rooftop solar', source: 'Website', _act: 'skip' },
          { name: 'Repeat', phone: '9876500201', city: 'Puducherry', service: 'On-grid rooftop solar', source: 'Website', _act: 'import' },
          { name: 'Junk Row', phone: '98400', city: 'Puducherry', service: 'On-grid rooftop solar', source: 'Website', _act: 'junk' },
          { name: 'File Dup', phone: '9876500202', city: 'Cuddalore', service: 'On-grid rooftop solar', source: 'Google Ads', _act: 'skip' },
        ],
      },
    });
    assert.equal(imported.res.statusCode, 200, JSON.stringify(imported.json));
    assert.equal(imported.json.data.ok, 1);
    assert.equal(imported.json.data.dup, 1);
    assert.equal(imported.json.data.junk, 1);
    assert.equal(imported.json.data.skip, 2);
    const importId = imported.json.data.importId;
    const data = await boot(ctx.app, admin);
    assert.equal(data.leads.some(l => l.name === 'Good One'), true);
    assert.equal(data.leads.some(l => l.status === 'junk' && l.reason === 'Invalid number'), true);

    const undone = await call(ctx.app, { method: 'POST', url: `/api/imports/${importId}/undo`, mutate: true, cookie: admin, body: {} });
    assert.equal(undone.res.statusCode, 200);
    assert.equal(undone.json.data.removed, 2);
    const after = await boot(ctx.app, admin);
    assert.equal(after.leads.some(l => l.name === 'Good One'), false);
    assert.equal(after.imports.find(i => i.id === importId).undone, true);
  });

  test('a file of 5,000 rows imports in under 5 seconds', async () => {
    const rows = [];
    for (let i = 0; i < 5000; i++) {
      rows.push({
        name: 'Bulk ' + i,
        phone: String(9000000000 + i),
        city: 'Puducherry',
        service: 'On-grid rooftop solar',
        source: 'Website',
        _act: 'import',
      });
    }
    const t0 = Date.now();
    const imported = await call(ctx.app, {
      method: 'POST', url: '/api/imports', mutate: true, cookie: admin,
      body: { name: 'big.csv', kind: 'CSV file', opts: { dup: 'skip', assign: 'rr' }, rows },
    });
    const ms = Date.now() - t0;
    assert.equal(imported.res.statusCode, 200, JSON.stringify(imported.json)?.slice(0, 300));
    assert.equal(imported.json.data.ok, 5000);
    assert.ok(ms < 5000, `import took ${ms} ms`);
  });

  test('tasks, sheets, services, company and email settings', async () => {
    const task = await call(ctx.app, {
      method: 'POST', url: '/api/tasks', mutate: true, cookie: admin,
      body: { title: 'Call the customer', leadId: '', to: 'u2', due: +new Date('2026-12-31T18:00:00+05:30') },
    });
    assert.equal(task.res.statusCode, 200);
    const done = await call(ctx.app, { method: 'POST', url: `/api/tasks/${task.json.data.id}/done`, mutate: true, cookie: admin, body: { done: true } });
    assert.equal(done.res.statusCode, 200);

    const sheet = await call(ctx.app, {
      method: 'POST', url: '/api/sheets', mutate: true, cookie: admin,
      body: { name: 'Website enquiries', url: 'https://docs.google.com/spreadsheets/d/abc/edit', rows: 10, on: true },
    });
    assert.equal(sheet.res.statusCode, 200);

    const svc = await call(ctx.app, { method: 'POST', url: '/api/services', mutate: true, cookie: admin, body: {} });
    assert.equal(svc.res.statusCode, 200);
    const company = await call(ctx.app, { method: 'PATCH', url: '/api/company', mutate: true, cookie: admin, body: { address: '1 Office Road' } });
    assert.equal(company.res.statusCode, 200);
    const email = await call(ctx.app, { method: 'PATCH', url: '/api/email', mutate: true, cookie: admin, body: { on: false } });
    assert.equal(email.res.statusCode, 200);

    const blocked = await call(ctx.app, { method: 'POST', url: '/api/services', mutate: true, cookie: employee, body: { name: 'Nope' } });
    assert.equal(blocked.res.statusCode, 403);
  });
});
