import { now } from './clock.js';

export const DAY = 864e5;
export const HOUR = 36e5;
export const MIN = 6e4;

export const digits = s => String(s || '').replace(/\D/g, '');

export const phone10 = s => {
  const d = digits(s);
  return d.length > 10 ? d.slice(-10) : d;
};

export const fmtPhone = s => {
  const d = phone10(s);
  return d.length === 10 ? '+91 ' + d.slice(0, 5) + ' ' + d.slice(5) : '';
};

/* The 10 digits of an Indian phone number, or '' when it cannot be one */
export const validPhone = s => {
  const v = String(s ?? '').trim();
  if (!/^\+?[\d\s().-]+$/.test(v)) return '';
  let d = digits(v);
  if (v[0] === '+') {
    if (!d.startsWith('91')) return '';
    d = d.slice(2);
    if (d.length === 11 && d[0] === '0') d = d.slice(1);
  } else if (d.length === 11 && d[0] === '0') d = d.slice(1);
  else if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 14 && d.startsWith('0091')) d = d.slice(4);
  return /^[2-9]\d{9}$/.test(d) && !/^(\d)\1{9}$/.test(d) ? d : '';
};
/* Files from ad platforms write numbers as p:+91… */
export const importPhone = s => validPhone(String(s ?? '').trim().replace(/^p:/i, ''));
export const isPin = s => /^[1-9]\d{5}$/.test(String(s ?? '').trim());

/* Working hours come from the WhatsApp schedule */
const hm = (s, d) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s || '');
  return m ? (m[1] * 60 + +m[2]) * MIN : d * HOUR;
};
export const inWorkHours = (wa, t, dur = 0) => {
  const a = t - sod(t);
  return a >= hm(wa.start, 10) && a < hm(wa.end, 18) && a + dur * MIN <= hm(wa.end, 18);
};
/* t itself inside working hours, otherwise the same wait after the next opening */
export function workTime(wa, t, wait = 0) {
  const days = wa.days && wa.days.length ? wa.days : [0, 1, 2, 3, 4, 5, 6];
  const open = hm(wa.start, 10), close = hm(wa.end, 18);
  if (days.includes(new Date(t).getDay()) && inWorkHours(wa, t)) return t;
  for (let i = 0; i <= 7; i++) {
    const day = sod(sod(t) + i * DAY + HOUR);
    if (days.includes(new Date(day).getDay()) && day + open > t) return day + open + (close > open ? wait % (close - open) : 0);
  }
  return t;
}

export const isEmail = v => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(v || ''));

export const inr = n => '₹' + Math.round(+n || 0).toLocaleString('en-IN');

export const sod = (t = now()) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return +d;
};

export const fmtD = t => (t ? new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—');
export const fmtT = t =>
  new Date(t)
    .toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })
    .replace(/\s?am$/i, ' AM')
    .replace(/\s?pm$/i, ' PM');
export const fmtDT = t => (t ? fmtD(t) + ', ' + fmtT(t) : '—');

export const workDay = (days, hh) => {
  let t = sod() + days * DAY;
  if (days < 7 && new Date(t).getDay() === 0) t += DAY;
  return t + hh * HOUR;
};
