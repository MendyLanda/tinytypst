// Tests the public interface of the built package: node --test test/api.test.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { Typst, untar } from '../dist/index.js';

const suite = path.resolve(import.meta.dirname, '../vendor/typst/tests');
const { assets } = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../build/suite/config.json')));

function tar(files) {
  const blocks = Object.entries(files).flatMap(([name, text]) => {
    const body = Buffer.from(text);
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write(body.length.toString(8).padStart(11, '0'), 124);
    header.write('0', 156);
    header.write('ustar', 257);
    return [header, body, Buffer.alloc((512 - (body.length % 512)) % 512)];
  });
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

test('compiles and renders', async () => {
  const typst = await Typst.load();
  const doc = await typst.compile('#set page(width: 100pt, height: 50pt)\nHi $x^2$\n#pagebreak()\nThere');
  assert.equal(doc.ok, true);
  assert.deepEqual(doc.pages.map((p) => [p.width, p.height]), [[100, 50], [100, 50]]);
  assert.match(doc.pages[0].svg(), /^<svg .*viewBox="0 0 100 50"/);
  assert.match(doc.svg(), /<\/svg>\s*$/);
  assert.throws(() => doc.svg.call(null) && doc.pages[2].svg());
});

test('reports errors with positions', async () => {
  const typst = await Typst.load();
  const doc = await typst.compile('Fine\n#undefined-thing');
  assert.equal(doc.ok, false);
  assert.throws(() => doc.svg(), /no document/);
  const [error] = doc.diagnostics;
  assert.equal(error.severity, 'error');
  assert.match(error.message, /unknown variable: undefined-thing/);
  assert.deepEqual([error.path, error.line, error.column], ['/main.typ', 2, 2]);
  assert.equal((await typst.compile('Works again')).ok, true);
});

test('refuses to render an outdated document', async () => {
  const typst = await Typst.load();
  const first = await typst.compile('One');
  await typst.compile('Two');
  assert.throws(() => first.svg(), /replaced/);
});

test('reads files from memory and through the callback', async () => {
  const asked = [];
  const typst = await Typst.load({
    readFile: async (p) => (asked.push(p), p === '/lib/util.typ' ? '#let f(x) = x * 2' : null),
  });
  typst.setFile('data.csv', '1,2\n3,4');
  const source = '#import "lib/util.typ": f\n#assert.eq(f(2), 4)\n#assert.eq(csv("data.csv").len(), 2)';
  assert.deepEqual((await typst.compile(source)).diagnostics, []);
  assert.deepEqual(asked, ['/lib/util.typ']);
  const missing = await typst.compile('#read("nope.txt")');
  assert.match(missing.diagnostics[0].message, /file not found/);
  typst.setFile('nope.txt', 'now it exists');
  assert.equal((await typst.compile('#read("nope.txt")')).ok, true);
  typst.setFile('main2.typ', '#include "part.typ"');
  typst.setFile('part.typ', 'Part');
  assert.equal((await typst.compile({ main: 'main2.typ' })).ok, true);
  typst.setFile('part.typ', '#panic("changed")');
  assert.match((await typst.compile({ main: 'main2.typ' })).diagnostics[0].message, /changed/);
});

test('loads packages', async () => {
  const typst = await Typst.load({
    loadPackage: (spec) =>
      spec === '@preview/demo:1.2.3'
        ? zlib.gzipSync(tar({
            'typst.toml': '[package]\nname = "demo"\nversion = "1.2.3"\nentrypoint = "lib.typ"',
            './lib.typ': '#let hello = "from " + read("name.txt")',
            'name.txt': 'package',
          }))
        : null,
  });
  const doc = await typst.compile('#import "@preview/demo:1.2.3": hello\n#assert.eq(hello, "from package")');
  assert.deepEqual(doc.diagnostics, []);
  const none = await typst.compile('#import "@preview/other:1.0.0"');
  assert.match(none.diagnostics[0].message, /package not found/);
});

test('extracts archives with long names', () => {
  const long = `${'d'.repeat(90)}/${'f'.repeat(90)}.typ`;
  const name = tar({ '././@LongLink': `${long}\0` });
  name[156] = 'L'.charCodeAt(0);
  const archive = Buffer.concat([name.subarray(0, name.length - 1024), tar({ short: 'content' })]);
  assert.deepEqual(untar(archive).map(([n, b]) => [n, Buffer.from(b).toString()]), [[long, 'content']]);
});

test('accepts plugins that must be compiled asynchronously', async (t) => {
  // Browsers do this for large modules on the main thread.
  const Original = WebAssembly.Module;
  const plugin = fs.readFileSync(path.join(assets, 'plugins/hello.wasm'));
  const typst = await Typst.load();
  typst.setFile('hello.wasm', plugin);
  WebAssembly.Module = class extends Original {
    constructor(data) {
      super(data);
      throw new RangeError('WebAssembly.Module is disallowed on the main thread');
    }
  };
  t.after(() => (WebAssembly.Module = Original));
  const doc = await typst.compile('#let p = plugin("hello.wasm")\n#assert.eq(str(p.hello()), "Hello from wasm!!!")');
  assert.deepEqual(doc.diagnostics, []);
  typst.setFile('bad.wasm', 'not wasm');
  assert.match((await typst.compile('#plugin("bad.wasm")')).diagnostics[0].message, /failed to load WebAssembly module/);
});

test('embeds PDF images with the additional module', async () => {
  const typst = await Typst.load();
  const file = fs.readdirSync(path.join(assets, 'images')).find((f) => f.endsWith('.pdf'));
  typst.setFile('a.pdf', fs.readFileSync(path.join(assets, 'images', file)));
  const doc = await typst.compile('#image("a.pdf", width: 2cm)');
  assert.equal(doc.ok, true, JSON.stringify(doc.diagnostics));
  assert.match(doc.svg(), /data:image\/svg\+xml/);
});

test('runs concurrent calls in order', async () => {
  const typst = await Typst.load();
  const texts = await Promise.all(
    [1, 2, 3].map(async (n) => (await typst.compile(`#set page(width: ${n}0pt)\nx`)).pages.map((p) => p.width)),
  );
  assert.deepEqual(texts, [[10], [20], [30]]);
});

test('supports inputs, dates, and HTML', async () => {
  const typst = await Typst.load({ inputs: { name: 'Ada', empty: '' }, html: true });
  const date = new Date(Date.UTC(2024, 1, 29, 12));
  const check = '#assert.eq(sys.inputs, (name: "Ada", empty: ""))\n#assert.eq(datetime.today(offset: 0).display(), "2024-02-29")\n';
  assert.deepEqual((await typst.compile(check, { date })).diagnostics, []);
  const { ok, html } = await typst.compileHtml('= Title\nText');
  assert.equal(ok, true);
  assert.match(html, /<h2>Title<\/h2>/);
});

test('uses custom fonts', async () => {
  const typst = await Typst.load();
  const file = fs.readdirSync(path.join(assets, 'fonts')).find((f) => /Roboto|PTSans|Plex/.test(f) && /ttf|otf/.test(f));
  assert.equal(typst.addFont(fs.readFileSync(path.join(assets, 'fonts', file))), 1);
  const doc = await typst.compile('#context assert(true)\n#text(font: "Definitely Missing")[x]');
  assert.match(doc.diagnostics[0].message, /unknown font family/);
});

test('reports resources that fail to load, and recovers', async () => {
  let broken = true;
  const packs = path.resolve(import.meta.dirname, '../dist/packs');
  const typst = await Typst.load({
    loadResource: async (name) => {
      if (broken) throw new Error('offline');
      return fs.readFileSync(path.join(packs, name));
    },
  });
  await assert.rejects(typst.compile('Text'), /offline/);
  broken = false;
  assert.equal((await typst.compile('Text')).ok, true);
});

const suitePng = () => fs.readFileSync(path.join(assets, 'images', fs.readdirSync(path.join(assets, 'images')).find((f) => f.endsWith('.png'))));

test('exports PDFs', async () => {
  const typst = await Typst.load({ inputs: { v: '1' } });
  typst.setFile('part.typ', 'Original');
  const doc = await typst.compile('#set document(title: "T")\n#include "part.typ"\n#sys.inputs.v ☃ $integral$');
  typst.setFile('part.typ', '#panic()');
  // This is about the document as it was compiled.
  const pdf = await doc.pdf();
  assert.equal(Buffer.from(pdf.subarray(0, 5)).toString(), '%PDF-');
  assert.match(Buffer.from(pdf).toString('latin1'), /%%EOF\s*$/);
  assert.match(Buffer.from(await doc.pdf({ standards: 'a-2b' })).toString('latin1'), /pdfaid/);
  await assert.rejects(doc.pdf({ standards: ['1.4', 'a-4'] }), /not compatible/);
  await assert.rejects(doc.pdf({ standards: ['nope'] }), /unknown PDF standard: nope/);
  assert.equal((await typst.compile('#include "part.typ"')).ok, false);
});

test('loads deferred code when it is needed', async () => {
  const names = [];
  const dist = path.resolve(import.meta.dirname, '../dist');
  const typst = await Typst.load({
    background: false,
    loadModule: (name) => (names.push(name), WebAssembly.compile(fs.readFileSync(path.join(dist, name)))),
  });
  assert.equal((await typst.compile('= Common\n$x^2$ and *text*')).ok, true);
  assert.deepEqual(names, ['tinytypst.wasm']);
  // All of the state has to survive that the instance is replaced.
  typst.setFile('a.yaml', 'x: [1, 2]');
  typst.setFile('b.bib', '@book{k, title={T}, author={Doe, J}, year=2020}');
  typst.setFile('i.png', suitePng());
  const doc = await typst.compile(`#assert.eq(yaml("a.yaml").x, (1, 2))
#assert.eq(sys.inputs.a, "b")
#image("i.png", width: 1cm) @k #bibliography("b.bib")
#rect(fill: gradient.conic(red, blue), radius: 2pt) #rect(fill: tiling(size: (3pt, 3pt), circle(radius: 1pt)))`, { inputs: { a: 'b' } });
  assert.deepEqual(doc.diagnostics, []);
  assert.deepEqual(names, ['tinytypst.wasm', 'deferred.wasm']);
  assert.match(doc.pages[0].svg(), /data:image\/png/);
});

test('gives the same output before and after loading deferred code', async () => {
  const typst = await Typst.load({ background: false });
  const source = '= Title\n#rect(fill: gradient.linear(red, blue)) $sqrt(x)$ `code` #emoji.face';
  const before = await typst.compile(source);
  const early = [before.pages[0].svg(), before.svg({ compact: false })];
  await typst.ready();
  const after = await typst.compile(source);
  assert.deepEqual(early, [after.pages[0].svg(), after.svg({ compact: false })]);
});

test('uses complete fonts for uncommon characters', async () => {
  const names = [];
  const packs = path.resolve(import.meta.dirname, '../dist/packs');
  const typst = await Typst.load({
    loadResource: (name) => (names.push(name), fs.readFileSync(path.join(packs, name))),
  });
  const common = (await typst.compile('Café “quotes” — office')).pages[0].svg();
  assert.deepEqual(names, ['font/LibertinusSerif-Regular.core.otf']);
  await typst.compile('Ω и');
  assert.deepEqual(names.slice(1), ['font/LibertinusSerif-Regular.otf']);
  assert.equal((await typst.compile('Café “quotes” — office')).pages[0].svg(), common);
});

test('does not draw blanks if a complete font fails to load', async () => {
  let offline = true;
  const packs = path.resolve(import.meta.dirname, '../dist/packs');
  const typst = await Typst.load({
    loadResource: (name) => {
      if (offline && !name.includes('.core.')) throw new Error('offline');
      return fs.readFileSync(path.join(packs, name));
    },
  });
  await assert.rejects(typst.compile('Ж'), /offline/);
  await assert.rejects(typst.compile('Ж'), /offline/);
  offline = false;
  assert.match((await typst.compile('Ж')).svg(), /<path/);
});

test('compact SVGs are smaller', async () => {
  const typst = await Typst.load();
  const doc = await typst.compile('#lorem(300) #text(red)[Red] #text(gradient.linear(red, blue))[Blue]');
  const [normal, compact] = [doc.svg({ compact: false }), doc.svg()];
  assert.ok(compact.length < normal.length * 0.75, `${compact.length} of ${normal.length}`);
  assert.equal(compact.match(/<use/g).length, normal.match(/<use/g).length);
});

test('common documents need one pass and no complete fonts', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  for (const file of ['docs/letter', 'docs/paper', 'docs/book', 'profile/common']) {
    const names = [];
    const modules = [];
    const typst = await Typst.load({
      background: false,
      loadResource: (name) => (names.push(name), fs.readFileSync(path.join(root, 'dist/packs', name))),
      loadModule: (name) => (modules.push(name), WebAssembly.compile(fs.readFileSync(path.join(root, 'dist', name)))),
    });
    const { predictResources } = await import('../dist/index.js');
    const source = fs.readFileSync(path.join(root, `bench/${file}.typ`), 'utf8');
    assert.equal((await typst.compile(source)).ok, true);
    assert.deepEqual(names.filter((name) => !predictResources(source).includes(name)), [], file);
    assert.deepEqual(modules, ['tinytypst.wasm'], file);
  }
});

