#!/bin/bash
# Runs the official test suite natively and records what it validated.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build
rm -f build/oracle.jsonl
export TYPST_ORACLE=$PWD/build/oracle.jsonl
cd vendor/oracle
CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-../../target}/oracle cargo test --profile dev-fast -p typst-tests --test tests -- --no-report
