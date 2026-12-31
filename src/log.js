import fs from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 5 * 1024 * 1024;
const KEEP = 5;

/* Callers pass fixed words only; this is a second guard */
export function scrub(text) {
  return String(text)
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]')
    .replace(/[A-Za-z0-9_-]{32,}/g, '[hidden]')
    .replace(/\+?\d[\d\s-]{4,}\d/g, '[number]');
}

export function makeLog(dir, { quiet = false, maxBytes = MAX_BYTES } = {}) {
  const file = dir ? path.join(dir, 'server.log') : '';
  if (dir) fs.mkdirSync(dir, { recursive: true });

  function rotate() {
    let size = 0;
    try { size = fs.statSync(file).size; } catch { return; }
    if (size < maxBytes) return;
    fs.rmSync(`${file}.${KEEP}`, { force: true });
    for (let i = KEEP - 1; i >= 1; i--) if (fs.existsSync(`${file}.${i}`)) fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`);
    fs.renameSync(file, `${file}.1`);
  }

  function write(level, what, detail = '') {
    const line = `${new Date().toISOString()} ${level} ${what}${detail ? ' ' + scrub(detail) : ''}`;
    if (file) {
      try {
        rotate();
        fs.appendFileSync(file, line + '\n');
      } catch { /* the console still has it */ }
    }
    if (!quiet && level === 'ERROR') console.error(line);
    else if (!quiet && file) console.log(line);
  }

  return {
    info: (what, detail) => write('INFO', what, detail),
    warn: (what, detail) => write('WARN', what, detail),
    error: (what, err) => {
      // Only the error type and where it happened: messages can hold user data.
      const where = String(err?.stack || '').split('\n').slice(1, 4).map(s => s.trim().replace(/file:\/\/\S*?\/src\//, 'src/')).join(' | ');
      write('ERROR', `${what} ${err?.name || 'Error'} ${err?.code || ''}`);
      if (where) write('ERROR', where.replace(/https?:\/\//g, ''));
    },
  };
}