test('memory does not keep growing while editing a large document', async () => {
  const typst = await Typst.load();
  await typst.ready();
  const { engine } = typst[Symbol.for('tinytypst.engine')];
  const source = fs.readFileSync(path.resolve(import.meta.dirname, '../bench/docs/book.typ'), 'utf8');
  const sizes = [];
  for (let i = 0; i < 8; i++) {
    assert.equal((await typst.compile(`${source}\nEdit ${i}`)).ok, true);
    sizes.push(engine.wasm.memory.buffer.byteLength / 1e6);
  }
  assert.ok(sizes[7] < 400 && sizes[7] < sizes[2] * 1.1, `used ${sizes.map((s) => s.toFixed(0))} MB`);
});

/** Loads the package from files, and records what was loaded. */
async function recorded(options = {}) {
  const dist = path.resolve(import.meta.dirname, '../dist');
  const [names, modules] = [[], []];
  const typst = await Typst.load({
    loadResource: (name) => (names.push(name), fs.readFileSync(path.join(dist, 'packs', name))),
    loadModule: (name) => (modules.push(name), WebAssembly.compile(fs.readFileSync(path.join(dist, name)))),
    ...options,
  });
  return { typst, names, modules };
}
const date = new Date(Date.UTC(2024, 1, 29, 12));
const same = (a, b) => assert.ok(Buffer.from(a).equals(b), 'the PDFs differ');

