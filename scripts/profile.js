// Records which functions are used by the compiler, and with PDF export:
//   node scripts/profile.js <instrumented engine> <output> <output with PDF export>
import fs from 'node:fs';
import path from 'node:path';
import { features, files } from '../bench/profile/features.js';
import { Typst } from '../js/index.js';

const root = path.resolve(import.meta.dirname, '..');
const read = (dir) => fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.typ')).map((f) => fs.readFileSync(path.join(root, dir, f), 'utf8'));
const docs = read('bench/profile');
const options = {
  wasm: fs.readFileSync(process.argv[2]),
  readFile: () => null,
  loadResource: (name) => fs.readFileSync(path.join(root, 'build/packs', name)),
};
options.wasm = await WebAssembly.compile(options.wasm);
const typst = await Typst.load(options);

// Counts for each function, over all instances.
let profile;
function record(instance) {
  const { wasm } = instance[Symbol.for('tinytypst.engine')].engine;
  const len = wasm.__write_profile(0, 0);
  const ptr = wasm.alloc(len);
  wasm.__write_profile(ptr, len);
  const counts = Buffer.from(wasm.memory.buffer, ptr, len);
  profile ??= Buffer.from(counts);
  // After a hash of the module, there is a number for each function.
  for (let i = 8; i < len; i += 4) profile.writeUInt32LE(Math.max(profile.readUInt32LE(i), counts.readUInt32LE(i)), i);
}
// Everything that can happen around compilations.
const internal = typst[Symbol.for('tinytypst.engine')];
for (const name of ['LibertinusSerif-Semibold.otf', 'DejaVuSansMono-Oblique.ttf']) {
  typst.addFont(fs.readFileSync(path.join(root, 'build/packs/font', name)));
}
typst.setFile('a.typ', '#let x = 1');
typst.setFile('b.txt', 'text');
await typst.compile('#import "a.typ": x\n#read("b.txt") #sys.inputs.a #read("missing.txt")', { inputs: { a: 'b', c: '' } });
typst.setFile('a.typ', '#let x = 2');
typst.setFile('b.txt', new Uint8Array([255, 254]));
await typst.compile('#import "a.typ": x\n#x');
// Packages, as they come from the registry.
for (const [name, text] of [
  ['typst.toml', '[package]\nname = "demo"\nversion = "0.1.0"\nentrypoint = "src/lib.typ"\nauthors = ["A <a@b.c>"]\nlicense = "MIT"\ndescription = "D"\ncompiler = "0.12.0"\nkeywords = ["x"]\n[template]\npath = "template"\nentrypoint = "main.typ"\nthumbnail = "t.png"'],
  ['src/lib.typ', '#import "util.typ": *\n#let hello(x) = [Hello #util(x)]'],
  ['src/util.typ', '#let util(x) = x + 1'],
]) typst.setFile(`@preview/demo:0.1.0/${name}`, text);
await typst.compile('#import "@preview/demo:0.1.0": hello\n#import "@preview/demo:0.1.0" as demo\n#hello(1) #demo.hello(2)');
typst.removeFile('b.txt');
typst.removeFile('a.typ');

// Each of these in a new instance, because what is used for the first time takes
// different paths than what was there before.
for (const [name, source] of Object.entries(features)) {
  // Also cover that resources are only found to be missing while compiling.
  const fresh = await Typst.load({ ...options, predict: name.length % 2 === 0 });
  for (const [file, data] of Object.entries(files)) fresh.setFile(file, data);
  for (const [file, image] of [['i.png', 'icon.png'], ['p.jpg', 'photo.jpg']]) {
    fresh.setFile(file, fs.readFileSync(path.join(root, 'bench/profile/pdf', image)));
  }
  const doc = await fresh.compile(source);
  fresh[Symbol.for('tinytypst.engine')].engine.wasm.forget(10);
  if (!doc.ok && name !== 'error') throw new Error(`${name} has errors: ${JSON.stringify(doc.diagnostics)}`);
  if (doc.ok) for (const options of [{ compact: false }, { compact: true }]) doc.pages.forEach((page) => page.svg(options));
  record(fresh);
}

for (const source of docs) {
  for (const text of [source, `${source}\nEdited`, `${source}\n#undefined`]) {
    const doc = await typst.compile(text);
    if (!doc.ok) {
      if (!text.endsWith('#undefined')) throw new Error(`a profile document has errors: ${JSON.stringify(doc.diagnostics)}`);
      continue;
    }
    for (const options of [{ compact: false }, { compact: true }, { compact: false, pretty: true }]) {
      doc.svg(options);
      doc.pages[0].svg(options);
    }
  }
}
internal.setFonts(fs.readFileSync(path.join(root, 'build/fonts.bin')));
const save = (file) => {
  record(typst);
  fs.writeFileSync(file, profile);
};
save(process.argv[3]);

for (const name of ['photo.jpg', 'icon.png', 'gray.png']) typst.setFile(name, fs.readFileSync(path.join(root, 'bench/profile/pdf', name)));
for (const source of [...docs, ...read('bench/profile/pdf')]) {
  const doc = await typst.compile(source);
  if (!doc.ok) throw new Error(`a profile document has errors: ${JSON.stringify(doc.diagnostics)}`);
  await doc.pdf();
  await doc.pdf({ tagged: false });
}
// Errors are of interest here as well.
for (const name of ['export.typ', 'features.typ']) {
  const doc = await typst.compile(fs.readFileSync(path.join(root, 'bench/profile/pdf', name), 'utf8'));
  for (const standards of ['1.4', '2.0', 'a-1b', 'a-2b', 'a-3a', 'a-4', 'ua-1']) await doc.pdf({ standards }).catch(() => {});
}
await (await typst.compile('Edited')).pdf();
await (await typst.compile('Error')).pdf({ standards: 'x' }).catch(() => {});
save(process.argv[4]);
