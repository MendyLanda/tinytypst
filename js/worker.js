// Runs the compiler in a worker so that it doesn't block the page.
//
//   const worker = new Worker(new URL('tinytypst/worker.js', import.meta.url), { type: 'module' });
//   worker.postMessage({ id: 1, type: 'load', options: {} });
//   worker.postMessage({ id: 2, type: 'file', path: '/data.csv', data });
//   worker.postMessage({ id: 3, type: 'compile', input: '= Hello', svg: { compact: true } });
//   worker.postMessage({ id: 4, type: 'pdf', options: {} });
//
// Each message is answered with { id, result } or { id, error }.
import { Typst } from './index.js';

let typst;
let current;
const handlers = {
  load: async ({ options }) => void (typst = Typst.load(options), await typst),
  file: async ({ path, data }) => (await typst).setFile(path, data),
  font: async ({ data }) => (await typst).addFont(data),
  async compile({ input, options, svg }) {
    current = await (await typst).compile(input, options);
    const { ok, diagnostics, pages } = current;
    return { ok, diagnostics, pages: pages.map((p) => ({ width: p.width, height: p.height, svg: p.svg(svg) })) };
  },
  // Exports the document that was compiled last.
  pdf: ({ options }) => current.pdf(options),
  html: async ({ input, options }) => (await typst).compileHtml(input, options),
};

// Handle one message after another, so that a file is set before a compilation
// that was requested after it.
let queue = Promise.resolve();
addEventListener('message', ({ data }) => {
  queue = queue.then(async () => {
    try {
      postMessage({ id: data.id, result: await handlers[data.type](data) });
    } catch (e) {
      postMessage({ id: data.id, error: String(e?.message ?? e) });
    }
  });
});