test('exporting common documents only loads the common part of PDF export', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  for (const file of ['docs/letter', 'docs/paper', 'docs/book', 'profile/common']) {
    const { typst, names, modules } = await recorded();
    const doc = await typst.compile(fs.readFileSync(path.join(root, `bench/${file}.typ`), 'utf8'), { date });
    const before = names.length;
    const pdf = await doc.pdf();
    assert.deepEqual(modules, ['tinytypst.wasm', 'deferred.wasm', 'pdf.wasm'], file);
    assert.deepEqual(names.slice(before).filter((name) => !name.endsWith('.export')), [], file);
    assert.match(Buffer.from(pdf).toString('latin1'), /%%EOF\s*$/);
  }
});

test('partial fonts give the same PDFs as complete ones', async () => {
  const source = `Text _emphasis_ *strong* \`code\` *\`bold\`* _\`oblique\`_ $integral x^2$ fi ffi
#text(font: "New Computer Modern")[More]
#image(bytes("<svg xmlns='http://www.w3.org/2000/svg' width='90' height='20'><text y='15' font-family='DejaVu Sans Mono'>SVG</text></svg>"), format: "svg")`;
  const partial = await recorded();
  const first = await (await partial.typst.compile(source, { date })).pdf();
  assert.ok(partial.names.some((name) => name.endsWith('.export')));
  assert.deepEqual(partial.names.filter((name) => /\.(otf|ttf)$/.test(name) && !name.includes('.core.')), []);
  const complete = await recorded({ predict: false });
  await complete.typst.ready();
  const fonts = fs.readdirSync(path.resolve(import.meta.dirname, '../dist/packs/font')).filter((f) => !/\.core\.|\.export$/.test(f));
  await complete.typst.preload(...fonts.map((f) => `font/${f}`));
  same(first, await (await complete.typst.compile(source, { date })).pdf());
  assert.deepEqual(complete.names.filter((name) => /\.core\.|\.export$/.test(name)), []);
});

