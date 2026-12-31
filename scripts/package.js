import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FRONT = path.resolve(ROOT, '..', 'Frontend');

/* These need the Frontend source and are only for testing */
const LEFT_OUT = new Set(['src/demo.js', 'src/demo-data.js', 'src/front-hooks.js', 'src/front-register.js']);
const NEVER = /(^|\/)(\.env(\..*)?|node_modules|test|e2e)(\/|$)|\.(db|sqlite|sqlite3|log)(-wal|-shm|\.part)?$|\.db/i;

function walk(dir, prefix) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const full = path.join(dir, e.name), name = `${prefix}/${e.name}`;
    if (e.isDirectory()) return walk(full, name);
    return e.isFile() ? [{ full, name }] : [];
  });
}

const unixText = buf => Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'));

export function collect(root, dist) {
  if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('The built app is missing. Run "npm run build" in Frontend.');
  const files = [
    ...walk(path.join(root, 'src'), 'src'),
    ...walk(path.join(root, 'deploy'), 'deploy'),
    ...walk(dist, 'public'),
    ...['package.json', 'package-lock.json', 'SETUP.md'].map(name => ({ full: path.join(root, name), name })),
  ].filter(f => !LEFT_OUT.has(f.name) && !NEVER.test(f.name));

  return files.map(({ full, name }) => {
    let data = fs.readFileSync(full);
    if (name.startsWith('deploy/')) data = unixText(data);
    if (name === 'package.json') {
      const pkg = JSON.parse(data);
      for (const s of ['dev', 'demo', 'test', 'e2e', 'package']) delete pkg.scripts[s];
      data = Buffer.from(JSON.stringify(pkg, null, 2) + '\n');
    }
    return { name, data, mode: name.endsWith('.sh') ? 0o755 : 0o644 };
  });
}

/* A plain zip, so no extra package is needed */
export function zip(files, when = new Date()) {
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const parts = [], index = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name), body = zlib.deflateRawSync(f.data, { level: 9 }), crc = zlib.crc32(f.data);
    const common = (b, at) => {
      b.writeUInt16LE(20, at); b.writeUInt16LE(0x800, at + 2); b.writeUInt16LE(8, at + 4);
      b.writeUInt16LE(time, at + 6); b.writeUInt16LE(date, at + 8); b.writeUInt32LE(crc, at + 10);
      b.writeUInt32LE(body.length, at + 14); b.writeUInt32LE(f.data.length, at + 18); b.writeUInt16LE(name.length, at + 22);
    };
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); common(head, 4);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE((3 << 8) | 20, 4); common(entry, 6);
    entry.writeUInt32LE(((0o100000 | f.mode) << 16) >>> 0, 38); entry.writeUInt32LE(offset, 42);
    parts.push(head, name, body);
    index.push(entry, name);
    offset += 30 + name.length + body.length;
  }
  const dir = Buffer.concat(index), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

function main() {
  if (!process.argv.includes('--no-build')) {
    const win = process.platform === 'win32';
    const r = spawnSync(win ? 'npm.cmd run build' : 'npm', win ? [] : ['run', 'build'], { cwd: FRONT, stdio: 'inherit', shell: win });
    if (r.status !== 0) throw new Error('The React app could not be built');
  }
  const files = collect(ROOT, path.join(FRONT, 'dist'));
  const stamp = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const out = path.join(ROOT, 'release', `ileads-${stamp}.zip`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, zip(files));
  console.log(`\nPacked ${files.length} files into ${out}`);
  console.log('It holds no .env, no database, no tests and no node_modules.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { main(); } catch (err) { console.error(err.message); process.exit(1); }
}
