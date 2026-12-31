import './tz.js';
import './front-register.js';
import { loadConfig } from './config.js';
import { buildApp } from './app.js';
import { fillDemo } from './demo-data.js';

async function main() {
  // The demo never uses real email or WhatsApp settings.
  const config = loadConfig({
    memory: true, port: 8090, host: '127.0.0.1', allowedIps: 'private', trustProxy: '', cookieSecure: false, scheduler: true,
    env: { SITE_URL: 'http://localhost:8090', EMAIL_API_KEY: '', EMAIL_FROM: '', WA_TOKEN: '', WA_PHONE_NUMBER_ID: '', WA_APP_SECRET: '', WA_VERIFY_TOKEN: '' },
  });
  const app = await buildApp(config);
  const users = await fillDemo(app.db);
  await app.listen({ port: 8090, host: config.host });
  console.log('Demo server on http://localhost:8090');
  console.log('This demo keeps its data in memory and does not touch the real database.');
  for (const u of users) console.log(`  ${u.role.padEnd(9)} ${u.email}  ${u.pass}`);
}

main().catch(err => {
  console.error(err.message || err);
  process.exit(1);
});
