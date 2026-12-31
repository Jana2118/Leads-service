/* Browser check of the built app: npm run build in Frontend, then npm run e2e here. */
import '../src/tz.js';
import '../src/front-register.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { CLEAN_ENV, PASS, PASS2, fakeServer, until } from '../test/helpers.js';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/app.js';
import { fillDemo } from '../src/demo-data.js';
import { bumpRev, withTx } from '../src/db.js';
import { enqueue } from '../src/wa-queue.js';
import { buildMessage } from '../src/wa-templates.js';
import { launch, sleep } from './browser.js';

const SHOTS = process.env.E2E_SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const PAGES = ['/dashboard', '/tasks', '/leads', '/leads?tab=upload', '/s/new', '/s/unq', '/s/pro', '/s/opp', '/s/pro/callback', '/appointments', '/pipeline', '/conversion', '/reports', '/whatsapp', '/settings'];
const GOOGLE = process.env.E2E_SHEET || 'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit';

let passed = 0;
const failed = [];
async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (err) {
    failed.push(name);
    console.log(`  FAIL ${name}\n   ${err.message}`);
  }
}

async function serve(port, env = {}) {
  const config = loadConfig({ memory: true, port, scheduler: true, quiet: true, sendPause: 0, env: { ...CLEAN_ENV, SITE_URL: `http://localhost:${port}`, ...env } });
  if (!config.webDir) throw new Error('Run "npm run build" in Frontend first');
  const app = await buildApp(config);
  return { app, base: `http://localhost:${port}`, listen: () => app.listen({ port, host: '127.0.0.1' }) };
}

async function visitAll(p, who) {
  for (const w of [1360, 390]) {
    await p.size(w);
    for (const route of PAGES) {
      await p.go(route);
      const r = await p.js(() => ({ text: document.querySelector('#page')?.innerText.length || 0, over: document.documentElement.scrollWidth - innerWidth }));
      assert.ok(r.text > 20, `${who} ${route} at ${w}px is empty`);
      assert.ok(r.over <= 2, `${who} ${route} at ${w}px is ${r.over}px too wide`);
      if (route === '/reports' || route === '/whatsapp' || route === '/settings' || route === '/tasks') {
        const n = await p.js(() => document.querySelectorAll('#page .tabs .tab').length);
        for (let i = 0; i < n; i++) {
          await p.js(i => document.querySelectorAll('#page .tabs .tab')[i]?.click(), i);
          await sleep(60);
          assert.ok(await p.js(() => (document.querySelector('#page')?.innerText.length || 0) > 20), `${who} ${route} tab ${i} is empty`);
        }
        await p.js(() => document.querySelector('#page .tabs .tab')?.click());
      }
      if (SHOTS && ['/dashboard', '/whatsapp', '/leads?tab=upload'].includes(route)) {
        await sleep(1700);
        await p.shot(path.join(SHOTS, `${who}-${route.replace(/\W+/g, '')}-${w}.png`));
      }
    }
  }
  await p.size(1360);
  await p.go('/dashboard');
}

const browser = await launch();
// Chrome logs every 4xx answer. These are the ones the checks ask for.
browser.expected.push(/401.*\/api\/bootstrap/, /favicon\.ico/);
const expect = re => browser.expected.push(re);

const openLead = async (p, name) => {
  await p.fill('#gq', name);
  await p.css('#gres .it', 'all');
  await p.see(name, '#drawer h2');
};
const more = async (p, item) => { await p.click('More', '#drawer'); await p.click(item, '#popmenu'); };
const status = async (p, label) => { await p.css('button.stb', '#drawer'); await p.click(label, '#popmenu', 'button.sq'); };
const closeAll = async p => { for (let i = 0; i < 4; i++) await p.esc(); };
const leadNamed = async (p, name) => (await p.data()).leads.find(l => l.name === name);
const waitLead = (p, name, fn) => until(async () => { const l = await leadNamed(p, name); return l && fn(l) ? l : null; }, 5000);

/* ---------- Demo data: every page for every role, and every action ---------- */
const demo = await serve(8091);
const users = await fillDemo(demo.app.db);
await demo.listen();
const who = role => users.find(u => u.role === role);
const signIn = async (role, width) => {
  const u = who(role);
  const p = await browser.page(role, demo.base, width);
  await p.open();
  await p.login(u.email, u.pass);
  await p.until('signed in', () => Boolean(document.querySelector('#page')));
  return p;
};

