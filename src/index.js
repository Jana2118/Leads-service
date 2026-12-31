import './tz.js';
import path from 'node:path';
import { loadConfig } from './config.js';
import { buildApp } from './app.js';

async function main() {
  const config = loadConfig({ scheduler: true });
  config.logDir = path.join(config.dataDir, 'logs');
  const app = await buildApp(config);
  await app.listen({ port: config.port, host: config.host });
  if (app.setupCode) console.log(`First setup code: ${app.setupCode}`);
  console.log(`I Leads is running on port ${config.port} (${config.siteUrl})`);
  if (!config.webDir) console.log('The built app was not found. Run "npm run build" in Frontend.');
  const stop = () => app.close().then(() => process.exit(0));
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

main().catch(err => {
  console.error(err.message || err);
  process.exit(1);
});
