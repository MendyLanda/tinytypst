// Serves a page that tests and measures the package on a phone, and prints what
// it reports: node test/device.js [port]
// The server is only reachable from this machine. Forward the port to the device,
// for example with `adb reverse tcp:PORT tcp:PORT` or `ssh -R PORT:localhost:PORT`.
import fs from 'node:fs';
import path from 'node:path';
import { rewriteImports } from '../bench/resolve.js';
import { listPackageFiles, serve } from './browser.js';
import { parseOracle } from './suite.js';

const root = path.resolve(import.meta.dirname, '..');
const port = +(process.argv[2] ?? 8123);
const baseline = process.env.BASELINE_DIR && path.resolve(process.env.BASELINE_DIR, 'node_modules');
const tests = parseOracle(fs.readFileSync(path.join(root, 'build/oracle.jsonl'), 'utf8'));
const data = JSON.stringify({ tests, packageFiles: listPackageFiles(), baseline: !!baseline });

await serve(baseline ? { '/baseline/': baseline } : {}, {
  port,
  onRequest(req, res, url) {
    if (url === '/report' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => (body += chunk)).on('end', () => {
        const { device, text } = JSON.parse(body);
        console.log(`[${device}] ${text}`);
        res.writeHead(204).end();
      });
    } else if (url === '/data') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(data);
    } else if (baseline && /^\/(baseline|bench)\/.*\.m?js$/.test(url)) {
      const file = url.startsWith('/baseline/') ? path.join(baseline, url.slice(10)) : path.join(root, url);
      if (!fs.existsSync(file)) return false;
      res.writeHead(200, { 'content-type': 'text/javascript' }).end(rewriteImports(fs.readFileSync(file, 'utf8')));
    } else return false;
    return true;
  },
});
console.log(`open http://localhost:${port}/test/device.html`);
