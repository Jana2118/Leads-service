import { after, afterEach, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { addLead, addUser, call, fakeServer, leadOf, move, setup, start, tempDir } from './helpers.js';
import { now, resetClock, setNow } from '../src/clock.js';
import { getSetting, setSetting } from '../src/db.js';
import { waNextSend, waSlots } from '../src/wa-queue.js';
import { TEMPLATES, buildMessage, clean, paramCount } from '../src/wa-templates.js';
import { WA } from '../src/defaults.js';

const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const at = s => +new Date(s + ':00+05:30');
const T0 = at('2026-12-30T10:00'); // Wednesday
const SECRET = 'app-secret-for-tests';
const TOKEN = 'EAAtesttokenvalue';

let meta, reply, t, admin, emp, sales, env, seq = 0;
const okReply = c => (c.method === 'GET' ? { body: { display_phone_number: '+91 98765 00000' } } : { body: { messages: [{ id: `wamid.${++seq}` }] } });
const sent = () => meta.calls.filter(c => c.method === 'POST');
const names = () => sent().map(c => c.body.template.name);
const msgs = () => t.app.db.prepare('SELECT * FROM wa_messages ORDER BY rowid').all();
const tick = async time => { if (time) setNow(time); await t.app.scheduler.tick(); };
const api = (method, url, body) => call(t.app, method, url, { cookie: admin, body });

function only({ stages = {}, rules = [] } = {}) {
  const wa = getSetting(t.app.db, 'wa');
  for (const k of Object.keys(wa.stages)) wa.stages[k] = { ...wa.stages[k], on: false, ...stages[k] };
  for (const r of wa.reminders) r.on = rules.includes(r.id);
  setSetting(t.app.db, 'wa', wa, 1);
}

before(async () => { meta = await fakeServer(c => reply(c)); });
after(() => meta.close());
beforeEach(async () => {
  setNow(T0);
  reply = okReply;
  meta.calls.length = 0;
  const dataDir = tempDir();
  env = { WA_TOKEN: TOKEN, WA_PHONE_NUMBER_ID: '555', WA_APP_SECRET: SECRET, WA_VERIFY_TOKEN: 'verify-me', WA_API_URL: meta.url };
  t = await start(env, { dataDir, config: { sendPause: 0, logDir: path.join(dataDir, 'logs'), quiet: true } });
  admin = await setup(t.app);
  emp = await addUser(t.app, admin, 'employee', 'Ravi Shah');
  sales = await addUser(t.app, admin, 'sales', 'Rahul Dev');
  only();
});
afterEach(async () => { resetClock(); await t.stop(); });

const lead = more => addLead(t.app, admin, { owner: emp.id, ...more });
const setLead = (id, col, v) => t.app.db.prepare(`UPDATE leads SET ${col} = ? WHERE id = ?`).run(v, id);

test('schedule times, Sundays and month ends', () => {
  const c = more => ({ times: 4, time: '10:00', wday: 1, mday: 1, ...more });
  assert.deepEqual(waSlots(WA, c()), ['12:00', '14:00', '16:00', '18:00']);
  assert.equal(waNextSend(WA, c({ freq: 'instant' }), T0), T0);
  assert.equal(waNextSend(WA, c({ freq: 'times' }), T0), at('2026-12-30T12:00'));
  assert.equal(waNextSend(WA, c({ freq: 'times' }), at('2027-01-02T18:30')), at('2027-01-04T12:00'));
  assert.equal(waNextSend(WA, c({ freq: 'daily' }), at('2027-01-02T11:00')), at('2027-01-03T10:00'));
  assert.equal(waNextSend(WA, c({ freq: 'weekly' }), T0), at('2027-01-04T10:00'));
  assert.equal(waNextSend(WA, c({ freq: 'monthly' }), at('2026-12-31T09:00')), at('2027-01-01T10:00'));
  assert.equal(waNextSend(WA, c({ freq: 'monthly', mday: 28 }), at('2027-01-31T09:00')), at('2027-02-28T10:00'));
});

test('every template has the right values and fits 1024 characters', () => {
  const counts = { ileads_test: 2, ileads_new_lead: 6, ileads_new_leads: 3, ileads_lead_update: 7, ileads_rollup: 4, ileads_summary: 7, ileads_reminder: 6, ileads_visit_staff: 6, ileads_visit_customer: 7, ileads_overdue_tasks: 3 };
  const doc = fs.readFileSync('../Frontend/docs/API-CONTRACT.md', 'utf8').replace(/\r\n/g, '\n');
  for (const [name, n] of Object.entries(counts)) {
    assert.equal(paramCount(name), n);
    assert.ok(doc.includes('```text\n' + TEMPLATES[name] + '\n```'), name);
    const m = buildMessage(name, Array(n).fill('long text '.repeat(300)));
    assert.ok(m.text.length <= 1024);
  }
  const r = buildMessage('ileads_rollup', ['Prospects', 'today', 100, { list: Array(100).fill('Kavitha: New → Interested') }]);
  assert.ok(r.text.length <= 1024);
  assert.match(r.params[3], /and \d+ more$/);
  assert.equal(clean('a\nb\tc   d'), 'a · b · c d');
  assert.equal(clean(''), '—');
});

test('connection check and new lead message', async () => {
  await t.app.scheduler.check();
  const s = (await api('GET', '/api/whatsapp/status')).json;
  assert.deepEqual(s, { configured: true, connected: true, number: '+91 98765 00000', lastError: '', waiting: 0, lastReport: null });
  only({ stages: { new: { on: true, freq: 'instant', to: 'owner' } } });
  const r = await api('POST', '/api/leads', { name: 'Kavitha', phone: '9876543210', city: 'Puducherry', service: 's1', source: 'Website', owner: emp.id });
  assert.deepEqual(r.json.data.whatsapp, { state: 'queued', at: T0, to: ['Ravi Shah'] });
  await tick();
  const c = sent()[0];
  assert.equal(c.url, '/v27.0/555/messages');
  assert.equal(c.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(c.body.template.components[0].parameters.length, 6);
  assert.match(c.body.to, /^\+91\d{10}$/);
  assert.equal(msgs()[0].status, 'Sent');
});

test('instant waits for undo; undo removes it', async () => {
  only({ stages: { pro: { on: true, freq: 'instant', to: 'both' } } });
  const l = await lead();
  const m = await move(t.app, admin, l.id, 'interested');
  await tick(T0 + 10000);
  assert.equal(sent().length, 0);
  await api('POST', `/api/leads/${l.id}/undo`, { token: m.undo.token });
  await tick(T0 + 40000);
  assert.equal(sent().length, 0);
  await move(t.app, admin, l.id, 'interested');
  await tick(T0 + 80000);
  await tick(T0 + 90000);
  assert.deepEqual(names(), ['ileads_lead_update', 'ileads_lead_update']);
});

for (const [freq, due] of [['times', '2026-12-30T12:00'], ['daily', '2026-12-30T11:00'], ['weekly', '2026-12-31T11:00'], ['monthly', '2027-01-01T11:00']]) {
  test(`roll-up for ${freq}`, async () => {
    only({ stages: { pro: { on: true, freq, time: '11:00', wday: 4, mday: 1, to: 'both' } } });
    const l = await lead();
    await move(t.app, admin, l.id, 'interested');
    await move(t.app, admin, l.id, 'callback');
    await tick(at(due) - MIN);
    assert.equal(sent().length, 0);
    await tick(at(due));
    assert.deepEqual(names(), ['ileads_rollup', 'ileads_rollup']);
    assert.equal(sent()[0].body.template.components[0].parameters[2].text, '2');
    await tick(at(due) + 40 * DAY);
    assert.equal(sent().length, 2);
  });
}

test('summary goes to admins; skipped when over a day late', async () => {
  await api('PATCH', '/api/whatsapp/stages/summary', { on: true, freq: 'daily', time: '18:00' });
  assert.equal((await api('PATCH', '/api/whatsapp/stages/summary', { freq: 'instant' })).status, 400);
  await tick(at('2026-12-30T21:00'));
  assert.deepEqual(names(), ['ileads_summary']);
  assert.equal(msgs()[0].to_name, 'Asha Menon');
  await tick(at('2027-01-02T21:00'));
  assert.equal(sent().length, 1);
});

const CASES = [
  ['r1', 'callback', 'next', -15 * MIN], ['r4', 'followup', 'next', -30 * MIN], ['r5', 'rnr', 'next', -10 * MIN],
  ['r6', 'hold', 'hold_till', -DAY], ['r8', 'hot', 'updated', 24 * HOUR], ['r10', 'won', 'won_at', 3 * DAY],
];
for (const [rule, status, col, offset] of CASES) {
  test(`reminder ${rule} once only`, async () => {
    only({ rules: [rule] });
    const l = await lead();
    await move(t.app, admin, l.id, status);
    const event = T0 + 2 * DAY;
    setLead(l.id, col, event);
    await tick(event + offset - MIN);
    assert.equal(sent().length, 0);
    await tick(event + offset);
    await tick(event + offset + MIN);
    assert.deepEqual(names(), ['ileads_reminder']);
    if (offset < 0) {
      setLead(l.id, col, event + HOUR);
      await tick(event + HOUR + offset);
      assert.equal(sent().length, 2);
    }
  });
}

test('visit reminders for staff and customer', async () => {
  only({ rules: ['r2', 'r3'] });
  const l = await lead();
  const startAt = T0 + 2 * DAY;
  await api('POST', '/api/appointments', { leadId: l.id, type: 'site', start: startAt, dur: 60, owner: sales.id, location: 'Site', agenda: 'Survey' });
  await tick(startAt - DAY);
  await tick(startAt - DAY + MIN);
  assert.deepEqual(names().sort(), ['ileads_visit_customer', 'ileads_visit_staff', 'ileads_visit_staff']);
  await tick(startAt - HOUR);
  assert.equal(sent().length, 5);
});

test('overdue tasks and custom reminders', async () => {
  only({ rules: ['r9'] });
  await api('POST', '/api/tasks', { title: 'Call', leadId: '', to: emp.id, due: T0 + HOUR });
  await tick(at('2026-12-30T18:00'));
  await tick(at('2026-12-30T18:05'));
  assert.deepEqual(names(), ['ileads_overdue_tasks']);
  only();
  admin = (await call(t.app, 'POST', '/api/auth/login', { body: { email: 'asha@example.com', password: 'Monsoon-roof-42' } })).cookie;
  const a = await api('POST', '/api/whatsapp/reminders', { name: 'After', status: 'interested', when: 2, unit: 'hours after', to: 'owner' });
  await api('POST', '/api/whatsapp/reminders', { name: 'Before', status: 'interested', when: 1, unit: 'hours before', to: 'owner' });
  const l = await lead();
  await move(t.app, admin, l.id, 'interested');
  const t1 = now();
  setLead(l.id, 'next', t1 + 5 * HOUR);
  await tick(t1 + 2 * HOUR);
  await tick(t1 + 4 * HOUR);
  await tick(t1 + 4 * HOUR + MIN);
  assert.deepEqual(names().slice(1), ['ileads_reminder', 'ileads_reminder']);
  assert.equal((await api('DELETE', `/api/whatsapp/reminders/${a.json.data.id}`)).status, 200);
  assert.equal((await api('DELETE', '/api/whatsapp/reminders/r1')).status, 403);
});

test('after downtime: 3 hours and 2 days', async () => {
  only({ rules: ['r1', 'r8'] });
  const a = await lead(), b = await lead(), c = await lead();
  await move(t.app, admin, a.id, 'callback');
  await move(t.app, admin, b.id, 'hot');
  await move(t.app, admin, c.id, 'callback');
  setLead(a.id, 'next', T0 + 2 * HOUR);
  setLead(b.id, 'updated', T0 - 23 * HOUR);
  setLead(c.id, 'next', T0 + 4 * HOUR + 5 * MIN);
  await tick(T0 + 4 * HOUR);
  assert.deepEqual(msgs().map(m => m.lead_id).sort(), [b.id, c.id].sort());
  setLead(b.id, 'updated', T0 + 5 * HOUR);
  await tick(T0 + 5 * HOUR + 3 * DAY);
  assert.equal(msgs().length, 2);
});

test('turning a rule on skips past times', async () => {
  const l = await lead();
  await move(t.app, admin, l.id, 'hot');
  setLead(l.id, 'updated', T0 - 25 * HOUR);
  await api('PATCH', '/api/whatsapp/reminders/r8', { on: true });
  await tick(T0 + MIN);
  assert.equal(sent().length, 0);
});

async function restart() {
  await t.stop(true);
  t = await start(env, { dataDir: t.dataDir, config: { sendPause: 0 } });
}

test('restart loses nothing and repeats nothing', async () => {
  only({ stages: { new: { on: true, freq: 'instant' } } });
  await lead();
  await tick();
  await lead();
  await lead();
  t.app.db.prepare('UPDATE wa_messages SET sending = 1 WHERE id = ?').run(msgs()[2].id);
  await restart();
  await tick();
  assert.equal(sent().length, 2);
  assert.deepEqual(msgs().map(m => m.status), ['Sent', 'Sent', 'Failed']);
});

test('retries after 1, 5, 15, 60 minutes, then fails', async () => {
  only({ stages: { new: { on: true, freq: 'instant' } } });
  reply = () => ({ status: 400, body: { error: { code: 130429, message: 'slow down' } } });
  await lead();
  await tick();
  let time = T0;
  for (const [i, m] of [1, 5, 15, 60].entries()) {
    await tick(time + m * MIN - 1000);
    assert.equal(sent().length, i + 1);
    time += m * MIN;
    await tick(time);
    assert.equal(sent().length, i + 2);
  }
  assert.equal(msgs()[0].status, 'Failed');
});

test('network errors and 5xx retry; other codes do not; stop codes disconnect', async () => {
  await t.app.scheduler.check();
  only({ stages: { new: { on: true, freq: 'instant' } } });
  reply = () => ({ drop: true });
  await lead();
  await tick();
  assert.equal(msgs()[0].status, 'Queued');
  reply = () => ({ status: 503 });
  await tick(T0 + MIN);
  assert.equal(msgs()[0].attempts, 2);
  reply = () => ({ status: 400, body: { error: { code: 132001 } } });
  await tick(T0 + 10 * MIN);
  assert.equal(msgs()[0].status, 'Failed');
  assert.equal((await api('GET', '/api/whatsapp/status')).json.connected, true);
  reply = () => ({ status: 401, body: { error: { code: 190, message: `bad token ${TOKEN}` } } });
  await lead();
  await tick();
  const s = (await api('GET', '/api/whatsapp/status')).json;
  assert.equal(s.connected, false);
  assert.ok(s.lastError);
  reply = () => ({ status: 400, body: { error: { code: 999, message: `odd ${TOKEN}` } } });
  await lead();
  await tick();
  assert.ok(!JSON.stringify(msgs()).includes(TOKEN));
  assert.ok(!JSON.stringify((await api('GET', '/api/bootstrap')).json).includes(TOKEN));
  assert.ok(!fs.readFileSync(path.join(t.dataDir, 'logs', 'server.log'), 'utf8').includes(TOKEN));
});

test('test message, settings and log', async () => {
  assert.deepEqual((await api('POST', '/api/whatsapp/test')).json.data, { status: 'Sent', error: '' });
  await api('POST', '/api/whatsapp/test');
  assert.equal((await api('PATCH', '/api/whatsapp/settings', { end: '09:00' })).status, 400);
  assert.equal((await api('PATCH', '/api/whatsapp/settings', { days: [] })).status, 400);
  assert.equal((await api('PATCH', '/api/whatsapp/settings', { days: [1, 2] })).status, 200);
  const log = (await api('GET', '/api/whatsapp/log?before=W2&limit=80')).json;
  assert.equal(log.total, 2);
  assert.deepEqual(log.messages.map(m => m.id), ['W1']);
});

test('not set up: logged as Not sent and never sent later', async () => {
  only({ stages: { new: { on: true, freq: 'instant' }, pro: { on: true, freq: 'daily', time: '11:00', to: 'owner' } } });
  const keep = env;
  env = {};
  await restart();
  const l = await lead();
  await move(t.app, admin, l.id, 'interested');
  assert.equal(msgs()[0].status, 'Not sent');
  assert.equal((await call(t.app, 'GET', '/api/whatsapp/webhook')).status, 404);
  env = keep;
  await restart();
  await tick(T0 + 2 * HOUR);
  assert.equal(sent().length, 0);
  assert.deepEqual(msgs().map(m => m.status), ['Not sent', 'Not sent']);
});

/* Delivery reports */
function report(id, status, { phone = '555', sign = SECRET, errors } = {}) {
  const payload = JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: phone }, statuses: [{ id, status, timestamp: '1798614960', errors }] } }] }] });
  const headers = { 'content-type': 'application/json' };
  if (sign) headers['x-hub-signature-256'] = 'sha256=' + createHmac('sha256', sign).update(payload).digest('hex');
  return t.app.inject({ method: 'POST', url: '/api/whatsapp/webhook', headers, payload });
}
async function oneSent() {
  await api('POST', '/api/whatsapp/test');
  return msgs().at(-1).meta_id;
}
const statusOf = id => msgs().find(m => m.meta_id === id).status;

