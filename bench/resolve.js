// Resolves bare imports of the baseline like a bundler would.
import fs from 'node:fs';
import path from 'node:path';

const modules = process.env.BASELINE_DIR && path.resolve(process.env.BASELINE_DIR, 'node_modules');

function resolve(name) {
  const parts = name.split('/');
  const pkg = parts.splice(0, name.startsWith('@') ? 2 : 1).join('/');
  const meta = JSON.parse(fs.readFileSync(path.join(modules, pkg, 'package.json')));
  const file = `/baseline/${pkg}/`;
  const local = (entry) => file + (entry.default ?? entry).replace(/^\.\//, '');
  if (!parts.length) return local(meta.exports?.['.']?.import ?? meta.module ?? meta.main);
  const sub = meta.exports?.[`./${parts.join('/')}`]?.import;
  if (sub) return local(sub);
  return fs.existsSync(path.join(modules, name)) ? file + parts.join('/') : undefined;
}

/** Workers don't support import maps, so this changes the source. */
export function rewriteImports(source) {
  if (!modules) return source;
  // Specifiers are string literals, some of them in variables.
  return source.replace(/(['"])(@myriaddreamin\/[^'"\s]+|idb)\1/g, (all, quote, name) => {
    const target = resolve(name);
    return target ? quote + target + quote : all;
  });
}
