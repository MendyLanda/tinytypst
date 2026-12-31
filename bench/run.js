// node bench/run.js [--dist dir] [--runs N] [browser...]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { serve } from '../test/browser.js';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : args.splice(at, 2)[1];
};
const dist = option('dist', 'dist');
const runs = +option('runs', 3);
const only = option('engine');
const docs = option('docs', 'letter,paper,book').split(',');
const browsers = args.length ? args : ['chromium', 'firefox', 'webkit'];
const playwright = createRequire(`${process.env.PLAYWRIGHT_DIR}/`)('playwright');
const base = '/baseline/@myriaddreamin';
const server = await serve({ '/baseline/': path.resolve(process.env.BASELINE_DIR, 'node_modules') });
const origin = `http://127.0.0.1:${server.address().port}`;
const fonts = ['LibertinusSerif-Regular.otf', 'LibertinusSerif-Bold.otf', 'LibertinusSerif-Italic.otf', 'NewCMMath-Regular.otf', 'NewCMMath-Book.otf', 'DejaVuSansMono.ttf'];
// Resolves a bare import like a bundler would.
const modules = path.resolve(process.env.BASELINE_DIR, 'node_modules');
function resolve(name) {
  const [pkg, ...rest] = name.startsWith('@') ? [name.split('/').slice(0, 2).join('/'), ...name.split('/').slice(2)] : [name];
  const meta = JSON.parse(fs.readFileSync(path.join(modules, pkg, 'package.json')));
  const file = `/baseline/${pkg}/`;
  if (!rest.length) {
    const main = meta.exports?.['.']?.import ?? meta.module ?? meta.main;
    return file + (main.default ?? main).replace(/^\.\//, '');
  }
  const sub = meta.exports?.[`./${rest.join('/')}`]?.import;
  return sub ? file + (sub.default ?? sub).replace(/^\.\//, '') : fs.existsSync(path.join(modules, name)) ? file + rest.join('/') : undefined;
}
const median = (list) => list.sort((a, b) => a - b)[list.length >> 1];

// One at a time, since they would otherwise slow each other down.
for (const name of browsers) {
  const browser = await playwright[name].launch();
  for (const doc of docs) {
    for (const engine of only ? [only] : ['tinytypst', 'compact', 'typstts']) {
      const results = [];
      for (let i = 0; i < runs; i++) {
        const page = await browser.newPage();
        // Workers don't support import maps, so resolve bare imports here.
        await page.context().route('**/*.{mjs,js}', async (route) => {
          const response = await route.fetch();
          // Specifiers are string literals, some of them in variables.
          const body = (await response.text()).replace(/(['"])(@myriaddreamin\/[^'"\s]+|idb)\1/g, (all, quote, name) => {
            const path = resolve(name);
            return path ? quote + path + quote : all;
          });
          await route.fulfill({ response, body });
        });
        await page.goto(`${origin}/blank`);
        results.push(
          await page.evaluate(
            (message) =>
              new Promise((resolve) => {
                const worker = new Worker('/bench/worker.js', { type: 'module' });
                worker.onmessage = (e) => resolve(e.data);
                worker.onerror = (e) => resolve({ error: e.message });
                worker.postMessage(message);
              }),
            { engine, doc, dist: `/${dist}`, base, fonts, edits: 5 },
          ),
        );
        await page.close();
        if (results.at(-1).error) break;
      }
      const error = results.find((r) => r.error)?.error;
      const f = (key) => median(results.map((r) => r[key])).toFixed(1).padStart(8);
      console.log(`${name.padEnd(9)} ${doc.padEnd(7)} ${engine.padEnd(10)} ${error ?? `init ${f('init')} ms  first ${f('cold')} ms  edit ${f('edit')} ms  svg ${(results[0].size / 1024).toFixed(0)} KB`}`);
    }
  }
  await browser.close();
}
server.close();
