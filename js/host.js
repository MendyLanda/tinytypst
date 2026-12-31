// The JavaScript side of the engine: memory access, plugins and PDF images.
// Works in browsers, workers, Node, Deno and Bun.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Typst reports traps with the wording of its interpreter, engines each have
// their own. These cover V8, SpiderMonkey and JavaScriptCore.
const TRAPS = [
  [/unreachable/i, 'wasm `unreachable` instruction executed'],
  [/(memory|bounds).*(access|memory)|index out of bounds/i, 'out of bounds memory access'],
  [/table|undefined element/i, 'undefined element: out of bounds table access'],
  [/div.*zero|zero.*div/i, 'integer divide by zero'],
  [/overflow.*div|div.*(overflow|result)|integer overflow/i, 'integer overflow'],
  [/signature|indirect/i, 'indirect call type mismatch'],
  [/unrepresentable|trunc|conversion/i, 'invalid conversion to integer'],
  [/stack|recursion/i, 'call stack exhausted'],
];

function trapMessage(error) {
  const text = String(error?.message ?? error);
  for (const [pattern, message] of TRAPS) if (pattern.test(text)) return message;
  return text;
}

const PROTOCOL = [
  'wasm_minimal_protocol_send_result_to_host',
  'wasm_minimal_protocol_write_args_to_buffer',
];

/**
 * Thrown through a plugin when it calls back into the engine and that needs code
 * that hasn't been loaded yet, so that it isn't mistaken for an error of the
 * plugin. Without a plugin in between, it is a normal trap.
 */
class DeferredCode extends Error {}

function slots() {
  const items = [];
  return {
    add: (item) => items.push(item) - 1,
    get: (id) => items[id],
    // Ids are never reused, only the contents are released.
    free: (id) => (items[id] = undefined),
  };
}

