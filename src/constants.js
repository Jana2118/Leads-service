export const STAGES = {
  new: { label: 'New Leads', color: '#5B7C99', icon: 'inbox', desc: 'Fresh leads waiting for the first call.' },
  unq: { label: 'Unqualified', color: '#7C93A3', icon: 'xcircle', desc: 'No response, not interested, to try again, or junk.' },
  pro: { label: 'Prospects', color: '#1A6EAE', icon: 'usercheck', desc: 'Spoke to the lead — interested, asked for a callback, or on hold.' },
  opp: { label: 'Opportunities', color: '#1878B4', icon: 'flame', desc: 'Hot leads ready to move, and booked appointments.' },
  pipe: { label: 'Pipeline', color: '#148A66', icon: 'layers', desc: 'Quotation shared and follow-ups in progress.' },
  won: { label: 'Conversion', color: '#0F6B94', icon: 'trophy', desc: 'Deals closed and won.' },
};
export const STATUS = {
  new: { label: 'New', stage: 'new', color: '#5B7C99', hint: 'Not called yet' },
  rnr: { label: 'RNR', stage: 'unq', color: '#5B7C99', hint: 'Ring, no response' },
  notint: { label: 'Not Interested', stage: 'unq', color: '#8A5A42', hint: 'Said no — reason recorded' },
  reattempt: { label: 'Re-attempt', stage: 'unq', color: '#3D6F90', hint: 'Try again at a set time' },
  junk: { label: 'Junk', stage: 'unq', color: '#3A4E5C', hint: 'Invalid, fake, duplicate or out of area' },
  interested: { label: 'Interested', stage: 'pro', color: '#1A6EAE', hint: 'Wants details' },
  callback: { label: 'Callback', stage: 'pro', color: '#1878B4', hint: 'Asked for a call at a set time' },
  hold: { label: 'Hold', stage: 'pro', color: '#4A6784', hint: 'Paused until a date' },
  hot: { label: 'Hot Lead', stage: 'opp', color: '#146A9A', hint: 'Ready to move this month' },
  appt: { label: 'Appointment', stage: 'opp', color: '#1878A0', hint: 'Meeting or site visit booked' },
  quoted: { label: 'Quotation Shared', stage: 'pipe', color: '#148A66', hint: 'Quote sent to the lead' },
  followup: { label: 'Follow-up', stage: 'pipe', color: '#0E7A56', hint: 'Chasing a decision on the quote' },
  won: { label: 'Converted', stage: 'won', color: '#0F6B94', hint: 'Deal won' },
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
  cold: { label: 'Cold', color: '#1AAE78', meaning: 'Low intent · no rush' },
};
export const SOURCES = [
  'Website', 'Meta Lead Ads', 'Google Ads', 'Google Sheets', 'IndiaMART', 'Justdial', 'WhatsApp', 'Referral',
  'Walk-in', 'Direct call', 'Exhibition', 'LinkedIn', 'Instagram / Messenger', 'Google Business Profile',
  'TradeIndia', 'Sulekha', 'ExportersIndia', 'Email', 'API',
];
export const PAY = { advance: 'Advance received', full: 'Fully paid', pending: 'Payment pending' };
export const APPT_TYPES = {
  site: { label: 'Site visit', color: '#1878B4' },
  office: { label: 'Office meeting', color: '#1A6EAE' },
  video: { label: 'Video call', color: '#148A66' },
  phone: { label: 'Phone call', color: '#2E8FCF' },
  demo: { label: 'Product demo', color: '#1AAE78' },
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
