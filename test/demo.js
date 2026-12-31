// Opens the demo in browsers and edits the document: node test/demo.js [screenshot dir]
import path from 'node:path';
import { createRequire } from 'node:module';
import { serve } from './browser.js';

const require = createRequire(process.env.PLAYWRIGHT_DIR ? `${process.env.PLAYWRIGHT_DIR}/` : import.meta.url);
const playwright = require('playwright');
const server = await serve();
await Promise.all(
  ['chromium', 'firefox', 'webkit'].map(async (name) => {
    const browser = await playwright[name].launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
      const problems = [];
      const loaded = [];
      page.on('pageerror', (e) => problems.push(e.message));
      page.on('response', (r) => loaded.push(`${r.status()} ${new URL(r.url()).pathname}`));
      await page.goto(`http://127.0.0.1:${server.address().port}/demo/index.html`);
      await page.waitForSelector('#pages svg', { timeout: 30000 });
      if (process.argv[2]) await page.screenshot({ path: path.join(process.argv[2], `demo-${name}.png`) });
      await page.fill('#source', '#set page(width: 5cm, height: 3cm)\nFirst #pagebreak() Second');
      await page.waitForFunction(() => document.querySelectorAll('#pages svg').length === 2);
      const [download] = await Promise.all([page.waitForEvent('download'), page.click('#pdf')]);
      const pdf = await (await import('node:fs/promises')).readFile(await download.path(), 'latin1');
      if (!pdf.startsWith('%PDF-')) problems.push('export did not produce a PDF');
      await page.fill('#source', 'Broken #nope');
      await page.waitForSelector('#pages pre');
      const message = await page.textContent('#pages pre');
      if (!/unknown variable: nope \(line 1\)/.test(message)) problems.push(`unexpected message: ${message}`);
      if (problems.length) throw new Error(problems.join('\n'));
      console.log(`${name}: ok, loaded ${loaded.filter((l) => /wasm|packs/.test(l)).map((l) => l.split('/').pop()).join(', ')}`);
    } catch (e) {
      console.log(`${name}: FAILED ${e.message}`);
      process.exitCode = 1;
    } finally {
      await browser.close();
    }
  }),
);
server.close();
