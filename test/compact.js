// Compares screenshots of normal and compact SVGs: node test/compact.js
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Typst } from '../dist/index.js';

const require = createRequire(process.env.PLAYWRIGHT_DIR ? `${process.env.PLAYWRIGHT_DIR}/` : import.meta.url);
const playwright = require('playwright');
const root = path.resolve(import.meta.dirname, '..');
const typst = await Typst.load();
const pages = [];
for (const file of ['bench/profile/common.typ', 'bench/profile/more.typ', 'bench/docs/paper.typ']) {
  const doc = await typst.compile(fs.readFileSync(path.join(root, file), 'utf8'));
  for (const page of doc.pages.slice(0, 3)) pages.push([file, page.svg({ compact: false }), page.svg()]);
}
await Promise.all(
  ['chromium', 'firefox', 'webkit'].map(async (name) => {
    const browser = await playwright[name].launch();
    const tab = await browser.newPage();
    let worst = 0;
    for (const [, a, b] of pages) {
      worst = Math.max(worst, await tab.evaluate(async ([a, b]) => {
        const draw = async (svg) => {
          const image = new Image();
          image.src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
          await image.decode();
          const canvas = document.createElement('canvas');
          [canvas.width, canvas.height] = [image.width * 2, image.height * 2];
          const context = canvas.getContext('2d');
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          return context.getImageData(0, 0, canvas.width, canvas.height).data;
        };
        const [x, y] = await Promise.all([draw(a), draw(b)]);
        if (!x.some((v) => v)) throw new Error('nothing was drawn');
        return x.reduce((max, v, i) => Math.max(max, Math.abs(v - y[i])), 0);
      }, [a, b]));
    }
    console.log(`${name}: ${pages.length} pages, largest difference of a color channel is ${worst} of 255`);
    if (worst > 0) process.exitCode = 1;
    await browser.close();
  }),
);