/** Instantiates the engine and provides typed access to its exports. */
export async function instantiateEngine(module) {
  const modules = slots();
  const instances = slots();
  const compiled = new Map(); // Contents of plugin -> module
  const pending = []; // Modules that are too large to compile synchronously
  const extra = {}; // Exports of the modules that are loaded on demand
  let out = new Uint8Array();
  let error = '';
  let wasm;
  let parts = 0; // How many of the modules with the rest of the code are there

  const bytes = (ptr, len) => new Uint8Array(wasm.memory.buffer, ptr, len);
  const pluginMemory = (id) => instances.get(id).exports.memory;
  const inBounds = (id, offset, len) => {
    const { buffer } = pluginMemory(id);
    return offset + len <= buffer.byteLength ? new Uint8Array(buffer, offset, len) : null;
  };
  const key = (data) => {
    // A cheap key is fine because contents are compared on lookup.
    let h = data.length;
    for (let i = 0; i < data.length; i += 1 + (data.length >> 10)) h = (h * 31 + data[i]) | 0;
    return h;
  };
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const lookup = (data) => compiled.get(key(data))?.find((e) => same(e.data, data));
  const remember = (data, module) => {
    const k = key(data);
    compiled.set(k, [...(compiled.get(k) ?? []), { data, module }]);
  };

  const imports = {
    wasm_compile(ptr, len) {
      const view = bytes(ptr, len);
      const known = lookup(view);
      if (known?.error) return (error = known.error), -1;
      if (known) return modules.add(known.module);
      const data = view.slice();
      try {
        const module = new WebAssembly.Module(data);
        remember(data, module);
        return modules.add(module);
      } catch (e) {
        if (e instanceof WebAssembly.CompileError) return (error = e.message), -1;
        // Browsers limit the size for synchronous compilation on the main
        // thread, which is reported with a different kind of error.
        pending.push(data);
        return -2;
      }
    },
    wasm_instantiate(id) {
      const object = {};
      for (const { module: from, name } of WebAssembly.Module.imports(modules.get(id))) {
        const index = from === 'typst_env' ? PROTOCOL.indexOf(name) : -1;
        if (index >= 0) {
          (object[from] ??= {})[name] = (a, b) => {
            try {
              return wasm.wasm_callback(index, a, b);
            } catch (e) {
              throw parts === 0 && e instanceof WebAssembly.RuntimeError ? new DeferredCode(e.message) : e;
            }
          };
        }
      }
      try {
        return instances.add(new WebAssembly.Instance(modules.get(id), object));
      } catch (e) {
        if (e instanceof DeferredCode) throw e;
        error = e instanceof WebAssembly.RuntimeError ? trapMessage(e) : e.message;
        return -1;
      }
    },
    wasm_call(id, name, len, args, n, result) {
      try {
        const func = instances.get(id).exports[decoder.decode(bytes(name, len))];
        const code = func(...new Int32Array(wasm.memory.buffer, args, n));
        new DataView(wasm.memory.buffer).setInt32(result, code, true);
        return 0;
      } catch (e) {
        if (e instanceof DeferredCode) throw e;
        error = trapMessage(e);
        return -1;
      }
    },
    wasm_mem_size: (id) => pluginMemory(id).buffer.byteLength / 65536,
    wasm_mem_grow(id, delta) {
      try {
        pluginMemory(id).grow(delta);
        return 0;
      } catch {
        return -1;
      }
    },
    wasm_mem_read(id, offset, ptr, len) {
      const source = inBounds(id, offset >>> 0, len >>> 0);
      if (!source) return -1;
      bytes(ptr, len).set(source);
      return 0;
    },
    wasm_mem_write(id, offset, ptr, len) {
      const target = inBounds(id, offset >>> 0, len >>> 0);
      if (!target) return -1;
      target.set(bytes(ptr, len));
      return 0;
    },
    wasm_free: (kind, id) => void (kind ? instances : modules).free(id),
    wasm_error: () => (out = encoder.encode(error)).length,
    take_output: (ptr) => bytes(ptr, out.length).set(out),

    /** Only in the build for the test suite. */
    panicked(ptr, len) {
      throw new Error(`panic: ${decoder.decode(bytes(ptr, len))}`);
    },

    collate(ptr, len, first, second) {
      const { collate } = extra;
      if (!collate) return -2;
      const target = collate.alloc(len);
      new Uint8Array(collate.memory.buffer, target, len).set(bytes(ptr, len));
      return collate.compare(target, len, first, second);
    },

    pdf_open(ptr, len) {
      const { pdfimage: pdf } = extra;
      if (!pdf) return -3;
      const target = pdf.alloc(len);
      new Uint8Array(pdf.memory.buffer, target, len).set(bytes(ptr, len));
      return pdf.open(target, len);
    },
    pdf_info(id, page, ptr) {
      const { pdfimage: pdf } = extra;
      const count = pdf.page_count(id);
      let result;
      if (page === -1) result = [count, pdf.has_ocgs(id)];
      else if (page >>> 0 < count) result = [pdf.width(id, page), pdf.height(id, page)];
      else return -1;
      new Float32Array(wasm.memory.buffer, ptr, 2).set(result);
      return 0;
    },
    pdf_svg(id, page) {
      const { pdfimage: pdf } = extra;
      const len = pdf.convert(id, page);
      out = new Uint8Array(pdf.memory.buffer, pdf.output(), len).slice();
      return len;
    },
  };

  wasm = (await WebAssembly.instantiate(module, { tiny: imports })).exports;
  // The build moves functions that aren't always needed into other modules, for
  // which this one has additional exports. Calling such a function is a trap
  // until its module is there. Builds for development are in one piece.
  if (!Object.keys(wasm).some((name) => name.startsWith('%'))) parts = Infinity;

  /** Copy data into the engine, which takes ownership of it. */
  const pass = (data) => {
    if (typeof data === 'string') data = encoder.encode(data);
    const ptr = wasm.alloc(data.length);
    bytes(ptr, data.length).set(data);
    return [ptr, data.length];
  };
  const read = (len) => decoder.decode(bytes(wasm.output(), len >>> 0));

  return {
    wasm,
    pass,
    read,
    readBytes: (len) => bytes(wasm.output(), len >>> 0).slice(),
    json: (len) => JSON.parse(read(len)),
    provide: (name, data) => wasm.provide(...pass(name), ...pass(data)),
    /** How many of the modules with the rest of the code are there. */
    get parts() {
      return parts;
    },
    /**
     * Whether an error can mean that code was called that isn't there yet. After
     * that, the instance is unusable because the call was aborted midway.
     */
    isDeferred: (error, needed) =>
      parts < needed && (error instanceof DeferredCode || error instanceof WebAssembly.RuntimeError),
    /**
     * Remember the current state. Returns a function to go back to it, also after
     * a call was aborted, or nothing if that's not possible.
     */
    save() {
      const globals = Object.values(wasm).filter((v) => v instanceof WebAssembly.Global);
      if (!globals.length) return undefined;
      const values = globals.map((global) => global.value);
      let copy;
      try {
        copy = wasm.memory.buffer.slice(0);
      } catch {
        return undefined; // Out of memory
      }
      return () => {
        // Memory can't shrink, but what was added isn't known to the allocator.
        new Uint8Array(wasm.memory.buffer).set(new Uint8Array(copy));
        globals.forEach((global, i) => (global.value = values[i]));
      };
    },
    /** Add the next module with code. */
    async addPart(module) {
      const primary = {};
      for (const { module: from, name } of WebAssembly.Module.imports(module)) {
        (primary[from] ??= {})[name] = from === 'tiny' ? imports[name] : wasm[name];
      }
      await WebAssembly.instantiate(module, primary);
      parts++;
    },
    async setModule(name, module) {
      extra[name] = (await WebAssembly.instantiate(module, {})).exports;
    },
    /** Finish compiling plugins that were too large to do it synchronously. */
    async compilePending() {
      await Promise.all(
        pending.splice(0).map(async (data) => {
          try {
            remember(data, await WebAssembly.compile(data));
          } catch (e) {
            const k = key(data);
            compiled.set(k, [...(compiled.get(k) ?? []), { data, error: e.message }]);
          }
        }),
      );
    },
  };
}
