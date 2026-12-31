# tinytypst

The [Typst](https://typst.app) compiler for browsers. It is the real compiler
(v0.15.1) with a few patches, not a reimplementation.

```js
import { Typst } from 'tinytypst';

const typst = await Typst.load();
const doc = await typst.compile('= Hello\nThis is $x^2$.');
document.body.innerHTML = doc.pages.map((page) => page.svg()).join('');
```

Serve `dist/` as it is, with compression (brotli or gzip) also for `.wasm`,
`.otf` and the files in `packs/`. Compile in a worker to keep the page responsive;
`dist/worker.js` is one. See `js/index.d.ts` for the whole interface and `demo/`
for an editor with live preview.

## Compared to typst.ts

With typst.ts 0.8.0-rc4, which has the same version of Typst:

| Compiler and renderer | Raw | gzip | brotli |
| --- | --- | --- | --- |
| tinytypst | 9.6 MB | 3.7 MB | 2.6 MB |
| typst.ts | 31.4 MB | 11.5 MB | 8.0 MB |

Both need fonts in addition; a document with headings and math loads 1.2 MB of
them here. typst.ts can also export PDFs and has functions for editors, which
is a part of the difference.

| Median of 3 runs, in ms | Chromium | Firefox | WebKit |
| --- | --- | --- | --- |
| Start | 16 / 73 | 90 / 289 | 8 / 64 |
| First render, 1 page | 71 / 101 | 18 / 18 | 53 / 60 |
| First render, 10 pages | 616 / 670 | 517 / 619 | 539 / 663 |
| First render, 216 pages | 1989 / 2268 | 2295 / 2662 | 1918 / 2259 |
| After an edit, 10 pages | 39 / 81 | 44 / 86 | 41 / 88 |
| After an edit, 216 pages | 315 / 446 | 393 / 545 | 305 / 423 |

Each cell is tinytypst / typst.ts, including rendering all pages to one SVG,
with everything already downloaded. Other programs were running on the machine,
so small differences don't mean much. To repeat this, run `node bench/run.js`
with `BASELINE_DIR` set to a directory with typst.ts in `node_modules`. The SVGs
are larger than those of typst.ts (46 MB instead of 26 MB for the 216 pages),
because they are exactly those of Typst. Render only visible pages if that
matters.

## How it stays small

Most of a Typst build are things that few documents need, or that browsers
already have. The compiler asks the host for them at the point of use. If
something isn't there yet, the result is discarded, the host loads it, and
compiles again. Common needs are predicted from the source to avoid that.

| What | Instead |
| --- | --- |
| WebAssembly interpreter for plugins | The browser's own engine (`crates/wasmi-shim`) |
| PDF interpreter for PDF images | Separate module (`pdf.wasm`) |
| Collation tables for sorting bibliographies | Separate module (`collate.wasm`) |
| Fonts, syntax grammars, hyphenation patterns, citation styles and locales, line breaking models for Thai, Lao, Khmer, and Burmese | One file each in `packs/` |
| Documentation for IDEs | Removed |

## Tests

A native, unmodified Typst runs its official test suite and records what it
validated. The WebAssembly build then has to produce exactly the same errors,
warnings, hints, and source ranges, and SVG and HTML output with the hashes in
Typst's repository. `test/extra` has more tests for code that we changed, with
references from the unmodified compiler.

```sh
node test/node.js                # Official test suite in Node
node test/browser.js             # The same in Chromium, Firefox, and WebKit
node --test test/api.test.js     # Public interface
node test/demo.js                # The demo in all browsers
```

Not covered, because this package doesn't have it: PDF and PNG export, and the
output of multi-file bundles. 38 tests are only about bundles; for these, only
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
