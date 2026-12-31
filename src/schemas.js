import { APPT_TYPES, LEAD_FIELDS, MAX_STEP, PAY, STATUS, TEMPS, VISIT_CHOICES } from './constants.js';

const str = (maxLength = 160) => ({ type: 'string', maxLength });
const S = str();
const LONG = str(2000);
const NOTE = str(1000);
const LINK = str(1000);
const ID = str(40);
const PASS = str(500);
const BOOL = { type: 'boolean' };
const REV = { type: 'integer', minimum: 0 };
const TIME = { type: 'number', minimum: 0, maximum: 8.64e15 };
const MAYBE_TIME = { type: ['number', 'null'], minimum: 0, maximum: 8.64e15 };
const MONEY = { type: 'number', minimum: 0, maximum: 1e13 };
const STEP = { type: ['integer', 'null'], minimum: 1, maximum: MAX_STEP };
const oneOf = list => ({ type: 'string', enum: Array.isArray(list) ? list : Object.keys(list) });
const VISITS = oneOf(VISIT_CHOICES);
const arr = (items, maxItems) => ({ type: 'array', items, maxItems });
const int = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const HM = { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' };
const TO = oneOf(['owner', 'admin', 'both']);

const lead = Object.fromEntries(LEAD_FIELDS.map(k => [k, S]));
Object.assign(lead, { req: LONG, notes: LONG, tags: arr(str(40), 20), owner: ID, salesId: ID });

const appt = {
  type: oneOf(APPT_TYPES), start: TIME, dur: int(1, 1440), owner: ID, location: str(500), mapLink: LINK, meetLink: LINK,
  contact: S, contactPhone: S, agenda: LONG, carry: arr(S, 30), remCust: BOOL, remStaff: BOOL, notes: LONG,
};

const COLS = ['name', 'phone', 'alt', 'email', 'type', 'company', 'address', 'area', 'city', 'pin', 'service', 'size', 'budget', 'timeline', 'source', 'campaign', 'temp', 'owner', 'lang', 'bestTime', 'req', 'notes'];
// Cells from files may be longer than allowed; the import cuts them.
const row = Object.fromEntries(COLS.map(k => [k, str(20000)]));

const user = { name: S, email: S, phone: S, role: S, target: MONEY, password: PASS };
const service = { name: S, desc: LONG, unit: S, rate: MONEY, gst: { type: 'number', minimum: 0, maximum: 100 } };
const IDS = arr(ID, 500);

export const schemas = {
  setup: obj({ code: S, name: S, email: S, phone: S, password: PASS, companyName: S }, ['code', 'name', 'email', 'phone', 'password', 'companyName']),
  login: obj({ email: S, password: PASS }, ['email', 'password']),
  code: obj({ ticket: S, code: str(20), remember: BOOL }, ['ticket', 'code']),
  forgot: obj({ email: S }, ['email']),
  reset: obj({ token: S, password: PASS }, ['token', 'password']),
  password: obj({ current: PASS, next: PASS }, ['current', 'next']),
  empty: obj({}),

  addUser: obj(user, ['name', 'email', 'phone', 'role', 'password']),
  editUser: obj({ ...user, active: BOOL, reassignTo: ID }),

  dup: obj({ phone: S, exceptId: { type: ['string', 'null'], maxLength: 40 } }, ['phone']),
  addLead: obj({ ...lead, next: MAYBE_TIME }),
  editLead: obj({ rev: REV, set: obj(lead) }, ['rev', 'set']),
  status: obj({ rev: REV, to: oneOf(STATUS), step: STEP, visits: VISITS }, ['rev', 'to']),
  detail: obj({ token: ID, kind: oneOf(['reason', 'outcome', 'payment', 'visits']), value: S }, ['token', 'kind', 'value']),
  undo: obj({ token: ID }, ['token']),
  update: obj({
    rev: REV, status: oneOf(STATUS), step: STEP, reason: S, competitor: S, outcome: S,
    dealValue: { type: ['number', 'null'], minimum: 0, maximum: 1e13 }, budget: S, timeline: S, next: MAYBE_TIME, note: NOTE, visits: VISITS,
  }, ['rev', 'status']),
  bulkStatus: obj({ ids: IDS, to: oneOf(STATUS), visits: VISITS }, ['ids', 'to']),
  bulkPass: obj({ ids: IDS, to: ID }, ['ids', 'to']),
  note: obj({ note: NOTE }, ['note']),
  to: obj({ to: ID }, ['to']),
  temp: obj({ temp: oneOf(TEMPS) }, ['temp']),
  value: obj({ rev: REV, value: MONEY }, ['rev', 'value']),
  payment: obj({ rev: REV, finalValue: MONEY, payment: oneOf(PAY), received: MONEY, invoice: S, note: NOTE }, ['rev', 'finalValue', 'payment']),

  book: obj({ leadId: ID, ...appt, extraNote: NOTE }, ['leadId', 'type', 'start', 'dur', 'owner']),
  editAppt: obj({ rev: REV, set: obj(appt) }, ['rev', 'set']),
  close: obj({ rev: REV, status: oneOf(['noshow', 'cancelled']) }, ['rev', 'status']),
  complete: obj({ rev: REV, outcome: NOTE, next: oneOf(['quoted', 'hot', 'notint']), visits: VISITS }, ['rev', 'next']),

  task: obj({ title: S, leadId: ID, to: ID, due: MAYBE_TIME }, ['title', 'to']),
  done: obj({ done: BOOL }, ['done']),

  import: obj({
    name: S, kind: S,
    opts: obj({ dup: oneOf(['skip', 'update', 'import']), assign: oneOf(['rr', 'user', 'file']), user: ID }),
    rows: arr(obj({ ...row, _act: oneOf(['import', 'skip', 'junk']) }), 5000),
  }, ['rows']),
  editImport: obj({ rows: arr(obj({ ...row, _id: ID }, ['_id']), 5000) }, ['rows']),
  sheet: obj({ name: S, url: LINK, rows: int(0, 1e7), on: BOOL }, ['name', 'url']),
  editSheet: obj({ on: BOOL, last: MAYBE_TIME, rows: int(0, 1e7) }),

  service: obj(service),
  company: obj({ name: S, address: str(500), phone: S, email: S, gstin: S }),
  email: obj({
    on: BOOL, to: arr(S, 50), day: int(1, 31), time: HM, csv: BOOL,
    parts: obj(Object.fromEntries(['summary', 'stages', 'conversions', 'lost', 'team', 'leads'].map(k => [k, BOOL]))),
  }),

  waSettings: obj({ start: HM, end: HM, days: arr(int(0, 6), 7) }),
  waStage: obj({ on: BOOL, freq: oneOf(['instant', 'times', 'daily', 'weekly', 'monthly']), times: int(1, 12), time: HM, wday: int(0, 6), mday: int(1, 28), to: TO }),
  reminder: obj({ name: S, status: oneOf(STATUS), when: { type: 'number' }, unit: str(40), to: TO }, ['name', 'status', 'when', 'unit', 'to']),
  editReminder: obj({ on: BOOL, when: { type: 'number' }, to: TO, cust: BOOL }),
};

export function validationError(errors) {
  const e = errors[0] || {};
  const field = e.params?.missingProperty || e.instancePath.split('/').filter(Boolean).pop() || '';
  let text = 'Check this field';
  if (e.keyword === 'required') text = 'This is required';
  else if (e.keyword === 'maxLength') text = `Use at most ${e.params.limit} characters`;
  else if (e.keyword === 'maxItems') text = `At most ${e.params.limit} are allowed`;
  else if (e.keyword === 'enum') text = 'Choose one of the options';
  else if (e.keyword === 'minimum' || e.keyword === 'maximum') text = 'This number is out of range';
  if (!field) return { error: { code: 'invalid', message: 'This request is not valid' } };
  return { error: { code: 'invalid', message: 'Check the marked fields', fields: { [field]: text } } };
}
