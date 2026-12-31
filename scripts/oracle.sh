#!/bin/bash
# Runs the official test suite natively and records what it validated. Then does
# the same for our additional tests, whose references also come from this
# unmodified compiler.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
mkdir -p build
rm -f build/oracle.jsonl
export TYPST_ORACLE=$root/build/oracle.jsonl
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$root/target}/oracle
cd vendor/oracle
suite() { cargo test --quiet --profile dev-fast -p typst-tests --test tests -- --no-report "$@"; }
suite
cp "$root/test/extra/extra.typ" tests/suite/zz-extra.typ
TYPST_ORACLE=/dev/null suite --stages svg --update extra-
suite --stages svg,eval extra-
grep ' extra-' tests/ref/svg/hashes.txt > "$root/test/extra/svg-hashes.txt"
rm tests/suite/zz-extra.typ
sed -i '/ extra-/d' tests/ref/svg/hashes.txt