test('recovers when exporting needs the rare part, and the document stays', async () => {
  const { typst, modules } = await recorded();
  typst.setFile('a.pdf', fs.readFileSync(path.join(assets, 'images', fs.readdirSync(path.join(assets, 'images')).find((f) => f.endsWith('.pdf')))));
  const doc = await typst.compile('#image("a.pdf", width: 2cm) Text', { date });
  const svg = doc.svg();
  const first = await doc.pdf();
  assert.equal(modules.at(-1), 'pdf-rare.wasm');
  assert.equal(doc.svg(), svg);
  same(first, await doc.pdf());
  // With everything there from the beginning.
  assert.equal((await typst.compile('Other')).ok, true);
  same(first, await (await typst.compile('#image("a.pdf", width: 2cm) Text', { date })).pdf());
});

test('exports outdated documents without affecting the current one', async () => {
  const { typst, modules } = await recorded({ inputs: { v: 'old' } });
  typst.setFile('a.txt', 'old');
  const source = '#read("a.txt") #sys.inputs.v #datetime.today(offset: 0).display()';
  const old = await typst.compile(source, { date });
  const expected = await old.pdf();
  typst.setFile('a.txt', 'new');
  const inputs = { v: 'new' };
  const current = await typst.compile(source, { inputs });
  const svg = current.svg();
  const pending = old.pdf();
  typst.setFile('a.txt', 'newest');
  same(await pending, expected);
  assert.equal(current.svg(), svg);
  assert.equal((await typst.compile('#assert.eq((read("a.txt"), sys.inputs.v), ("newest", "new"))', { inputs })).ok, true);
  assert.deepEqual(modules, ['tinytypst.wasm', 'deferred.wasm', 'pdf.wasm']);
});

