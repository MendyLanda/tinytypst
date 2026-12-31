// Prints raw and compressed sizes: node scripts/size.js <dir or file...>
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const { BROTLI_PARAM_QUALITY, BROTLI_PARAM_LGWIN, BROTLI_PARAM_SIZE_HINT } = zlib.constants;
const walk = (p) => (fs.statSync(p).isDirectory() ? fs.readdirSync(p).flatMap((f) => walk(path.join(p, f))) : [p]);
const files = process.argv.slice(2).flatMap(walk);
const rows = await Promise.all(
  files.map(async (file) => {
    const data = fs.readFileSync(file);
    const params = { [BROTLI_PARAM_QUALITY]: 11, [BROTLI_PARAM_LGWIN]: 24, [BROTLI_PARAM_SIZE_HINT]: data.length };
    const [br, gz] = await Promise.all([promisify(zlib.brotliCompress)(data, { params }), promisify(zlib.gzip)(data, { level: 9 })]);
    return [file, data.length, gz.length, br.length];
  }),
);
const group = (file) => file.replace(/(packs\/[^/]+)\/.*/, '$1/*');
const sums = new Map();
for (const [file, ...sizes] of rows) {
  const sum = sums.get(group(file)) ?? [0, 0, 0];
  sums.set(group(file), sum.map((v, i) => v + sizes[i]));
}
const kb = (n) => (n / 1000).toFixed(1).padStart(10);
console.log(`${'kB'.padEnd(40)}${'raw'.padStart(10)}${'gzip'.padStart(10)}${'brotli'.padStart(10)}`);
for (const [name, sizes] of sums) console.log(name.padEnd(40) + sizes.map(kb).join(''));
