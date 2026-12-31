#!/bin/bash
# Usage: variant.sh <target dir> <opt-level> [extra cargo args]
# The standard library is rebuilt so that panics compile to a single trap
# instead of formatting a message that nobody can see.
#
# Don't enable the `optimize_for_size` feature of the standard library: It has a
# different `sort_unstable`, and Typst's output depends on how that orders equal
# elements.
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/check-patches.sh
export CARGO_TARGET_DIR=$1 CARGO_PROFILE_RELEASE_OPT_LEVEL=$2
export RUSTFLAGS="-Zunstable-options -Cpanic=immediate-abort -Zlocation-detail=none ${EXTRA_RUSTFLAGS:-}"
shift 2
cargo +nightly build -j4 --release --target wasm32-unknown-unknown -Zbuild-std=std,panic_abort "$@"
