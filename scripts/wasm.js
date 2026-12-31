// Reads and writes the parts of WebAssembly modules that are needed to split them.

const ID = { custom: 0, type: 1, import: 2, function: 3, table: 4, memory: 5, global: 6, export: 7, start: 8, element: 9, code: 10, data: 11, dataCount: 12 };
const decoder = new TextDecoder();

export class Reader {
  constructor(bytes, at = 0, end = bytes.length) {
    Object.assign(this, { bytes, at, end });
  }
  byte() {
    return this.bytes[this.at++];
  }
  uint() {
    for (let value = 0, shift = 1; ; shift *= 128) {
      const byte = this.byte();
      value += (byte & 127) * shift;
      if (byte < 128) return value;
    }
  }
  /** A signed number of up to 32 bits. */
  int() {
    let value = 0;
    for (let shift = 0; ; ) {
      const byte = this.byte();
      value |= (byte & 127) << shift;
      shift += 7;
      if (byte < 128) return shift < 32 && byte & 64 ? value | (-1 << shift) : value;
    }
  }
  /** A number that isn't of interest. */
  skip() {
    while (this.byte() >= 128);
  }
  take(length) {
    return this.bytes.subarray(this.at, (this.at += length));
  }
  string() {
    return decoder.decode(this.take(this.uint()));
  }
  list(read) {
    return Array.from({ length: this.uint() }, (_, i) => read(i));
  }
}

export function uint(value) {
  const out = [];
  for (; value >= 128; value = Math.floor(value / 128)) out.push((value % 128) | 128);
  return [...out, value];
}

function int(value) {
  const out = [];
  for (;;) {
    const byte = value & 127;
    value >>= 7;
    if ((value === 0 && !(byte & 64)) || (value === -1 && byte & 64)) return [...out, byte];
    out.push(byte | 128);
  }
}

export const string = (text) => [...uint(Buffer.byteLength(text)), ...Buffer.from(text)];

/** The offset of an active segment, which has to be constant. */
function offset(reader) {
  if (reader.byte() !== 0x41) throw new Error('expected a constant offset');
  const value = reader.int();
  if (reader.byte() !== 0x0b) throw new Error('expected a constant offset');
  return value >>> 0;
}

export function sections(bytes) {
  const reader = new Reader(bytes, 8);
  const list = [];
  while (reader.at < bytes.length) {
    const id = reader.byte();
    const size = reader.uint();
    const start = reader.at;
    const content = reader.take(size);
    const section = { id, start, content };
    if (id === ID.custom) {
      const inner = new Reader(bytes, start, start + size);
      section.name = inner.string();
      section.body = inner.at;
    }
    list.push(section);
  }
  return list;
}

export function write(list) {
  const parts = [Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])];
  for (const { id, content } of list) parts.push(Buffer.from([id, ...uint(content.length)]), content);
  return Buffer.concat(parts);
}

export function parse(bytes) {
  const all = sections(bytes);
  const open = (id) => {
    const section = all.find((s) => s.id === id);
    return section ? new Reader(bytes, section.start, section.start + section.content.length) : new Reader(new Uint8Array(1));
  };
  let imported = 0;
  let reader = open(ID.import);
  reader.list(() => {
    reader.string();
    reader.string();
    const kind = reader.byte();
    if (kind === 0) imported++, reader.uint();
    else {
      if (kind === 1) reader.byte();
      if (kind === 3) return void (reader.at += 2);
      if (reader.byte() & 1) reader.uint();
      reader.uint();
    }
  });
  reader = open(ID.export);
  const exports = reader.list(() => ({ name: reader.string(), kind: reader.byte(), index: reader.uint() }));
  reader = open(ID.start);
  const start = reader.bytes.length > 1 ? reader.uint() : undefined;
  reader = open(ID.code);
  const code = reader.list((i) => {
    const size = reader.uint();
    const body = { index: imported + i, start: reader.at, end: reader.at + size };
    reader.at += size;
    return body;
  });
  reader = open(ID.data);
  const data = reader.list(() => {
    if (reader.uint() !== 0) throw new Error('unexpected kind of data segment');
    const address = offset(reader);
    const size = reader.uint();
    return { address, start: reader.at, content: reader.take(size) };
  });
  const names = new Map();
  const section = all.find((s) => s.name === 'name');
  if (section) {
    reader = new Reader(bytes, section.body);
    while (reader.at < section.start + section.content.length) {
      const kind = reader.byte();
      const end = reader.uint() + reader.at;
      if (kind === 1) reader.list(() => names.set(reader.uint(), reader.string()));
      reader.at = end;
    }
  }
  return { bytes, sections: all, imported, exports, start, code, data, names };
}

/** Which function is in each slot of the table, for modules with just one. */
export function slots({ bytes, sections: all }) {
  const section = all.find((s) => s.id === ID.element);
  const reader = new Reader(bytes, section.start);
  const table = new Map();
  reader.list(() => {
    if (reader.uint() !== 0) throw new Error('unexpected kind of element segment');
    let slot = offset(reader);
    reader.list(() => table.set(slot++, reader.uint()));
  });
  return table;
}

