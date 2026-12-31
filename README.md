# tinytypst

**The [Typst](https://typst.app) compiler for browsers: a smaller, faster alternative
to [typst.ts](https://github.com/Myriad-Dreamin/typst.ts).**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/MendyLanda/tinytypst/main/docs/comparison-dark.svg">
  <img alt="Compared to typst.ts: 6.6 times smaller download (1.39 MB instead of 9.15 MB), 5.2 times sooner on screen on 4G (1.8 s instead of 9.3 s), 2.1 times faster edits (37 ms instead of 78 ms)" src="https://raw.githubusercontent.com/MendyLanda/tinytypst/main/docs/comparison-light.svg" width="840">
</picture>

On slow 4G, a page is there after **8 seconds instead of 49**. Measured in Chromium
against typst.ts 0.8.0-rc4, which has the same version of Typst; sizes are with brotli.
See [all benchmarks](#benchmarks), including the few where typst.ts is faster.

| | tinytypst | typst.ts |
| --- | --- | --- |
| Typst version | **0.15.1** | 0.14.2 (0.15.1 in the release candidate) |
| SVG and PDF export | ✅ | ✅ |
| Packages, plugins, own fonts | ✅ | ✅ |
| Canvas rendering | ❌ | ✅ |
| Semantic tokens, queries, and syntax trees for editors | ❌ | ✅ |
| Precompiled documents, React and Angular components | ❌ | ✅ |
| Maturity | Alpha | Established |

**Use tinytypst** to compile Typst in the browser and show it as SVG or export a PDF.
**Stay with typst.ts** if you need something that only it has.

It is the real compiler with a few patches, not a reimplementation, and it passes
[Typst's own test suite](#tests) in Chromium, Firefox, and WebKit. This is not an
official Typst project.

## Get started

```sh
npm install tinytypst
```

```js
import { Typst } from 'tinytypst';

const source = '= Hello\nThis is $x^2$.';
const typst = await Typst.load({ document: source });
const doc = await typst.compile(source);
document.body.innerHTML = doc.pages.map((page) => page.svg()).join('');
const pdf = await doc.pdf(); // Loads more code when it is first used
```

SVGs are exactly those of Typst by default. With `Typst.load({ svg: { compact:
true } })`, they look the same, but are about half the size for long documents.

Serve `dist/` (in `node_modules/tinytypst/`) as it is, with compression (brotli or
gzip) also for `.wasm`, `.otf` and the files in `packs/`. If a bundler moves the
JavaScript elsewhere, copy `dist/` to your public files and pass its URL, like
`Typst.load({ assets: '/tinytypst/' })`. Compile in a worker to keep the page
responsive; `dist/worker.js` is one. See `js/index.d.ts` for the whole interface and `demo/`
for an editor with live preview.

## Coming from typst.ts

| typst.ts | tinytypst |
| --- | --- |
| `$typst.svg({ mainContent })` | `(await typst.compile(source)).svg()` |
| `$typst.pdf({ mainContent })` | `await (await typst.compile(source)).pdf()` |
| `$typst.addSource(path, text)`, `$typst.mapShadow(path, bytes)` | `typst.setFile(path, data)` |
| `loadFonts([...])` | `typst.addFont(data)`, Typst's default fonts are included |
| `$typst.setCompilerInitOptions({ getModule })` | `Typst.load({ assets })` |

There is no global instance: `typst` is what `Typst.load()` returns. Errors in a
document don't throw. They are in `doc.diagnostics`, and `doc.ok` is `false`.

## Benchmarks

Against typst.ts 0.8.0-rc4. The faster one is bold.

**Download**, with brotli:

| | tinytypst | typst.ts |
| --- | --- | --- |
| Compiler, before the first render | **1.11 MB** | 7.99 MB |
| Fonts for text, headings, and math | **0.28 MB** | 1.16 MB (complete files) |
| Later, in the background | 1.32 MB | |
| When exporting a PDF | 0.21 MB, rarely another 0.30 MB | (included) |

typst.ts also has functions for editors, which are a part of the difference.

**From opening a page until the document is there**, with an empty cache, in Chromium
with a simulated network (`bench/network.js`):

| | tinytypst | typst.ts |
| --- | --- | --- |
| 1 page, cable (50 Mbit/s) | **0.5 s** | 2.2 s |
| 1 page, 4G (9 Mbit/s) | **1.8 s** | 9.3 s |
| 1 page, slow 4G (1.6 Mbit/s) | **8.3 s** | 49.0 s |
| 10 pages with code and math, cable | **1.7 s** | 3.5 s |
| 10 pages with code and math, 4G | **3.0 s** | 10.6 s |
| 10 pages with code and math, slow 4G | **9.6 s** | 50.1 s |

**With everything already downloaded**, in milliseconds, tinytypst / typst.ts, median
of 5 runs (`bench/run.js`):

| | Chromium | Firefox | WebKit |
| --- | --- | --- | --- |
| Start | **11** / 67 | **46** / 215 | **9** / 62 |
| First render, 1 page | **70** / 89 | 18 / **12** | 57 / **55** |
| First render, 10 pages | **521** / 660 | 500 / **491** | **523** / 550 |
| First render, 216 pages | **1835** / 2162 | **2199** / 2388 | **1899** / 2000 |
| After an edit, 10 pages | **37** / 78 | **48** / 83 | **39** / 74 |
| After an edit, 216 pages | **211** / 438 | **309** / 488 | **276** / 405 |

Both render all pages (tinytypst with `compact`), and typst.ts gets just the fonts that
the document needs, all in parallel. To repeat this, set `BASELINE_DIR` to a directory
with typst.ts in `node_modules`.

## How it stays small

Most of a Typst build are things that few documents need, or that browsers
already have. The compiler asks the host for them at the point of use. If
something isn't there yet, the result is discarded, the host loads it, and
compiles again. Common needs are predicted from the source to avoid that.

| What | Instead |
| --- | --- |
| Code that common documents don't use | `deferred.wasm`, loaded in the background after the first compilation |
| PDF export | `pdf.wasm`, and `pdf-rare.wasm` for what few documents need, like embedded PDFs or filters in SVGs |
| The text for `#lorem` | `packs/lorem` |
| Parts of fonts that only PDF export needs | One file per font in `packs/` (`.export`) |
| Outlines of less common glyphs | Fonts have a partial version (`.core.`), the complete one is loaded if it isn't enough |
| WebAssembly interpreter for plugins | The browser's own engine (`crates/wasmi-shim`) |
| PDF interpreter for PDF images | Separate module (`pdfimage.wasm`) |
| Collation tables for sorting bibliographies | Separate module (`collate.wasm`) |
| Fonts, syntax grammars, hyphenation patterns, citation styles and locales, line breaking models for Thai, Lao, Khmer, and Burmese | One file each in `packs/` |
| Documentation for IDEs | Removed |

The compiler and PDF export are linked as one module, which `scripts/split.js`
takes apart. Because the linker says what refers to what, it knows which code and
constants only PDF export needs. What is common is decided by a profile of the
documents in `bench/profile`, which has a list of everyday features. The modules share memory and are always added in the
same order: `deferred.wasm`, `pdf.wasm`, `pdf-rare.wasm`.

Calling code that isn't there yet is a trap. When compiling, the instance is then
replaced by a new one that has the code, with the same files and settings. Exporting
starts with a copy of the memory, so that the instance can go back to that, and
continue with the document it has. The copy temporarily takes as much memory as the
compiler does. If a document was replaced by a newer one, exporting it compiles it
again in another instance.

In partial fonts, unused outlines are zeros and everything else is unchanged, so
layout can't differ. They count as the same font as the complete version, and give
the same PDFs.

## Tests

A native, unmodified Typst runs its official test suite and records what it
validated. The WebAssembly build then has to produce exactly the same errors,
warnings, hints, and source ranges, and SVG, HTML, and PDF output with the hashes in
Typst's repository. `test/extra` has more tests for code that we changed, with
references from the unmodified compiler.

```sh
node test/node.js                # Official test suite in Node
node test/node.js --isolated     # Starting without the code that is loaded later
node test/browser.js             # The same in Chromium, Firefox, and WebKit
node --test test/api.test.js     # Public interface
node test/demo.js                # The demo in all browsers
node test/compact.js             # Compact SVGs look the same, in all browsers
node test/device.js              # Serves a page that tests and measures on a phone
```

Not covered, because this package doesn't have it: PNG export and the output of
multi-file bundles. 38 tests are only about bundles; for these, only
evaluation is checked.

A missing function is a trap, but a missing constant would be read as zeros. To
check that this doesn't happen, `node test/node.js --isolated` starts a new
instance with just the main module for each document. For a stricter check, run
`SPLIT_POISON=1 node scripts/split.js <linked suite engine> <dir>` to have garbage
instead of zeros, and set `ENGINE_DIR` to that directory.

## Building

Needs Rust (stable and nightly with `rust-src`, both with the
`wasm32-unknown-unknown` target), a C compiler, Python 3, Node, and Binaryen's
`wasm-opt`. The browser tests need Playwright.

```sh
scripts/setup.sh    # Fetch Typst and apply patches/ to it
scripts/oracle.sh   # Run the official tests natively
scripts/packs.sh    # Generate packs/
scripts/quick.sh    # Fast build of the engine for the test suite
scripts/build.sh    # Release build into dist/ (--suite: for the test suite)
```

After changing something in `vendor/`, run `scripts/patches.sh`. To update
Typst, change the versions in `scripts/setup.sh` and fix patches that no longer
apply. Then run `node scripts/licenses.js <checkout of typst/hypher>` to update
`THIRD-PARTY.txt`. Always test the release build as well: compiler flags have broken
compatibility before.

## Limitations

- Fonts of the system are not available. Add fonts with `addFont`.
- Plugins can use whatever WebAssembly features the browser has, while Typst
  itself disables relaxed SIMD because it isn't deterministic.
- Very deeply nested documents can exceed the browser's stack.

Licensed under Apache 2.0, like Typst. See `NOTICE` and
`THIRD-PARTY.txt` for third-party components.
