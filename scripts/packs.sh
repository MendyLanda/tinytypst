#!/bin/bash
# Generates the resources that are loaded on demand.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build/packs build/suite
python3 -I scripts/packs.py vendor/pristine build/packs
cargo run --profile quick -p packs --features suite -- build/packs vendor/pristine
assets=$(cargo metadata --format-version 1 --features packs/suite | python3 -Ic 'import json,sys,os; print(next(os.path.dirname(p["manifest_path"]) for p in json.load(sys.stdin)["packages"] if p["name"] == "typst-dev-assets"))')
echo "{\"assets\":\"$assets/files\"}" > build/suite/config.json
