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
| React components | ✅ | ✅ |
| Precompiled documents, Angular components | ❌ | ✅ |
| Maturity | New | Established |

**Use tinytypst** to compile Typst in the browser and show it as SVG or export a PDF.
**Stay with typst.ts** if you need something that only it has.

It is the real compiler with a few patches, not a reimplementation, and it passes
[Typst's own test suite](#tests) in Chromium, Firefox, and WebKit. This is not an
official Typst project.

## Get started

```sh
npm install tinytypst
npx tinytypst public/tinytypst
```

The second command copies the files that are loaded in the browser to a directory that
your server serves, here `public/`. Run it again after updates, for example in the
scripts `predev` and `prebuild`.

```js
import { TypstWorker } from 'tinytypst/worker';

const typst = new TypstWorker({ assets: '/tinytypst/' });
const doc = await typst.compile('= Hello\nThis is $x^2$.');
document.body.innerHTML = doc.pages.map((page) => page.svg()).join('');
const pdf = await doc.pdf(); // Loads more code when it is first used
```

`TypstWorker` keeps the page responsive, and is loaded when it is first used. To try it
without copying files, set `assets` to
`https://cdn.jsdelivr.net/npm/tinytypst@0.15.102/dist/`. For your own server, enable
compression (brotli or gzip) also for `.wasm`, `.otf`, and the files in `packs/`.

### React

```jsx
import { TypstPages, useTypst } from 'tinytypst/react';
import { TypstWorker } from 'tinytypst/worker';

const typst = new TypstWorker({ assets: '/tinytypst/' }); // One for the whole app

const template = `
#let invoice = json("invoice.json")
#image("logo", width: 3cm)
= Invoice for #invoice.customer
`;

function Preview({ invoice, logo }) {
  const { document, diagnostics, error, loading } = useTypst(typst, template, {
    files: { 'invoice.json': invoice, logo }, // `logo` is from an <input type="file">
  });
  return <TypstPages document={document} alt="Invoice" className="page" />;
}
```

It compiles again when something changes, compares by content so that you don't need
`useMemo`, skips what is outdated while someone is typing, and keeps the last good
version while there are errors. It works with server rendering, tested with Vite and
Next.js. [`examples/react-invoice`](examples/react-invoice) is an invoice editor with
live preview.

### Files and settings

```js
await typst.compile(source, {
  files: { 'data.json': { any: 'object' }, 'chapter.typ': text, 'photo.jpg': blob },
  inputs: { draft: 'yes' }, // sys.inputs
});
```

Pass what users enter as `files` or `inputs`. Then it can't be mistaken for Typst code.
Files are only for that compilation. Those that all documents need, and fonts, can be set
once:

```js
new TypstWorker({ assets, files: { 'theme.typ': theme }, fonts: ['/fonts/Inter.ttf'] });
```

Typst's default fonts are included. They don't have Chinese, Japanese, or Korean
characters or emoji, so add a font if you need these.

Errors in a document don't throw. They are in `doc.diagnostics` with positions that fit
JavaScript editors, and `doc.ok` is `false`.

### Without a worker

`await Typst.load({ assets })` from `tinytypst` has the same methods, but runs on the
current thread, which also works in Node. It can render on demand instead of all pages at
once, and also all pages into one image with `doc.svg()`. A document can be rendered until
the next one is compiled.

SVGs represent text in a shorter way than Typst does. They look the same, but are about
half the size for long documents. For exactly Typst's output, set `svg: { compact: false }`.

The types describe the whole interface: [`Typst`](js/index.d.ts),
[`TypstWorker`](js/client.d.ts), and [React](js/react.d.ts). `demo/` is an editor in a
single HTML file.

## Cloudflare Workers

Workers can't compile WebAssembly while running, so import the modules, and add your
own fonts. This is a complete Worker that makes a PDF/A:

```js
import engine from 'tinytypst/dist/tinytypst.wasm';
import deferred from 'tinytypst/dist/deferred.wasm';
import pdf from 'tinytypst/dist/pdf.wasm';
import pdfRare from 'tinytypst/dist/pdf-rare.wasm';
import regular from './NotoSans-Regular.bin'; // A renamed .ttf, imported as an ArrayBuffer
import bold from './NotoSans-Bold.bin';
import { Typst } from 'tinytypst';

const modules = { 'deferred.wasm': deferred, 'pdf.wasm': pdf, 'pdf-rare.wasm': pdfRare };
const typst = await Typst.load({ wasm: engine, loadModule: (name) => modules[name], lowMemory: true });
for (const font of [regular, bold]) typst.addFont(font);
await typst.ready({ pdf: true });

// As a string in a string, data can't be mistaken for code.
const template = (data) => `
#let data = json(bytes(${JSON.stringify(JSON.stringify(data))}))
#set document(title: "Invoice", date: datetime.today())
#set text(font: "Noto Sans", fallback: false)
= Invoice for #data.customer
Total: *#data.total*`;

export default {
  async fetch(request) {
    const { searchParams } = new URL(request.url);
    const customer = (searchParams.get('customer') ?? 'Example Ltd').slice(0, 100);
    const doc = await typst.compile(template({ customer, total: '120.00 €' }));
    if (!doc.ok) return Response.json(doc.diagnostics, { status: 500 });
    try {
      const file = await doc.pdf({ standards: 'a-2b' });
      return new Response(file, { headers: { 'content-type': 'application/pdf' } });
    } catch (error) {
      // For example, a character that the fonts don't have
      return Response.json(error.diagnostics ?? error.message, { status: 422 });
    }
  },
};
```

- **`lowMemory: true`** is for servers, where each document is a different one. It drops
  what was cached after each document, and exports without copying the memory. With a
  different invoice of 72 rows each time, the compiler then needs at most 10 MB instead
  of 123 MB (`bench/server.js`), of the 128 MB that a Worker has, and is faster.
  Leave it off for live editing, which the cache makes fast.
- **`fallback: false`** in the document matters. Without it, a character that your fonts
  don't have makes the compiler ask for one of the default fonts, which aren't there.
  With it, you get an error for PDF/A, and an empty box otherwise.
- **Loading everything before the first request**, as above, means that requests never
  wait for each other's loading. Call `compile` and `pdf` directly after another: if
  another document is compiled in between, exporting has to compile again.
- **Files from `setFile` are shared by all requests.** Use `setFile` for what is always the same, like a
  logo. Put the data of a request in the source, as above, or pass it with
  `compile(source, { files })`, so that requests at the same time can't get each other's.
- PDF images need `pdfimage.wasm` and sorted bibliographies `collate.wasm`, which
  `loadModule` gets asked for in the same way. Other resources, like syntax highlighting
  and hyphenation, come from `packs/`, which `loadResource` can provide.

## Coming from typst.ts

| typst.ts | tinytypst |
| --- | --- |
| `$typst.svg({ mainContent })` | `(await typst.compile(source)).pages[0].svg()` |
| `$typst.pdf({ mainContent })` | `await (await typst.compile(source)).pdf()` |
| `$typst.addSource(path, text)`, `$typst.mapShadow(path, bytes)` | `typst.compile(source, { files: { [path]: data } })` |
| `loadFonts([...])` | `new TypstWorker({ fonts: [...] })`, Typst's default fonts are included |
| `$typst.setCompilerInitOptions({ getModule })` | `new TypstWorker({ assets })` |

There is no global instance: `typst` is a `TypstWorker`.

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

Both render all pages (tinytypst with compact SVGs), and typst.ts gets just the fonts that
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
compiler does. With `lowMemory`, all code is loaded before exporting instead. If a document was replaced by a newer one, exporting it compiles it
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
node test/client.js              # The compiler in a worker, in all browsers
node test/react.js <URL>         # The React helpers, with the running example
node test/demo.js                # The demo in all browsers
node test/compact.js             # Compact SVGs look the same, in all browsers
node test/device.js              # Serves a page that tests and measures on a phone
node bench/server.js '{"lowMemory":true}'  # Memory with a different document each time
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
apply. The version of this package is that of Typst, with the last number times 100
plus a count of our own releases: 0.15.101 has Typst 0.15.1. Then run `node scripts/licenses.js <checkout of typst/hypher>` to update
`THIRD-PARTY.txt`. Always test the release build as well: compiler flags have broken
compatibility before.

## Limitations

- Fonts of the system are not available. Add them with `fonts`.
- Plugins can use whatever WebAssembly features the browser has, while Typst
  itself disables relaxed SIMD because it isn't deterministic.
- Very deeply nested documents can exceed the browser's stack.

Licensed under Apache 2.0, like Typst. See `NOTICE` and
`THIRD-PARTY.txt` for third-party components.
