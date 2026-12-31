import { instantiateEngine } from './host.js';
import { LANGUAGES } from './languages.js';

/** Loads assets that ship with this package. Uses `fetch`, or `fs` in Node. */
async function loadAsset(base, name) {
  let url;
  try {
    // Without a bundler or on some servers, the URL of this file isn't known.
    url = new URL(name, base());
  } catch (cause) {
    throw new Error(`can't load ${name} because its URL is unknown: use the \`assets\` option, or provide it with \`loadModule\` or \`loadResource\``, { cause });
  }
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
  // Other alphabets are only in the larger partial version of the math font.
  const math = /\b(frak|sans|mono)\(/.test(source) ? '' : /\b(bb|bold|cal|scr)\(/.test(source) ? '.more' : '.core';
  add(/\$/.test(source), `font/NewCMMath-Book${math}.otf`);
  add(raw, 'font/DejaVuSansMono.core.ttf');
  const languages = new Set([...source.matchAll(/```([\w+#-]+)|\braw\([^)]*\blang:\s*"([^"]+)"/g)].map((m) => (m[1] ?? m[2]).toLowerCase()));
  for (const name of ['typ', 'typc', 'typm']) languages.delete(name); // These are built in.
  add(raw, 'syntaxes'); // Also for plain text
  for (const [names, syntaxes] of Object.entries(LANGUAGES)) {
    add(names.split(' ').some((name) => languages.has(name)), ...syntaxes.split(' ').map((n) => `syntax/${n}`));
  }
  add(/\blorem\(/.test(source), 'lorem');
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

/**
 * The modules with code that isn't always needed, in the order in which they have
 * to be loaded.
 */
const PARTS = ['deferred.wasm', 'pdf.wasm', 'pdf-rare.wasm'];
/** How many of them there have to be so that nothing can be missing. */
const COMPILE = 1;
const EXPORT = 3;

/** The downloads of `PARTS`, which are shared between instances. */
class Parts {
  #downloads = [];

  constructor(loadModule) {
    this.loadModule = loadModule;
  }

  fetch(index) {
    if (!this.#downloads[index]) {
      const download = Promise.resolve(this.loadModule(PARTS[index]));
      this.#downloads[index] = download;
      download.catch(() => (this.#downloads[index] = undefined));
    }
    return this.#downloads[index];
  }

  /** How many are there or on their way. */
  get requested() {
    return this.#downloads.findLastIndex((download) => download) + 1;
  }
}

/** Export the document that an engine has. */
function writePdf({ wasm, pass, json, readBytes }, { standards = [], tagged = true } = {}) {
  const report = json(wasm.pdf(...pass([].concat(standards).join(',')), tagged));
  return { report, missing: report.missing, data: report.missing || report.diagnostics.length ? undefined : readBytes(wasm.pdf_data()) };
}

const crash = (error) =>
  error instanceof WebAssembly.RuntimeError ? new Error(`the compiler crashed: ${error.message}`, { cause: error }) : error;

/** One instance of the compiler and what it takes to create it again. */
class Host {
  engine;
  /** The document that the instance has. */
  document;
  /** Resources that the current instance has. */
  has = new Set();
  /** Whether the instance has to be replaced. */
  stale = false;

  constructor(shared, module, parts) {
    Object.assign(this, { shared, module, parts });
  }

  /** Whether everything is there to compile. */
  get complete() {
    return this.engine.parts >= COMPILE;
  }

  /** Create an instance in the same state as the last one. */
  async start() {
    for (;;) {
      this.engine = await instantiateEngine(this.module);
      this.document = undefined;
      this.stale = false;
      this.has.clear();
      // Everything that was requested before is most likely needed again.
      await this.load(this.parts.requested);
      this.attempt(() => this.#restore());
      if (!this.stale) return this;
      await this.parts.fetch(0);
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
      if (!this.engine.isDeferred(e, COMPILE)) throw e;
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

  /** Add parts until there are at least as many. */
  async load(count) {
    const { parts } = this.engine;
    const missing = PARTS.slice(parts, count).map((_, i) => this.parts.fetch(parts + i));
    for (const part of await Promise.all(missing)) await this.engine.addPart(part);
  }

  configure({ inputs = {}, html = false }) {
    const flat = Object.entries(inputs).flat().join('\0');
    this.engine.wasm.configure(...this.engine.pass(flat), html);
  }

  /** Change a file, also for instances that replace this one. */
  changeFile(path, data, kind) {
    this.attempt(() => this.setFile(path, data, kind));
    if (kind === 2) this.shared.files.delete(path);
    else this.shared.files.set(path, [data, kind]);
  }

  setFile(path, data, kind) {
    const { wasm, pass } = this.engine;
    if (!wasm.set_file(...pass(path), ...pass(data), kind)) throw new Error(`invalid path: ${path}`);
  }
}

export class Typst {
  #options;
  #main;
  /** The state that all instances share. */
  #shared = { config: undefined, fonts: [], files: new Map(), manifest: undefined };
  #loads = new Map();
  #queue = Promise.resolve();
  #sources = new Map();
  /** The document that can be rendered. */
  #current;

  /**
   * Load the compiler.
   *
   * - `assets`: URL of the directory with the `.wasm` files and packs.
   * - `wasm`: The engine as a URL, response, bytes, or module.
   * - `readFile(path)`: Called for project files that weren't added. Returns
   *   the data, `null` if there is no such file, or `{ directory: true }`.
   * - `loadPackage(spec)`: Returns the `.tar.gz` for a package.
   * - `loadResource(name)`: Overrides how packs are loaded.
   * - `document`: The source of the first document. What it most likely needs is
   *   then loaded together with the compiler, which is faster.
   * - `predict`: Set to `false` to only load what is known to be needed.
   * - `svg`: Default options for rendering, for example `{ compact: true }`.
   * - `lowMemory`: For servers. Drop what was cached after each compilation and
   *   export, and export without a copy of the memory.
   * - `inputs`, `html`: See `configure`.
   */
  static async load(options = {}) {
    const self = new Typst();
    // Only needed if something isn't provided by the caller.
    const base = () => new URL(options.assets ?? './', import.meta.url);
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
    // Load what the first document needs at the same time as the compiler.
    if (options.document) for (const name of predictResources(options.document)) self.#fetch(name).catch(() => {});
    let { wasm } = options;
    if (wasm === undefined) wasm = await loadModule('tinytypst.wasm');
    else if (typeof wasm === 'string' || wasm instanceof URL) wasm = await compileModule(await loadAsset(() => import.meta.url, wasm));
    else if (wasm instanceof Response) wasm = await compileModule(wasm);
    else if (!(wasm instanceof WebAssembly.Module)) wasm = await WebAssembly.compile(wasm);
    const { inputs, html } = options;
    if (inputs || html) self.#shared.config = { inputs, html };
    self.#main = await new Host(self.#shared, wasm, new Parts(loadModule)).start();
    return self;
  }

  /** For tests. Not part of the public interface. */
  get [Symbol.for('tinytypst.engine')]() {
    const self = this;
    return {
      get engine() {
        return self.#main.engine;
      },
      setFonts(manifest) {
        self.#shared.manifest = manifest;
        self.#main.attempt(() => self.#main.engine.wasm.set_fonts(...self.#main.engine.pass(manifest)));
      },
      run: (input, date, f) => self.#exclusive(() => self.#run(self.#main, input, date, f)),
      runPdf: (input, date, prepare, options) =>
        self.#exclusive(async () => {
          const report = await self.#run(self.#main, input, date, ({ json, wasm }) => json(wasm.compile()));
          self.#main.document = { report };
          prepare(self.#main.engine);
          return self.#exportCurrent(self.#main, options);
        }),
    };
  }

  /**
   * Wait until all code is there. Rarely used parts are loaded after the first
   * compilation, or when they are needed. Call this before going offline. With
   * `pdf`, this includes the code for exporting PDFs.
   */
  async ready({ pdf = false } = {}) {
    await this.#exclusive(async () => {
      await this.#main.load(pdf ? EXPORT : COMPILE);
      if (this.#main.stale) await this.#main.start();
    });
  }

  /** Set `sys.inputs` and enable the experimental HTML feature. */
  configure({ inputs = {}, html = false } = {}) {
    this.#shared.config = { inputs, html };
    this.#main.attempt(() => this.#main.configure(this.#shared.config));
  }

  /** Add or change a file. */
  setFile(path, data) {
    path = absolute(path);
    this.#main.changeFile(path, toBytes(data), 1);
    if (typeof data === 'string' && /\.typ$/.test(path)) this.#sources.set(path, data);
  }

  /** Forget a file. */
  removeFile(path) {
    this.#sources.delete(absolute(path));
    this.#main.changeFile(absolute(path), new Uint8Array(), 2);
  }

  /** Add a font file (OTF, TTF or a collection). Returns how many fonts it has. */
  addFont(data) {
    data = toBytes(data);
    const { engine } = this.#main;
    // If the engine can't tell yet, get it from the header.
    const count = this.#main.attempt(() => engine.wasm.add_font(...engine.pass(data))) ?? countFonts(data);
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
      if (!host.complete && host.parts.requested) await new Promise((resolve) => setTimeout(resolve));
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
      // The files and settings may change until the PDF is requested.
      const shared = { ...this.#shared, files: new Map(this.#shared.files), fonts: [...this.#shared.fonts] };
      const document = { input: typeof input === 'string' ? { main: '/main.typ' } : input, date, shared, report };
      this.#current = host.document = document;
      const svg = (page, options) => {
        if (document !== this.#current) throw new Error('the document was replaced by a newer compilation');
        if (!report.pages.length) throw new Error('there is no document');
        if (page >= report.pages.length) throw new RangeError(`there is no page ${page}`);
        options = { ...defaults, ...options };
        const same = options.pretty === defaults.pretty && options.compact === defaults.compact;
        if (early && page !== undefined && same) return early[page];
        if (document !== host.document) throw new Error('the document was replaced by a newer compilation');
        return render(host.engine, page, options);
      };
      this.#loadRest();
      return {
        ok: report.pages.length > 0,
        diagnostics: report.diagnostics,
        pages: report.pages.map(([width, height], i) => ({ width, height, svg: (o) => svg(i, o) })),
        /** All pages in one SVG. */
        svg: (options) => svg(undefined, options),
        /** Export as PDF, with more code that is loaded for this. */
        pdf: (options) => this.#exportPdf(document, options),
      };
    });
  }

  /** Compile a document to HTML. Requires `html: true` when loading. */
  compileHtml(input, { date = new Date(), pretty = false } = {}) {
    return this.#exclusive(async () => {
      const report = await this.#run(this.#main, input, date, ({ json, wasm }) => json(wasm.compile_html(pretty)));
      this.#current = undefined;
      this.#loadRest();
      return { ok: report.html !== undefined, ...report };
    });
  }

  #exportPdf(document, options) {
    return this.#exclusive(async () => {
      const host = this.#main;
      let result;
      // This is just an export if the compiler still has the document. Otherwise,
      // it is compiled again, elsewhere because the current one is still in use.
      if (host.document === document && !host.stale) result = await this.#exportCurrent(host, options);
      this.#forget(host);
      if (!result) {
        const other = await new Host(document.shared, host.module, host.parts).start();
        await other.load(EXPORT - 1);
        result = await this.#run(other, document.input, document.date, (engine) => {
          const report = engine.json(engine.wasm.compile());
          return report.missing || !report.pages.length ? { report, missing: report.missing } : writePdf(engine, options);
        }, EXPORT);
      }
      if (result.data) return result.data;
      const messages = result.report.diagnostics.filter((d) => d.severity === 'error');
      throw Object.assign(new Error(messages.map((d) => d.message).join('\n')), { diagnostics: messages });
    });
  }

  /** Export the document that the host has. */
  async #exportCurrent(host, options) {
    const { engine, document } = host;
    if (!document.report.pages.length) return document;
    // If all code is there, going back is only necessary after a crash.
    const { lowMemory } = this.#options;
    await host.load(lowMemory ? EXPORT : EXPORT - 1);
    for (let attempt = 0; ; attempt++) {
      // Rendering is possible all the time, so failing must not affect that.
      const restore = lowMemory ? undefined : engine.save();
      let result;
      try {
        result = writePdf(engine, options);
      } catch (e) {
        if (!restore) {
          host.stale = true;
          host.document = undefined;
          if (lowMemory) throw crash(e);
          return undefined;
        }
        restore();
        if (!engine.isDeferred(e, EXPORT)) throw crash(e);
        await host.load(EXPORT);
        continue;
      }
      const { missing } = result;
      if (!missing) return result;
      if (attempt > EXPORT) return undefined;
      await Promise.all(missing.map((name) => this.#load(host, name)));
    }
  }

  /** Memory of WebAssembly never shrinks, so what counts is to not need more. */
  #forget(host) {
    if (this.#options.lowMemory && !host.stale) host.engine.wasm.forget(0);
  }

  /** Load the rest of the code in the background. */
  #loadRest() {
    const host = this.#main;
    if (host.complete || this.#options.background === false) return;
    host.parts.fetch(0).then(
      () => this.#exclusive(() => host.load(COMPILE)).then(() => this.#loads.clear()),
      () => {}, // It is requested again when it is needed.
    );
  }

  // Calls that are made concurrently run one after another.
  #exclusive(f) {
    const result = this.#queue.then(f);
    this.#queue = result.catch(() => {});
    return result;
  }

  /** Compile, and load what is needed for it. `needed` is how many parts that can be. */
  async #run(host, input, date, compile, needed = COMPILE) {
    let main = '/main.typ';
    if (typeof input === 'string') this.setFile(main, input);
    else main = absolute(input.main);
    if (this.#options.predict !== false && host === this.#main) {
      for (const [path, source] of this.#sources) {
        // Ignore failures, they are reported if it is really needed.
        await Promise.all(predictResources(source).map((name) => this.#load(host, name).catch(() => {})));
        this.#sources.delete(path);
      }
    }
    for (;;) {
      if (host.stale) {
        await host.parts.fetch(0);
        await host.start();
      }
      host.document = undefined;
      const { wasm, pass } = host.engine;
      if (!wasm.set_main(...pass(main))) throw new Error(`invalid path: ${main}`);
      if (date) wasm.set_time(Math.floor(date.getTime() / 1000), -date.getTimezoneOffset());
      let report;
      try {
        report = compile(host.engine);
      } catch (e) {
        // The instance is in an undefined state, so replace it.
        const deferred = host.engine.isDeferred(e, needed);
        if (deferred) await host.parts.fetch(host.engine.parts);
        const had = [...host.has];
        await host.start();
        await Promise.all(had.map((name) => this.#load(host, name)));
        if (deferred) continue;
        throw crash(e);
      }
      if (!report.missing) {
        this.#forget(host);
        return report;
      }
      await Promise.all(report.missing.map((name) => this.#load(host, name)));
    }
  }

  /** Get a resource or module. Keeps it, in case that the instance has to be replaced. */
  #fetch(name) {
    const { loadResource, loadModule } = this.#options;
    let load = this.#loads.get(name);
    if (!load) {
      load = name.startsWith('module/')
        ? loadModule(`${name.slice(7)}.wasm`)
        : (async () => toBytes(await loadResource(name)))();
      this.#loads.set(name, load);
      load.catch(() => this.#loads.delete(name));
    }
    return load;
  }

  async #load(host, name) {
    const { readFile, loadPackage } = this.#options;
    if (name === 'wasm') return host.engine.compilePending();
    if (name.startsWith('file/')) {
      const path = name.slice(4);
      const data = await readFile?.(path);
      if (data == null) return host.changeFile(path, new Uint8Array(), 0);
      if (data.directory) return host.changeFile(path, new Uint8Array(), 3);
      return host.changeFile(path, toBytes(data), 1);
    }
    if (name.startsWith('package/')) {
      const spec = name.slice(8);
      let data = await loadPackage(spec);
      if (data == null) return host.changeFile(`${spec}/typst.toml`, new Uint8Array(), 0);
      if (!(data instanceof Response)) data = new Response(data);
      const stream = data.body.pipeThrough(new DecompressionStream('gzip'));
      for (const [path, body] of untar(new Uint8Array(await new Response(stream).arrayBuffer()))) {
        host.changeFile(`${spec}/${path}`, body, 1);
      }
      return;
    }
    if (host.has.has(name)) return;
    const { engine } = host;
    const data = await this.#fetch(name);
    if (host.has.has(name) || engine !== host.engine) return;
    host.has.add(name);
    if (name.startsWith('module/')) await engine.setModule(name.slice(7), data);
    else host.attempt(() => engine.provide(name, data));
  }
}
