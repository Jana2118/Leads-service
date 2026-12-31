export const STAGES = {
  new: { label: 'New Leads', color: '#5B6B7A', icon: 'inbox', desc: 'Fresh leads waiting for the first call.' },
  unq: { label: 'Unqualified', color: '#7C8693', icon: 'xcircle', desc: 'No response, not interested, to try again, or junk.' },
  pro: { label: 'Prospects', color: '#2F6BDB', icon: 'usercheck', desc: 'Spoke to the lead — interested, asked for a callback, or on hold.' },
  opp: { label: 'Opportunities', color: '#6E4BD8', icon: 'flame', desc: 'Hot leads ready to move, and booked appointments.' },
  pipe: { label: 'Pipeline', color: '#B23A8A', icon: 'layers', desc: 'Quotation shared and follow-ups in progress.' },
  won: { label: 'Conversion', color: '#0F6B5C', icon: 'trophy', desc: 'Deals closed and won.' },
};
export const STATUS = {
  new: { label: 'New', stage: 'new', color: '#5B6B7A', hint: 'Not called yet' },
  rnr: { label: 'RNR', stage: 'unq', color: '#5B6B7A', hint: 'Ring, no response' },
  notint: { label: 'Not Interested', stage: 'unq', color: '#9A5B3F', hint: 'Said no — reason recorded' },
  reattempt: { label: 'Re-attempt', stage: 'unq', color: '#4F7A99', hint: 'Try again at a set time' },
  junk: { label: 'Junk', stage: 'unq', color: '#3F4A57', hint: 'Invalid, fake, duplicate or out of area' },
  interested: { label: 'Interested', stage: 'pro', color: '#2F6BDB', hint: 'Wants details' },
  callback: { label: 'Callback', stage: 'pro', color: '#1F86C7', hint: 'Asked for a call at a set time' },
  hold: { label: 'Hold', stage: 'pro', color: '#5A6FB0', hint: 'Paused until a date' },
  hot: { label: 'Hot Lead', stage: 'opp', color: '#6E4BD8', hint: 'Ready to move this month' },
  appt: { label: 'Appointment', stage: 'opp', color: '#8A4FD0', hint: 'Meeting or site visit booked' },
  quoted: { label: 'Quotation Shared', stage: 'pipe', color: '#B23A8A', hint: 'Quote sent to the lead' },
  followup: { label: 'Follow-up', stage: 'pipe', color: '#C2477A', hint: 'Chasing a decision on the quote' },
  won: { label: 'Converted', stage: 'won', color: '#0F6B5C', hint: 'Deal won' },
};
export const GROUPS = {
  new: ['new'],
  unq: ['rnr', 'notint', 'reattempt', 'junk'],
  pro: ['interested', 'callback', 'hold'],
  opp: ['hot', 'appt'],
  pipe: ['quoted', 'followup'],
  won: ['won'],
};
export const TEMPS = {
  hot: { label: 'Hot', color: '#E03131', meaning: 'Ready to buy · act today' },
  warm: { label: 'Warm', color: '#EE6A12', meaning: 'Interested · follow up this week' },
  cool: { label: 'Cool', color: '#D9A200', meaning: 'Slow · keep in touch' },
  cold: { label: 'Cold', color: '#2B9348', meaning: 'Low intent · no rush' },
};
export const SOURCES = [
  'Website', 'Meta Lead Ads', 'Google Ads', 'Google Sheets', 'IndiaMART', 'Justdial', 'WhatsApp', 'Referral',
  'Walk-in', 'Direct call', 'Exhibition', 'LinkedIn', 'Instagram / Messenger', 'Google Business Profile',
  'TradeIndia', 'Sulekha', 'ExportersIndia', 'Email', 'API',
];
export const PAY = { advance: 'Advance received', full: 'Fully paid', pending: 'Payment pending' };
export const APPT_TYPES = {
  site: { label: 'Site visit', color: '#6E4BD8' },
  office: { label: 'Office meeting', color: '#2F6BDB' },
  video: { label: 'Video call', color: '#0E8A9A' },
  phone: { label: 'Phone call', color: '#B23A8A' },
  demo: { label: 'Product demo', color: '#EE6A12' },
};
export const APPT_ST = {
  scheduled: { label: 'Scheduled', cls: 'info' },
  completed: { label: 'Completed', cls: 'ok' },
  rescheduled: { label: 'Rescheduled', cls: 'warn' },
  noshow: { label: 'No-show', cls: 'bad' },
  cancelled: { label: 'Cancelled', cls: 'gray' },
};
export const EMP_ST = ['new', 'rnr', 'notint', 'reattempt', 'junk', 'interested', 'callback', 'hold', 'hot', 'appt'];
export const SALES_ST = ['hot', 'appt', 'quoted', 'followup', 'won', 'hold', 'notint'];
export const MAX_STEP = 8;
export const VISIT_CHOICES = ['keep', 'completed', 'cancelled'];
export const CLOSED = ['won', 'notint', 'junk'];
export const KEEP_REASON = ['notint', 'junk', 'reattempt', 'hold'];
export const LEAD_FIELDS = [
  'name', 'phone', 'alt', 'wa', 'email', 'lang', 'bestTime', 'type', 'company', 'designation', 'address', 'area',
  'city', 'state', 'pin', 'service', 'size', 'req', 'budget', 'timeline', 'decision', 'source', 'campaign', 'tags',
  'notes', 'temp',
];

for (const list of [STAGES, STATUS, GROUPS, TEMPS, PAY, APPT_TYPES, APPT_ST]) Object.setPrototypeOf(list, null);