/** The functions that a function calls directly, and numbers that can be addresses. */
export function scan(bytes, { start, end }) {
  const reader = new Reader(bytes, start, end);
  const [calls, numbers] = [[], new Set()];
  reader.list(() => (reader.skip(), reader.skip()));
  while (reader.at < end) {
    const op = reader.byte();
    if (op === 0x10 || op === 0x12 || op === 0xd2) calls.push(reader.uint());
    else if (op >= 0x02 && op <= 0x04) reader.skip();
    else if (op === 0x0c || op === 0x0d || (op >= 0x20 && op <= 0x26) || op === 0x42 || op === 0xd0) reader.skip();
    else if (op === 0x41) numbers.add(reader.int() >>> 0);
    else if (op === 0x0e) reader.list(() => reader.skip()), reader.skip();
    else if (op === 0x11 || op === 0x13) reader.skip(), reader.skip();
    else if (op === 0x1c) reader.list(() => reader.skip());
    else if (op >= 0x28 && op <= 0x3e) reader.skip(), numbers.add(reader.uint());
    else if (op === 0x3f || op === 0x40) reader.skip();
    else if (op === 0x43) reader.at += 4;
    else if (op === 0x44) reader.at += 8;
    else if (op === 0xfc) {
      const sub = reader.uint();
      if (sub >= 8) reader.skip();
      if ([8, 10, 12, 14].includes(sub)) reader.skip();
    } else if (!(op <= 0x01 || op === 0x05 || op === 0x0b || op === 0x0f || op === 0x1a || op === 0x1b || (op >= 0x45 && op <= 0xc4) || op === 0xd1)) {
      throw new Error(`unknown instruction 0x${op.toString(16)}`);
    }
  }
  if (reader.at !== end) throw new Error('misread a function');
  return { calls, numbers };
}

// Kinds of relocations by what they refer to.
const FUNCTION = new Set([0, 26]);
const SLOT = new Set([1, 2, 12]);
const ADDRESS = new Set([3, 4, 5, 11, 23]);
const WITH_ADDEND = new Set([...ADDRESS, 8, 9]);

/** Symbols and what refers to them, from a module linked with `--emit-relocs`. */
export function relocations(module) {
  const { bytes, sections: all, code, data } = module;
  const linking = all.find((s) => s.name === 'linking');
  const reader = new Reader(bytes, linking.body);
  if (reader.uint() !== 2) throw new Error('unknown version of the linking section');
  let symbols;
  let segments = [];
  while (reader.at < linking.start + linking.content.length) {
    const kind = reader.byte();
    const end = reader.uint() + reader.at;
    if (kind === 5) segments = reader.list(() => ({ name: reader.string(), align: reader.uint(), flags: reader.uint() }));
    if (kind === 8) {
      symbols = reader.list(() => {
        const kind = reader.byte();
        const flags = reader.uint();
        const [undefined_, named] = [flags & 0x10, flags & 0x40];
        if (kind === 1) {
          const symbol = { kind, name: reader.string() };
          if (undefined_) return symbol;
          const segment = reader.uint();
          const start = reader.uint();
          const size = reader.uint();
          if (flags & 0x200) return symbol; // Absolute
          return { ...symbol, segment, start: data[segment].address + start, size };
        }
        if (kind === 3) return { kind, section: reader.uint() };
        const index = reader.uint();
        return { kind, index, name: !undefined_ || named ? reader.string() : undefined };
      });
    }
    reader.at = end;
  }
  const read = (name, id, owners) => {
    const section = all.find((s) => s.name === name);
    const reader = new Reader(bytes, section.body);
    const target = all[reader.uint()];
    if (target.id !== id) throw new Error(`${name} is for another section`);
    let owner = 0;
    return reader.list(() => {
      const kind = reader.byte();
      const at = target.start + reader.uint();
      const symbol = symbols[reader.uint()];
      if (WITH_ADDEND.has(kind)) reader.skip();
      while (at >= owners[owner].end) owner++;
      if (at < owners[owner].start) throw new Error('relocations are not in order');
      const type = FUNCTION.has(kind) ? 'function' : SLOT.has(kind) ? 'slot' : ADDRESS.has(kind) ? 'address' : undefined;
      if (!type && ![6, 7, 13, 20].includes(kind)) throw new Error(`unknown relocation ${kind}`);
      return { type, at, owner, symbol };
    });
  };
  const ranges = data.map(({ start, content }) => ({ start, end: start + content.length }));
  return { symbols, segments, code: read('reloc.CODE', ID.code, code), data: read('reloc.DATA', ID.data, ranges) };
}

/** Name all functions after their index, and remove other custom sections. */
export function renumber(module) {
  const entries = [];
  const count = module.imported + module.code.length;
  for (let i = 0; i < count; i++) entries.push(Buffer.from([...uint(i), ...string(String(i))]));
  const names = Buffer.concat([Buffer.from(uint(count)), ...entries]);
  const content = Buffer.concat([Buffer.from([...string('name'), 1, ...uint(names.length)]), names]);
  return write([...module.sections.filter((s) => s.id !== ID.custom), { id: ID.custom, content }]);
}

/** Replace the data segments of a module. */
export function withData(bytes, segments) {
  const content = Buffer.concat([
    Buffer.from(uint(segments.length)),
    ...segments.flatMap(({ address, content }) => [Buffer.from([0, 0x41, ...int(address | 0), 0x0b, ...uint(content.length)]), content]),
  ]);
  const list = sections(bytes).filter((s) => s.id !== ID.data && s.id !== ID.dataCount && s.id !== ID.custom);
  return write(segments.length ? [...list, { id: ID.data, content }] : list);
}
