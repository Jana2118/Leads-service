import { fail } from './errors.js';
import { fmtPhone, isEmail, isPin, validPhone } from './format.js';
import { LEAD_FIELDS, SOURCES, TEMPS } from './constants.js';

const SHORT = 160;
const LONG = 2000;

function clip(value, max) {
  return String(value ?? '').trim().slice(0, max);
}

export function readLeadFields(db, body, { partial = false, current = null } = {}) {
  const out = {};
  const src = body || {};
  const need = key => !partial || Object.prototype.hasOwnProperty.call(src, key);
  // A value saved before these checks existed may be sent again unchanged.
  const kept = key => Boolean(current) && clip(src[key], SHORT) === String(current[key] ?? '').trim();

  if (need('name')) {
    const name = clip(src.name, SHORT);
    if (!name) fail(400, 'invalid', 'Check the marked fields', { fields: { name: 'Name is required' } });
    out.name = name;
  }
  if (need('phone')) {
    if (kept('phone')) out.phone = current.phone;
    else if (!validPhone(src.phone)) fail(400, 'invalid', 'Check the marked fields', { fields: { phone: 'Enter a valid 10-digit number' } });
    else out.phone = fmtPhone(src.phone);
  }
  if (need('city')) {
    const city = clip(src.city, SHORT);
    if (!city) fail(400, 'invalid', 'Check the marked fields', { fields: { city: 'City is required' } });
    out.city = city;
  }
  if (need('service')) {
    const service = clip(src.service, SHORT);
    if (!service || !db.prepare('SELECT id FROM services WHERE id = ?').get(service)) {
      fail(400, 'invalid', 'Check the marked fields', { fields: { service: 'Choose a service' } });
    }
    out.service = service;
  }
  if (need('source')) {
    const source = clip(src.source, SHORT);
    if (!source) fail(400, 'invalid', 'Check the marked fields', { fields: { source: 'Source is required' } });
    if (!SOURCES.includes(source) && !kept('source')) fail(400, 'invalid', 'Check the marked fields', { fields: { source: 'Choose a source from the list' } });
    out.source = source;
  }
  if (need('email') || src.email) {
    const email = clip(src.email, SHORT);
    if (email && !isEmail(email)) fail(400, 'invalid', 'Check the marked fields', { fields: { email: 'Enter a valid email' } });
    if (need('email') || email) out.email = email;
  }

  const shorts = ['alt', 'wa', 'lang', 'bestTime', 'type', 'company', 'designation', 'address', 'area', 'state', 'pin', 'size', 'budget', 'timeline', 'decision', 'campaign', 'temp'];
  for (const key of shorts) {
    if (!need(key) && src[key] == null) continue;
    if (src[key] == null && partial) continue;
    let v = clip(src[key], SHORT);
    if ((key === 'alt' || key === 'wa') && v && !kept(key)) {
      if (!validPhone(v)) fail(400, 'invalid', 'Check the marked fields', { fields: { [key]: 'Enter a valid 10-digit number' } });
      v = fmtPhone(v);
    }
    if (key === 'pin' && v && !kept(key) && !isPin(v)) fail(400, 'invalid', 'Check the marked fields', { fields: { pin: 'Enter a 6-digit PIN code' } });
    if (key === 'temp' && v && !TEMPS[v]) fail(400, 'invalid', 'Check the marked fields', { fields: { temp: 'Choose a temperature' } });
    out[key] = v;
  }
  if (need('req') || src.req != null) out.req = clip(src.req, LONG);
  if (need('notes') || src.notes != null) out.notes = clip(src.notes, LONG);
  if (need('tags') || src.tags != null) {
    const tags = Array.isArray(src.tags) ? src.tags : String(src.tags || '').split(',');
    out.tags = tags.map(t => clip(t, 40)).filter(Boolean).slice(0, 20);
  }
  if (!partial) {
    for (const key of LEAD_FIELDS) if (out[key] == null) out[key] = key === 'tags' ? [] : key === 'temp' ? 'warm' : '';
    if (!out.wa) out.wa = out.phone;
    if (!out.lang) out.lang = 'Tamil';
    if (!out.bestTime) out.bestTime = 'Any time';
    if (!out.type) out.type = 'Individual';
    if (!out.state) out.state = 'Tamil Nadu';
    if (!out.timeline) out.timeline = '1–3 months';
    if (!out.decision) out.decision = 'Yes';
    if (!out.temp) out.temp = 'warm';
  }
  return out;
}
