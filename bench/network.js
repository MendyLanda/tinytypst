// Time from opening a page until a document is rendered, with a slow network and
// an empty cache: node bench/network.js [--dist dir]
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { rewriteImports } from './resolve.js';

const root = path.resolve(import.meta.dirname, '..');
const at = process.argv.indexOf('--dist');
const dist = path.resolve(at < 0 ? 'dist' : process.argv[at + 1]);
const baseline = path.resolve(process.env.BASELINE_DIR, 'node_modules');
const mounts = { '/dist/': dist, '/baseline/': baseline, '/bench/': path.join(root, 'bench'), '/fonts/': path.join(root, 'build/packs/font') };
const cache = new Map();
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };

function asset(url) {
  if (cache.has(url)) return cache.get(url);
  const mount = Object.keys(mounts).find((m) => url.startsWith(m));
  const file = mount && path.join(mounts[mount], url.slice(mount.length));
  if (!file || !fs.existsSync(file)) return undefined;
  let data = fs.readFileSync(file);
  if (/\.m?js$/.test(url)) data = Buffer.from(rewriteImports(data.toString()));
  const { BROTLI_PARAM_LGWIN, BROTLI_PARAM_QUALITY } = zlib.constants;
  const params = { [BROTLI_PARAM_LGWIN]: 24, [BROTLI_PARAM_QUALITY]: 11 };
  const entry = { type: TYPES[path.extname(url)] ?? 'application/octet-stream', body: zlib.brotliCompressSync(data, { params }) };
  cache.set(url, entry);
  return entry;
}

const PAGES = {
  tinytypst: `
    import { Typst } from '/dist/index.js';
    const text = await (await fetch('/bench/docs/DOC.typ')).text();
    const typst = await Typst.load({ document: text });
    const doc = await typst.compile(text);
    if (!doc.ok) throw new Error(JSON.stringify(doc.diagnostics));
    document.body.innerHTML = doc.pages.map((page) => page.svg()).join('');`,
  // With just the fonts that the document needs, and everything in parallel.
  typstts: `
    import { createTypstCompiler } from '@myriaddreamin/typst.ts/dist/esm/compiler.mjs';
    import { createTypstRenderer } from '@myriaddreamin/typst.ts/dist/esm/renderer.mjs';
    import { loadFonts } from '@myriaddreamin/typst.ts/dist/esm/options.init.mjs';
    const get = async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer());
    const base = '/baseline/@myriaddreamin';
    const [text, compilerWasm, rendererWasm, ...fonts] = await Promise.all([
      fetch('/bench/docs/DOC.typ').then((r) => r.text()),
      get(base + '/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm'),
      get(base + '/typst-ts-renderer/pkg/typst_ts_renderer_bg.wasm'),
      ...FONTS.map((f) => get('/fonts/' + f)),
    ]);
    const [compiler, renderer] = [createTypstCompiler(), createTypstRenderer()];
    await compiler.init({ getModule: () => compilerWasm, beforeBuild: [loadFonts(fonts, { assets: false })] });
    await renderer.init({ getModule: () => rendererWasm });
    compiler.addSource('/main.typ', text);
    const { result, diagnostics } = await compiler.compile({ mainFilePath: '/main.typ', diagnostics: 'full' });
    if (!result) throw new Error(JSON.stringify(diagnostics));
    document.body.innerHTML = await renderer.runWithSession(async (renderSession) => {
      renderer.manipulateData({ renderSession, action: 'reset', data: result });
      return renderer.renderSvg({ renderSession });
    });`,
};
const FONTS = {
  letter: ['LibertinusSerif-Regular.otf', 'LibertinusSerif-Bold.otf', 'LibertinusSerif-Italic.otf', 'NewCMMath-Book.otf'],
  paper: ['LibertinusSerif-Regular.otf', 'LibertinusSerif-Bold.otf', 'NewCMMath-Book.otf', 'DejaVuSansMono.ttf'],
};
let transferred = 0;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x').pathname;
  const page = /^\/page\/(\w+)\/(\w+)$/.exec(url);
  if (page) {
    const script = rewriteImports(PAGES[page[1]]).replaceAll('DOC', page[2]).replace('FONTS', JSON.stringify(FONTS[page[2]]));
    return res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>x</title><body><script type="module">
      ${script}
      document.querySelector('svg').getBoundingClientRect();
      requestAnimationFrame(() => setTimeout(() => (window.done = performance.now())));</script>`);
  }
  const entry = asset(url);
  if (!entry) return res.writeHead(404).end();
  transferred += entry.body.length;
  res.writeHead(200, { 'content-type': entry.type, 'content-encoding': 'br', 'content-length': entry.body.length }).end(entry.body);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const { chromium } = createRequire(`${process.env.PLAYWRIGHT_DIR}/`)('playwright');

const NETWORKS = { 'Cable (50 Mbit/s, 20 ms)': [50e6 / 8, 20], '4G (9 Mbit/s, 60 ms)': [9e6 / 8, 60], 'Slow 4G (1.6 Mbit/s, 150 ms)': [1.6e6 / 8, 150] };
const browser = await chromium.launch();
const open = async (engine, doc, network) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  let failed;
  page.on('pageerror', (e) => (failed = e));
  const session = await context.newCDPSession(page);
  await session.send('Network.enable');
  if (network) await session.send('Network.emulateNetworkConditions', { offline: false, latency: network[1], downloadThroughput: network[0], uploadThroughput: network[0] / 4 });
  transferred = 0;
  await page.goto(`${origin}/page/${engine}/${doc}`, { waitUntil: 'commit' });
  while (!failed && !(await page.evaluate(() => window.done))) await page.waitForTimeout(20);
  if (failed) throw failed;
  const result = [await page.evaluate(() => window.done), transferred];
  await context.close();
  return result;
};
for (const doc of ['letter', 'paper']) {
  for (const engine of Object.keys(PAGES)) await open(engine, doc); // Compress everything
  for (const [title, network] of Object.entries(NETWORKS)) {
    const times = { tinytypst: [], typstts: [] };
    const sizes = {};
    for (let i = 0; i < 3; i++) for (const engine of Object.keys(PAGES)) {
      const [time, size] = await open(engine, doc, network);
      times[engine].push(time);
      sizes[engine] = size;
    }
    const show = (engine) => `${engine} ${(times[engine].sort((a, b) => a - b)[1] / 1000).toFixed(2)} s (${(sizes[engine] / 1e6).toFixed(2)} MB)`;
    console.log(`${doc.padEnd(7)} ${title.padEnd(30)} ${show('tinytypst')}   ${show('typstts')}`);
  }
}
await browser.close();
server.close();
