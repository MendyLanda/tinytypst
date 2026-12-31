import { DeferredCode, instantiateEngine } from './host.js';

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
  add(text, 'font/LibertinusSerif-Regular.core.otf');
  add(text && /^\s*=+ |\*\S|\bstrong\b|"bold"/m.test(source), 'font/LibertinusSerif-Bold.core.otf');
  add(text && /(^|[\s([])_[^\s_]|\bemph\b|"italic"/m.test(source), 'font/LibertinusSerif-Italic.core.otf');
  add(/\$/.test(source), 'font/NewCMMath-Book.core.otf');
  add(raw, 'font/DejaVuSansMono.core.ttf');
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

function countFonts(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < 12) return 0;
  const tag = view.getUint32(0);
  if (tag === 0x74746366) return view.getUint32(8); // ttcf
  return [0x00010000, 0x4f54544f, 0x74727565].includes(tag) ? 1 : 0;
}

/** One instance of the compiler and what it takes to create it again. */
class Host {
  engine;
  /** Whether all code is there. */
  complete = true;
  /** Resources that the current instance has. */
  has = new Set();
  /** Whether the instance has to be replaced. */
  stale = false;

  constructor(shared, module, loadDeferred) {
    Object.assign(this, { shared, module, loadDeferred });
  }

  /** Create an instance in the same state as the last one. */
  async start() {
    for (;;) {
      this.engine = await instantiateEngine(this.module);
      this.complete = !this.engine.split;
      this.stale = false;
      this.has.clear();
      if (this.deferred) await this.complete_(await this.deferred);
      this.attempt(() => this.#restore());
      if (!this.stale) return this;
      await this.fetchDeferred();
    }
  }

  /**
   * Call something that isn't part of a compilation. If it needs code that isn't
   * there yet, the instance is replaced before the next compilation. So it has
   * to be something that is restored from the shared state.
   */
  attempt(f) {
    if (this.stale) return undefined;
    try {
      return f();
    } catch (e) {
      if (!(e instanceof DeferredCode)) throw e;
      this.stale = true;
      return undefined;
    }
  }

  #restore() {
    const { config, fonts, files, manifest } = this.shared;
    if (manifest) this.engine.wasm.set_fonts(...this.engine.pass(manifest));
    if (config) this.configure(config);
    for (const font of fonts) this.engine.wasm.add_font(...this.engine.pass(font));
    for (const [path, [data, kind]] of files) this.setFile(path, data, kind);
  }

  /** Get the module with the rest of the code. */
  fetchDeferred() {
    if (!this.deferred) {
      this.deferred = this.loadDeferred();
      this.deferred.catch(() => (this.deferred = undefined));
    }
    return this.deferred;
  }

  async complete_(module) {
    if (this.complete) return;
    await this.engine.loadDeferred(module);
    this.complete = true;
  }

  configure({ inputs = {}, html = false }) {
    const flat = Object.entries(inputs).flat().join('\0');
    this.engine.wasm.configure(...this.engine.pass(flat), html);
  }

  setFile(path, data, kind) {
    const { wasm, pass } = this.engine;
    if (!wasm.set_file(...pass(path), ...pass(data), kind)) throw new Error(`invalid path: ${path}`);
  }
}

export class Typst {
  #options;
  #main;
  #pdf;
  /** The state that all instances share. */
  #shared = { config: undefined, fonts: [], files: new Map(), manifest: undefined };
  #loads = new Map();
  #queue = Promise.resolve();
  #sources = new Map();
  #generation = 0;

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
   * - `svg`: Default options for rendering, for example `{ compact: true }`.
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
    const { loadModule } = self.#options;
    let { wasm } = options;
    if (wasm === undefined) wasm = await loadModule('tinytypst.wasm');
    else if (typeof wasm === 'string' || wasm instanceof URL) wasm = await compileModule(await loadAsset(import.meta.url, wasm));
    else if (wasm instanceof Response) wasm = await compileModule(wasm);
    else if (!(wasm instanceof WebAssembly.Module)) wasm = await WebAssembly.compile(wasm);
    const { inputs, html } = options;
    if (inputs || html) self.#shared.config = { inputs, html };
    self.#main = await new Host(self.#shared, wasm, () => loadModule('deferred.wasm')).start();
    return self;
  }

  /** For tests. Not part of the public interface. */
  get [Symbol.for('tinytypst.engine')]() {
    const self = this;
    return {
      get engine() {
        return self.#main.engine;
      },
      get pdfEngine() {
        return self.#pdf.engine;
      },
      setFonts(manifest) {
        self.#shared.manifest = manifest;
        self.#main.attempt(() => self.#main.engine.wasm.set_fonts(...self.#main.engine.pass(manifest)));
      },
      run: (input, date, f) => self.#exclusive(() => self.#run(self.#main, input, date, f)),
      runPdf: (input, date, f) => self.#exclusive(async () => self.#run(await self.#pdfHost(), input, date, f)),
    };
  }

  /**
   * Wait until all code is there. Rarely used parts are loaded after the first
   * compilation, or when they are needed. Call this before going offline.
   */
  async ready() {
    await this.#exclusive(async () => {
      if (!this.#main.complete) await this.#main.complete_(await this.#main.fetchDeferred());
      if (this.#main.stale) await this.#main.start();
    });
  }

  /** Set `sys.inputs` and enable the experimental HTML feature. */
  configure({ inputs = {}, html = false } = {}) {
    this.#shared.config = { inputs, html };
    for (const host of this.#hosts()) host.attempt(() => host.configure(this.#shared.config));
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

  #hosts() {
    return this.#pdf?.engine ? [this.#main, this.#pdf] : [this.#main];
  }

  #setFile(path, data, kind) {
    for (const host of this.#hosts()) host.attempt(() => host.setFile(path, data, kind));
    if (kind === 2) this.#shared.files.delete(path);
    else this.#shared.files.set(path, [data, kind]);
  }

  /** Add a font file (OTF, TTF or a collection). Returns how many fonts it has. */
  addFont(data) {
    data = toBytes(data);
    const counts = this.#hosts().map((host) =>
      host.attempt(() => host.engine.wasm.add_font(...host.engine.pass(data))),
    );
    // If this isn't known yet, get it from the header.
    const count = counts[0] ?? countFonts(data);
    if (count) this.#shared.fonts.push(data);
    return count;
  }

  /** Load packs ahead of time, so that a document needs just one pass. */
  async preload(...names) {
    await Promise.all(names.map((name) => this.#load(this.#main, name)));
  }

  /**
   * Compile a document. Takes the source text, or `{ main: path }`.
   * Resolves to `{ ok, pages, diagnostics, svg(), pdf() }`.
   */
  compile(input, { date = new Date() } = {}) {
    return this.#exclusive(async () => {
      const host = this.#main;
      // Let the background load finish if compilations directly follow another.
      if (!host.complete && host.deferred) await new Promise((resolve) => setTimeout(resolve));
      const defaults = { pretty: false, compact: false, gap: 0, ...this.#options.svg };
      const render = ({ wasm, read }, page, { pretty, compact, gap }) =>
        read(wasm.svg(page ?? -1, pretty, compact, gap));
      let early;
      const report = await this.#run(host, input, date, (engine) => {
        const report = engine.json(engine.wasm.compile());
        // Rendering is synchronous, so if it might need code that isn't there,
        // that has to be found out now.
        early = host.complete || report.missing ? undefined : report.pages.map((_, i) => render(engine, i, defaults));
        return report;
      });
      const generation = ++this.#generation;
      const svg = (page, options) => {
        if (generation !== this.#generation) throw new Error('the document was replaced by a newer compilation');
        if (!report.pages.length) throw new Error('there is no document');
        if (page >= report.pages.length) throw new RangeError(`there is no page ${page}`);
        options = { ...defaults, ...options };
        const same = options.pretty === defaults.pretty && options.compact === defaults.compact;
        if (early && page !== undefined && same) return early[page];
        return render(host.engine, page, options);
      };
      // The document may change until the PDF is requested.
      const files = new Map(this.#shared.files);
      this.#loadRest();
      return {
        ok: report.pages.length > 0,
        diagnostics: report.diagnostics,
        pages: report.pages.map(([width, height], i) => ({ width, height, svg: (o) => svg(i, o) })),
        /** All pages in one SVG. */
        svg: (options) => svg(undefined, options),
        /** Export as PDF, with another module that is loaded for this. */
        pdf: (options) => this.#exportPdf(input, date, files, options),
      };
    });
  }

  /** Compile a document to HTML. Requires `html: true` when loading. */
  compileHtml(input, { date = new Date(), pretty = false } = {}) {
    return this.#exclusive(async () => {
      const report = await this.#run(this.#main, input, date, ({ json, wasm }) => json(wasm.compile_html(pretty)));
      this.#generation++;
      this.#loadRest();
      return { ok: report.html !== undefined, ...report };
    });
  }

  #exportPdf(input, date, files, { standards = [], tagged = true } = {}) {
    return this.#exclusive(async () => {
      const host = await this.#pdfHost();
      // Restore the files as they were when the document was compiled.
      const { files: current } = this.#shared;
      const differ = [...new Set([...files.keys(), ...current.keys()])].filter((p) => files.get(p)?.[0] !== current.get(p)?.[0]);
      const apply = (map) => {
        for (const path of differ) host.attempt(() => host.setFile(path, ...(map.get(path) ?? [new Uint8Array(), 2])));
      };
      apply(files);
      try {
        const source = typeof input === 'string' ? { main: '/main.typ' } : input;
        let data;
        const report = await this.#run(host, source, date, ({ wasm, pass, json, read, readBytes }) => {
          const report = json(wasm.compile());
          if (report.missing || !report.pages.length) return report;
          const result = json(wasm.pdf(...pass([].concat(standards).join(',')), tagged));
          if (!result.missing && !result.diagnostics.length) data = readBytes(wasm.pdf_data());
          return result;
        });
        if (data) return data;
        const messages = report.diagnostics.filter((d) => d.severity === 'error');
        throw Object.assign(new Error(messages.map((d) => d.message).join('\n')), { diagnostics: messages });
      } finally {
        apply(this.#shared.files);
      }
    });
  }

  async #pdfHost() {
    if (!this.#pdf) {
      const host = new Host(this.#shared, await this.#options.loadModule('pdf.wasm'));
      this.#pdf = await host.start();
    }
    return this.#pdf;
  }

  /** Load the rest of the code in the background. */
  #loadRest() {
    const host = this.#main;
    if (host.complete || this.#options.background === false) return;
    host.fetchDeferred().then(
      (module) => this.#exclusive(() => host.complete_(module)).then(() => this.#loads.clear()),
      () => {}, // It is requested again when it is needed.
    );
  }

  // Calls that are made concurrently run one after another.
  #exclusive(f) {
    const result = this.#queue.then(f);
    this.#queue = result.catch(() => {});
    return result;
  }

  async #run(host, input, date, compile) {
    let main = '/main.typ';
    if (typeof input === 'string') this.setFile(main, input);
    else main = absolute(input.main);
    if (this.#options.predict !== false) {
      for (const [path, source] of this.#sources) {
        // Ignore failures, they are reported if it is really needed.
        await Promise.all(predictResources(source).map((name) => this.#load(host, name).catch(() => {})));
        this.#sources.delete(path);
      }
    }
    for (;;) {
      if (host.stale) {
        await host.fetchDeferred();
        await host.start();
      }
      const { wasm, pass } = host.engine;
      if (!wasm.set_main(...pass(main))) throw new Error(`invalid path: ${main}`);
      if (date) wasm.set_time(Math.floor(date.getTime() / 1000), -date.getTimezoneOffset());
      let report;
      try {
        report = compile(host.engine);
      } catch (e) {
        // The instance is in an undefined state, so replace it.
        if (e instanceof DeferredCode) await host.fetchDeferred();
        await host.start();
        if (e instanceof DeferredCode) continue;
        throw e instanceof WebAssembly.RuntimeError ? new Error(`the compiler crashed: ${e.message}`, { cause: e }) : e;
      }
      if (!report.missing) return report;
      await Promise.all(report.missing.map((name) => this.#load(host, name)));
    }
  }

  async #load(host, name) {
    const { readFile, loadPackage, loadResource, loadModule } = this.#options;
    if (name === 'wasm') return host.engine.compilePending();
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
    if (host.has.has(name)) return;
    // Keep what was loaded, in case that the instance has to be replaced.
    let load = this.#loads.get(name);
    if (!load) {
      load = name.startsWith('module/') ? loadModule(`${name.slice(7)}.wasm`) : Promise.resolve(loadResource(name)).then(toBytes);
      this.#loads.set(name, load);
      load.catch(() => this.#loads.delete(name));
    }
    const { engine } = host;
    const data = await load;
    if (host.has.has(name) || engine !== host.engine) return;
    host.has.add(name);
    if (name.startsWith('module/')) await engine.setModule(name.slice(7), data);
    else host.attempt(() => engine.provide(name, data));
  }
}
