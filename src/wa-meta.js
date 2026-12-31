import { createHmac, timingSafeEqual } from 'node:crypto';
import { now } from './clock.js';
import { bumpRev, getMeta, getSetting, setMeta, setSetting, withTx } from './db.js';
import { fmtPhone, MIN, phone10 } from './format.js';
import { waConfigured } from './wa-queue.js';

const RETRY_CODES = new Set([1, 2, 4, 80007, 130429, 131000, 131016, 131056, 131057, 133004, 2494100]);
const STOP_CODES = new Set([190, 3, 10, 200, 368, 131031]);
export const RETRY_WAITS = [1, 5, 15, 60].map(m => m * MIN);
const EARLY_MS = 10 * MIN;

const PLAIN = {
  190: 'The WhatsApp access token no longer works. Put a new one on the server',
  3: 'The server has no permission to send WhatsApp messages',
  10: 'The server has no permission to send WhatsApp messages',
  200: 'The server has no permission to send WhatsApp messages',
  368: 'Meta has blocked this WhatsApp account',
  131031: 'Meta has blocked this WhatsApp account',
  131026: 'This number cannot receive the message. It may not use WhatsApp',
  131042: 'Meta reports a payment problem on the WhatsApp account',
  131047: 'More than 24 hours have passed since this person wrote',
  131049: 'Meta held this message back to limit messages to this person',
  131050: 'This person has stopped these messages',
  132000: 'The template at Meta does not match the number of values',
  132001: 'This template is missing at Meta or not approved in this language',
  132005: 'The message is too long for the template',
  132007: 'Meta refused the content of this template',
  132012: 'A value does not fit the template at Meta',
  132015: 'Meta has paused this template',
  132016: 'Meta has turned off this template',
  100: 'Meta refused the request. Check the WhatsApp settings',
};

export function plainError(code, fallback = '') {
  const n = Number(code);
  if (PLAIN[n]) return `${PLAIN[n]} (${n})`;
  if (RETRY_CODES.has(n)) return `WhatsApp was busy or unavailable (${n})`;
  const text = String(fallback || 'WhatsApp refused the message').slice(0, 200);
  return n ? `${text} (${n})` : text;
}

export function setConnection(db, connected, error = '', number) {
  const wa = getSetting(db, 'wa');
  setMeta(db, 'wa_last_error', error);
  const nextNumber = number ?? wa.number;
  if (wa.connected === connected && wa.number === nextNumber) return;
  setSetting(db, 'wa', { ...wa, connected, number: nextNumber }, bumpRev(db));
}