test('webhook verification and signature', async () => {
  const v = await call(t.app, 'GET', '/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345');
  assert.equal(v.res.body, '12345');
  assert.equal((await call(t.app, 'GET', '/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=no&hub.challenge=1')).status, 403);
  const id = await oneSent();
  assert.equal((await report(id, 'delivered', { sign: 'wrong' })).statusCode, 403);
  assert.equal((await report(id, 'delivered', { sign: '' })).statusCode, 403);
  assert.equal((await report(id, 'delivered', { phone: '999' })).statusCode, 200);
  assert.equal(statusOf(id), 'Sent');
  assert.equal((await api('GET', '/api/whatsapp/status')).json.lastReport, null);
});

test('reports only move forward', async () => {
  const id = await oneSent();
  const rev = (await api('GET', '/api/bootstrap')).json.rev;
  await report(id, 'delivered');
  await report(id, 'delivered');
  await report(id, 'sent');
  assert.equal(statusOf(id), 'Delivered');
  const ch = (await api('GET', `/api/changes?since=${rev}`)).json;
  assert.equal(ch.set.waLog[0].status, 'Delivered');
  await report(id, 'failed', { errors: [{ code: 131026 }] });
  assert.equal(statusOf(id), 'Delivered');
  const id2 = await oneSent();
  await report(id2, 'read');
  await report(id2, 'delivered');
  assert.equal(statusOf(id2), 'Read');
  const id3 = await oneSent();
  await report(id3, 'failed', { errors: [{ code: 131026, title: 'x' }] });
  await report(id3, 'sent');
  await tick(T0 + HOUR);
  assert.equal(statusOf(id3), 'Failed');
  assert.equal(sent().length, 3);
  assert.equal((await api('GET', '/api/whatsapp/status')).json.lastReport, T0);
});

test('a report before the send answer is kept', async () => {
  reply = async () => {
    await report('wamid.early', 'delivered');
    return { body: { messages: [{ id: 'wamid.early' }] } };
  };
  await api('POST', '/api/whatsapp/test');
  assert.equal(statusOf('wamid.early'), 'Delivered');
});

test('import sends one message per person', async () => {
  only({ stages: { new: { on: true, freq: 'daily' } } });
  const row = i => ({ name: 'P' + i, phone: '900000000' + i, city: 'X', service: 'On-grid rooftop solar', source: 'Website' });
  const r = await api('POST', '/api/imports', { name: 'a.csv', kind: 'CSV file', opts: { dup: 'skip', assign: 'rr' }, rows: [1, 2, 3].map(row) });
  await tick();
  assert.deepEqual(names(), ['ileads_new_leads']);
  assert.ok(await leadOf(t.app, admin, r.json.data.ids[0]));
});