console.log('Demo server');
const A = await signIn('admin');
const L = await signIn('lead');
const E = await signIn('employee');
const S = await signIn('sales', 390);
const emp = who('employee'), sales = who('sales');
const emp2 = users.filter(u => u.role === 'employee')[1];

for (const [role, p] of [['admin', A], ['lead', L], ['employee', E], ['sales', S]]) await step(`${role}: every page at 1360 and 390`, () => visitAll(p, role));

await step('font comes from the portal', async () => {
  assert.ok(await A.js(async () => { await document.fonts.ready; return [...document.fonts].some(f => f.status === 'loaded'); }));
});

const N = 'Browser Test Lead';
await step('add a lead, with a double click', async () => {
  await A.css('.addb', '#top');
  await A.fill('Full name', N);
  await A.fill('Mobile number', '9000012345');
  await A.fill('City', 'Chennai');
  await A.fill('Service interested in', 's1');
  await A.fill('Lead source', 'Website');
  await A.fill('Assign to', emp.id);
  await A.fill('Tags', 'subsidy, emi');
  await A.js(() => { const b = T.find('Save lead'); b.click(); b.click(); });
  await A.toast('Lead saved');
  await A.toast('WhatsApp update not sent');
  await A.gone('.modal');
  const same = (await A.data()).leads.filter(l => l.name === N);
  assert.equal(same.length, 1);
  assert.equal(same[0].owner, emp.id);
});

await step('another browser sees the change by polling', async () => {
  await L.go('/leads');
  await L.fill('Search leads', N, '#page');
  await L.see(N, '#page table', 14000);
});

await step('repeated number warning', async () => {
  await E.css('.addb', '#top');
  const other = (await A.data()).leads.find(l => l.owner === emp2.id && l.status === 'new');
  await E.fill('Mobile number', other.phone);
  await E.see('This number already exists', '.modal');
  assert.equal(await E.js(() => Boolean(T.find('Open it', '.modal', 'button'))), false);
  await E.click('Cancel');
});

await step('edit a lead; a clash keeps the form', async () => {
  expect(/409.*\/api\/leads/);
  await openLead(A, N);
  await A.click('Edit', '#drawer');
  await A.fill('Size / capacity', '5 kW');
  const l = await leadNamed(L, N);
  await L.api('PATCH', `/leads/${l.id}`, { rev: l.rev, set: { area: 'Adyar' } });
  await A.sync();
  assert.equal(await A.js(() => T.field('Size / capacity').value), '5 kW');
  await A.click('Save changes');
  await A.toast('Someone else just changed this');
  assert.equal(await A.js(() => T.field('Size / capacity').value), '5 kW');
  await A.click('Save changes');
  await A.toast('Lead updated');
  const after = await leadNamed(A, N);
  assert.equal(after.size, '5 kW');
  assert.equal(after.area, 'Adyar');
});

await step('temperature, note and deal value', async () => {
  await A.click('Hot', '#drawer .db', 'button.pill');
  await waitLead(A, N, l => l.temp === 'hot');
  await A.css('.valb', '#drawer');
  await A.fill('Deal value', 250000);
  await A.click('Save value');
  await waitLead(A, N, l => l.dealValue === 250000);
  await A.fill('Example: Sent brochure on WhatsApp', 'Called twice', '#drawer');
  await A.click('Add', '#drawer .db');
  await A.see('Called twice', '#drawer .db');
});

await step('one-click status, reason and undo', async () => {
  await status(A, 'Not Interested');
  await A.click('Price too high', '#snack');
  await waitLead(A, N, l => l.reason === 'Price too high');
  await A.click('Undo', '#snack');
  await A.toast('Undone');
  await waitLead(A, N, l => l.status === 'new');
  await A.css('button.qa', '#drawer');
  await waitLead(A, N, l => l.status === 'interested');
});

await step('update with notes', async () => {
  await more(A, 'Update with notes');
  await A.click('Callback', '.modal', 'button.pill');
  await A.fill('What happened?', 'Call after lunch');
  await A.click('Save', '.mf');
  await A.toast('Saved');
  await waitLead(A, N, l => l.status === 'callback' && l.history.at(-1).note.includes('Call after lunch'));
});

await step('tasks: add, tick, pass', async () => {
  await openLead(A, N);
  await A.click('Tasks', '#drawer', '.tab');
  await A.click('Add task', '#drawer');
  await A.fill('What needs to be done?', 'Measure the roof');
  await A.click('Assign task', '.mf');
  await A.toast('Task added');
  await A.click('Mark as done: Measure the roof', '#drawer');
  await A.toast('Task done');
  await A.click('Mark as not done: Measure the roof', '#drawer');
  await until(async () => (await A.data()).tasks.find(t => t.title === 'Measure the roof' && !t.done));
  await A.css('.pplb', '#drawer .db');
  await A.click(emp2.name, '#popmenu', '.mi');
  await A.toast('Task passed on');
});

