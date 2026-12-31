// Records which functions are used: node scripts/profile.js <instrumented engine> <output>
import fs from 'node:fs';
import path from 'node:path';
import { Typst } from '../js/index.js';

const root = path.resolve(import.meta.dirname, '..');
const docs = fs.readdirSync(path.join(root, 'bench/profile')).map((f) => fs.readFileSync(path.join(root, 'bench/profile', f), 'utf8'));
const typst = await Typst.load({
  wasm: fs.readFileSync(process.argv[2]),
  loadResource: (name) => fs.readFileSync(path.join(root, 'build/packs', name)),
});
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
const { wasm } = typst[Symbol.for('tinytypst.engine')].engine;
const len = wasm.__write_profile(0, 0);
const ptr = wasm.alloc(len);
wasm.__write_profile(ptr, len);
fs.writeFileSync(process.argv[3], new Uint8Array(wasm.memory.buffer, ptr, len));
