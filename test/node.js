// Runs the official test suite in Node: node test/node.js [--jobs N] [--isolated] [pattern...]
// With --isolated, checks for each document that it is the same in a new instance
// that only has the main module, and loads the others when they are needed.
import fs from 'node:fs';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { parseHashes, parseOracle, runIsolated, runTests } from './suite.js';

const root = path.resolve(import.meta.dirname, '..');
const typstRepo = path.join(root, 'vendor/typst');
const config = JSON.parse(fs.readFileSync(path.join(root, 'build/suite/config.json')));

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)],
  );
}

if (isMainThread) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--jobs');
  const jobs = at < 0 ? 6 : +args.splice(at, 2)[1];
  const isolated = args.includes('--isolated');
  if (isolated) args.splice(args.indexOf('--isolated'), 1);
  const all = parseOracle(fs.readFileSync(path.join(root, 'build/oracle.jsonl'), 'utf8'));
  const tests = all.filter((t) => !args.length || args.some((a) => new RegExp(a).test(t.name)));
  const start = performance.now();
  const shards = Array.from({ length: jobs }, (_, i) => tests.filter((_, k) => k % jobs === i));
  const results = await Promise.all(
    shards.map(
      (shard) =>
        new Promise((resolve, reject) => {
          const worker = new Worker(import.meta.filename, { workerData: { shard, isolated }, resourceLimits: { stackSizeMb: 8 } });
          worker.on('message', resolve).on('error', reject);
        }),
    ),
  );
  const total = {};
  for (const { counts } of results) for (const k in counts) total[k] = (total[k] ?? 0) + counts[k];
  for (const { name, problems } of results.flatMap((r) => r.failures)) {
    console.log(`FAIL ${name}`);
    for (const p of problems) console.log(`  ${p.slice(0, 1800)}`);
  }
  if (isolated) {
    const loaded = {};
    for (const r of results) for (const k in r.loaded) loaded[k] = (loaded[k] ?? 0) + r.loaded[k];
    console.log(`${total.passed}/${total.tests} passed; compared ${total.svg} SVGs and PDFs; ${total.alone} were compiled and rendered with just the main module; needed ${JSON.stringify(loaded)}`);
  } else console.log(
    `${total.passed}/${total.tests} passed; checked ${total.svg} SVG hashes, ${total.html} HTML hashes, ${total.pdf} PDF hashes, ` +
      `${total.diagnostics} diagnostics in ${((performance.now() - start) / 1000).toFixed(1)}s`,
  );
  process.exitCode = total.passed === total.tests && !(isolated && !args.length && total.alone < 100) ? 0 : 1;
} else {
  const read = (...p) => new Uint8Array(fs.readFileSync(path.join(...p)));
  // Only the engine can be from elsewhere.
  const wasmDir = path.join(root, 'build/suite');
  const engineDir = process.env.ENGINE_DIR ?? wasmDir;
  const packages = path.join(typstRepo, 'tests/packages');
  const hashes = Object.fromEntries(
    ['svg', 'html', 'pdf'].map((k) => [k, parseHashes(fs.readFileSync(path.join(typstRepo, `tests/ref/${k}/hashes.txt`), 'utf8'))]),
  );
  Object.assign(hashes.svg, parseHashes(fs.readFileSync(path.join(root, 'test/extra/svg-hashes.txt'), 'utf8')));
  const env = {
    pdf: true,
    wasm: read(engineDir, 'tinytypst.wasm'),
    fonts: read(wasmDir, 'fonts.bin'),
    loadModule: (name) => WebAssembly.compile(read(fs.existsSync(path.join(engineDir, name)) ? engineDir : wasmDir, name)),
    loadResource: (name) => {
      const dirs = [path.join(root, 'build/packs'), wasmDir];
      return read(dirs.find((d) => fs.existsSync(path.join(d, name))), name);
    },
    readFile: (p) => {
      const file = p.startsWith('/assets/') ? path.join(config.assets, p.slice(8)) : path.join(typstRepo, p);
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      return !stat ? null : stat.isDirectory() ? { directory: true } : read(file);
    },
    packageFiles: walk(packages).map((f) => {
      const [dir, ...rest] = path.relative(packages, f).split(path.sep);
      const dash = dir.indexOf('-');
      return [`@test/${dir.slice(0, dash)}:${dir.slice(dash + 1)}/${rest.join('/')}`, read(f)];
    }),
    keepOutput: (name, text) => {
      fs.mkdirSync(path.join(root, 'build/live'), { recursive: true });
      fs.writeFileSync(path.join(root, 'build/live', name), text);
    },
  };
  parentPort.postMessage(await (workerData.isolated ? runIsolated(workerData.shard, env) : runTests(workerData.shard, hashes, env)));
}