const book = async () => {
  await A.click('Visits', '#drawer', '.tab');
  await A.click('Schedule', '#drawer .db');
  await A.until('availability', () => /is free at this time|Time clash|outside working days/.test(document.querySelector('.modal').innerText));
  await A.fill('Assigned to', sales.id);
  await A.click('Book appointment');
  await A.toast('Appointment booked');
  await openLead(A, N);
  await A.click('Visits', '#drawer', '.tab');
  await A.click('Scheduled', '#drawer .db', '.card');
};
await step('appointments: book, reschedule, no-show, cancel, complete', async () => {
  await book();
  await A.click('Edit / reschedule');
  await A.fill('Start time', '15:30');
  await A.click('Save changes');
  await A.toast('Appointment updated');
  await openLead(A, N);
  await A.click('Visits', '#drawer', '.tab');
  await A.click('Rescheduled', '#drawer .db', '.card');
  await A.click('No-show', '.mf');
  await A.toast('Marked as no-show');
  await book();
  await A.click('Cancel', '.mf');
  await A.toast('Appointment cancelled');
  await book();
  await A.click('Mark completed', '.mf');
  await A.click('Save', '.mf');
  await waitLead(A, N, l => l.status === 'quoted');
  await A.see('Quotation Shared', '#snack');
});

await step('sales: follow-up, won, payment', async () => {
  await S.sync();
  await openLead(S, N);
  await status(S, 'Follow-up 2');
  await waitLead(S, N, l => l.status === 'followup' && l.fu === 2);
  await status(S, 'Converted');
  await waitLead(S, N, l => l.status === 'won');
  await closeAll(S);
  await S.go('/conversion');
  await S.fill('Search leads', N, '#page');
  await S.click('Payment', '#page table', 'button');
  await S.fill('Payment status', 'full');
  await S.fill('Invoice', 'INV-9');
  await S.click('Save', '.mf');
  await S.toast('Payment updated');
  await waitLead(S, N, l => l.payment === 'full' && l.invoice === 'INV-9');
});

await step('pass a lead', async () => {
  await closeAll(A);
  await openLead(A, N);
  await more(A, 'Pass to someone');
  await A.click(emp2.name, '#popmenu', '.mi');
  await A.toast('Lead passed on');
  await waitLead(A, N, l => l.owner === emp2.id);
});

await step('group update and group pass', async () => {
  await closeAll(A);
  for (const i of [1, 2]) await A.api('POST', '/leads', { name: `Group Lead ${i}`, phone: `900005550${i}`, city: 'Chennai', service: 's1', source: 'Website', owner: emp.id });
  await A.sync();
  await A.go('/leads');
  await A.fill('Search leads', 'Group Lead', '#page');
  await A.click('Filters', '#page');
  await A.click('Select', '#page');
  await A.css('input[aria-label="Select all"]', '#page');
  await A.fill('Change status', 'interested', '#page');
  await A.toast('2 leads moved');
  await A.css('input[aria-label="Select all"]', '#page');
  await A.fill('Pass to', emp2.id, '#page');
  await A.toast('2 leads passed on');
  await A.click('Export', '#page');
  await A.until('csv', () => T.downloads.some(d => d.name.endsWith('.csv') && d.size > 100));
  await A.click('Stop selecting', '#page');
  await A.fill('Search leads', '', '#page');
});

await step('delete a lead', async () => {
  await openLead(A, 'Group Lead 1');
  await more(A, 'Delete lead');
  await A.click('Delete lead', '.mf');
  await A.toast('Lead deleted');
  await A.gone('.modal');
  await A.gone('#drawer');
});

await step('reports: PDF, Excel and CSV', async () => {
  await A.go('/reports');
  for (const [item, ext, head] of [['PDF report', '.pdf', '%PDF'], ['Excel', '.xlsx', 'PK'], ['CSV', '.csv', '']]) {
    await A.click('Download', '#page');
    await A.click(item, '#popmenu', '.mi');
    const d = await A.until(ext, ext => { const d = T.downloads.find(d => d.name.startsWith('ileads-report') && d.name.endsWith(ext)); return d && { head: d.head, size: d.size }; }, [ext]);
    assert.ok(d.size > 100 && d.head.startsWith(head), JSON.stringify(d));
  }
});

