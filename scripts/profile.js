// Records which functions are used by the compiler, and with PDF export:
//   node scripts/profile.js <instrumented engine> <output> <output with PDF export>
import fs from 'node:fs';
import path from 'node:path';
import { Typst } from '../js/index.js';

const root = path.resolve(import.meta.dirname, '..');
const read = (dir) => fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.typ')).map((f) => fs.readFileSync(path.join(root, dir, f), 'utf8'));
const docs = read('bench/profile');
const typst = await Typst.load({
  wasm: fs.readFileSync(process.argv[2]),
  readFile: () => null,
  loadResource: (name) => fs.readFileSync(path.join(root, 'build/packs', name)),
});
// Everything that can happen around compilations.
const internal = typst[Symbol.for('tinytypst.engine')];
typst.configure({ inputs: { a: 'b', c: '' }, html: false });
for (const name of ['LibertinusSerif-Semibold.otf', 'DejaVuSansMono-Oblique.ttf']) {
  typst.addFont(fs.readFileSync(path.join(root, 'build/packs/font', name)));
}
typst.setFile('a.typ', '#let x = 1');
typst.setFile('b.txt', 'text');
await typst.compile('#import "a.typ": x\n#read("b.txt") #sys.inputs.a #read("missing.txt")');
typst.setFile('a.typ', '#let x = 2');
typst.setFile('b.txt', new Uint8Array([255, 254]));
await typst.compile('#import "a.typ": x\n#x');
typst.removeFile('b.txt');
typst.removeFile('a.typ');

for (const source of docs) {
  for (const text of [source, `${source}\nEdited`, `${source}\n#undefined`]) {
    const doc = await typst.compile(text);
    if (!doc.ok) {
      if (!text.endsWith('#undefined')) throw new Error(`a profile document has errors: ${JSON.stringify(doc.diagnostics)}`);
      continue;
    }
    for (const options of [{}, { compact: true }, { pretty: true }]) {
      doc.svg(options);
      doc.pages[0].svg(options);
    }
  }
}
internal.setFonts(fs.readFileSync(path.join(root, 'build/fonts.bin')));
const { wasm } = internal.engine;
const save = (file) => {
  const len = wasm.__write_profile(0, 0);
  const ptr = wasm.alloc(len);
  wasm.__write_profile(ptr, len);
  fs.writeFileSync(file, new Uint8Array(wasm.memory.buffer, ptr, len));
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
