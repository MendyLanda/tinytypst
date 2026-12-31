#!/bin/bash
# Writes the changes made in vendor/ to patches/.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
(cd vendor/typst && git add -N . && git diff > "$root/patches/typst.patch")
for crate in hypher hayagriva moxcms ttf-parser crc32fast fancy-regex regex-syntax syntect; do
  version=$(ls vendor/pristine | grep "^$crate-")
  # Exit code 1 means that there are differences.
  (cd vendor && diff -ruN -x Cargo.lock -x '.cargo*' -x tests -x assets -x benches -x fuzz "pristine/$version" "crates-io/$crate" || true) |
    sed -E "s#^(---|\+\+\+) (pristine/$version|crates-io/$crate)/([^\t]*).*#\1 x/\3#; /^diff -ruN/d" > "patches/$crate.patch"
done
