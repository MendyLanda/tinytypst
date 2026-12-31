// Splits the engine: node scripts/split.js <linked engine> <output dir>
//
// The input has to be linked with `--emit-relocs`, so that it is known what
// refers to what. The output has these modules, which are always loaded in this
// order. Each has the functions and the constants that the ones before it don't
// need.
//
// - tinytypst.wasm: What the documents in bench/profile use
// - deferred.wasm: The rest of the compiler
// - pdf.wasm: What exporting the documents in bench/profile as PDF needs
// - pdf-rare.wasm: The rest of the exporter
//
// Calling a function that isn't there yet is a trap, which the host handles.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { parse, relocations, renumber, scan, slots, withData } from './wasm.js';

const [input, out] = process.argv.slice(2);
const MODULES = ['tinytypst', 'deferred', 'pdf', 'pdf-rare'];
const PDF_EXPORTS = ['pdf', 'pdf_data'];
const FEATURES = ['bulk-memory', 'sign-ext', 'mutable-globals', 'nontrapping-float-to-int', 'reference-types', 'multivalue'].map((f) => `--enable-${f}`);
// Optimizing takes most of the time, so with SPLIT_DIR set, its result is kept
// there and used again if the input is the same.
const cache = process.env.SPLIT_DIR;
const work = cache ? path.resolve(cache) : fs.mkdtempSync(path.join(os.tmpdir(), 'split-'));
if (cache) fs.mkdirSync(work, { recursive: true });
else process.on('exit', () => fs.rmSync(work, { recursive: true }));
const file = (name) => path.join(work, name);
const run = async (command, ...args) => (await promisify(execFile)(command, args, { maxBuffer: 1 << 30 })).stdout;

// Functions are named after their index in the linked module from here on.
const linked = parse(fs.readFileSync(input));
const { symbols, segments, code, data } = relocations(linked);
const renamed = renumber(linked);
if (!fs.existsSync(file('optimized.wasm')) || !fs.readFileSync(file('linked.wasm')).equals(renamed)) {
  fs.rmSync(file('optimized.wasm'), { force: true });
  fs.writeFileSync(file('linked.wasm'), renamed);
  await run('wasm-opt', file('linked.wasm'), '-o', file('new.wasm'), '-g', '--converge', `-O${process.env.WASM_OPT_LEVEL ?? 's'}`, ...FEATURES);
  fs.renameSync(file('new.wasm'), file('optimized.wasm'));
}
await run('wasm-split', '--instrument', file('optimized.wasm'), '-o', file('instrumented.wasm'), '--profile-export=__write_profile', ...FEATURES);
await run(process.execPath, path.join(import.meta.dirname, 'profile.js'), file('instrumented.wasm'), file('compile'), file('export'));
const optimized = parse(fs.readFileSync(file('optimized.wasm')));
const name = (index) => Number(optimized.names.get(index));

// What the parts of the linked module refer to.
const uses = new Map(); // Function -> { functions, slots, symbols }
const empty = { functions: [], slots: [], symbols: [] };
const add = (map, key, { type, symbol }) => {
  if (!type) return;
  if (!map.has(key)) map.set(key, { functions: [], slots: [], symbols: [] });
  if (type === 'function') map.get(key).functions.push(symbol.index);
  if (type === 'slot') map.get(key).slots.push(symbol.index);
  if (type === 'address' && symbol.start !== undefined) map.get(key).symbols.push(symbol);
};
for (const relocation of code) add(uses, linked.code[relocation.owner].index, relocation);
const objects = symbols.filter((s) => s.kind === 1 && s.size).sort((a, b) => a.start - b.start || a.size - b.size);
const inside = new Map(); // Symbol -> what its data refers to
// Symbols can overlap, so look back as far as the longest one reaches.
const longest = Math.max(...objects.map((o) => o.size));
const at = (address) => {
  let [low, high] = [0, objects.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (objects[middle].start <= address) low = middle + 1;
    else high = middle;
  }
  const found = [];
  for (let i = low - 1; i >= 0 && objects[i].start > address - longest; i--) {
    if (objects[i].start + objects[i].size > address) found.push(objects[i]);
  }
  return found;
};
{
  for (const relocation of data) {
    const { address, start } = linked.data[relocation.owner];
    const found = at(address + relocation.at - start);
    if (!found.length) throw new Error(`no symbol at ${address + relocation.at - start}`);
    for (const symbol of found) add(inside, symbol, relocation);
  }
}

// Find what is there without PDF export, like a linker does.
const live = { functions: new Set(), slots: new Set(), symbols: new Set() };
{
  const todo = [];
  const visit = ({ functions, slots, symbols }) => {
    for (const s of slots) live.slots.add(s);
    for (const f of [...functions, ...slots]) if (!live.functions.has(f)) live.functions.add(f), todo.push(uses.get(f));
    for (const s of symbols) if (!live.symbols.has(s)) live.symbols.add(s), todo.push(inside.get(s));
  };
  visit({ ...empty, functions: linked.exports.filter((e) => e.kind === 0 && !PDF_EXPORTS.includes(e.name)).map((e) => e.index) });
  if (linked.start !== undefined) visit({ ...empty, functions: [linked.start] });
  while (todo.length) visit(todo.pop() ?? empty);
}
// Optimizing merges functions that are the same, so one that was only part of
// PDF export can be used by the compiler now.
const scans = new Map(optimized.code.map((body) => [body.index, scan(optimized.bytes, body)]));
const compiler = new Set();
{
  const todo = optimized.code.map((body) => body.index).filter((i) => live.functions.has(name(i)));
  const [before, after] = [slots(linked), slots(optimized)];
  if (before.size !== after.size) throw new Error('the table has changed');
  for (const [slot, index] of before) if (live.slots.has(index)) todo.push(after.get(slot));
  while (todo.length) {
    const index = todo.pop();
    if (compiler.has(index) || !scans.has(index)) continue;
    compiler.add(index);
    todo.push(...scans.get(index).calls);
  }
}

