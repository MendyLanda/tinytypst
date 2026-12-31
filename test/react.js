// Tests the React helpers with the running invoice example, in all browsers:
//   node test/react.js http://localhost:5173 [screenshot]
import { createRequire } from 'node:module';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(process.env.PLAYWRIGHT_DIR ? `${process.env.PLAYWRIGHT_DIR}/` : import.meta.url);
const playwright = require('playwright');
const [url, screenshot] = process.argv.slice(2);
const png = path.resolve(import.meta.dirname, '../bench/profile/pdf/icon.png');
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 48"><rect width="48" height="48" rx="12" fill="#e11d48"/><path d="M14 34V14l20 20V14" fill="none" stroke="#fff" stroke-width="5"/></svg>');

await Promise.all(
  ['chromium', 'firefox', 'webkit'].map(async (name) => {
    const browser = await playwright[name].launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1360, height: 1180 } });
      const problems = [];
      page.on('pageerror', (e) => problems.push(e.message));
      page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()));
      await page.addInitScript(() => {
        window.compilations = 0;
        window.workers = 0;
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (message, ...rest) {
          if (message.type === 'load') window.workers++;
          if (message.type === 'compile') window.compilations++;
          return post.call(this, message, ...rest);
        };
      });
      await page.goto(url);
      const preview = page.getByLabel('Preview');
      const settled = () => page.waitForFunction(() => document.querySelector('[aria-label=Preview]').getAttribute('aria-busy') === 'false', null, { timeout: 60000 });
      const image = () => preview.locator('img').first().getAttribute('src');
      const compilations = () => page.evaluate(() => window.compilations);
      const changed = async (action) => {
        const before = await image();
        await action();
        await page.waitForFunction((before) => document.querySelector('[aria-label=Preview] img').src !== before, before);
        await settled();
      };
      await preview.locator('img').waitFor({ timeout: 60000 });
      await settled();
      assert.equal(await preview.locator('img').getAttribute('alt'), 'Invoice');

      // Nothing compiles without a change, although the app passes new objects each time.
      await page.waitForTimeout(300);
      const idle = await compilations();
      assert.ok(idle <= 2, `${idle} compilations at the start`); // Two with StrictMode
      assert.equal(await page.evaluate(() => window.workers), 1);

      await changed(() => page.getByLabel('Company').fill('#panic() $x$ *a* "'));
      assert.equal(await preview.getByRole('alert').count(), 0);
      await changed(() => page.getByLabel('Company').fill('Northwind Studio'));
      await changed(() => page.getByLabel('Price').first().fill('999'));

      // While typing fast, the preview keeps up and what is outdated is skipped.
      const start = await compilations();
      await changed(() => page.getByLabel('Note').pressSequentially('0123456789'.repeat(6)));
      const typed = (await compilations()) - start;
      assert.ok(typed <= 60, `${typed} compilations for 60 keys`);
      const final = await image();
      await changed(() => page.getByLabel('Note').fill('Thank you!'));
      assert.notEqual(await image(), final);

      const logo = page.getByLabel(/^Logo/);
      await changed(() => logo.setInputFiles(png));
      const withLogo = await image();
      await logo.setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('nope') });
      await preview.getByRole('alert').waitFor();
      assert.equal(await image(), withLogo, 'the last good version stays');
      await changed(() => logo.setInputFiles({ name: 'logo.svg', mimeType: 'image/svg+xml', buffer: svg }));
      assert.equal(await preview.getByRole('alert').count(), 0);
      if (screenshot && name === 'chromium') await page.screenshot({ path: screenshot });
      await changed(() => page.getByRole('button', { name: 'Remove logo' }).click());

      for (let i = 0; i < 30; i++) await page.getByRole('button', { name: 'Add item' }).click();
      await preview.getByAltText('Invoice, page 2').waitFor();
      await settled();
      await page.waitForTimeout(200);
      const end = await compilations();
      await page.waitForTimeout(300);
      assert.equal(await compilations(), end, 'it keeps compiling');
      assert.equal(await page.evaluate(() => window.workers), 1);
      assert.deepEqual(problems, []);
      console.log(`${name}: ok, ${typed} compilations for 60 keys`);
    } catch (e) {
      console.log(`${name}: FAILED ${e.stack}`);
      process.exitCode = 1;
    } finally {
      await browser.close();
    }
  }),
);
