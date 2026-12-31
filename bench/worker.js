// Measures one engine in a fresh worker. Both are used through their public
// interfaces, with the same documents and the same preloaded fonts.
const bytes = async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer());
const now = () => performance.now();
const median = (list) => list.sort((a, b) => a - b)[list.length >> 1];

const engines = {
  async tinytypst({ dist, fonts }) {
    const { Typst } = await import(`${dist}/index.js`);
    const wasm = await bytes(`${dist}/tinytypst.wasm`);
    const packs = new Map();
    for (const name of ['syntaxes', 'hyph/en']) packs.set(name, await bytes(`${dist}/packs/${name}`));
    for (const name of fonts) packs.set(`font/${name}`, await bytes(`${dist}/packs/font/${name}`));
    const start = now();
    const typst = await Typst.load({ wasm, loadResource: (name) => packs.get(name) ?? bytes(`${dist}/packs/${name}`) });
    const init = now() - start;
    const render = async (text) => {
      const doc = await typst.compile(text);
      if (!doc.ok) throw new Error(JSON.stringify(doc.diagnostics));
      return doc.svg();
    };
    return { init, render };
  },
  async typstts({ dist, base, fonts }) {
    const [{ $typst }, { loadFonts }] = await Promise.all([
      import('@myriaddreamin/typst.ts/dist/esm/contrib/snippet.mjs'),
      import('@myriaddreamin/typst.ts/dist/esm/options.init.mjs'),
    ]);
    const [compiler, renderer, ...data] = await Promise.all([
      bytes(`${base}/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm`),
      bytes(`${base}/typst-ts-renderer/pkg/typst_ts_renderer_bg.wasm`),
      ...fonts.map((f) => bytes(`${dist}/packs/font/${f}`)),
    ]);
    const start = now();
    $typst.setCompilerInitOptions({ getModule: () => compiler, beforeBuild: [loadFonts(data, { assets: false })] });
    $typst.setRendererInitOptions({ getModule: () => renderer, beforeBuild: [] });
    await $typst.getCompiler();
    await $typst.getRenderer();
    const init = now() - start;
    return { init, render: (mainContent) => $typst.svg({ mainContent }) };
  },
};

onmessage = async ({ data }) => {
  try {
    const { init, render } = await engines[data.engine](data);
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
