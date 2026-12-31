// Runs the official test suite in browsers:
//   node test/browser.js [--jobs N] [chromium] [firefox] [webkit]
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parseOracle } from './suite.js';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(process.env.PLAYWRIGHT_DIR ? `${process.env.PLAYWRIGHT_DIR}/` : import.meta.url);
const playwright = require('playwright');
const { assets } = JSON.parse(fs.readFileSync(path.join(root, 'build/suite/config.json')));
const typstRepo = path.join(root, 'vendor/typst');

const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };

export function serve(extra = {}, { port = 0, onRequest = () => false } = {}) {
  const mounts = { '/typst/': typstRepo, '/assets/': assets, ...extra, '/': root };
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (onRequest(req, res, url)) return;
    if (url === '/blank') return res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>test</title>');
    const mount = Object.keys(mounts).find((m) => `${url}/`.startsWith(m));
    const file = path.join(mounts[mount], url.slice(mount.length));
    if (path.relative(mounts[mount], file).startsWith('..')) return res.writeHead(403).end();
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat) return res.writeHead(404).end();
    if (stat.isDirectory()) return res.writeHead(200, { 'x-directory': '1' }).end();
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'access-control-allow-origin': '*' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)],
  );
}

export function listPackageFiles() {
  const packages = path.join(typstRepo, 'tests/packages');
  return walk(packages).map((f) => {
    const [dir, ...rest] = path.relative(packages, f).split(path.sep);
    const dash = dir.indexOf('-');
    return [`@test/${dir.slice(0, dash)}:${dir.slice(dash + 1)}/${rest.join('/')}`, `/typst/tests/packages/${dir}/${rest.join('/')}`];
  });
}

if (process.argv[1] === import.meta.filename) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--jobs');
  const jobs = at < 0 ? 3 : +args.splice(at, 2)[1];
  const names = args.length ? args : ['chromium', 'firefox', 'webkit'];
  const tests = parseOracle(fs.readFileSync(path.join(root, 'build/oracle.jsonl'), 'utf8'));
  const packageFiles = listPackageFiles();
  const server = await serve();
  const origin = `http://127.0.0.1:${server.address().port}`;
  await Promise.all(
    names.map(async (name) => {
      let browser;
      try {
        browser = await playwright[name].launch();
        const page = await browser.newPage();
        await page.goto(`${origin}/blank`);
        const start = performance.now();
        const results = await page.evaluate(
          ([tests, packageFiles, jobs]) =>
            Promise.all(
              Array.from({ length: jobs }, (_, i) =>
                new Promise((resolve, reject) => {
                  const worker = new Worker('/test/worker.js', { type: 'module' });
                  worker.onmessage = (e) => resolve(e.data);
                  worker.onerror = (e) => reject(new Error(e.message));
                  worker.postMessage({ tests: tests.filter((_, k) => k % jobs === i), packageFiles });
                }),
              ),
            ),
          [tests, packageFiles, jobs],
        );
        const total = {};
        for (const { counts } of results) for (const k in counts) total[k] = (total[k] ?? 0) + counts[k];
        console.log(
          `${name} ${browser.version()}: ${total.passed}/${total.tests} passed; checked ${total.svg} SVG hashes, ` +
            `${total.html} HTML hashes, ${total.pdf} PDF hashes, ${total.diagnostics} diagnostics in ${((performance.now() - start) / 1000).toFixed(1)}s`,
        );
        for (const { name: test, problems } of results.flatMap((r) => r.failures).slice(0, 40)) {
          console.log(`FAIL [${name}] ${test}\n  ${problems.join('\n  ').slice(0, 900)}`);
        }
        if (total.passed !== total.tests) process.exitCode = 1;
      } catch (e) {
        console.log(`${name} FAILED: ${e.message.slice(0, 1500)}`);
        process.exitCode = 1;
      } finally {
        await browser?.close();
      }
    }),
  );
  server.close();
}
