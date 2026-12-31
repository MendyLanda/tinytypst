# tinytypst

The [Typst](https://typst.app) compiler for browsers. It is the real compiler
(v0.15.1) with a few patches, not a reimplementation.

```js
import { Typst } from 'tinytypst';

const typst = await Typst.load();
const doc = await typst.compile('= Hello\nThis is $x^2$.');
document.body.innerHTML = doc.pages.map((page) => page.svg()).join('');
const pdf = await doc.pdf(); // Loads another module when it is first used
```

SVGs are exactly those of Typst by default. With `Typst.load({ svg: { compact:
true } })`, they look the same, but are less than half the size.

Serve `dist/` as it is, with compression (brotli or gzip) also for `.wasm`,
`.otf` and the files in `packs/`. Compile in a worker to keep the page responsive;
`dist/worker.js` is one. See `js/index.d.ts` for the whole interface and `demo/`
for an editor with live preview.

## Compared to typst.ts

With typst.ts 0.8.0-rc4, which has the same version of Typst. Sizes are with
brotli:

| | tinytypst | typst.ts |
| --- | --- | --- |
| Before the first render | 1.41 MB | 7.99 MB |
| Later, in the background | 1.32 MB | |
| When exporting a PDF | 3.64 MB | (included) |
| Fonts for text, headings, and math | 0.51 MB | 1.16 MB (complete files) |

typst.ts also has functions for editors, which are a part of the difference.

| Median of 5 runs, in ms | Chromium | Firefox | WebKit |
| --- | --- | --- | --- |
| Start | 20 / 70 | 76 / 232 | 25 / 62 |
| First render, 1 page | 77 / 88 | 16 / 12 | 61 / 61 |
| First render, 10 pages | 553 / 651 | 476 / 542 | 578 / 547 |
| First render, 216 pages | 1850 / 2892 | 1982 / 2398 | 2002 / 2331 |
| After an edit, 10 pages | 31 / 80 | 44 / 96 | 43 / 75 |
| After an edit, 216 pages | 242 / 766 | 321 / 497 | 315 / 455 |

Each cell is tinytypst / typst.ts, with everything already downloaded, and
includes rendering all pages (tinytypst with `compact`). Other programs were
running on the machine, so small differences don't mean much. To repeat this, run
`node bench/run.js` with `BASELINE_DIR` set to a directory with typst.ts in
`node_modules`.

## How it stays small

Most of a Typst build are things that few documents need, or that browsers
already have. The compiler asks the host for them at the point of use. If
something isn't there yet, the result is discarded, the host loads it, and
compiles again. Common needs are predicted from the source to avoid that.

| What | Instead |
| --- | --- |
| Code that common documents don't use | `deferred.wasm`, loaded in the background after the first compilation |
| PDF export | Separate module (`pdf.wasm`) |
| Outlines of less common glyphs | Fonts have a partial version (`.core.`), the complete one is loaded if it isn't enough |
| WebAssembly interpreter for plugins | The browser's own engine (`crates/wasmi-shim`) |
| PDF interpreter for PDF images | Separate module (`pdfimage.wasm`) |
| Collation tables for sorting bibliographies | Separate module (`collate.wasm`) |
| Fonts, syntax grammars, hyphenation patterns, citation styles and locales, line breaking models for Thai, Lao, Khmer, and Burmese | One file each in `packs/` |
| Documentation for IDEs | Removed |

Which code is deferred is decided by a profile of the documents in
`bench/profile`. If a call reaches code that isn't there yet, the instance is
replaced by a new one that has it, with the same files and settings.

In partial fonts, unused outlines are zeros and everything else is unchanged, so
layout can't differ. They count as the same font as the complete version.

## Tests

A native, unmodified Typst runs its official test suite and records what it
validated. The WebAssembly build then has to produce exactly the same errors,
warnings, hints, and source ranges, and SVG, HTML, and PDF output with the hashes in
Typst's repository. `test/extra` has more tests for code that we changed, with
references from the unmodified compiler.

```sh
node test/node.js                # Official test suite in Node
node test/browser.js             # The same in Chromium, Firefox, and WebKit
node --test test/api.test.js     # Public interface
node test/demo.js                # The demo in all browsers
node test/compact.js             # Compact SVGs look the same, in all browsers
node test/device.js              # Serves a page that tests and measures on a phone
```

Not covered, because this package doesn't have it: PNG export and the output of
multi-file bundles. 38 tests are only about bundles; for these, only
evaluation is checked.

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
apply. Always test the release build as well: compiler flags have broken
compatibility before.

## Limitations

- Fonts of the system are not available. Add fonts with `addFont`.
- Plugins can use whatever WebAssembly features the browser has, while Typst
  itself disables relaxed SIMD because it isn't deterministic.
- Very deeply nested documents can exceed the browser's stack.

Licensed under Apache 2.0, like Typst. See `NOTICE` for third-party components.
