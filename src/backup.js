import './tz.js';
import { loadConfig } from './config.js';
import { makeBackup, markBackupGood } from './backups.js';

try {
  const config = loadConfig();
  const mode = process.argv[2] || '';
  if (mode === '--confirm') {
    markBackupGood(config);
    console.log('Backup counted as good.');
  } else if (mode === '' || mode === '--hold') {
    console.log(`Backup saved: ${await makeBackup(config, { hold: mode === '--hold' })}`);
  } else {
    throw new Error('Usage: npm run backup');
  }
} catch (err) {
  console.error(`BACKUP FAILED: ${err.message}`);
  process.exit(1);
}