await step('import an Excel file, edit and undo', async () => {
  await A.go('/leads?tab=upload');
  await A.click('Excel', '#page', 'button');
  await A.until('template', () => T.downloads.some(d => d.name === 'ileads-lead-template.xlsx'));
  await A.js(() => T.upload('template.xlsx', T.downloads.find(d => d.name === 'ileads-lead-template.xlsx').blob));
  await A.see('All required fields are matched', '.modal');
  assert.equal(await A.js(() => T.field('Alternate number').value), 'alt');
  assert.equal(await A.js(() => T.field('Customer type').value), 'type');
  await A.click('Next: review rows');
  await A.fill('Full name, row 1', 'Excel Person');
  await A.fill('Mobile, row 1', '9000077771');
  await A.click('One person');
  await A.fill('Person', emp.id);
  await A.click('Import 1 lead', '.mf');
  await A.see('Imported leads', '.modal');
  await A.click('Edit imported leads');
  await A.fill('City, row 1', 'Madurai');
  await A.click('Save changes', '.mf');
  await A.toast('1 lead updated');
  await waitLead(A, 'Excel Person', l => l.city === 'Madurai');
  await A.click('Undo', '#page', 'table button');
  await A.toast('Import undone');
  assert.equal(await leadNamed(A, 'Excel Person'), undefined);
});

await step('import from the template in the portal', async () => {
  await A.click('Open editable template', '#page');
  await A.fill('Full name, row 1', 'Typed Person');
  await A.fill('Mobile, row 1', '9000077772');
  await A.fill('City, row 1', 'Salem');
  await A.fill('Service, row 1', 'On-grid rooftop solar');
  await A.fill('Lead source, row 1', 'Website');
  await A.click('Import 1 lead', '.mf');
  await A.click('Import 1 lead', '.mf');
  await A.click('Undo this import', '.mf');
  await A.gone('.modal');
});

await step('a real public Google Sheet is read under the security headers', async () => {
  await L.go('/leads?tab=upload');
  await L.fill('Google Sheet link', GOOGLE, '#page');
  await L.click('Fetch rows', '#page');
  await L.until('sheet rows', () => /We found \d+ rows/.test(document.querySelector('.modal')?.innerText || ''), [], 20000);
  await L.click('Cancel', '.mf');
});

await step('Google Sheet import and connected sheets', async () => {
  expect(/403.*docs\.google\.com/);
  await A.intercept(['https://docs.google.com/*', 'https://*.googleusercontent.com/*'], url => {
    if (url.includes('/private/')) return { status: 403, type: 'text/html', body: '<html></html>' };
    if (url.includes('docs.google.com')) return { status: 307, headers: [{ name: 'Location', value: 'https://doc-0.googleusercontent.com/export/x' }] };
    return { body: 'Name,Mobile,City,Service,Source\nSheet Person,9000077773,Chennai,On-grid rooftop solar,Website\n' };
  });
  await A.fill('Google Sheet link', 'https://docs.google.com/spreadsheets/d/private/edit', '#page');
  await A.click('Fetch rows', '#page');
  await A.toast('Could not read that sheet');
  assert.equal(await A.js(() => Boolean(document.querySelector('.modal'))), false);
  await A.fill('Google Sheet link', 'https://docs.google.com/spreadsheets/d/abcdefghij/edit', '#page');
  await A.click('Fetch rows', '#page');
  await A.click('Next: review rows');
  await A.click('Import 1 lead', '.mf');
  await A.click('Done', '.mf');
  await A.see('Google Sheet abcdefgh', '#page');
  await A.click('Sync now', '#page');
  await A.toast('This is not set up yet');
  const row = sel => A.js(sel => [...document.querySelectorAll('#page tr')].find(r => r.innerText.includes('Google Sheet abcdefgh')).querySelector(sel).click(), sel);
  await row('.switch');
  await A.toast('Sync setting paused');
  await row('.btn-g');
  await A.toast('Sheet removed');
  await A.cmd('Fetch.disable');
});