test('exporting works without having loaded anything in the background', async () => {
  const { typst, modules } = await recorded({ background: false });
  const doc = await typst.compile('Text', { date });
  assert.deepEqual(modules, ['tinytypst.wasm']);
  await doc.pdf();
  assert.deepEqual(modules, ['tinytypst.wasm', 'deferred.wasm', 'pdf.wasm']);
});

test('exporting can be repeated after a module failed to load', async () => {
  let offline = true;
  const dist = path.resolve(import.meta.dirname, '../dist');
  const { typst } = await recorded({
    loadModule: async (name) => {
      if (offline && name === 'pdf.wasm') throw new Error('offline');
      return WebAssembly.compile(fs.readFileSync(path.join(dist, name)));
    },
  });
  const doc = await typst.compile('Text');
  const svg = doc.svg();
  await assert.rejects(doc.pdf(), /offline/);
  assert.equal(doc.svg(), svg);
  offline = false;
  assert.equal(Buffer.from((await doc.pdf()).subarray(0, 5)).toString(), '%PDF-');
});

test('failed documents report their errors when exporting', async () => {
  const typst = await Typst.load();
  const doc = await typst.compile('#undefined-thing');
  await assert.rejects(doc.pdf(), (e) => /unknown variable/.test(e.message) && e.diagnostics.length === 1);
});

test('everyday features need just the main module', async () => {
  const { features, files } = await import('../bench/profile/features.js');
  const root = path.resolve(import.meta.dirname, '..');
  const wasm = await WebAssembly.compile(fs.readFileSync(path.join(root, 'dist/tinytypst.wasm')));
  for (const [name, source] of Object.entries(features)) {
    const typst = await Typst.load({ wasm, background: false, loadModule: (module) => assert.fail(`${name} needs ${module}`) });
    for (const [file, data] of Object.entries(files)) typst.setFile(file, data);
    typst.setFile('i.png', fs.readFileSync(path.join(root, 'bench/profile/pdf/icon.png')));
    typst.setFile('p.jpg', fs.readFileSync(path.join(root, 'bench/profile/pdf/photo.jpg')));
    const doc = await typst.compile(source);
    assert.equal(doc.ok, name !== 'error', name);
    if (doc.ok) doc.pages[0].svg();
  }
});

test('loads what the first document needs together with the compiler', async () => {
  const packs = path.resolve(import.meta.dirname, '../dist/packs');
  const events = [];
  const source = '= Title\n$x^2$ #lorem(5)';
  const typst = await Typst.load({
    document: source,
    loadModule: async (name) => {
      events.push(name);
      await new Promise((resolve) => setTimeout(resolve, 20));
      return WebAssembly.compile(fs.readFileSync(path.resolve(packs, '..', name)));
    },
    loadResource: (name) => (events.push(name), fs.readFileSync(path.join(packs, name))),
  });
  const before = [...events];
  assert.ok(before.includes('font/NewCMMath-Book.core.otf') && before.includes('lorem'), before.join());
  const doc = await typst.compile(source);
  assert.equal(doc.ok, true);
  assert.deepEqual(events.filter((e) => !e.endsWith('.wasm')), before.filter((e) => !e.endsWith('.wasm')));
  // A wrong guess or a failure doesn't matter as long as it isn't needed.
  const other = await Typst.load({ document: '$x$', loadResource: (name) => {
    if (name.includes('Math')) throw new Error('offline');
    return fs.readFileSync(path.join(packs, name));
  } });
  assert.equal((await other.compile('Text')).ok, true);
  await assert.rejects(other.compile('$x$'), /offline/);
});

