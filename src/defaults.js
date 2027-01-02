export const SERVICES = [
  { id: 's1', name: 'On-grid rooftop solar', desc: 'Mono PERC panels, on-grid inverter, GI structure, wiring, installation', unit: 'kW', rate: 55000, gst: 5 },
  { id: 's2', name: 'Hybrid solar system', desc: 'Panels, hybrid inverter and battery backup with installation', unit: 'kW', rate: 78000, gst: 5 },
  { id: 's3', name: 'Off-grid solar system', desc: 'Panels, off-grid inverter, batteries, installation', unit: 'kW', rate: 72000, gst: 5 },
  { id: 's4', name: 'Solar water heater', desc: 'ETC solar water heater with tank and plumbing', unit: '100 LPD', rate: 24000, gst: 5 },
  { id: 's5', name: 'Elevated mounting structure', desc: 'Raised hot-dip galvanised structure for terrace use', unit: 'kW', rate: 6500, gst: 18 },
  { id: 's6', name: 'Net-meter application & liaison', desc: 'EB application, net-meter and approvals', unit: 'Job', rate: 9500, gst: 18 },
  { id: 's7', name: 'Lithium battery bank', desc: 'LiFePO4 battery storage', unit: 'kWh', rate: 22000, gst: 18 },
  { id: 's8', name: 'Annual maintenance (AMC)', desc: '4 cleanings, inspection and inverter check per year', unit: 'Year', rate: 6500, gst: 18 },
  { id: 's9', name: 'Panel cleaning service', desc: 'Single visit wet cleaning', unit: 'Visit', rate: 1500, gst: 18 },
  { id: 's10', name: 'Commercial solar plant (EPC)', desc: 'Design, supply, installation and commissioning', unit: 'kW', rate: 45000, gst: 5 },
];

export const WA = {
  number: '',
  connected: false,
  start: '10:00',
  end: '18:00',
  days: [1, 2, 3, 4, 5, 6],
  stages: {
    new: { on: true, freq: 'instant', times: 4, time: '10:00', wday: 1, mday: 1, to: 'owner' },
    unq: { on: true, freq: 'daily', times: 1, time: '18:00', wday: 1, mday: 1, to: 'admin' },
    pro: { on: true, freq: 'times', times: 4, time: '10:00', wday: 1, mday: 1, to: 'both' },
    opp: { on: true, freq: 'times', times: 8, time: '10:00', wday: 1, mday: 1, to: 'both' },
    appt: { on: true, freq: 'instant', times: 4, time: '10:00', wday: 1, mday: 1, to: 'both' },
    pipe: { on: true, freq: 'times', times: 2, time: '10:00', wday: 1, mday: 1, to: 'both' },
    won: { on: true, freq: 'instant', times: 1, time: '10:00', wday: 1, mday: 1, to: 'admin' },
    summary: { on: true, freq: 'weekly', times: 1, time: '18:30', wday: 6, mday: 1, to: 'admin' },
  },
  reminders: [
    { id: 'r1', name: 'Callback due', when: 15, unit: 'min before', to: 'owner', on: true, cust: false, custom: false, status: '' },
    { id: 'r2', name: 'Appointment', when: 1, unit: 'day before', to: 'both', on: true, cust: true, custom: false, status: '' },
    { id: 'r3', name: 'Appointment (same day)', when: 1, unit: 'hour before', to: 'owner', on: true, cust: true, custom: false, status: '' },
    { id: 'r4', name: 'Follow-up due', when: 30, unit: 'min before', to: 'owner', on: true, cust: false, custom: false, status: '' },
    { id: 'r5', name: 'Re-attempt / RNR retry', when: 10, unit: 'min before', to: 'owner', on: true, cust: false, custom: false, status: '' },
    { id: 'r6', name: 'Hold period ends', when: 1, unit: 'day before', to: 'owner', on: true, cust: false, custom: false, status: '' },
    { id: 'r8', name: 'Hot lead not touched', when: 24, unit: 'hours after', to: 'admin', on: true, cust: false, custom: false, status: '' },
    { id: 'r9', name: 'Overdue tasks summary', when: 18, unit: "o'clock daily", to: 'admin', on: true, cust: false, custom: false, status: '' },
    { id: 'r10', name: 'Payment pending after conversion', when: 3, unit: 'days after', to: 'admin', on: false, cust: false, custom: false, status: '' },
  ],
};

export const EMAIL = {
  on: false,
  to: [],
  day: 1,
  time: '09:00',
  parts: { summary: true, stages: true, conversions: true, lost: true, team: true, leads: true },
  csv: true,
};

export const COMPANY = { name: '', address: '', phone: '', email: '', gstin: '' };

export const USER_COLORS = ['#3E9BE1', '#7BE4BB', '#1A6EAE', '#2E8FCF'];