await step('settings: users', async () => {
  expect(/400.*\/api\/users/);
  await A.go('/settings');
  await A.click('Add user', '#page');
  await A.fill('Full name', 'New Person');
  await A.fill('Email (login)', 'new.person@example.com');
  await A.fill('WhatsApp number', '9000088881');
  await A.fill('Password', 'password123');
  await A.click('Add user', '.mf');
  await A.until('password refused', () => Boolean(document.querySelector('.modal .err')));
  await A.fill('Password', PASS);
  await A.click('Add user', '.mf');
  await A.toast('User added');
  const row = sel => A.js(sel => [...document.querySelectorAll('#page tr')].find(r => r.innerText.includes('new.person@')).querySelector(sel).click(), sel);
  await row('.switch');
  await A.toast('can no longer sign in');
  await row('.btn');
  await A.fill('Full name', 'Renamed Person');
  await A.click('Save', '.mf');
  await A.see('Renamed Person', '#page');
});

await step('settings: services, email, company', async () => {
  await A.click('Services & prices', '#page');
  await A.click('Add service', '#page');
  await A.click('Remove New service', '#page');
  await until(async () => !(await A.data()).services.some(s => s.name === 'New service'));
  await A.fill('rate', 56000, '#page');
  await until(async () => (await A.data()).services[0].rate === 56000);
  await A.click('Monthly email report', '#page');
  await A.css('.switch', '#page');
  await A.toast('Monthly report on');
  await A.css('input[type=checkbox]', '#page');
  await until(async () => (await A.data()).email.parts.summary === false);
  await A.click('Send a test email now', '#page');
  await A.toast('This is not set up yet');
  await A.click('Download last month', '#page');
  await A.toast('Monthly report downloaded');
  await A.click('Company', '#page', '.tab');
  await A.fill('GSTIN', '33ABCDE1234F1Z5', '#page');
  await until(async () => (await A.data()).company.gstin === '33ABCDE1234F1Z5');
});

await step('WhatsApp page without setup', async () => {
  expect(/400.*\/api\/whatsapp\/test/);
  withTx(demo.app.db, () => {
    const rev = bumpRev(demo.app.db);
    for (let i = 0; i < 90; i++) enqueue(demo.app.db, {}, rev, { kind: 'Test message', person: who('admin'), message: buildMessage('ileads_test', ['A', 'B']) });
  });
  await A.sync();
  await A.go('/whatsapp');
  await A.see('WA_TOKEN', '#page');
  await A.click('Send test message', '#page');
  await A.toast('WhatsApp is not set up yet');
  await A.fill('From', '09:00', '#page');
  await until(async () => (await A.data()).wa.start === '09:00');
  await A.fill('To', '08:00', '#page');
  await A.toast('End time must be after start time');
  await A.click('Sun', '#page');
  await until(async () => (await A.data()).wa.days.includes(0));
  await A.fill('How often', 'daily', '#page');
  await A.toast('Schedule saved');
  await A.css('.switch', '#page');
  await until(async () => (await A.data()).wa.stages.new.on === false);
  await A.click('Reminders', '#page', '.tab');
  await A.fill('When', 20, '#page');
  await until(async () => (await A.data()).wa.reminders[0].when === 20);
  await A.click('Add reminder', '#page');
  await A.fill('Name', 'Hold check-in');
  await A.click('Add reminder', '.mf');
  await A.click('Remove Hold check-in', '#page');
  await until(async () => !(await A.data()).wa.reminders.some(r => r.name === 'Hold check-in'));
  await A.click('Message log', '#page', '.tab');
  await A.see('Not sent', '#page table');
  await A.click('Show older messages', '#page');
  await A.until('older', () => document.querySelectorAll('#page tbody tr').length > 80);
  await A.css('tbody tr', '#page');
  await A.see('This is a test message', '.modal');
  await closeAll(A);
});

await step('lost connection shows the bar and recovers', async () => {
  expect(/ERR_INTERNET_DISCONNECTED/);
  await A.offline(true);
  await A.until('bar', () => Boolean(document.querySelector('.netbar')));
  assert.ok(await A.js(() => document.querySelector('#page').innerText.length > 20));
  await A.offline(false);
  await A.gone('.netbar');
});

await step('change my password, sign out, session ended elsewhere', async () => {
  await E.css('.me', '#top');
  await E.click('Change my password');
  await E.fill('Current password', emp.pass);
  await E.fill('New password', PASS2);
  await E.click('Change password', '.mf');
  await E.toast('Password changed');
  await E.logout();
  assert.equal(await E.js(() => localStorage.length + sessionStorage.length), 0);
  await E.login(emp.email, PASS2);
  await E.until('in again', () => Boolean(document.querySelector('#page')));
  expect(/401.*\/api\/changes/);
  await A.api('PATCH', `/users/${emp.id}`, { active: false, reassignTo: who('admin').id });
  await E.sync();
  await E.see('Enter your email and password');
});

