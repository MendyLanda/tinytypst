// Tests the public interface of the built package: node --test test/api.test.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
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
  typst.configure({ inputs: { a: 'b' } });
  const doc = await typst.compile(`#assert.eq(yaml("a.yaml").x, (1, 2))
#assert.eq(sys.inputs.a, "b")
#image("i.png", width: 1cm) @k #bibliography("b.bib")
#rect(fill: gradient.conic(red, blue), radius: 2pt) #rect(fill: tiling(size: (3pt, 3pt), circle(radius: 1pt)))`);
  assert.deepEqual(doc.diagnostics, []);
  assert.deepEqual(names, ['tinytypst.wasm', 'deferred.wasm']);
  assert.match(doc.pages[0].svg(), /data:image\/png/);
});

test('gives the same output before and after loading deferred code', async () => {
  const typst = await Typst.load({ background: false });
  const source = '= Title\n#rect(fill: gradient.linear(red, blue)) $sqrt(x)$ `code` #emoji.face';
  const before = await typst.compile(source);
  const early = [before.pages[0].svg(), before.svg({ compact: true })];
  await typst.ready();
  const after = await typst.compile(source);
  assert.deepEqual(early, [after.pages[0].svg(), after.svg({ compact: true })]);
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
  const [normal, compact] = [doc.svg(), doc.svg({ compact: true })];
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