test('math fonts have a middle version', async () => {
  const packs = path.resolve(import.meta.dirname, '../dist/packs');
  const load = async (source, predict) => {
    const names = [];
    const typst = await Typst.load({ predict, loadResource: (name) => (names.push(name), fs.readFileSync(path.join(packs, name))) });
    const doc = await typst.compile(source);
    assert.equal(doc.ok, true);
    return { svg: doc.svg(), fonts: names.filter((n) => n.includes('Math')).map((n) => n.replace('font/NewCMMath-Book.', '')) };
  };
  assert.deepEqual((await load('$x + integral_0^1 sqrt(y)$', false)).fonts, ['core.otf']);
  const [step, guess] = [await load('$cal(F) + x$', false), await load('$cal(F) + x$', true)];
  assert.deepEqual(step.fonts, ['core.otf', 'more.otf']);
  assert.deepEqual(guess.fonts, ['more.otf']);
  const complete = await load('$cal(F) + x$ $frak(g)$', false);
  assert.deepEqual(complete.fonts, ['core.otf', 'more.otf', 'otf']);
  assert.equal(step.svg, guess.svg);
});

test('common math and code need no complete fonts and one pass', async () => {
  const dist = path.resolve(import.meta.dirname, '../dist');
  const { predictResources } = await import('../dist/index.js');
  const wasm = await WebAssembly.compile(fs.readFileSync(path.join(dist, 'tinytypst.wasm')));
  const code = (lang, text) => `\`\`\`${lang}\n${text}\n\`\`\``;
  for (const source of ['$bold(x) + bold(A) + bold(alpha) + bold(1)$', '$bb(R)^n cal(L) scr(F)$', '`x`', code('python', 'x = 1 # c'), code('', 'plain'), code('html', '<style>a { color: red }</style>')]) {
    const names = [];
    const typst = await Typst.load({
      wasm,
      background: false,
      loadModule: (name) => assert.fail(`${source} needs ${name}`),
      loadResource: (name) => (names.push(name), fs.readFileSync(path.join(dist, 'packs', name))),
    });
    assert.equal((await typst.compile(source)).ok, true);
    const predicted = predictResources(source);
    // Which languages are embedded in others is only known after looking at the code.
    const extra = names.filter((name) => !predicted.includes(name) && !(source.includes('html') && name.startsWith('syntax/')));
    assert.deepEqual(extra, [], source);
    assert.ok(!names.some((name) => name.endsWith('Book.otf')), source);
  }
});

test('a replaced instance gets what was already downloaded', async () => {
  const packs = path.resolve(import.meta.dirname, '../dist/packs');
  const names = [];
  const typst = await Typst.load({ background: false, loadResource: (name) => (names.push(name), fs.readFileSync(path.join(packs, name))) });
  // YAML is in the deferred part, so this replaces the instance.
  const doc = await typst.compile('$cal(F)$ #yaml(bytes("a: 1")).a');
  assert.deepEqual(doc.diagnostics, []);
  assert.deepEqual(names.sort(), ['font/LibertinusSerif-Regular.core.otf', 'font/NewCMMath-Book.more.otf']);
});

const invoice = (seed) => `#set document(title: "Invoice ${seed}")
= Invoice ${seed}
#table(columns: 3, ${Array.from({ length: 70 }, (_, i) => `[Service ${seed}-${i}], [${i}], [${seed * i}.00]`).join(', ')})`;

