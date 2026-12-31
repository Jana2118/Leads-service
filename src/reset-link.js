import './tz.js';
import { loadConfig } from './config.js';
import { openDb, withTx } from './db.js';
import { createResetLink, findUserByEmail } from './auth.js';

const email = (process.argv[2] || '').trim();
if (!email) {
  console.error('Usage: npm run reset-link -- name@example.com');
  process.exit(1);
}
try {
  const config = loadConfig();
  const db = openDb(config.dbFile);
  const user = findUserByEmail(db, email);
  if (!user || !user.active) {
    console.error('There is no active user with that email.');
    process.exit(1);
  }
  const link = withTx(db, () => createResetLink(db, config, user.id));
  db.close();
  console.log(`Give this link to ${user.name}. It works once, for 30 minutes:\n${link}`);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
