# Final check against API contract 2.0

Code paths are inside `Backend/src` unless they start with `Frontend/` or `deploy/`. Tests are in `Backend/test`. "Browser" means a step in `Backend/e2e/flows.js`, run with `npm run e2e`.

| Rule | Code | Test |
| --- | --- | --- |
| 1 Formats, ids, phone numbers | `format.js`, `db.js` `nextId`, `tz.js` | contract: records have exactly the fields |
| 1.1 `X-Request-Id`, replay, 24 hours | `app.js` `findReplay`, `mutate` | repairs 1–2; step2: repeated request id; contract: sheets, services, sync limits |
| 1.1 No CORS | `app.js` | auth: https cookies and headers |
| 1.2 `{data, sync}` | `app.js` `mutate` | flows: lead, task, import and settings flows |
| 1.3 Errors, one transaction | `errors.js`, `app.js`, `db.js` `withTx` | step1, step2, flows, contract: failures |
| 1.4 Size limits | `app.js`, `schemas.js` | repairs 11; flows (note length); step3 (5,000 rows) |
| 1.5 Headers and caching | `app.js` | repairs 10; auth: https cookies and headers; flows: built files |
| 2.1 Who sees what | `access.js`, `sync.js` | step2: each role sees the right leads; contract: records |
| 2.2 Who can do what | `access.js`, each module | step2: each role; flows; contract: assignment |
| 3.1 Fixed lists | `constants.js` | step2: fixed lists |
| 3.2–3.5 Record fields | `records.js`, `defaults.js` | contract: records have exactly the fields |
| 4.1 Bootstrap | `sync.js` `bootstrap` | contract: records |
| 4.2 Changes, `gone`, `full` | `sync.js` `changes`, `touchLeadFamily` | step2: passing a lead; flows; contract: sync limits |
| 5 Health | `auth-routes.js` `health` | auth: health reports an old backup |
| 5 First setup | `auth-routes.js` | step1: setup, sign-in; Browser: first setup |
| 5 Passwords | `auth.js` `checkPasswordRule`, `hashPassword` | auth: password rule; repairs 9 |
| 5 Sessions and cookies | `auth.js` | auth: sessions end; https cookies; step1 |
| 5 Email code, remembered browser | `auth.js`, `auth-routes.js`, `email.js` | auth: code tests, remembered browser |
| 5 Forgot and reset | `auth-routes.js`, `reset-link.js` | auth: forgot, reset link, reset-link command |
| 5 Wrong-try and email limits | `auth.js` `refuseIfLimited`, `net.js` `limitKey` | repairs 4–6; auth: 50 wrong tries, email limits, IPv6 |
| 5 Only hashes stored | `auth.js`, `migrations/003.sql` | repairs 3; auth: email failure |
| 5 Proxy address | `net.js` `clientIp` | repairs 7; step1 |
| 6.1 Duplicate check | `leads.js` `duplicateCheck` | flows |
| 6.2 Add a lead | `leads.js` `addLead`, `lead-fields.js` | contract: assignment; whatsapp: new lead message |
| 6.3 Edit a lead | `leads.js` `editLead` | contract: assignment; step2: stale |
| 6.4 One-click status, deal value | `leads.js` `oneClickStatus`, `applyStatus`, `money.js` | step2: every one-click status |
| 6.5 Undo bar | `leads.js` `statusDetail`, `undoStatus` | step2: undo; flows; contract: picks |
| 6.6 Update with notes | `leads.js` `updateLead` | flows; contract: closing visits |
| 6.7 Several leads | `leads.js` `bulkStatus`, `bulkPass` | flows; contract (500 limit) |
| 6.8 Other lead actions | `leads.js` | flows; step2: passing |
| 7 Appointments | `appointments.js` | step3: booking, clash warning… |
| 8 Tasks | `tasks.js` | step3: tasks; flows |
| 9.1–9.2 Imports | `imports.js` | step3: import; contract: import options; flows |
| 9.3 Sheets | `settings.js` | contract: sheets |
| 10 Settings | `app.js` (users), `settings.js` | step1; step3; flows; contract |
| 11.1 WhatsApp calls | `wa-settings.js`, `wa-meta.js` | whatsapp: test message, settings and log |
| 11.2 Statuses | `wa-queue.js`, `wa-meta.js` | whatsapp: not set up |
| 11.3 Recipients | `wa-queue.js` `recipients` | whatsapp: instant waits for undo |
| 11.4 Stage updates | `wa-queue.js`, `wa-scheduler.js` | whatsapp: roll-up for each frequency, summary, import |
| 11.5 Reminders | `wa-scheduler.js` `makeDue` | whatsapp: reminder tests, downtime |
| 11.6 Sending, retries | `wa-meta.js` `deliver` | whatsapp: retries, network errors |
| 11.7 Delivery reports | `app.js`, `wa-meta.js` `takeReports` | whatsapp: webhook, reports only move forward, early report |
| 12 Templates | `wa-templates.js` | whatsapp: every template |
| 13 App wiring | `Frontend/src/lib/api.js`, `store/boot.js` | Browser: all steps |
| 14 Differences from the demo | `Frontend/src`, `leads.js`, `imports.js` | Browser; contract: closing visits, import options; deploy: no demo people |
| 15 One installation per company | `config.js`, `deploy/` | deploy: two separate installations |

## Missing or untested

- **The Linux scripts in `deploy/` have never run.** There is no bash on this computer, so only their block structure was checked. Use `deploy/CHECKLIST.md` on an empty server.
- Real Resend and real Meta were never called. Only local fakes were used.
- No test covers: health with an unreadable database, a failed save of a delivery report answering 500, the `played` status, the 3 MB webhook and 10 MB import limits at their exact size, expiry of a remembered browser after 30 days, pruning after 30 backups, and equal timing of `forgot`.
- Not every combination of role and action has its own test. Most Meta error codes share one code path, and only a few are tested one by one.
- In the browser, the outcome and payment picks in the undo bar were not clicked. The server side of both is tested.

## Choices where the contract is open or differs slightly

- Other users' records shown to non-admins also carry `rev`, because section 4.2 needs it for syncing.
- If the server stops in the middle of sending a WhatsApp message, that message is marked `Failed` and not sent again.
- A failed code email answers `500 server_error` with a message saying the email could not be sent.
- On the server, a daily backup counts as good only after the encrypted online copy worked. Without online storage, `/api/health` reports a problem after 48 hours.
- If `ALLOWED_IPS` is a list, Meta's delivery reports and an outside uptime monitor are blocked too.
- `remove-company.sh` keeps one last backup in `/var/backups/ileads` and leaves online copies for you to delete.
- Chrome logs one `401` for `/api/bootstrap` when a signed-out visitor opens the portal. This is expected.

## npm audit

Both `Backend` and `Frontend` report 0 vulnerabilities. The bundled SheetJS file is not checked by npm audit; it is version 0.20.3 as the contract asks.

## Before the team starts

- [ ] `https://` opens with a valid certificate, and `http://` redirects to it.
- [ ] The headers of section 1.5 are present on `/` and `/api/health` (`curl -I`).
- [ ] After 5 wrong passwords from one internet connection, that connection gets "too many tries" and a second connection can still sign in.
- [ ] An Admin on a new browser receives and uses the email code.
- [ ] "Forgot password?" delivers a link that works once.
- [ ] One real WhatsApp message reaches `Delivered` in the message log.
- [ ] A backup from the online storage is restored on another computer.
- [ ] Stopping the portal triggers the uptime alert.
