import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { addLead, addUser, call, leadOf, login, move, start, setup } from './helpers.js';

const doc = fs.readFileSync(new URL('../../Frontend/docs/API-CONTRACT.md', import.meta.url), 'utf8');
const sample = heading => JSON.parse(/```json\s*([\s\S]*?)```/.exec(doc.slice(doc.indexOf(heading)))[1]);
const same = (real, want, what) => assert.deepEqual(Object.keys(real).sort(), Object.keys(want).sort(), what);
const row = (phone, more = {}) => ({ name: 'Imp One', phone, city: 'Puducherry', service: 'On-grid rooftop solar', source: 'Website', ...more });

async function world(fn) {
  const t = await start({}, { config: { quiet: true } });
  try {
    const admin = await setup(t.app);
    const e1 = await addUser(t.app, admin, 'employee', 'Ravi Shah');
    const e2 = await addUser(t.app, admin, 'employee', 'Meena S');
    const s1 = await addUser(t.app, admin, 'sales', 'Rahul Dev');
    const go = (method, url, body, cookie = admin) => call(t.app, method, url, { cookie, body });
    const boot = async (cookie = admin) => (await go('GET', '/api/bootstrap', undefined, cookie)).json;
    await fn({ t, admin, e1, e2, s1, go, boot });
  } finally { await t.stop(); }
}

test('records have exactly the fields of the contract', () => world(async ({ t, admin, e1, s1, go, boot }) => {
  const l = await addLead(t.app, admin, { phone: '9876543210', owner: e1.id });
  assert.equal(l.phone, '+91 98765 43210');
  assert.equal(l.wa, l.phone);
  assert.equal(l.history[0].note, 'Lead added manually by Asha Menon · Source: Website');
  await move(t.app, admin, l.id, 'appt');
  await go('POST', '/api/tasks', { title: 'Call', leadId: '', to: e1.id, due: Date.now() + 1e6 });
  await go('POST', '/api/imports', { name: 'a.csv', kind: 'CSV file', opts: { dup: 'skip', assign: 'rr' }, rows: [row('9000000001')] });
  await go('POST', '/api/sheets', { name: 'S', url: 'https://docs.google.com/spreadsheets/d/abc/edit', rows: 1, on: true });
  await go('POST', '/api/whatsapp/test');
  const b = await boot();
  same(b, sample('### 4.1'), 'bootstrap');
  same(b.leads[0], sample('### 3.2'), 'lead');
  same(b.leads[0].history[0], sample('### 3.2').history[0], 'history');
  same(b.appts[0], sample('### 3.3'), 'appointment');
  const r = sample('### 3.4');
  same(b.tasks[0], r.task, 'task');
  same(b.users[0], r.user, 'user');
  same(b.services[0], r.service, 'service');
  same(b.imports[0], r.import, 'import');
  same(b.sheets[0], r.sheet, 'sheet');
  const s = sample('### 3.5');
  same(b.wa, s.wa, 'wa');
  same(b.wa.stages.new, s.wa.stages.new, 'stage');
  same(b.wa.reminders[0], s.wa.reminders[0], 'reminder');
  same(b.company, s.company, 'company');
  same(b.email, s.email, 'email');
  same(b.waLog[0], s.message, 'message');
  assert.equal(b.email.on, false);
  assert.equal(b.openCounts[e1.id], 2);
  assert.equal(b.openCounts[s1.id], 1);
  assert.ok(!JSON.stringify(b).includes('pass_'));

  const e = await boot((await login(t.app, e1.email)).cookie);
  assert.deepEqual(Object.keys(e.wa).sort(), ['days', 'end', 'stages', 'start']);
  // rev is added because every synced record carries it (4.2).
  assert.deepEqual(Object.keys(e.users[0]).sort(), ['active', 'color', 'id', 'name', 'rev', 'role']);
  assert.deepEqual([e.imports, e.sheets, e.waLog, e.email], [[], [], [], null]);
}));

