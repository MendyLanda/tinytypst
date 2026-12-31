// Runs Typst's official test suite against the WebAssembly build. This file is
// independent of the environment: Node and browsers provide `env`.
//
// A test passes if
// - evaluation and compilation produce exactly the errors, warnings, hints and
//   source ranges that the official runner validated (see `oracle.patch`), and
// - the output has the hash from the references in Typst's repository.

import { Typst } from '../js/index.js';

// Differences that are allowed because messages refer to the environment: The
// official runner stores packages in this directory, so that's where it says that
// it searched for their files. Internal errors have locations in Rust code.
const native = (message) =>
  message
    .replace(/\(searched at @test\/([^:]+):([^/]+)\//, '(searched at tests/packages/$1-$2/')
    .replace(/^(internal error: .*) \(occurred at .*\)$/, '$1');
const nativeHints = (hints) => hints.filter((h) => !h.includes('RUST_BACKTRACE'));

const list = (diagnostics, severity) =>
  JSON.stringify(
    diagnostics
      .filter((d) => d.severity === severity)
      .map((d) => [d.path ?? '', d.start ?? -1, d.end ?? -1, native(d.message), nativeHints(d.hints)]),
  );

// The oracle has Rust's debug formatting of paths.
const plain = (diags) =>
  JSON.stringify(
    diags.map(([path, start, end, message, hints]) => [path.replaceAll('"', ''), start, end, native(message), nativeHints(hints)]),
  );

export async function runTests(tests, hashes, env, onResult = () => {}) {
  const failures = [];
  const counts = { tests: 0, passed: 0, svg: 0, html: 0, pdf: 0, diagnostics: 0 };
  let typst, internal;
  const engine = new Proxy({}, { get: (_, key) => internal.engine[key] });
  const start = async () => {
    typst = await Typst.load({
      wasm: env.wasm,
      loadModule: env.loadModule,
      loadResource: env.loadResource,
      readFile: env.readFile,
      loadPackage: () => null,
      predict: false, // Test that everything works without having been loaded.
    });
    internal = typst[Symbol.for('tinytypst.engine')];
    internal.setFonts(env.fonts);
    await typst.ready();
    engine.wasm.set_panic_hook();
    for (const [path, data] of env.packageFiles) typst.setFile(path, data);
  };
  await start();
  const { json, read, pass } = { json: (n) => engine.json(n), read: (n) => engine.read(n), pass: (d) => engine.pass(d) };
  const date = new Date(43200e3);

  for (const test of tests) {
    const problems = [];
    const compare = (what, report, expected) => {
      counts.diagnostics += expected.errors.length + expected.warnings.length;
      for (const severity of ['error', 'warning']) {
        const [got, want] = [list(report.diagnostics, severity), plain(expected[`${severity}s`])];
        if (got !== want) problems.push(`${what} ${severity}s\n    got  ${got}\n    want ${want}`);
      }
    };
    const checkHash = (kind, len) => {
      const want = hashes[kind][test.name];
      if (!want) return;
      counts[kind]++;
      const text = env.keepOutput ? read(len) : undefined;
      const got = read(engine.wasm.hash_output());
      if (got !== want) {
        problems.push(`${kind} hash is ${got} instead of ${want}`);
        env.keepOutput?.(`${test.name}.${kind}`, text);
      }
    };
    try {
      typst.setFile(test.path, test.text);
      const main = { main: test.path };
      compare('eval', await internal.run(main, date, () => json(engine.wasm.eval())), test);
      if (test.compile.Paged) {
        const report = await internal.run(main, date, () => json(engine.wasm.compile()));
        compare('paged', report, test.compile.Paged);
        if (report.pages.length) {
          engine.wasm.set_title(...pass(test.name));
          checkHash('svg', engine.wasm.svg(-1, true, false, 1));
        } else if (hashes.svg[test.name]) problems.push('no document');
      }
      if (test.compile.Html) {
        const report = await internal.run(main, date, () => json(engine.wasm.compile_html(true)));
        compare('html', report, test.compile.Html);
        if (report.html !== undefined) checkHash('html', engine.wasm.output_string(...pass(report.html)));
        else if (hashes.html[test.name]) problems.push('no document');
      }
      if (env.pdf && test.compile.Paged) {
        const setTitle = ({ wasm, pass }) => wasm.set_title(...pass(test.name));
        const { report: result, data } = await internal.runPdf(main, date, setTitle, { standards: test.pdfStandards });
        if (!result.pages) {
          const { errors } = test.export.pdf ?? { errors: [] };
          compare('pdf', result, { errors, warnings: [] });
          const want = hashes.pdf[test.name];
          if (want && !result.diagnostics.length) {
            counts.pdf++;
            // The exported data still is the engine's output.
            const got = data && read(engine.wasm.hash_output());
            if (got !== want) problems.push(`pdf hash is ${got} instead of ${want}`);
          }
        }
      }
      typst.removeFile(test.path);
    } catch (e) {
      problems.push(`crashed: ${String(e.stack ?? e).slice(0, 1500)}`);
      await start(); // The instance is unusable after a trap.
    }
    counts.tests++;
    if (problems.length) failures.push({ name: test.name, problems });
    else counts.passed++;
    onResult(test, problems);
  }
  return { counts, failures };
}

/**
 * Check that code and constants that aren't there yet are never used unnoticed:
 * An instance that starts without them has to have the same results.
 */
export async function runIsolated(tests, env) {
  const modules = new Map();
  const loaded = {}; // How often each module was needed
  const load = async (count) => {
    const typst = await Typst.load({
      wasm: (env.module ??= await WebAssembly.compile(env.wasm)),
      loadModule: async (name) => {
        if (count) loaded[name] = (loaded[name] ?? 0) + 1;
        if (!modules.has(name)) modules.set(name, await env.loadModule(name));
        return modules.get(name);
      },
      loadResource: env.loadResource,
      readFile: env.readFile,
      loadPackage: () => null,
      predict: false,
      background: false,
      svg: { pretty: true, gap: 1 },
    });
    return typst;
  };
  const complete = await load(false);
  await complete.ready();
  const failures = [];
  const counts = { tests: 0, passed: 0, svg: 0, pdf: 0, alone: 0 };
  const date = new Date(43200e3);
  for (const test of tests) {
    if (!test.compile.Paged) continue;
    counts.tests++;
    const run = async (typst, isolated) => {
      // Setting up more than this, like the fonts of the test suite, would already
      // load the rest of the compiler, and then this wouldn't test anything.
      if (test.text.includes('@test/')) for (const [path, data] of env.packageFiles) typst.setFile(path, data);
      typst.setFile(test.path, test.text);
      const doc = await typst.compile({ main: test.path }, { date });
      const svg = doc.ok ? doc.svg() : undefined;
      if (isolated && typst[Symbol.for('tinytypst.engine')].engine.parts === 0) counts.alone++;
      const pdf = doc.ok && (await doc.pdf({ standards: test.pdfStandards }).catch((e) => new TextEncoder().encode(e.message)));
      const after = doc.ok ? doc.svg() : undefined;
      typst.removeFile(test.path);
      return { diagnostics: JSON.stringify(doc.diagnostics), svg, after, pdf };
    };
    try {
      const [want, got] = [await run(complete, false), await run(await load(true), true)];
      const problems = ['diagnostics', 'svg', 'after'].filter((key) => got[key] !== want[key]);
      if (got.svg !== got.after) problems.push('exporting changed the document');
      if (want.pdf && (want.pdf.length !== got.pdf.length || want.pdf.some((v, i) => v !== got.pdf[i]))) problems.push('pdf');
      if (want.svg) counts.svg++, counts.pdf++;
      if (problems.length) failures.push({ name: test.name, problems });
      else counts.passed++;
    } catch (e) {
      failures.push({ name: test.name, problems: [String(e.stack ?? e).slice(0, 1500)] });
    }
  }
  return { counts, failures, loaded };
}

/** Parse the oracle's output and the reference hashes from Typst's repository. */
export function parseOracle(text) {
  const tests = new Map();
  for (const line of text.trim().split('\n')) {
    const { kind, ...entry } = JSON.parse(line);
    if (kind === 'test') tests.set(entry.name, { ...entry, compile: {}, export: {} });
    else if (kind === 'compile') tests.get(entry.name).compile[entry.target] = entry;
    else if (entry.output === 'pdf') tests.get(entry.name).export.pdf = entry;
    else if (entry.output === 'html') tests.get(entry.name).compile.Html.errors.push(...entry.errors);
  }
  return [...tests.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
}

export function parseHashes(text) {
  return Object.fromEntries(text.trim().split('\n').map((line) => line.split(' ').reverse()));
}
