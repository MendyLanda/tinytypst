import { instantiateEngine } from './host.js';

/** Loads assets that ship with this package. Uses `fetch`, or `fs` in Node. */
async function loadAsset(base, name) {
  const url = new URL(name, base);
  if (url.protocol === 'file:') {
    const fs = await import(/* @vite-ignore */ 'node:fs/promises');
    return new Response(await fs.readFile(url));
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`failed to load ${url}: HTTP ${response.status}`);
  return response;
}

async function compileModule(response) {
  // Streaming needs the right MIME type, which not all servers send.
  if (WebAssembly.compileStreaming && response.headers.get('content-type') === 'application/wasm') {
    return WebAssembly.compileStreaming(response);
  }
  return WebAssembly.compile(await response.arrayBuffer());
}

const toBytes = (data) =>
  typeof data === 'string'
    ? new TextEncoder().encode(data)
    : data instanceof Uint8Array
      ? data
      : new Uint8Array(data);

const absolute = (path) => (/^[/@]/.test(path) ? path : `/${path}`);

/** Extract the regular files of a tar archive. */
export function untar(data) {
  const files = [];
  const text = new TextDecoder();
  const field = (at, len) => text.decode(data.subarray(at, at + len)).replace(/\0[^]*/, '');
  let longName;
  for (let at = 0; at + 512 <= data.length && data[at]; ) {
    const size = parseInt(field(at + 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(data[at + 156] || 48);
    const body = data.subarray(at + 512, at + 512 + size);
    const prefix = field(at + 257, 5) === 'ustar' ? field(at + 345, 155) : '';
    const name = longName ?? (prefix ? `${prefix}/` : '') + field(at, 100);
    longName = undefined;
    if (type === 'L') longName = text.decode(body).replace(/\0[^]*/, '');
    else if (type === 'x') longName = /\d+ path=([^\n]*)\n/.exec(text.decode(body))?.[1];
    else if (type === '0') files.push([name.replace(/^\.?\//, ''), body]);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

/**
 * Guess which resources a document needs from its source. What is needed is
 * determined by compiling, but then the document has to be compiled again. This
 * avoids that for common cases. A wrong guess doesn't affect the result.
 */
export function predictResources(source) {
  const names = [];
  const add = (condition, ...list) => condition && names.push(...list);
  // With other fonts, the default ones are most likely not needed.
  const text = !/\bfont:/.test(source);
  const raw = /`|\braw\(/.test(source);
  add(text, 'font/LibertinusSerif-Regular.otf');
  add(text && /^\s*=+ |\*\S|\bstrong\b|"bold"/m.test(source), 'font/LibertinusSerif-Bold.otf');
  add(text && /(^|[\s([])_[^\s_]|\bemph\b|"italic"/m.test(source), 'font/LibertinusSerif-Italic.otf');
  add(/\$/.test(source), 'font/NewCMMath-Regular.otf');
  add(raw, 'font/DejaVuSansMono.ttf');
  add(/```(?!typ[cm]?\b)\w|\blang:\s*"(?!typ[cm]?")\w{3,}"|\braw\([^)]*lang:/.test(source), 'syntaxes');
  const lang = /\blang:\s*"([a-z]{2})"/.exec(source)?.[1] ?? 'en';
  add(/\bjustify:\s*true|\bhyphenate:\s*true/.test(source) && HYPHENATED.has(lang), `hyph/${lang}`);
  if (/\bbibliography\(/.test(source)) {
    names.push('csl-locale/en');
    add(!/\bstyle:/.test(source), 'csl/ieee');
  }
  return names;
}

const HYPHENATED = new Set(
  'af be bg ca cs da de el en es et fi fr hr hu is it ka ku la lt mn nl no pl pt ru sk sl sq sr sv tk tr uk'.split(' '),
);

export class Typst {
  #engine;
  #options;
  #loads = new Map();
  #queue = Promise.resolve();
  #sources = new Map();

  /**
   * Load the compiler.
   *
   * - `assets`: URL of the directory with the `.wasm` files and packs.
   * - `wasm`: The engine as a URL, response, bytes, or module.
   * - `readFile(path)`: Called for project files that weren't added. Returns
   *   the data, `null` if there is no such file, or `{ directory: true }`.
   * - `loadPackage(spec)`: Returns the `.tar.gz` for a package.
   * - `loadResource(name)`: Overrides how packs are loaded.
   * - `predict`: Set to `false` to only load what is known to be needed.
   * - `inputs`, `html`: See `configure`.
   */
  static async load(options = {}) {
    const self = new Typst();
    const base = new URL(options.assets ?? './', import.meta.url);
    self.#options = {
      loadResource: async (name) => new Uint8Array(await (await loadAsset(base, `packs/${name}`)).arrayBuffer()),
      loadPackage: async (spec) => {
        const [, namespace, name, version] = /^@([^/]+)\/([^:]+):(.+)$/.exec(spec);
        const response = await fetch(`https://packages.typst.org/${namespace}/${name}-${version}.tar.gz`);
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`failed to load ${spec}: HTTP ${response.status}`);
        return response;
      },
      loadModule: async (name) => compileModule(await loadAsset(base, name)),
      ...options,
    };
    let { wasm } = options;
    if (wasm === undefined) wasm = await self.#options.loadModule('tinytypst.wasm');
    else if (typeof wasm === 'string' || wasm instanceof URL) wasm = await compileModule(await loadAsset(import.meta.url, wasm));
    else if (wasm instanceof Response) wasm = await compileModule(wasm);
    else if (!(wasm instanceof WebAssembly.Module)) wasm = await WebAssembly.compile(wasm);
    self.#engine = await instantiateEngine(wasm);
    if (options.inputs || options.html) self.configure(options);
    return self;
  }

  /** For tests. Not part of the public interface. */
  get [Symbol.for('tinytypst.engine')]() {
    return { ...this.#engine, run: (...args) => this.#exclusive(() => this.#run(...args)) };
  }

  /** Set `sys.inputs` and enable the experimental HTML feature. */
  configure({ inputs = {}, html = false } = {}) {
    const flat = Object.entries(inputs).flat().join('\0');
    this.#engine.wasm.configure(...this.#engine.pass(flat), html);
  }

  /** Add or change a file. */
  setFile(path, data) {
    path = absolute(path);
    this.#setFile(path, toBytes(data), 1);
    if (typeof data === 'string' && /\.typ$/.test(path)) this.#sources.set(path, data);
  }

  /** Forget a file. */
  removeFile(path) {
    this.#sources.delete(absolute(path));
    this.#setFile(absolute(path), new Uint8Array(), 2);
  }

  #setFile(path, data, kind) {
    const { wasm, pass } = this.#engine;
    if (!wasm.set_file(...pass(path), ...pass(data), kind)) throw new Error(`invalid path: ${path}`);
  }

  /** Add a font file (OTF, TTF or a collection). Returns how many fonts it has. */
  addFont(data) {
    return this.#engine.wasm.add_font(...this.#engine.pass(toBytes(data)));
  }

  /** Load packs ahead of time, so that a document needs just one pass. */
  async preload(...names) {
    await Promise.all(names.map((name) => this.#load(name)));
  }

  /**
   * Compile a document. Takes the source text, or `{ main: path }`.
   * Resolves to `{ pages, diagnostics, svg() }`.
   */
  compile(input, { date = new Date() } = {}) {
    return this.#exclusive(async () => {
      const { wasm, json, read } = this.#engine;
      const report = await this.#run(input, date, () => json(wasm.compile()));
      let current = true;
      this.invalidate = () => (current = false);
      const render = (page, { pretty = false, gap = 0 } = {}) => {
        if (!current) throw new Error('the document was replaced by a newer compilation');
        if (!report.pages.length) throw new Error('there is no document');
        if (page >= report.pages.length) throw new RangeError(`there is no page ${page}`);
        return read(wasm.svg(page ?? -1, pretty, gap));
      };
      return {
        ok: report.pages.length > 0,
        diagnostics: report.diagnostics,
        pages: report.pages.map(([width, height], i) => ({ width, height, svg: (o) => render(i, o) })),
        /** All pages in one SVG. */
        svg: (options) => render(undefined, options),
      };
    });
  }

  /** Compile a document to HTML. Requires `html: true` when loading. */
  compileHtml(input, { date = new Date(), pretty = false } = {}) {
    return this.#exclusive(async () => {
      const { wasm, json } = this.#engine;
      const report = await this.#run(input, date, () => json(wasm.compile_html(pretty)));
      return { ok: report.html !== undefined, ...report };
    });
  }

  // Calls that are made concurrently run one after another.
  #exclusive(f) {
    const result = this.#queue.then(f);
    this.#queue = result.catch(() => {});
    return result;
  }

  async #run(input, date, compile) {
    const { wasm, pass } = this.#engine;
    this.invalidate?.();
    let main = '/main.typ';
    if (typeof input === 'string') this.setFile(main, input);
    else main = absolute(input.main);
    if (!wasm.set_main(...pass(main))) throw new Error(`invalid path: ${main}`);
    if (date) wasm.set_time(Math.floor(date.getTime() / 1000), -date.getTimezoneOffset());
    if (this.#options.predict !== false) {
      for (const [path, source] of this.#sources) {
        // Ignore failures, they are reported if it is really needed.
        await Promise.all(predictResources(source).map((name) => this.#load(name).catch(() => {})));
        this.#sources.delete(path);
      }
    }
    for (;;) {
      const report = compile();
      if (!report.missing) return report;
      await Promise.all(report.missing.map((name) => this.#load(name)));
    }
  }

  #load(name) {
    if (/^(file|wasm$)/.test(name)) return this.#loadNow(name);
    let load = this.#loads.get(name);
    if (!load) {
      load = this.#loadNow(name);
      this.#loads.set(name, load);
      load.catch(() => this.#loads.delete(name));
    }
    return load;
  }

  async #loadNow(name) {
    const { provide, setModule, compilePending } = this.#engine;
    const { readFile, loadPackage, loadResource, loadModule } = this.#options;
    if (name === 'wasm') return compilePending();
    if (name.startsWith('module/')) return setModule(name.slice(7), await loadModule(`${name.slice(7)}.wasm`));
    if (name.startsWith('file/')) {
      const path = name.slice(4);
      const data = await readFile?.(path);
      if (data == null) return this.#setFile(path, new Uint8Array(), 0);
      if (data.directory) return this.#setFile(path, new Uint8Array(), 3);
      return this.#setFile(path, toBytes(data), 1);
    }
    if (name.startsWith('package/')) {
      const spec = name.slice(8);
      let data = await loadPackage(spec);
      if (data == null) return this.#setFile(`${spec}/typst.toml`, new Uint8Array(), 0);
      if (!(data instanceof Response)) data = new Response(data);
      const stream = data.body.pipeThrough(new DecompressionStream('gzip'));
      for (const [path, body] of untar(new Uint8Array(await new Response(stream).arrayBuffer()))) {
        this.#setFile(`${spec}/${path}`, body, 1);
      }
      return;
    }
    provide(name, toBytes(await loadResource(name)));
  }
}