async function metaCall(config, path, body) {
  let res;
  let json = {};
  try {
    res = await fetch(`${config.waApiUrl}/${config.waApiVersion}/${encodeURIComponent(config.waPhoneNumberId)}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${config.waToken}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    json = await res.json().catch(() => ({}));
  } catch {
    return { ok: false, retry: true, error: 'Could not reach WhatsApp' };
  }
  if (res.ok && !json?.error) return { ok: true, json };
  const code = Number(json?.error?.code) || 0;
  const raw = String(json?.error?.error_data?.details || json?.error?.message || '').split(config.waToken).join('[hidden]');
  const error = code ? plainError(code, raw) : `WhatsApp answered with an error (HTTP ${res.status})`;
  if (STOP_CODES.has(code)) return { ok: false, stop: true, code, error };
  return { ok: false, retry: res.status >= 500 || RETRY_CODES.has(code), code, error };
}

export async function checkConnection(db, config, log) {
  if (!waConfigured(config)) {
    withTx(db, () => setConnection(db, false, '', ''));
    return;
  }
  const r = await metaCall(config, '?fields=display_phone_number');
  withTx(db, () => {
    if (r.ok) setConnection(db, true, '', fmtPhone(r.json.display_phone_number) || String(r.json.display_phone_number || ''));
    else setConnection(db, false, r.error);
  });
  if (!r.ok) log.warn(`WhatsApp check failed${r.code ? ` with code ${r.code}` : ''}`);
}

export async function sendTemplate(config, phone, { template, params }) {
  const r = await metaCall(config, '/messages', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: '+91' + phone10(phone),
    type: 'template',
    template: {
      name: template,
      language: { code: config.waLanguage },
      components: [{ type: 'body', parameters: params.map(text => ({ type: 'text', text })) }],
    },
  });
  if (!r.ok) return r;
  const id = r.json?.messages?.[0]?.id;
  return id ? { ok: true, id } : { ok: false, error: 'WhatsApp gave an answer without a message id' };
}

/* ---------- Delivery reports ---------- */
const RANK = { Queued: 0, Sent: 1, Delivered: 2, Read: 3 };
const MAP = { sent: 'Sent', delivered: 'Delivered', read: 'Read', played: 'Read', failed: 'Failed' };

function moves(from, to) {
  if (!(from in RANK)) return false;
  if (to === 'Failed') return RANK[from] <= 1;
  return RANK[to] > RANK[from];
}

function applyReport(db, msg, status, error) {
  if (!moves(msg.status, status)) return;
  db.prepare('UPDATE wa_messages SET status = ?, error = ?, rev = ? WHERE id = ?').run(status, status === 'Failed' ? error : '', bumpRev(db), msg.id);
}

export function signatureOk(secret, raw, header) {
  const m = /^sha256=([0-9a-fA-F]{64})$/.exec(String(header || ''));
  if (!m) return false;
  return timingSafeEqual(createHmac('sha256', secret).update(raw).digest(), Buffer.from(m[1], 'hex'));
}

const list = v => (Array.isArray(v) ? v : []);

export function takeReports(db, config, body) {
  withTx(db, () => {
    db.prepare('DELETE FROM wa_early_reports WHERE at < ?').run(now() - EARLY_MS);
    for (const entry of list(body?.entry)) {
      for (const change of list(entry?.changes)) {
        const value = change?.value;
        if (change?.field !== 'messages' || !config.waPhoneNumberId || String(value?.metadata?.phone_number_id) !== config.waPhoneNumberId) continue;
        for (const s of list(value.statuses)) {
          const status = Object.hasOwn(MAP, String(s?.status)) ? MAP[s.status] : '';
          if (!status || typeof s.id !== 'string') continue;
          const e = list(s.errors)[0];
          const error = status === 'Failed' ? plainError(e?.code, e?.error_data?.details || e?.title || 'WhatsApp could not deliver this message') : '';
          setMeta(db, 'wa_last_report', now());
          const msg = db.prepare('SELECT id, status FROM wa_messages WHERE meta_id = ?').get(s.id);
          if (msg) applyReport(db, msg, status, error);
          else db.prepare('INSERT INTO wa_early_reports (meta_id, status, error, at) VALUES (?, ?, ?, ?)').run(s.id, status, error, now());
        }
      }
    }
  });
}

function saveSent(db, id, metaId) {
  db.prepare("UPDATE wa_messages SET status = 'Sent', error = '', meta_id = ?, sending = 0, at = ?, rev = ? WHERE id = ?").run(metaId, now(), bumpRev(db), id);
  for (const r of db.prepare('SELECT * FROM wa_early_reports WHERE meta_id = ? AND at >= ? ORDER BY rowid').all(metaId, now() - EARLY_MS)) {
    const msg = db.prepare('SELECT id, status FROM wa_messages WHERE id = ?').get(id);
    if (msg) applyReport(db, msg, r.status, r.error);
  }
  db.prepare('DELETE FROM wa_early_reports WHERE meta_id = ?').run(metaId);
  setConnection(db, true, '');
}

const markFailed = (db, id, error) =>
  db.prepare("UPDATE wa_messages SET status = 'Failed', error = ?, sending = 0, at = ?, rev = ? WHERE id = ?").run(error, now(), bumpRev(db), id);

/* Sends one stored message and saves the outcome */
export async function deliver(db, config, log, msg, { retry = true } = {}) {
  db.prepare('UPDATE wa_messages SET sending = 1 WHERE id = ?').run(msg.id);
  const r = await sendTemplate(config, msg.to_phone, JSON.parse(msg.payload));
  withTx(db, () => {
    if (r.ok) return saveSent(db, msg.id, r.id);
    log.warn(`WhatsApp message ${msg.id} not sent${r.code ? ` (code ${r.code})` : ''}`);
    if (r.stop) setConnection(db, false, r.error);
    else setMeta(db, 'wa_last_error', r.error);
    if (r.retry && retry && msg.attempts < RETRY_WAITS.length) {
      const at = now() + RETRY_WAITS[msg.attempts];
      db.prepare('UPDATE wa_messages SET attempts = attempts + 1, sending = 0, send_after = ?, at = ?, error = ?, rev = ? WHERE id = ?')
        .run(at, at, `Trying again: ${r.error}`, bumpRev(db), msg.id);
    } else markFailed(db, msg.id, r.error);
  });
  return r;
}

/* After a crash in the middle of sending, never risk sending twice */
export function recoverInterrupted(db) {
  withTx(db, () => {
    for (const m of db.prepare("SELECT id FROM wa_messages WHERE sending = 1 AND status = 'Queued'").all()) {
      markFailed(db, m.id, 'The server stopped while sending this message, so it may or may not have gone out');
    }
  });
}

export function waStatus(db, config) {
  const wa = getSetting(db, 'wa');
  const configured = waConfigured(config);
  return {
    configured,
    connected: configured && Boolean(wa.connected),
    number: configured ? wa.number : '',
    lastError: getMeta(db, 'wa_last_error'),
    waiting: db.prepare("SELECT COUNT(*) AS n FROM wa_messages WHERE status = 'Queued'").get().n,
    lastReport: Number(getMeta(db, 'wa_last_report')) || null,
  };
}
