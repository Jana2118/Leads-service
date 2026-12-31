import net from 'node:net';
import os from 'node:os';

export function normalizeIp(ip) {
  let v = String(ip || '').trim().toLowerCase().replace(/%.*$/, '');
  if (v.startsWith('::ffff:') && net.isIPv4(v.slice(7))) v = v.slice(7);
  if (v === '::1') return '127.0.0.1';
  return v;
}

const family = ip => (net.isIPv4(ip) ? 'ipv4' : 'ipv6');

function addRule(list, text) {
  const [base, bitsText, extra] = text.split('/');
  const kind = net.isIP(base);
  if (!kind || extra !== undefined) throw new Error(`ALLOWED_IPS has a bad address: ${text}`);
  if (bitsText === undefined) {
    const ip = normalizeIp(base);
    list.addAddress(ip, family(ip));
    return;
  }
  const bits = Number(bitsText);
  if (!/^\d+$/.test(bitsText) || bits > (kind === 4 ? 32 : 128)) throw new Error(`ALLOWED_IPS has a bad range: ${text}`);
  list.addSubnet(base, bits, family(base));
}

export function parseAllowedIps(spec) {
  const text = String(spec).trim();
  if (text.toLowerCase() === 'any') return { any: true };
  const list = new net.BlockList();
  const rules = text === 'private'
    ? ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7', 'fe80::/10']
    : text.split(',').map(s => s.trim()).filter(Boolean);
  if (!rules.length) throw new Error('ALLOWED_IPS is empty');
  for (const rule of rules) addRule(list, rule);
  return { any: false, list };
}

const LOCAL = new Set(['127.0.0.1']);
for (const items of Object.values(os.networkInterfaces())) for (const item of items || []) LOCAL.add(normalizeIp(item.address));

export function connectionIp(req) {
  return normalizeIp(req.raw?.socket?.remoteAddress || req.ip);
}

/* Only the last address was added by our own proxy */
export function clientIp(req, trustProxy) {
  const conn = connectionIp(req);
  if (trustProxy && conn === normalizeIp(trustProxy)) {
    const fwd = req.headers['x-forwarded-for'];
    if (fwd) {
      const last = normalizeIp([].concat(fwd).join(',').split(',').pop());
      return net.isIP(last) ? last : 'unknown';
    }
  }
  return conn;
}

export function ipAllowed(ip, rules) {
  if (rules.any) return true;
  const addr = normalizeIp(ip);
  if (LOCAL.has(addr)) return true;
  return Boolean(net.isIP(addr)) && rules.list.check(addr, family(addr));
}

/* For limits, one IPv6 /64 counts as one visitor */
export function limitKey(ip) {
  if (!net.isIPv6(ip)) return ip;
  const full = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  const [head, tail] = full.split('::');
  const a = head ? head.split(':') : [];
  const b = tail ? tail.split(':') : [];
  const groups = tail === undefined ? a : [...a, ...Array(8 - a.length - b.length).fill('0'), ...b];
  return groups.slice(0, 4).join(':') + '::/64';
}
