export const MAX_TEXT = 1024;

export const TEMPLATES = {
  ileads_test: 'This is a test message from I Leads, sent by {{1}} on {{2}}. WhatsApp alerts are working, and you will get lead updates and reminders on this number.',
  ileads_new_lead: 'A new lead has been assigned to you in I Leads.\nCustomer: {{1}}\nPhone: {{2}}\nNeeds: {{3}}\nCity: {{4}}\nSource: {{5}}\nPlease call by {{6}} and then update the status in the portal.',
  ileads_new_leads: 'New leads have been assigned to you in I Leads.\nNumber of new leads: {{1}}\nThey came from: {{2}}\nThe first ones are: {{3}}\nPlease make the first call within 30 minutes and update each lead in the portal.',
  ileads_lead_update: 'The status of a lead has changed in I Leads.\nLead: {{1}}\nOld status: {{2}}\nCurrent status: {{3}}\nWhat happened: {{4}}\nNext action: {{5}}\nOwner: {{6}}\nUpdated by: {{7}}\nOpen the portal to see the full history.',
  ileads_rollup: 'Here is your lead update from I Leads.\nStage: {{1}}\nPeriod: {{2}}\nNumber of changes: {{3}}\nChanges: {{4}}\nOpen the portal to see every lead in detail.',
  ileads_summary: 'Here is the lead summary from I Leads for {{1}}.\nNew leads: {{2}}\nUnqualified: {{3}}\nProspects: {{4}}\nOpportunities: {{5}}\nPipeline: {{6}}\nWon in this period: {{7}}\nOpen the portal to see the details.',
  ileads_reminder: 'This is a reminder from I Leads.\nReminder: {{1}}\nLead: {{2}}\nPhone: {{3}}\nWhen: {{4}}\nCurrent status: {{5}}\nLast update: {{6}}\nPlease update the lead in the portal after you act on it.',
  ileads_visit_staff: 'This is an appointment reminder from I Leads.\nAppointment: {{1}}\nCustomer: {{2}}\nPhone: {{3}}\nWhen: {{4}}\nPlace: {{5}}\nThings to carry: {{6}}\nPlease mark the appointment as completed in the portal afterwards.',
  ileads_visit_customer: 'Hello {{1}}, this is a reminder from {{2}} about your appointment.\nAppointment: {{3}}\nWhen: {{4}}\nPlace: {{5}}\nOur team member: {{6}}\nTo change the time, please call us on {{7}}. Thank you.',
  ileads_overdue_tasks: 'Here are the overdue tasks in I Leads for {{1}}.\nNumber of overdue tasks: {{2}}\nTasks: {{3}}\nPlease open the portal to finish them or pass them on.',
};

export const paramCount = name => new Set(TEMPLATES[name].match(/\{\{\d+\}\}/g)).size;

export function clean(value) {
  const text = String(value ?? '')
    .replace(/\s*[\r\n\t]+\s*/g, ' · ')
    .replace(/ {2,}/g, ' ')
    .replace(/^( · )+|( · )+$/g, '')
    .trim();
  return text || '—';
}

const cut = (s, n) => (s.length <= n ? s : s.slice(0, Math.max(1, n - 1)).trimEnd() + '…');
const fixedLength = name => TEMPLATES[name].replace(/\{\{\d+\}\}/g, '').length;
const fill = (name, values) => TEMPLATES[name].replace(/\{\{(\d+)\}\}/g, (_, i) => values[i - 1]);

/* A value given as { list: [...] } is shortened with "and n more" */
export function buildMessage(name, raw) {
  if (raw.length !== paramCount(name)) throw new Error(`Wrong number of values for ${name}`);
  const room = MAX_TEXT - fixedLength(name);
  const listAt = raw.findIndex(v => v && Array.isArray(v.list));
  const values = raw.map((v, i) => (i === listAt ? '' : clean(v)));

  let budget = listAt >= 0 ? Math.floor(room / 3) : room;
  if (values.reduce((n, v) => n + v.length, 0) > budget) {
    // Short values stay whole; the long ones share what is left.
    const order = values.map((v, i) => i).filter(i => i !== listAt).sort((a, b) => values[a].length - values[b].length);
    order.forEach((i, k) => {
      values[i] = cut(values[i], Math.floor(budget / (order.length - k)));
      budget -= values[i].length;
    });
  }
  if (listAt >= 0) {
    const left = room - values.reduce((n, v) => n + v.length, 0);
    const items = raw[listAt].list.map(clean);
    const total = raw[listAt].total ?? items.length;
    const sep = '; ';
    const more = n => (n > 0 ? ` and ${n} more` : '');
    let text = '';
    let used = 0;
    for (const item of items) {
      const next = text ? text + sep + item : item;
      if (next.length + more(total - used - 1).length > left) break;
      text = next;
      used++;
    }
    if (!used && items.length) {
      text = cut(items[0], left - more(total - 1).length);
      used = 1;
    }
    values[listAt] = clean(text + more(total - used));
  }
  return { template: name, params: values, text: fill(name, values) };
}
