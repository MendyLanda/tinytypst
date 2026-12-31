// Records which functions are used: node scripts/profile.js <instrumented engine> <output>
import fs from 'node:fs';
import path from 'node:path';
import { Typst } from '../js/index.js';

const root = path.resolve(import.meta.dirname, '..');
const docs = fs.readdirSync(path.join(root, 'bench/profile')).map((f) => fs.readFileSync(path.join(root, 'bench/profile', f), 'utf8'));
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
    if (!doc.ok) continue;
    for (const options of [{}, { compact: true }, { pretty: true }]) {
      doc.svg(options);
      doc.pages[0].svg(options);
    }
  }
}
internal.setFonts(fs.readFileSync(path.join(root, 'build/fonts.bin')));
const { wasm } = internal.engine;
const len = wasm.__write_profile(0, 0);
const ptr = wasm.alloc(len);
wasm.__write_profile(ptr, len);
fs.writeFileSync(process.argv[3], new Uint8Array(wasm.memory.buffer, ptr, len));
