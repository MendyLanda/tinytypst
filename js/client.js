// Runs the compiler in a worker so that it doesn't block the page.

// Without `new URL('./', import.meta.url)`, because bundlers would replace that.
const directory = () => import.meta.url.replace(/[^/]*$/, '');
/** Options that are functions stay on this side, the worker calls them. */
const CALLBACKS = ['readFile', 'loadPackage'];

export class TypstWorker {
  #options;
  /** The worker and its first message, once something needs it. */
  #worker;
  #loaded;
  #pending = new Map();
  #lastId = 0;
  #queue = Promise.resolve();
  /** The worker keeps documents to export them, until they are not used here anymore. */
  #documents = new FinalizationRegistry(({ worker, document }) => worker.postMessage({ type: 'release', document }));

  constructor(options = {}) {
    this.#options = { ...options, fonts: [...(options.fonts ?? [])] };
  }

  /** Start loading, before there is something to compile. */
  async preload(document) {
    await this.#start(document);
  }

  compile(input, { signal, ...options } = {}) {
    return this.#exclusive(async () => {
      signal?.throwIfAborted();
      await this.#start(input);
      const worker = this.#worker;
      const { id, ok, diagnostics, pages } = await this.#send('compile', { input, options });
      const document = {
        ok,
        diagnostics,
        pages: pages.map(({ svg, ...size }) => ({ ...size, svg: () => svg })),
        pdf: (options) =>
          this.#exclusive(() => {
            // This also keeps `document` until then.
            if (worker !== this.#worker || !document) throw new Error('the worker was stopped');
            return this.#send('pdf', { document: id, options });
          }),
      };
      this.#documents.register(document, { worker, document: id });
      return document;
    });
  }

  compileHtml(input, { signal, ...options } = {}) {
    return this.#exclusive(async () => {
      signal?.throwIfAborted();
      await this.#start(input);
      return this.#send('html', { input, options });
    });
  }

  addFont(font) {
    this.#options.fonts.push(font);
    // Otherwise, it is loaded when starting.
    const worker = this.#worker;
    return this.#exclusive(async () => {
      await this.#start();
      if (worker === this.#worker) await this.#send('font', { data: resolveFont(font) });
    });
  }

  ready(options) {
    return this.#exclusive(async () => {
      await this.#start();
      await this.#send('ready', { options });
    });
  }

  terminate() {
    this.#stop(new Error('the worker was stopped'));
  }

  #start(input) {
    if (this.#worker) return this.#loaded;
    const { assets, fonts, svg, inputs, html, files, predict, background } = this.#options;
    const base = assets === undefined ? new URL(directory()) : new URL(assets, location.href);
    if (base.protocol === 'file:' && location.protocol !== 'file:') {
      throw new Error("a bundler moved tinytypst's JavaScript, so set the `assets` option to the URL of its `dist` directory");
    }
    const url = new URL('worker.js', base).href;
    // Workers have to be from the same origin, but they can import from others.
    const local = base.origin === location.origin ? url : URL.createObjectURL(new Blob([`import ${JSON.stringify(url)};`], { type: 'text/javascript' }));
    const worker = (this.#worker = new Worker(local, { type: 'module', name: 'tinytypst' }));
    worker.onmessage = ({ data }) => this.#receive(worker, data);
    worker.onerror = (event) => {
      event.preventDefault();
      if (worker === this.#worker) this.#stop(new Error(`failed to run ${url}${event.message ? `: ${event.message}` : ''}`));
    };
    this.#loaded = this.#send('load', {
      callbacks: CALLBACKS.filter((name) => this.#options[name]),
      options: {
        ...{ svg, inputs, html, files, predict, background, assets: base.href },
        fonts: fonts.map(resolveFont),
        document: typeof input === 'string' ? input : undefined,
      },
    });
    // Try again with the next call.
    this.#loaded.catch((error) => worker === this.#worker && this.#stop(error));
    const release = () => local !== url && URL.revokeObjectURL(local);
    this.#loaded.then(release, release);
    return this.#loaded;
  }

  #stop(error) {
    this.#worker?.terminate();
    this.#worker = this.#loaded = undefined;
    for (const { reject } of this.#pending.values()) reject(error);
    this.#pending.clear();
  }

  #send(type, data) {
    const id = ++this.#lastId;
    return new Promise((resolve, reject) => {
      this.#worker.postMessage({ id, type, ...data }); // Throws if something can't be sent
      this.#pending.set(id, { resolve, reject });
    });
  }

  async #receive(worker, { id, result, error, call, args }) {
    if (worker !== this.#worker) return;
    if (!call) {
      const { resolve, reject } = this.#pending.get(id);
      this.#pending.delete(id);
      if (error) reject(Object.assign(new Error(error.message), error));
      else resolve(result);
      return;
    }
    try {
      let result = await this.#options[call](...args);
      // Responses can't be sent.
      if (call === 'loadPackage' && result != null) result = await new Response(result instanceof Response ? result.body : result).arrayBuffer();
      worker.postMessage({ type: 'answer', call: id, result });
    } catch (e) {
      worker.postMessage({ type: 'answer', call: id, error: String(e?.message ?? e) });
    }
  }

  // Only one thing is sent at a time, so that waiting compilations can be aborted.
  #exclusive(f) {
    const result = this.#queue.then(f);
    this.#queue = result.catch(() => {});
    return result;
  }
}

const resolveFont = (font) => (typeof font === 'string' || font instanceof URL ? new URL(font, location.href).href : font);
