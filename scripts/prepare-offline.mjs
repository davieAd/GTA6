// Запускається після збірки: ріже великі тайли на дрібні частини
// (телефону так легше) і складає список файлів для офлайну.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, rmSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const root = process.argv[2] ?? 'dist/gtavi-map/browser';
const CHUNK = 4 * 1024 * 1024;
const part = (base, i) => `${base}.part${String(i).padStart(2, '0')}`;

for (const name of ['day_v3.pmtiles', 'night_v3.pmtiles']) {
  const base = join(root, 'assets/tiles', name);
  const meta = JSON.parse(readFileSync(`${base}.json`, 'utf8'));
  const old = Array.from({ length: meta.parts }, (_, i) => part(base, i));
  const data = Buffer.concat(old.map((p) => readFileSync(p)));
  if (data.length !== meta.totalSize) throw new Error(`${name}: size mismatch`);
  old.forEach((p) => rmSync(p));
  const parts = Math.ceil(data.length / CHUNK);
  for (let i = 0; i < parts; i++) writeFileSync(part(base, i), data.subarray(i * CHUNK, (i + 1) * CHUNK));
  writeFileSync(`${base}.json`, JSON.stringify({ chunkSize: CHUNK, totalSize: data.length, parts }));
}

const skip = new Set(['sw.js', 'offline-manifest.json', '404.html', '.nojekyll']);
const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]
  );

const files = walk(root)
  .map((full) => ({ full, path: relative(root, full).split(sep).join('/') }))
  .filter((f) => !skip.has(f.path) && !f.path.startsWith('assets/downloads/'))
  .sort((a, b) => (a.path < b.path ? -1 : 1))
  .map(({ full, path }) => ({
    path,
    size: statSync(full).size,
    hash: createHash('sha1').update(readFileSync(full)).digest('hex').slice(0, 12),
    ...(path.startsWith('assets/media/') ? { media: true } : {}),
  }));

const version = createHash('sha1').update(JSON.stringify(files)).digest('hex').slice(0, 12);
writeFileSync(join(root, 'offline-manifest.json'), JSON.stringify({ version, files }));
console.log(`${files.length} files, ${(files.reduce((s, f) => s + f.size, 0) / 1e6).toFixed(0)} MB`);
