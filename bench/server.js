// Memory and time when each document is a different one, like on a server:
//   node bench/server.js [--dist DIR] [--rows N] [--count N] [options for Typst.load as JSON]
// The peak has the copy of the memory that exporting can make.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { dist: { type: 'string', default: path.join(root, 'dist') }, rows: { type: 'string', default: '72' }, count: { type: 'string', default: '40' } },
});
const dist = path.resolve(values.dist);
const { Typst } = await import(pathToFileURL(path.join(dist, 'index.js')));
const { assets } = JSON.parse(fs.readFileSync(path.join(root, 'build/suite/config.json')));

/** A made-up invoice. Everything in it depends on the seed. */
export function invoice(rows, seed) {
  const isolate = (text) => `\u2066${text}\u2069`;
  const lines = Array.from({ length: rows }, (_, i) =>
    `[שירות ${seed}-${i} · Model X${i}], [${isolate(i % 7 ? 1 : -1)}], [${isolate(`${((i + seed) * 13.5).toFixed(2)} ₪`)}]`);
  return `#set document(title: "חשבונית מס ${seed}", date: datetime(year: 2026, month: 12, day: 31))
#set page(paper: "a4", numbering: "1 / 1")
#set text(lang: "he", font: ("Noto Serif Hebrew", "Noto Sans"), size: 10pt, fallback: false)
= חשבונית מס ${seed}
לכבוד: לקוח לדוגמה · Example 14 · ${isolate('+972-50-0000000')}
#table(columns: (1fr, auto, auto), table.header[*תיאור*][*כמות*][*סכום*],
${lines.join(',\n')})
*סה״כ לתשלום:* ${isolate('9,999.00 ₪')}`;
}

const typst = await Typst.load({ background: false, ...JSON.parse(positionals[0] ?? '{}') });
for (const font of ['NotoSerifHebrew-Regular.ttf', 'NotoSerifHebrew-Bold.ttf', 'NotoSans-Regular.ttf']) typst.addFont(fs.readFileSync(path.join(assets, 'fonts', font)));
const { wasm } = typst[Symbol.for('tinytypst.engine')].engine;
let current = wasm;
const size = () => (current = typst[Symbol.for('tinytypst.engine')].engine.wasm).memory.buffer.byteLength;
let peak = 0;
const { slice } = ArrayBuffer.prototype;
ArrayBuffer.prototype.slice = function (...args) {
  if (this === current.memory.buffer) peak = Math.max(peak, 2 * this.byteLength);
  return slice.apply(this, args);
};
const [sizes, times] = [[], []];
for (let i = 0; i < +values.count; i++) {
  const start = performance.now();
  const doc = await typst.compile(invoice(+values.rows, i + 1));
  if (!doc.ok) throw new Error(JSON.stringify(doc.diagnostics));
  size();
  await doc.pdf({ standards: 'a-2b' });
  times.push(performance.now() - start);
  sizes.push(size());
  peak = Math.max(peak, size());
}
const mb = (bytes) => (bytes / 2 ** 20).toFixed(1);
const median = (list) => list.toSorted((a, b) => a - b)[list.length >> 1];
console.log(`${values.rows} rows: ${[0, 4, 9, 19, 39, 99, 199].filter((i) => i < sizes.length).map((i) => `${mb(sizes[i])} MB after ${i + 1}`).join(', ')}; peak ${mb(peak)} MB; first ${times[0].toFixed(0)} ms, median of the later half ${median(times.slice(times.length >> 1)).toFixed(1)} ms`);