test('memory does not grow with different documents with `lowMemory`', async (t) => {
  const { slice } = ArrayBuffer.prototype;
  const run = async (lowMemory) => {
    const { typst } = await recorded({ lowMemory });
    await typst.ready({ pdf: true });
    const { memory } = typst[Symbol.for('tinytypst.engine')].engine.wasm;
    let copies = 0;
    ArrayBuffer.prototype.slice = function (...args) {
      if (this === memory.buffer) copies++;
      return slice.apply(this, args);
    };
    t.after(() => (ArrayBuffer.prototype.slice = slice));
    const [sizes, pdfs] = [[], []];
    for (let i = 0; i < 15; i++) {
      const doc = await typst.compile(invoice(i), { date });
      pdfs.push(await doc.pdf({ standards: 'a-2b' }));
      sizes.push(memory.buffer.byteLength / 2 ** 20);
    }
    ArrayBuffer.prototype.slice = slice;
    return { sizes, pdfs, copies };
  };
  const [normal, low] = [await run(false), await run(true)];
  low.pdfs.forEach((pdf, i) => same(pdf, normal.pdfs[i]));
  assert.equal(low.copies, 0);
  assert.ok(normal.copies > 0);
  const text = `${low.sizes.map((s) => s.toFixed(1))} instead of ${normal.sizes.map((s) => s.toFixed(1))} MB`;
  assert.ok(low.sizes[14] <= low.sizes[2] * 1.1 && low.sizes[14] < normal.sizes[14] * 0.6, text);
});

test('documents stay usable with `lowMemory`', async () => {
  const { typst, modules } = await recorded({ lowMemory: true, background: false, html: true });
  const old = await typst.compile('= Old $x^2$', { date });
  const svg = old.svg();
  const pdf = await old.pdf();
  assert.deepEqual(modules, ['tinytypst.wasm', 'deferred.wasm', 'pdf.wasm', 'pdf-rare.wasm']);
  assert.equal(old.svg(), svg);
  same(await old.pdf(), pdf);
  const current = await typst.compile('Current');
  const before = current.svg();
  same(await old.pdf(), pdf);
  assert.equal(current.svg(), before);
  assert.match((await typst.compileHtml('= Title')).html, /<h2>Title<\/h2>/);
  await assert.rejects((await typst.compile('Text')).pdf({ standards: ['1.4', 'a-4'] }), /not compatible/);
});

test('recovers from a crash when exporting with `lowMemory`', async () => {
  const { typst } = await recorded({ lowMemory: true });
  const expected = await (await typst.compile('Text', { date })).pdf();
  const doc = await typst.compile('Text', { date });
  typst[Symbol.for('tinytypst.engine')].engine.json = () => {
    throw new WebAssembly.RuntimeError('unreachable');
  };
  await assert.rejects(doc.pdf(), /the compiler crashed/);
  same(await (await typst.compile('Text', { date })).pdf(), expected);
});

