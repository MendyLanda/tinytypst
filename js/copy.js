#!/usr/bin/env node
// Copies the files that have to be on the server: npx tinytypst public/tinytypst
import fs from 'node:fs';

const target = process.argv[2];
if (!target || target.startsWith('-')) {
  console.error('Usage: tinytypst <directory>\n\nCopies the files that tinytypst loads in browsers there, for example to public/tinytypst.');
  process.exit(1);
}
fs.cpSync(import.meta.dirname, target, { recursive: true });
