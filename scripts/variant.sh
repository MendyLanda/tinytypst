#!/bin/bash
# Usage: variant.sh <target dir> <opt-level> [extra cargo args]
# The standard library is rebuilt so that panics compile to a single trap
# instead of formatting a message that nobody can see.
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/check-patches.sh
export CARGO_TARGET_DIR=$1 CARGO_PROFILE_RELEASE_OPT_LEVEL=$2
export RUSTFLAGS="-Zunstable-options -Cpanic=immediate-abort -Zlocation-detail=none"
shift 2
cargo +nightly build -j4 --release --target wasm32-unknown-unknown -Zbuild-std=std,panic_abort -Zbuild-std-features=optimize_for_size "$@"
