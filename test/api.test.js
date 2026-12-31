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
