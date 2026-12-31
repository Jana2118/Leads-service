import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseEnvFile(file) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 1) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}

function asBool(name, value, fallback) {
  if (value == null || value === '') return fallback;
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  throw new Error(`${name} must be true or false`);
}

function asPort(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error('PORT must be a number from 1 to 65535');
  return n;
}

function asUrl(name, value) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`${name} must be an address such as https://portal.example.com`); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`${name} must start with https:// or http://`);
  return value.replace(/\/+$/, '');
}

function findWebDir() {
  for (const dir of [path.join(ROOT, 'public'), path.join(ROOT, '..', 'Frontend', 'dist')]) {
    if (fs.existsSync(path.join(dir, 'index.html'))) return dir;
  }
  return '';
}

export function loadConfig(overrides = {}) {
  const fileEnv = parseEnvFile(path.join(ROOT, '.env'));
  const env = { ...fileEnv, ...process.env, ...overrides.env };
  const get = (name, fallback = '') => String(env[name] ?? '').trim() || fallback;

  const port = asPort(overrides.port ?? get('PORT', '8080'));
  const host = String(overrides.host ?? get('HOST', '0.0.0.0')).trim();
  const siteUrl = asUrl('SITE_URL', get('SITE_URL', 'http://localhost:8080'));
  const https = siteUrl.startsWith('https://');
  const allowedIps = String(overrides.allowedIps ?? get('ALLOWED_IPS', 'private')).trim();
  const trustProxy = String(overrides.trustProxy ?? get('TRUST_PROXY')).trim();
  if (trustProxy && !net.isIP(trustProxy)) throw new Error('TRUST_PROXY must be one IP address, such as 127.0.0.1');
  const cookieSecure = asBool('COOKIE_SECURE', overrides.cookieSecure ?? env.COOKIE_SECURE, false);
  const privacyUrl = get('PRIVACY_URL') ? asUrl('PRIVACY_URL', get('PRIVACY_URL')) : '';
  const emailApiKey = get('EMAIL_API_KEY');
  const emailFrom = get('EMAIL_FROM');

  if (https) {
    const fix = [];
    if (!cookieSecure) fix.push('set COOKIE_SECURE=true');
    if (host !== '127.0.0.1') fix.push('set HOST=127.0.0.1');
    if (!trustProxy) fix.push('set TRUST_PROXY=127.0.0.1');
    if (!emailApiKey) fix.push('fill in EMAIL_API_KEY');
    if (!emailFrom) fix.push('fill in EMAIL_FROM');
    if (fix.length) throw new Error(`SITE_URL uses https, so please correct these settings: ${fix.join('; ')}.`);
  }

  const dataDir = overrides.dataDir || get('DATA_DIR') || path.join(os.homedir(), 'ileads-portal-data');
  const backupDir = String(overrides.backupDir ?? get('BACKUP_DIR')).trim() || path.join(dataDir, 'backups');
  const memory = Boolean(overrides.memory);

  if (!memory) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.accessSync(dataDir, fs.constants.W_OK);
    } catch {
      throw new Error(`Cannot write to the data folder: ${dataDir}`);
    }
  }

  return {
    siteUrl,
    https,
    port,
    host,
    allowedIps,
    trustProxy,
    cookieSecure,
    dataDir,
    backupDir,
    privacyUrl,
    memory,
    dbFile: memory ? ':memory:' : path.join(dataDir, 'ileads.db'),
    webDir: overrides.webDir ?? findWebDir(),
    scheduler: overrides.scheduler ?? false,
    logDir: overrides.logDir || '',
    quiet: Boolean(overrides.quiet),
    sendPause: overrides.sendPause ?? 250,
    emailApiKey,
    emailFrom,
    emailApiUrl: asUrl('EMAIL_API_URL', get('EMAIL_API_URL', 'https://api.resend.com')),
    waToken: get('WA_TOKEN'),
    waPhoneNumberId: get('WA_PHONE_NUMBER_ID'),
    waAppSecret: get('WA_APP_SECRET'),
    waVerifyToken: get('WA_VERIFY_TOKEN'),
    waApiVersion: get('WA_API_VERSION', 'v27.0'),
    waLanguage: get('WA_LANGUAGE', 'en'),
    waApiUrl: asUrl('WA_API_URL', get('WA_API_URL', 'https://graph.facebook.com')),
  };
}
