import { randomUUID } from 'node:crypto';

export const emailOn = config => Boolean(config.emailApiKey && config.emailFrom);

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function codeEmail(name, code) {
  return {
    kind: 'code',
    subject: 'Your I Leads sign-in code',
    text: `Hello ${name},\n\nYour sign-in code is ${code}\n\nIt works once, for 10 minutes. If you did not try to sign in, change your password.`,
    html: `<p>Hello ${esc(name)},</p><p>Your sign-in code is</p><p style="font-size:24px;font-weight:bold;letter-spacing:4px">${code}</p><p>It works once, for 10 minutes. If you did not try to sign in, change your password.</p>`,
  };
}

export function linkEmail(name, link) {
  return {
    kind: 'link',
    subject: 'Choose a new I Leads password',
    text: `Hello ${name},\n\nOpen this link to choose a new password:\n${link}\n\nIt works once, for 30 minutes. If you did not ask for it, ignore this email.`,
    html: `<p>Hello ${esc(name)},</p><p><a href="${esc(link)}">Choose a new password</a></p><p>The link works once, for 30 minutes. If you did not ask for it, ignore this email.</p>`,
  };
}

export async function sendEmail(config, log, to, mail) {
  try {
    const res = await fetch(`${config.emailApiUrl}/emails`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.emailApiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ from: config.emailFrom, to: [to], subject: mail.subject, text: mail.text, html: mail.html }),
      signal: AbortSignal.timeout(10000),
    });
    await res.arrayBuffer().catch(() => {});
    if (res.ok) return true;
    log.warn(`Email (${mail.kind}) could not be sent: HTTP ${res.status}`);
  } catch {
    log.warn(`Email (${mail.kind}) could not be sent: no answer from the email service`);
  }
  return false;
}
