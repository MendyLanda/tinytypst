// Runs a part of the official test suite in a browser's worker.
import { parseHashes, runTests } from './suite.js';

const get = async (url) => {
  const response = await fetch(url);
  return response.ok ? response : null;
};
const bytes = async (url) => new Uint8Array(await (await get(url)).arrayBuffer());

onmessage = async ({ data: { tests, packageFiles } }) => {
  const [svg, extra, html, pdf, wasm, fonts] = await Promise.all([
    get('/typst/tests/ref/svg/hashes.txt').then((r) => r.text()),
    get('/test/extra/svg-hashes.txt').then((r) => r.text()),
    get('/typst/tests/ref/html/hashes.txt').then((r) => r.text()),
    get('/typst/tests/ref/pdf/hashes.txt').then((r) => r.text()),
    bytes('/build/suite/tinytypst.wasm'),
    bytes('/build/suite/fonts.bin'),
  ]);
  const env = {
    pdf: true,
    wasm,
    fonts,
    loadModule: async (name) => WebAssembly.compile(await bytes(`/build/suite/${name}`)),
    loadResource: async (name) =>
      new Uint8Array(await ((await get(`/build/packs/${name}`)) ?? (await get(`/build/suite/${name}`))).arrayBuffer()),
    readFile: async (path) => {
      const response = await get((path.startsWith('/assets/') ? '' : '/typst') + path.split('/').map(encodeURIComponent).join('/'));
      if (!response) return null;
      if (response.headers.get('x-directory')) return { directory: true };
      return new Uint8Array(await response.arrayBuffer());
    },
    packageFiles: await Promise.all(packageFiles.map(async ([name, url]) => [name, await bytes(url)])),
  };
  postMessage(await runTests(tests, { svg: { ...parseHashes(svg), ...parseHashes(extra) }, html: parseHashes(html), pdf: parseHashes(pdf) }, env));
};
