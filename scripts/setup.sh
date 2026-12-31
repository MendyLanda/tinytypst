#!/bin/bash
# Fetches the exact upstream sources and applies our patches to them.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
typst=v0.15.1
crates="hypher-0.1.5 hayagriva-0.10.1 moxcms-0.8.1 two-face-0.4.3 ttf-parser-0.25.1 crc32fast-1.5.0 fancy-regex-0.16.2 regex-syntax-0.8.5 lipsum-0.9.1 syntect-5.3.0"

[ ! -e vendor ] || { echo "vendor/ already exists; remove it to start over"; exit 1; }
mkdir -p vendor/crates-io vendor/pristine

git clone -q --depth 1 --branch "$typst" https://github.com/typst/typst vendor/typst
# The official test suite needs an unmodified compiler.
git clone -q vendor/typst vendor/oracle
sed -n '/^\/\/\/ The extended standard library/,$p' vendor/oracle/tests/src/world.rs > vendor/suite_library.rs
git -C vendor/typst apply "$root/patches/typst.patch"
git -C vendor/oracle apply "$root/patches/oracle.patch"

for crate in $crates; do
  name=${crate%-*} version=${crate##*-}
  curl -sSfL "https://static.crates.io/crates/$name/$crate.crate" | tar xz -C vendor/pristine
  if [ -e "patches/$name.patch" ]; then
    cp -r "vendor/pristine/$crate" "vendor/crates-io/$name"
    (cd "vendor/crates-io/$name" && patch -sp1 < "$root/patches/$name.patch")
  fi
done
echo "ready: next, run scripts/oracle.sh, scripts/packs.sh, and scripts/build.sh"
