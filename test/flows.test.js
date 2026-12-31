import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PASS2, addLead, addUser, call, leadOf, login, move, setup, start, tempDir } from './helpers.js';
import { createResetLink } from '../src/auth.js';

test('two installations share nothing', async () => {
  const a = await start({ SITE_URL: 'http://localhost:8081' });
  const b = await start({ SITE_URL: 'http://localhost:8082' });
  try {
    const ca = await setup(a.app);
    const cb = await setup(b.app, { email: 'other@example.com' });
    await addLead(a.app, ca);
    const l = await addLead(a.app, ca);
    assert.equal((await call(b.app, 'GET', '/api/bootstrap', { cookie: ca })).status, 401);
    const token = createResetLink(a.app.db, a.config, 'u1').split('token=')[1];
    assert.equal((await call(b.app, 'POST', '/api/auth/reset', { body: { token, password: PASS2 } })).status, 409);
    assert.equal((await call(b.app, 'POST', `/api/leads/${l.id}/notes`, { cookie: cb, body: { note: 'hi' } })).status, 404);
  } finally { await a.stop(); await b.stop(); }
});

test('lead, task, import and settings flows', async () => {
  const t = await start();
  try {
    const admin = await setup(t.app);
    const e1 = await addUser(t.app, admin, 'employee', 'Ravi Shah');
    const e2 = await addUser(t.app, admin, 'employee', 'Meena S');
    const s1 = await addUser(t.app, admin, 'sales', 'Rahul Dev');
    const c1 = (await login(t.app, e1.email)).cookie;
    const c2 = (await login(t.app, e2.email)).cookie;
    const cs = (await login(t.app, s1.email)).cookie;
    const go = (method, url, body, cookie = admin, rev = 1) => call(t.app, method, url, { cookie, body, rev });
    const boot = async (cookie = admin) => (await go('GET', '/api/bootstrap', undefined, cookie)).json;

    const l = await addLead(t.app, admin, { phone: '9876543210', owner: e1.id });
    const L = p => `/api/leads/${l.id}/${p}`;
    const rev = async () => (await leadOf(t.app, admin, l.id)).rev;
    const lastNote = async () => (await leadOf(t.app, admin, l.id)).history.at(-1).note;

    const dup = (await go('POST', '/api/leads/duplicate-check', { phone: '9876543210' }, c2)).json.match;
    assert.equal(dup.id, null);
    assert.equal(dup.canOpen, false);

    // picks and undo
    const m = await move(t.app, admin, l.id, 'hold');
    await go('POST', L('status-detail'), { token: m.undo.token, kind: 'reason', value: 'Travelling' });
    await go('POST', L('status-detail'), { token: m.undo.token, kind: 'reason', value: 'Other' });
    assert.equal(await lastNote(), 'Moved to Hold: Other');
    const v = await move(t.app, admin, l.id, 'appt');
    assert.equal(v.salesAssigned, true);
    const before = (await boot()).rev;
    const u = await go('POST', L('undo'), { token: v.undo.token }, admin, before);
    assert.deepEqual(u.json.sync.gone.appts, [v.appointmentId]);

    // update, temp, value
    assert.equal((await go('POST', L('update'), { rev: await rev(), status: 'interested', budget: '₹1–2 L', note: 'Keen' })).status, 200);
    assert.equal(await lastNote(), 'Keen');
    assert.equal((await go('POST', L('update'), { rev: await rev(), status: 'won' })).status, 403);
    assert.equal((await go('POST', L('update'), { rev: await rev(), status: 'callback', next: Date.now() - 36e5 })).status, 400);
    assert.equal((await go('POST', L('temperature'), { temp: 'purple' })).status, 400);
    assert.equal((await go('POST', L('temperature'), { temp: 'cool' })).status, 200);
    assert.equal((await go('POST', L('value'), { rev: await rev(), value: 150000 })).status, 200);
    assert.equal((await go('PATCH', `/api/leads/${l.id}`, { rev: await rev(), set: { owner: 'u99' } })).status, 400);
    assert.equal((await go('PATCH', `/api/leads/${l.id}`, { rev: await rev(), set: { owner: e2.id } }, c1)).status, 403);
    assert.equal((await go('POST', L('notes'), { note: 'x'.repeat(1001) })).status, 400);

    // tasks open access
    const task = (await go('POST', '/api/tasks', { title: 'Help', leadId: l.id, to: e2.id, due: Date.now() + 1e6 })).json.data.id;
    assert.ok(await leadOf(t.app, c2, l.id));
    assert.equal((await go('POST', `/api/tasks/${task}/pass`, { to: e1.id }, c2)).status, 200);
    assert.equal((await go('POST', `/api/tasks/${task}/done`, { done: true }, cs)).status, 404);

    // bulk
    const l2 = await addLead(t.app, admin, { owner: e1.id });
    const b = await go('POST', '/api/bulk/status', { ids: [l.id, l2.id], to: 'interested' });
    assert.deepEqual(b.json.data, { moved: 1, skipped: 1 });
    assert.equal((await go('POST', '/api/bulk/pass', { ids: [l2.id], to: e2.id })).json.data.passed, 1);

    // won and payment
    await move(t.app, admin, l.id, 'won');
    assert.equal((await go('POST', L('payment'), { rev: await rev(), finalValue: 160000, payment: 'full', invoice: 'INV1', note: '' }, cs)).status, 200);
    assert.equal((await go('DELETE', `/api/leads/${l.id}`, undefined, cs)).status, 403);
    assert.equal((await go('DELETE', `/api/leads/${l.id}`)).status, 200);

    // import edit
    const row = { name: 'Imp One', phone: '9000000001', city: 'X', service: 'On-grid rooftop solar', source: 'Website', temp: 'Warm', owner: 'Ravi Shah' };
    const imp = (await go('POST', '/api/imports', { name: 'a.csv', kind: 'CSV', opts: { dup: 'skip', assign: 'file' }, rows: [row] })).json.data;
    const ed = await go('PATCH', `/api/imports/${imp.importId}/leads`, { rows: [{ ...row, _id: imp.ids[0], temp: 'Hot' }] });
    assert.equal(ed.json.data.changed, 1);
    assert.equal((await go('POST', '/api/imports', { rows: [] }, c1)).status, 403);

    // settings
    for (const [method, url, body] of [['POST', '/api/users', { name: 'a', email: 'a@b.co', phone: '9876543210', role: 'admin', password: PASS2 }], ['PATCH', '/api/company', {}], ['PATCH', '/api/email', {}], ['GET', '/api/whatsapp/status'], ['POST', '/api/whatsapp/test'], ['GET', '/api/whatsapp/log']]) {
      assert.equal((await go(method, url, body, c1)).status, 403, url);
    }
    assert.equal((await go('DELETE', '/api/services/s1')).json.error.code, 'service_in_use');
    const r0 = (await boot()).rev;
    assert.deepEqual((await go('DELETE', '/api/services/s9', undefined, admin, r0)).json.sync.gone.services, ['s9']);
    assert.equal((await go('POST', '/api/users', { name: 'Dup', email: e1.email, phone: '9876543210', role: 'employee', password: PASS2 })).json.error.code, 'email_taken');

    // role change forces a full load
    await go('PATCH', `/api/users/${e2.id}`, { role: 'lead' });
    assert.equal((await go('GET', '/api/changes?since=5', undefined, c2)).json.full, true);
    assert.equal((await go('GET', '/api/changes?since=5', undefined, c2)).json.full, true);
  } finally { await t.stop(); }
});

test('built files are served with the right caching', async () => {
  const web = tempDir();
  fs.mkdirSync(path.join(web, 'assets'));
  fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><title>x</title>');
  fs.writeFileSync(path.join(web, 'assets', 'a-123.js'), '1');
  const t = await start({}, { config: { webDir: web } });
  try {
    const i = await call(t.app, 'GET', '/');
    assert.equal(i.status, 200);
    assert.equal(i.res.headers['cache-control'], 'no-cache');
    assert.ok(i.res.headers['content-security-policy']);
    assert.match((await call(t.app, 'GET', '/assets/a-123.js')).res.headers['cache-control'], /31536000/);
    assert.equal((await call(t.app, 'GET', '/api/nothing')).json.error.code, 'not_found');
  } finally { await t.stop(); fs.rmSync(web, { recursive: true }); }
});