test('assignment, editing, picks and closing visits', () => world(async ({ t, admin, e1, e2, s1, go, boot }) => {
  const a = await addLead(t.app, admin, { owner: 'auto' });
  const b = await addLead(t.app, admin, { owner: 'auto' });
  assert.deepEqual([a.owner, b.owner].sort(), [e1.id, e2.id].sort());
  const c1 = (await login(t.app, e1.email)).cookie;
  const mine = await addLead(t.app, c1, { owner: e2.id, salesId: s1.id });
  assert.deepEqual([mine.owner, mine.salesId], [e1.id, '']);
  const L = p => `/api/leads/${mine.id}/${p}`;
  const now = () => leadOf(t.app, admin, mine.id);
  assert.equal((await go('POST', L('pass'), { to: s1.id }, c1)).status, 403);
  await go('PATCH', `/api/leads/${mine.id}`, { rev: mine.rev, set: { size: '5 kW' } });
  assert.equal((await now()).history.at(-1).note, 'Lead details edited: size');

  let m = await move(t.app, admin, mine.id, 'appt');
  const visitId = m.appointmentId;
  await go('POST', '/api/bulk/status', { ids: [mine.id], to: 'notint' });
  assert.equal((await boot()).appts.find(x => x.id === visitId).status, 'scheduled');
  m = await move(t.app, admin, mine.id, 'appt');
  await go('POST', L('update'), { rev: (await now()).rev, status: 'quoted' });
  assert.equal((await boot()).appts.find(x => x.id === visitId).status, 'scheduled');

  m = await move(t.app, admin, mine.id, 'followup');
  await go('POST', L('status-detail'), { token: m.undo.token, kind: 'outcome', value: 'Will decide' });
  assert.match((await now()).history.at(-1).note, / · Will decide$/);
  m = await move(t.app, admin, mine.id, 'won');
  await go('POST', L('status-detail'), { token: m.undo.token, kind: 'payment', value: 'advance' });
  assert.equal((await now()).payment, 'advance');
}));

test('import options, editing keeps other fields, undo removes tasks', () => world(async ({ t, admin, e2, go, boot }) => {
  const imp = (opts, rows) => go('POST', '/api/imports', { name: 'a.csv', kind: 'CSV file', opts: { assign: 'user', user: e2.id, ...opts }, rows });
  const first = (await imp({ dup: 'skip' }, [row('9000000001')])).json.data;
  const id = first.ids[0];
  let l = await leadOf(t.app, admin, id);
  assert.equal(l.owner, e2.id);
  await go('PATCH', `/api/leads/${id}`, { rev: l.rev, set: { tags: ['vip'], designation: 'Owner' } });
  const upd = (await imp({ dup: 'update' }, [row('9000000001', { area: 'Adyar', city: 'Chennai' })])).json.data;
  assert.equal(upd.upd, 1);
  l = await leadOf(t.app, admin, id);
  assert.deepEqual([l.area, l.city], ['Adyar', 'Puducherry']);
  assert.equal((await imp({ dup: 'import' }, [row('9000000001')])).json.data.ok, 1);
  await go('PATCH', `/api/imports/${first.importId}/leads`, { rows: [row('9000000001', { _id: id, size: '4 kW' })] });
  l = await leadOf(t.app, admin, id);
  assert.deepEqual([l.size, l.tags, l.designation], ['4 kW', ['vip'], 'Owner']);
  await go('POST', '/api/tasks', { title: 'Call', leadId: id, to: e2.id, due: Date.now() + 1e6 });
  await move(t.app, admin, id, 'appt');
  await go('POST', `/api/imports/${first.importId}/undo`);
  const b = await boot();
  assert.deepEqual([b.tasks, b.appts], [[], []]);
}));

test('sheets, services, sync limits, request ids and failures', () => world(async ({ t, admin, e1, go, boot }) => {
  const g = (await go('POST', '/api/sheets', { name: 'S', url: 'https://docs.google.com/spreadsheets/d/abc/edit', rows: 1, on: true })).json.data.id;
  await go('PATCH', `/api/sheets/${g}`, { on: false });
  assert.equal((await boot()).sheets[0].on, false);
  await go('DELETE', `/api/sheets/${g}`);
  assert.equal((await boot()).sheets.length, 0);
  await go('PATCH', '/api/services/s1', { rate: 1234 });
  assert.equal((await boot()).services[0].rate, 1234);

  assert.equal((await go('GET', '/api/changes?since=999999')).json.full, true);
  assert.equal((await go('POST', '/api/bulk/pass', { ids: Array(501).fill('L1'), to: e1.id })).status, 400);

  const task = { title: 'Once', leadId: '', to: e1.id, due: Date.now() + 1e6 };
  const send = () => call(t.app, 'POST', '/api/tasks', { cookie: admin, body: task, id: 'same-id' });
  const one = await send();
  assert.deepEqual((await send()).json, one.json);
  t.app.db.prepare('UPDATE request_ids SET at = ?').run(Date.now() - 25 * 3600e3);
  assert.notEqual((await send()).json.data.id, one.json.data.id);

  // A failure in the middle leaves nothing behind.
  const before = (await boot()).rev;
  t.app.db.exec("CREATE TRIGGER boom BEFORE INSERT ON request_ids BEGIN SELECT RAISE(ABORT, 'secret detail'); END");
  const bad = await go('POST', '/api/tasks', task);
  assert.equal(bad.status, 500);
  assert.deepEqual(bad.json, { error: { code: 'server_error', message: 'Something went wrong. Please try again.' } });
  const after = await boot();
  assert.equal(after.rev, before);
  assert.equal(after.tasks.length, 2);
}));