for (const p of [A, L, E, S]) await p.close();
await demo.app.close();

/* ---------- A new installation with fake email and WhatsApp ---------- */
console.log('New installation');
let seq = 0;
const mail = await fakeServer(() => ({ body: { id: 'm' + ++seq } }));
const meta = await fakeServer(c => (c.method === 'GET' ? { body: { display_phone_number: '+91 98765 00000' } } : { body: { messages: [{ id: 'wamid.' + ++seq }] } }));
const fresh = await serve(8092, {
  EMAIL_API_KEY: 'k', EMAIL_FROM: 'I Leads <no-reply@example.com>', EMAIL_API_URL: mail.url, PRIVACY_URL: 'https://example.com/privacy',
  WA_TOKEN: 't', WA_PHONE_NUMBER_ID: '555', WA_APP_SECRET: 'sec', WA_VERIFY_TOKEN: 'ver', WA_API_URL: meta.url,
});
await fresh.listen();
const F = await browser.page('fresh', fresh.base);
await F.open();

await step('first setup', async () => {
  expect(/400.*\/api\/setup/);
  await F.see('Privacy', '#loginbox');
  await F.fill('Setup code', 'wrong');
  await F.fill('Company name', 'Example Solar');
  await F.fill('Your name', 'Asha Menon');
  await F.fill('Email', 'asha@example.com');
  await F.fill('Mobile', '9876500001');
  await F.fill('Password', PASS);
  await F.click('Create Admin and sign in');
  await F.see('This setup code is wrong');
  await F.fill('Setup code', fresh.app.setupCode);
  await F.click('Create Admin and sign in');
  await F.until('in', () => Boolean(document.querySelector('#page')));
});
await step('every page with no data', () => visitAll(F, 'empty'));

await step('WhatsApp connected, test message, delivery report', async () => {
  await fresh.app.scheduler.check();
  await F.go('/whatsapp');
  await F.see('Connected', '#page');
  await F.see('+91 98765 00000', '#page');
  await F.click('Send test message', '#page');
  await F.toast('Test message sent');
  await F.see('Delivery reports are not set up', '#page');
  const id = fresh.app.db.prepare('SELECT meta_id FROM wa_messages').get().meta_id;
  const body = JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '555' }, statuses: [{ id, status: 'delivered', timestamp: String(Math.floor(Date.now() / 1000)) }] } }] }] });
  await fetch(fresh.base + '/api/whatsapp/webhook', { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + createHmac('sha256', 'sec').update(body).digest('hex') } });
  await F.sync();
  await F.click('Message log', '#page', '.tab');
  await F.see('Delivered', '#page table');
});

await step('email code and remembered browser', async () => {
  expect(/400.*\/api\/auth\/code/);
  await F.logout();
  await F.login('asha@example.com', PASS);
  await F.see('Check your email');
  const code = mail.calls.at(-1).body.text.match(/\d{6}/)[0];
  await F.fill('Code', code === '000000' ? '111111' : '000000');
  await F.click('Sign in', '#loginbox');
  await F.see('This code is wrong');
  await F.fill('Code', code);
  await F.css('input[type=checkbox]', '#loginbox');
  await F.click('Sign in', '#loginbox');
  await F.until('in', () => Boolean(document.querySelector('#page')));
  await F.logout();
  await F.login('asha@example.com', PASS);
  await F.until('in without code', () => Boolean(document.querySelector('#page')));
});

await step('forgot password and reset link', async () => {
  expect(/409.*\/api\/auth\/reset/);
  await F.logout();
  await F.click('Forgot password?', '#loginbox');
  await F.fill('Email', 'asha@example.com');
  const before = mail.calls.length;
  await F.click('Send link');
  await F.see('Check your email');
  await until(() => mail.calls.length > before);
  const link = mail.calls.at(-1).body.text.match(/http\S+/)[0];
  await F.cmd('Page.navigate', { url: link });
  await F.fill('New password', PASS2);
  await F.click('Save and sign in');
  await F.until('in', () => Boolean(document.querySelector('#page')));
  await F.logout();
  await F.cmd('Page.navigate', { url: link });
  await F.fill('New password', PASS);
  await F.click('Save and sign in');
  await F.click('Send a new link');
  await F.see('Send link');
});

await F.close();
await fresh.app.close();
await mail.close();
await meta.close();

await step('no console or security policy errors', () => assert.deepEqual(browser.errors, []));
await browser.close();
console.log(`\n${passed} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