test('works without knowing its URL if everything is provided', async (t) => {
  // Like after bundling for a server, where `import.meta.url` can be undefined.
  const dist = path.resolve(import.meta.dirname, '../dist');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinytypst-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  for (const name of ['index.js', 'host.js', 'languages.js']) {
    fs.writeFileSync(path.join(dir, name), fs.readFileSync(path.join(dist, name), 'utf8').replaceAll('import.meta.url', 'undefined'));
  }
  const { Typst } = await import(pathToFileURL(path.join(dir, 'index.js')));
  const loadModule = (name) => WebAssembly.compile(fs.readFileSync(path.join(dist, name)));
  const typst = await Typst.load({ wasm: await loadModule('tinytypst.wasm'), loadModule });
  typst.addFont(fs.readFileSync(path.join(assets, 'fonts/Roboto-Regular.ttf')));
  const text = (body) => `#set text(font: "Roboto", fallback: false)\n${body}`;
  const doc = await typst.compile(text('Text'));
  assert.deepEqual(doc.diagnostics, []);
  assert.equal(Buffer.from((await doc.pdf()).subarray(0, 5)).toString(), '%PDF-');
  // A glyph that is missing is an error of the document, not one of loading.
  await assert.rejects((await typst.compile(text('漢'))).pdf({ standards: 'a-2b' }), (e) => e.diagnostics.length === 1);
  await assert.rejects(typst.compile('Default font'), /`assets`/);
  await assert.rejects(Typst.load(), /can't load tinytypst.wasm.*`assets`/);
});

test('files can be given for a single compilation', async () => {
  const asked = [];
  const typst = await Typst.load({
    files: { 'base.txt': 'base', 'data.json': { from: 'load' } },
    readFile: (path) => (asked.push(path), path === '/late.txt' ? new Blob(['late']) : null),
  });
  const run = async (source, options) => (await typst.compile(source, options)).diagnostics.map((d) => d.message);
  const bytes = new TextEncoder().encode('one');
  const check = (...values) => `#assert.eq((read("base.txt"), json("data.json").from, read("a.txt")), ("${values.join('", "')}"))`;
  assert.deepEqual(await run(check('base', 'given', 'one'), { files: { '/data.json': { from: 'given' }, 'a.txt': bytes, 'no.txt': null } }), []);
  bytes.set(new TextEncoder().encode('two')); // Changed in place
  assert.deepEqual(await run(check('given', 'load', 'two'), { files: { 'base.txt': new Blob(['given']), 'a.txt': bytes } }), []);
  assert.match((await run(check('base', 'load', 'two')))[0], /file not found/);
  assert.deepEqual(await run('#assert.eq(read("late.txt") + read("base.txt"), "latebase")'), []);
  assert.deepEqual(asked, ['/a.txt', '/late.txt']);
  // The main file can be one of them.
  assert.deepEqual(await run({ main: 'doc.typ' }, { files: { 'doc.typ': '#import "b.typ": b\n#b', 'b.typ': '#let b = 1' } }), []);
  assert.deepEqual(await run({ main: 'doc.typ' }, { files: { 'doc.typ': '#import "b.typ": b\n#assert.eq(b, 2)', 'b.typ': '#let b = 2' } }), []);
});

test('inputs can be given for a single compilation', async () => {
  const typst = await Typst.load({ inputs: { a: '1', b: '1' } });
  const run = async (expected, inputs) => (await typst.compile(`#assert.eq(sys.inputs, ${expected})`, { inputs })).diagnostics;
  assert.deepEqual(await run('(a: "1", b: "2", c: "3")', { b: '2', c: '3' }), []);
  assert.deepEqual(await run('(a: "1", b: "1")'), []);
});

test('positions are those of JavaScript strings', async () => {
  const typst = await Typst.load();
  for (const source of ['Fine\n\u{1F600}\u00e9 #nope there', '\u{1F600}\r\n\u2028#(\n1 + "\u{1F600}"\n)', '#nope']) {
    const [error] = (await typst.compile(source)).diagnostics;
    const lines = source.split(/\r\n|[\n\u2028]/);
    const at = (line, column) => source.indexOf(lines[line - 1], line === 1 ? 0 : undefined) + column - 1;
    const part = source.slice(error.start, error.end);
    assert.ok(['nope', '1 + "\u{1F600}"'].includes(part), part);
    assert.equal(at(error.line, error.column), error.start);
    assert.equal(at(error.endLine, error.endColumn), error.end);
  }
  // Over several lines, in another file with a byte order mark.
  const [error] = (await typst.compile('#include "b.typ"', { files: { 'b.typ': '\ufeff\u00e9\n#assert(\nfalse)' } })).diagnostics;
  assert.equal(error.path, '/b.typ');
  assert.deepEqual([error.start, error.end, error.line, error.column, error.endLine, error.endColumn], [3, 17, 2, 2, 3, 7]);
});

test('compilations can be aborted while they wait', async () => {
  const typst = await Typst.load();
  const controller = new AbortController();
  const [first, second, third] = [typst.compile('1'), typst.compile('2', { signal: controller.signal }), typst.compile('3')];
  controller.abort();
  await assert.rejects(second, { name: 'AbortError' });
  assert.deepEqual([(await first).ok, (await third).ok], [true, true]);
});

test('does not predict math or italics from code and comments', async () => {
  const { predictResources } = await import('../dist/index.js');
  const fonts = (source) => predictResources(source).filter((name) => /Math|Italic/.test(name)).length;
  for (const source of ['// costs $5 or $6', '/* $x$\n _a_ */', '#let money = "$" + str(1)\n#("$")', 'It costs \\$5, not \\$6', '#table(fill: (_, y) => red)', '#let (_, b) = c']) {
    assert.equal(fonts(source), 0, source);
  }
  for (const source of ['See https://typst.app $x$', '$ a \\\n b $', '_a_', '(_a_)', '"$" $x$']) assert.equal(fonts(source), 1, source);
});

test('loads fonts by URL', async () => {
  const file = fs.readdirSync(path.join(assets, 'fonts')).find((f) => /Roboto|PTSans|Plex/.test(f) && /ttf|otf/.test(f));
  const url = new URL(`file://${path.join(assets, 'fonts', file)}`);
  const typst = await Typst.load({ fonts: [url, new Blob([fs.readFileSync(url)])] });
  assert.equal((await typst.compile('Text')).ok, true);
  await assert.rejects(Typst.load({ fonts: [new URL('missing.ttf', url)] }), /ENOENT/);
});
