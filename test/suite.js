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
        const report = await internal.runPdf(main, date, ({ json, wasm }) => json(wasm.compile()));
        if (report.pages.length) {
          const { errors } = test.export.pdf ?? { errors: [] };
          const { json, pass, read, wasm } = internal.pdfEngine;
          wasm.set_title(...pass(test.name));
          const standards = test.pdfStandards.join(',');
          const result = json(wasm.pdf(...pass(standards), true));
          if (result.missing) problems.push(`PDF export needs ${result.missing}`);
          compare('pdf', result, { errors, warnings: [] });
          const want = hashes.pdf[test.name];
          if (want && !result.diagnostics.length) {
            counts.pdf++;
            wasm.pdf_data();
            const got = read(wasm.hash_output());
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
