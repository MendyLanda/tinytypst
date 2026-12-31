// Measures one engine in a fresh worker. Both are used through their public
// interfaces, with the same documents and the same preloaded fonts.
const bytes = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};
const now = () => performance.now();
const median = (list) => list.sort((a, b) => a - b)[list.length >> 1];

const engines = {
  async tinytypst({ dist, fonts, compact }) {
    const { Typst } = await import(`${dist}/index.js`);
    const wasm = await bytes(`${dist}/tinytypst.wasm`);
    const packs = new Map();
    for (const name of ['syntaxes', 'hyph/en']) packs.set(name, await bytes(`${dist}/packs/${name}`));
    for (const full of fonts) {
      const name = `font/${full.replace(/\.(?=\w+$)/, '.core.')}`;
      packs.set(name, await bytes(`${dist}/packs/${name}`));
    }
    const deferred = await bytes(`${dist}/deferred.wasm`);
    const start = now();
    const loadModule = () => WebAssembly.compile(deferred);
    const typst = await Typst.load({ wasm, loadModule, svg: { compact }, loadResource: (name) => packs.get(name) ?? bytes(`${dist}/packs/${name}`) });
    const init = now() - start;
    const render = async (text) => {
      const doc = await typst.compile(text);
      if (!doc.ok) throw new Error(JSON.stringify(doc.diagnostics));
      return doc.pages.map((page) => page.svg()).join('');
    };
    return { init, render };
  },
  async typstts({ dist, base, fonts }) {
    const [{ createTypstCompiler }, { createTypstRenderer }, { loadFonts }] = await Promise.all([
      import('@myriaddreamin/typst.ts/dist/esm/compiler.mjs'),
      import('@myriaddreamin/typst.ts/dist/esm/renderer.mjs'),
      import('@myriaddreamin/typst.ts/dist/esm/options.init.mjs'),
    ]);
    const [compilerWasm, rendererWasm, ...data] = await Promise.all([
      bytes(`${base}/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm`),
      bytes(`${base}/typst-ts-renderer/pkg/typst_ts_renderer_bg.wasm`),
      ...fonts.map((f) => bytes(`${dist}/packs/font/${f}`)),
    ]);
    const start = now();
    const compiler = createTypstCompiler();
    const renderer = createTypstRenderer();
    await compiler.init({ getModule: () => compilerWasm, beforeBuild: [loadFonts(data, { assets: false })] });
    await renderer.init({ getModule: () => rendererWasm });
    const init = now() - start;
    const render = async (text) => {
      // The path stays the same, so that results from the last compilation can
      // be reused. (The library's `$typst` helper picks a new one every time.)
      compiler.addSource('/main.typ', text);
      const { result, diagnostics } = await compiler.compile({ mainFilePath: '/main.typ', diagnostics: 'full' });
      if (!result) throw new Error(JSON.stringify(diagnostics));
      return renderer.runWithSession(async (renderSession) => {
        renderer.manipulateData({ renderSession, action: 'reset', data: result });
        return renderer.renderSvg({ renderSession });
      });
    };
    return { init, render };
  },
};

onmessage = async ({ data }) => {
  try {
    const compact = data.engine === 'compact';
    const { init, render } = await engines[compact ? 'tinytypst' : data.engine]({ ...data, compact });
    const text = await (await fetch(`/bench/docs/${data.doc}.typ`)).text();
    const start = now();
    const svg = await render(text);
    const cold = now() - start;
    // Typing at the end of the document.
    const edits = [];
    for (let i = 0; i < data.edits; i++) {
      const start = now();
      await render(`${text}\nEdit ${i}`);
      edits.push(now() - start);
    }
    postMessage({ init, cold, edit: median(edits), size: svg.length });
  } catch (e) {
    postMessage({ error: String(e?.stack ?? e).slice(0, 800) });
  }
};
