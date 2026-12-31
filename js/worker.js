// The other side of `client.js`. The messages are not a public interface.
import { Typst } from './index.js';

let typst;
let lastCall = 0;
const calls = new Map();
const documents = new Map();

/** Calls a function that was passed as an option. */
const callback = (call) => (...args) =>
  new Promise((resolve, reject) => {
    calls.set(++lastCall, { resolve, reject });
    postMessage({ id: lastCall, call, args });
  });

const handlers = {
  async load({ options, callbacks }) {
    typst = await Typst.load({ ...options, ...Object.fromEntries(callbacks.map((name) => [name, callback(name)])) });
  },
  async compile({ id, input, options }) {
    const document = await typst.compile(input, options);
    documents.set(id, document);
    const { ok, diagnostics, pages } = document;
    return { id, ok, diagnostics, pages: pages.map((page) => ({ ...page, svg: page.svg() })) };
  },
  pdf: ({ document, options }) => documents.get(document).pdf(options),
  html: ({ input, options }) => typst.compileHtml(input, options),
  async font({ data }) {
    typst.addFont(typeof data === 'string' ? await (await fetchFont(data)).arrayBuffer() : data instanceof Blob ? await data.arrayBuffer() : data);
  },
  ready: ({ options }) => typst.ready(options),
};

async function fetchFont(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`failed to load ${url}: HTTP ${response.status}`);
  return response;
}

addEventListener('message', async ({ data }) => {
  if (data.type === 'release') return documents.delete(data.document);
  if (data.type === 'answer') {
    const { resolve, reject } = calls.get(data.call);
    calls.delete(data.call);
    return data.error === undefined ? resolve(data.result) : reject(new Error(data.error));
  }
  try {
    postMessage({ id: data.id, result: await handlers[data.type](data) });
  } catch (e) {
    postMessage({ id: data.id, error: { message: String(e?.message ?? e), ...(e?.diagnostics && { diagnostics: e.diagnostics }) } });
  }
});
