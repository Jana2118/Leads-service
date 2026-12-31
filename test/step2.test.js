import { CLEAN_ENV } from './helpers.js';
import '../src/tz.js';
import '../src/front-register.js';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/app.js';
import { setNow, resetClock } from '../src/clock.js';
import { Q_NEXT } from '../src/leads.js';
import { dealVal, estValue } from '../src/money.js';
import * as ServerLists from '../src/constants.js';
import * as FrontLists from '../../Frontend/src/data/constants.js';
import { workDay as frontWorkDay } from '../../Frontend/src/lib/format.js';
import { setS, estValue as frontEst, dealVal as frontDeal } from '../../Frontend/src/store/db.js';
import { Q_NEXT as frontQ } from '../../Frontend/src/store/leads.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ileads-s2-'));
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

const leadBody = (extra = {}) => ({
  name: 'Kavitha Ramesh',
  phone: '9876543210',
  city: 'Puducherry',
  service: 's1',
  source: 'Website',
  owner: extra.owner || 'u2',
  ...extra,
});

describe('step 2', () => {
  let ctx;
  const cookies = {};
  let boot;

  before(async () => {
    setNow(+new Date('2026-12-30T10:00:00+05:30'));
    ctx = await start();
    const setup = await call(ctx.app, {
      method: 'POST', url: '/api/setup', mutate: true,
      body: { code: ctx.app.setupCode, name: 'Asha Menon', email: 'asha@example.com', phone: '9876500001', password: 'admin1234-terrace', companyName: 'Example Solar' },
    });
    cookies.admin = setup.cookie;
    const people = [
      ['u2', 'Ravi Shah', 'employee', 'ravi@example.com', 'ravi1234-terrace'],
      ['u3', 'Meena Sundar', 'employee', 'meena@example.com', 'meena1234-terrace'],
      ['u4', 'Divya Shankar', 'lead', 'divya@example.com', 'divya1234-terrace'],
      ['u5', 'Rahul Dev', 'sales', 'rahul@example.com', 'rahul1234-terrace'],
    ];
    for (const [, name, role, email, password] of people) {
      await call(ctx.app, {
        method: 'POST', url: '/api/users', mutate: true, cookie: cookies.admin,
        body: { name, email, phone: '9876500011', role, target: 0, password },
      });
    }
    cookies.employee = (await call(ctx.app, { method: 'POST', url: '/api/auth/login', mutate: true, body: { email: 'ravi@example.com', password: 'ravi1234-terrace' } })).cookie;
    cookies.employee2 = (await call(ctx.app, { method: 'POST', url: '/api/auth/login', mutate: true, body: { email: 'meena@example.com', password: 'meena1234-terrace' } })).cookie;
    cookies.lead = (await call(ctx.app, { method: 'POST', url: '/api/auth/login', mutate: true, body: { email: 'divya@example.com', password: 'divya1234-terrace' } })).cookie;
    cookies.sales = (await call(ctx.app, { method: 'POST', url: '/api/auth/login', mutate: true, body: { email: 'rahul@example.com', password: 'rahul1234-terrace' } })).cookie;
  });

  after(async () => {
    resetClock();
    await ctx.app.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  test('fixed lists, deal values and default times match the React app', () => {
    for (const key of ['STAGES', 'STATUS', 'GROUPS', 'TEMPS', 'SOURCES', 'PAY', 'APPT_TYPES', 'APPT_ST', 'EMP_ST', 'SALES_ST']) {
      assert.deepEqual(JSON.parse(JSON.stringify(ServerLists[key])), FrontLists[key]);
    }
    const lead = { size: '3 kW', service: 's1', status: 'hot', dealValue: null, expValue: null, finalValue: null };
    const svc = { rate: 55000, gst: 5, unit: 'kW' };
    setS({ services: [{ id: 's1', ...svc, name: 'On-grid' }] });
    assert.equal(estValue(lead, svc), frontEst({ ...lead, service: 's1' }));
    assert.equal(dealVal(lead, svc), frontDeal({ ...lead, service: 's1' }));
    const heater = { size: '200 LPD', service: 's4', status: 'new', dealValue: null, expValue: null, finalValue: null };
    const hs = { rate: 24000, gst: 5, unit: '100 LPD' };
    setS({ services: [{ id: 's4', ...hs, name: 'Heater' }] });
    assert.equal(estValue(heater, hs), frontEst({ ...heater, service: 's4' }));
    const realNow = Date.now;
    Date.now = () => +new Date('2026-12-30T10:00:00+05:30');
    try {
      for (const key of Object.keys(Q_NEXT)) assert.equal(Q_NEXT[key](), frontQ[key]());
      assert.equal(frontWorkDay(1, 10.5), Q_NEXT.rnr());
    } finally {
      Date.now = realNow;
    }
  });

  test('each role sees the right leads and can set the right statuses', async () => {
    const added = await call(ctx.app, { method: 'POST', url: '/api/leads', mutate: true, cookie: cookies.admin, body: leadBody({ owner: 'u2' }) });
    assert.equal(added.res.statusCode, 200);
    const id = added.json.data.id;

    const adminBoot = await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.admin });
    const leadBoot = await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.lead });
    const empBoot = await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.employee });
    const otherBoot = await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.employee2 });
    const salesBoot = await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.sales });
    assert.equal(adminBoot.json.leads.some(l => l.id === id), true);
    assert.equal(leadBoot.json.leads.some(l => l.id === id), true);
    assert.equal(empBoot.json.leads.some(l => l.id === id), true);
    assert.equal(otherBoot.json.leads.some(l => l.id === id), false);
    assert.equal(salesBoot.json.leads.some(l => l.id === id), false);
    assert.equal(empBoot.json.imports.length, 0);
    assert.equal(empBoot.json.email, null);
    assert.equal(adminBoot.json.users[0].email != null, true);
    assert.equal(empBoot.json.users.find(u => u.id === 'u1').email, undefined);
    boot = adminBoot.json;

    const hidden = await call(ctx.app, {
      method: 'POST', url: `/api/leads/${id}/status`, mutate: true, cookie: cookies.employee2,
      body: { rev: added.json.sync.set.leads.find(l => l.id === id).rev, to: 'interested' },
    });
    assert.equal(hidden.res.statusCode, 404);

    const salesAdd = await call(ctx.app, { method: 'POST', url: '/api/leads', mutate: true, cookie: cookies.sales, body: leadBody({ phone: '9876500099' }) });
    assert.equal(salesAdd.res.statusCode, 403);

    const empQuoted = await call(ctx.app, {
      method: 'POST', url: `/api/leads/${id}/status`, mutate: true, cookie: cookies.employee,
      body: { rev: empBoot.json.leads.find(l => l.id === id).rev, to: 'quoted' },
    });
    assert.equal(empQuoted.res.statusCode, 403);
  });

  test('every one-click status applies the table defaults', async () => {
    const cases = [
      ['new', 'rnr'],
      ['rnr', 'reattempt'],
      ['reattempt', 'interested'],
      ['interested', 'callback'],
      ['callback', 'hold'],
      ['hold', 'hot'],
      ['hot', 'appt'],
      ['appt', 'quoted'],
      ['quoted', 'followup'],
      ['followup', 'won'],
    ];
    const created = await call(ctx.app, {
      method: 'POST', url: '/api/leads', mutate: true, cookie: cookies.admin,
      body: leadBody({ phone: '9876500022', owner: 'u2', name: 'Status Path' }),
    });
    let id = created.json.data.id;
    let rev = created.json.sync.set.leads.find(l => l.id === id).rev;
    const seen = await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.admin });
    rev = seen.json.leads.find(l => l.id === id).rev;

    const first = await call(ctx.app, {
      method: 'POST', url: `/api/leads/${id}/status`, mutate: true, cookie: cookies.admin,
      body: { rev, to: 'new' },
    });
    assert.equal(first.res.statusCode, 409);

    for (const [, to] of cases) {
      const cur = await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.admin });
      const lead = cur.json.leads.find(l => l.id === id);
      const cookie = ['quoted', 'followup', 'won'].includes(to) ? cookies.sales : cookies.admin;
      if (['quoted', 'followup', 'won'].includes(to) && !lead.salesId) {
        await call(ctx.app, { method: 'PATCH', url: `/api/leads/${id}`, mutate: true, cookie: cookies.admin, body: { rev: lead.rev, set: { salesId: 'u5' } } });
      }
      const again = await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.admin });
      const fresh = again.json.leads.find(l => l.id === id);
      const useCookie = ['quoted', 'followup', 'won'].includes(to) ? cookies.admin : cookies.admin;
      const res = await call(ctx.app, {
        method: 'POST', url: `/api/leads/${id}/status`, mutate: true, cookie: useCookie,
        body: { rev: fresh.rev, to, step: to === 'followup' ? 1 : undefined },
      });
      assert.equal(res.res.statusCode, 200, `${to} ${JSON.stringify(res.json)}`);
      const after = (await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.admin })).json.leads.find(l => l.id === id);
      assert.equal(after.status, to);
      if (to === 'rnr') {
        assert.equal(after.rnr, 1);
        assert.equal(after.next, Q_NEXT.rnr());
      }
      if (to === 'hold') {
        assert.equal(after.holdTill, after.next);
        assert.equal(after.reason, 'Reason not given');
      }
      if (to === 'hot') assert.equal(after.temp, 'hot');
      if (to === 'appt') assert.ok(res.json.data.appointmentId);
      if (to === 'quoted') assert.ok(after.quotedAt);
      if (to === 'followup') assert.equal(after.fu, 1);
      if (to === 'won') {
        assert.equal(after.payment, 'pending');
        assert.equal(after.next, null);
        assert.ok(after.finalValue);
      }
      if (to === 'new') assert.equal(after.next, Q_NEXT.new());
    }

    const junkLead = await call(ctx.app, {
      method: 'POST', url: '/api/leads', mutate: true, cookie: cookies.admin,
      body: leadBody({ phone: '9876500033', owner: 'u2', name: 'Junk Path' }),
    });
    const jid = junkLead.json.data.id;
    let jrev = (await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.admin })).json.leads.find(l => l.id === jid).rev;
    const junk = await call(ctx.app, { method: 'POST', url: `/api/leads/${id.replace(id, jid)}/status`, mutate: true, cookie: cookies.admin, body: { rev: jrev, to: 'junk' } });
    assert.equal(junk.res.statusCode, 200);
    const j = (await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.admin })).json.leads.find(l => l.id === jid);
    assert.equal(j.temp, 'cold');
    assert.equal(j.next, null);

    const nLead = await call(ctx.app, {
      method: 'POST', url: '/api/leads', mutate: true, cookie: cookies.admin,
      body: leadBody({ phone: '9876500044', owner: 'u2', name: 'Notint Path' }),
    });
    const nid = nLead.json.data.id;
    const nrev = (await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.admin })).json.leads.find(l => l.id === nid).rev;
    const notint = await call(ctx.app, { method: 'POST', url: `/api/leads/${nid}/status`, mutate: true, cookie: cookies.admin, body: { rev: nrev, to: 'notint' } });
    assert.equal(notint.res.statusCode, 200);
  });

  test('undo in time, too late, and after someone else changed the lead', async () => {
    const created = await call(ctx.app, {
      method: 'POST', url: '/api/leads', mutate: true, cookie: cookies.admin,
      body: leadBody({ phone: '9876500055', owner: 'u2', name: 'Undo Path' }),
    });
    const id = created.json.data.id;
    let lead = (await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.admin })).json.leads.find(l => l.id === id);
    const moved = await call(ctx.app, {
      method: 'POST', url: `/api/leads/${id}/status`, mutate: true, cookie: cookies.admin,
      body: { rev: lead.rev, to: 'interested' },
    });
    assert.equal(moved.res.statusCode, 200);
    const token = moved.json.data.undo.token;
    const undone = await call(ctx.app, { method: 'POST', url: `/api/leads/${id}/undo`, mutate: true, cookie: cookies.admin, body: { token } });
    assert.equal(undone.res.statusCode, 200);
    lead = (await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.admin })).json.leads.find(l => l.id === id);
    assert.equal(lead.status, 'new');

    const moved2 = await call(ctx.app, {
      method: 'POST', url: `/api/leads/${id}/status`, mutate: true, cookie: cookies.admin,
      body: { rev: lead.rev, to: 'callback' },
    });
    setNow(+new Date('2026-12-30T10:00:31+05:30'));
    const late = await call(ctx.app, { method: 'POST', url: `/api/leads/${id}/undo`, mutate: true, cookie: cookies.admin, body: { token: moved2.json.data.undo.token } });
    assert.equal(late.res.statusCode, 409);
    assert.equal(late.json.error.code, 'undo_expired');
    setNow(+new Date('2026-12-30T10:00:00+05:30'));

    lead = (await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.admin })).json.leads.find(l => l.id === id);
    const moved3 = await call(ctx.app, {
      method: 'POST', url: `/api/leads/${id}/status`, mutate: true, cookie: cookies.admin,
      body: { rev: lead.rev, to: 'hot' },
    });
    await call(ctx.app, { method: 'POST', url: `/api/leads/${id}/notes`, mutate: true, cookie: cookies.admin, body: { note: 'Changed by someone else' } });
    const staleUndo = await call(ctx.app, { method: 'POST', url: `/api/leads/${id}/undo`, mutate: true, cookie: cookies.admin, body: { token: moved3.json.data.undo.token } });
    assert.equal(staleUndo.res.statusCode, 409);
  });

  test('two people changing the same lead, and a repeated request id', async () => {
    const created = await call(ctx.app, {
      method: 'POST', url: '/api/leads', mutate: true, cookie: cookies.admin,
      body: leadBody({ phone: '9876500066', owner: 'u2', name: 'Stale Path' }),
    });
    const id = created.json.data.id;
    const lead = (await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.admin })).json.leads.find(l => l.id === id);
    const first = await call(ctx.app, {
      method: 'PATCH', url: `/api/leads/${id}`, mutate: true, cookie: cookies.admin,
      body: { rev: lead.rev, set: { size: '5 kW' } },
    });
    assert.equal(first.res.statusCode, 200);
    const second = await call(ctx.app, {
      method: 'PATCH', url: `/api/leads/${id}`, mutate: true, cookie: cookies.lead,
      body: { rev: lead.rev, set: { size: '6 kW' } },
    });
    assert.equal(second.res.statusCode, 409);
    assert.equal(second.json.error.code, 'stale');

    const rid = 'repeat-1';
    const a = await call(ctx.app, {
      method: 'POST', url: '/api/leads', mutate: true, requestId: rid, cookie: cookies.admin,
      body: leadBody({ phone: '9876500077', owner: 'u2', name: 'Repeat Path' }),
    });
    const b = await call(ctx.app, {
      method: 'POST', url: '/api/leads', mutate: true, requestId: rid, cookie: cookies.admin,
      body: leadBody({ phone: '9876500077', owner: 'u2', name: 'Repeat Path' }),
    });
    assert.equal(a.json.data.id, b.json.data.id);
    const all = (await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.admin })).json.leads.filter(l => l.name === 'Repeat Path');
    assert.equal(all.length, 1);
  });

  test('passing a lead moves it from the old person to the new person', async () => {
    const created = await call(ctx.app, {
      method: 'POST', url: '/api/leads', mutate: true, cookie: cookies.admin,
      body: leadBody({ phone: '9876500088', owner: 'u2', name: 'Pass Path' }),
    });
    const id = created.json.data.id;
    let lead = (await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.admin })).json.leads.find(l => l.id === id);
    await call(ctx.app, {
      method: 'POST', url: `/api/leads/${id}/status`, mutate: true, cookie: cookies.admin,
      body: { rev: lead.rev, to: 'appt' },
    });
    const beforeEmp = await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.employee });
    const since = beforeEmp.json.rev;
    assert.equal(beforeEmp.json.leads.some(l => l.id === id), true);
    assert.equal(beforeEmp.json.appts.some(a => a.leadId === id), true);

    const passed = await call(ctx.app, { method: 'POST', url: `/api/leads/${id}/pass`, mutate: true, cookie: cookies.admin, body: { to: 'u3' } });
    assert.equal(passed.res.statusCode, 200);

    const oldChanges = await call(ctx.app, { method: 'GET', url: `/api/changes?since=${since}`, cookie: cookies.employee });
    assert.equal(oldChanges.json.gone.leads.includes(id), true);

    const newBoot = await call(ctx.app, { method: 'GET', url: '/api/bootstrap', cookie: cookies.employee2 });
    assert.equal(newBoot.json.leads.some(l => l.id === id), true);
    assert.equal(newBoot.json.appts.some(a => a.leadId === id), true);
  });
});
