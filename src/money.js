export function estValue(lead, service) {
  const s = service || { rate: 0, gst: 0, unit: '' };
  const n = parseFloat((String(lead.size || '').match(/[\d.]+/) || [])[0]) || 1;
  return Math.round(((s.rate || 0) * (s.unit === '100 LPD' ? n / 100 : n) * (1 + (s.gst || 0) / 100)) / 1000) * 1000;
}

export function dealVal(lead, service) {
  return (lead.status === 'won' && lead.finalValue) || lead.dealValue || lead.expValue || estValue(lead, service);
}

export function isEst(lead) {
  return !((lead.status === 'won' && lead.finalValue) || lead.dealValue || lead.expValue);
}
