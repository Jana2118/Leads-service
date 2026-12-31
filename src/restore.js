import './tz.js';
import net from 'node:net';
import { loadConfig } from './config.js';
import { restoreBackup } from './backups.js';

const running = port => new Promise(resolve => {
  const s = net.connect({ port, host: '127.0.0.1' });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
});

try {
  const file = process.argv[2];
  if (!file) throw new Error('Usage: npm run restore -- <backup file>');
  const config = loadConfig();
  if (await running(config.port)) throw new Error(`The portal is still running on port ${config.port}. Stop it first.`);
  const saved = await restoreBackup(config, file);
  if (saved) console.log(`The previous database was saved as ${saved}`);
  console.log('Backup restored. Start the portal again.');
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