// Decide where each function goes.
const used = (profile) => {
  // A hash of the module, and then when each function was called first.
  const view = new DataView(fs.readFileSync(profile).buffer.slice(0));
  if (view.byteLength !== 8 + 4 * optimized.code.length) throw new Error('unexpected size of the profile');
  return optimized.code.filter((_, i) => view.getUint32(8 + 4 * i, true) > 0).map((body) => body.index);
};
const [compiling, exporting] = [new Set(used(file('compile'))), new Set(used(file('export')))];
const placed = new Map(optimized.code.map(({ index }) => [index, compiler.has(index) ? (compiling.has(index) ? 0 : 1) : exporting.has(index) ? 2 : 3]));
for (const index of compiling) if (placed.get(index) !== 0) throw new Error('the compiler used a function for PDF export');
const manifest = MODULES.map((module, i) => [module, ...[...placed].filter(([, m]) => m === i).map(([f]) => name(f))].join('\n'));
fs.writeFileSync(file('manifest'), `${manifest.slice(1).join('\n\n')}\n`);
await run('wasm-split', '--multi-split', file('optimized.wasm'), `--manifest=${file('manifest')}`, '--no-placeholders', '--strip-debug',
  `--out-prefix=${work}/`, '-o', file('tinytypst.wasm'), '--export-prefix=%', ...FEATURES);

// Find the first module that needs each constant. If a function isn't called
// anymore by one that did, it was inlined or replaced by the same function, so
// what it refers to is needed there. As calls can also be inlined only in some
// places, look for addresses in the final code as well.
const kept = new Set(optimized.names.values());
const first = new Map();
const reaches = (index, symbol) => {
  const seen = new Set([index]);
  for (const f of seen) {
    const { functions, symbols } = uses.get(f) ?? empty;
    if (symbols.includes(symbol)) return true;
    for (const callee of functions) seen.add(callee);
  }
  return false;
};
for (const module of MODULES.keys()) {
  const visit = (list) => {
    for (const s of list) if (!first.has(s)) first.set(s, module), visit(inside.get(s)?.symbols ?? []);
  };
  for (const [index, m] of placed) {
    if (m !== module) continue;
    const { calls, numbers } = scans.get(index);
    const called = new Set(calls.map(name));
    const seen = new Set([name(index)]);
    for (const f of seen) {
      const { functions, symbols } = uses.get(f) ?? empty;
      visit(symbols);
      for (const callee of functions) if (!kept.has(String(callee)) || !called.has(callee)) seen.add(callee);
    }
    for (const n of numbers) visit(at(n).filter((s) => !first.has(s) && reaches(name(index), s)));
  }
}
const primary = parse(fs.readFileSync(file('tinytypst.wasm')));
const end = Math.max(...linked.data.map((s) => s.address + s.content.length));
const [memory, original] = [new Uint8Array(end), new Uint8Array(end)];
for (const { address, content } of primary.data) memory.set(content, address);
for (const { address, content } of linked.data) original.set(content, address);
if (Buffer.compare(memory, original)) throw new Error('the data has changed');
const NOBODY = 255;
const owner = new Uint8Array(end).fill(NOBODY);
const writable = new Uint8Array(end);
for (const symbol of objects) {
  const module = first.get(symbol) ?? NOBODY;
  for (let i = symbol.start; i < Math.min(symbol.start + symbol.size, end); i++) owner[i] = Math.min(owner[i], module);
}
for (const [i, { address, content }] of linked.data.entries()) {
  if (!segments[i].name.startsWith('.rodata')) writable.fill(1, address, address + content.length);
}
// Data without a symbol, like padding, stays where it always was.
for (let i = 0; i < end; i++) if (owner[i] === NOBODY && memory[i]) owner[i] = 0;

// A new segment takes a few bytes and compresses badly, so include what is
// between if that's short. In the first module, that can be zeros, because later
// ones set it to what it should be before they use it.
const GAP = 16;
const FIRST_GAP = 512;
// For testing, have garbage instead of zeros for what later modules provide. If
// something uses a constant too early, the result can't be right by accident.
const missing = process.env.SPLIT_POISON ? 0xaa : 0;
const initial = memory.map((byte, i) => (owner[i] === 0 ? byte : byte && missing));
for (const [module, title] of MODULES.entries()) {
  const list = [];
  let last;
  for (let i = 0; i < end; i++) {
    if (module === 0 ? !initial[i] : owner[i] !== module || !memory[i]) continue;
    // Later modules must not reset variables of those that are already running.
    const joins = last && i - last.end <= (module ? GAP : FIRST_GAP) && (module === 0 || !writable.subarray(last.end, i).includes(1));
    if (joins) last.end = i + 1;
    else list.push((last = { address: i, end: i + 1 }));
  }
  const bytes = fs.readFileSync(file(`${title}.wasm`));
  const parts = list.map(({ address, end }) => ({ address, content: (module ? memory : initial).subarray(address, end) }));
  fs.writeFileSync(path.join(out, `${title}.wasm`), withData(bytes, parts));
  const size = parts.reduce((sum, p) => sum + p.content.length, 0);
  console.log(`${title}: ${[...placed.values()].filter((m) => m === module).length} functions, ${size} bytes of data in ${list.length} segments`);
}
