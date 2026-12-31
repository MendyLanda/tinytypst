#!/bin/bash
# Builds the engine for the test suite without expensive optimizations.
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/check-patches.sh
T=${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/quick
cargo build --profile quick --target wasm32-unknown-unknown -p tinytypst-engine --features suite 2>&1 | grep -E '^error|Finished' -A14 || true
cargo build --profile quick --target wasm32-unknown-unknown -p tinytypst-pdfimage 2>&1 | grep -E '^error|Finished' -A14 || true
cargo build --profile quick --target wasm32-unknown-unknown -p tinytypst-collate 2>&1 | grep -E '^error|Finished' -A14 || true
cp "$T/tinytypst_collate.wasm" build/suite/collate.wasm
cp "$T/tinytypst_engine.wasm" build/suite/tinytypst.wasm
CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-target}/pdf cargo build --profile quick --target wasm32-unknown-unknown -p tinytypst-engine --features suite,pdf 2>&1 | grep -E '^error|Finished' -A14 || true
cp "${CARGO_TARGET_DIR:-target}/pdf/wasm32-unknown-unknown/quick/tinytypst_engine.wasm" build/suite/pdf.wasm
cp "$T/tinytypst_pdfimage.wasm" build/suite/pdfimage.wasm
