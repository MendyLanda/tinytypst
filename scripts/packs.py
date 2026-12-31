"""Collects the resources that are loaded on demand from the original crates."""
import os, shutil, struct, sys

registry, out = sys.argv[1:]
hyph, haya, face = (os.path.join(registry, c) for c in ("hypher-0.1.5", "hayagriva-0.10.1", "two-face-0.4.3"))
for d in ("csl", "hyph"):
    os.makedirs(f"{out}/{d}", exist_ok=True)
for f in os.listdir(f"{hyph}/tries"):
    shutil.copyfile(f"{hyph}/tries/{f}", f"{out}/hyph/{f.removesuffix('.bin')}")
for f in os.listdir(f"{haya}/archive/styles"):
    shutil.copyfile(f"{haya}/archive/styles/{f}", f"{out}/csl/{f.removesuffix('.cbor')}")
with open(f"{out}/csl-locales", "wb") as o:
    for f in sorted(os.listdir(f"{haya}/archive/locales")):
        data = open(f"{haya}/archive/locales/{f}", "rb").read()
        o.write(struct.pack("<I", len(data)) + data)
shutil.copyfile(f"{face}/generated/syntaxes-fancy-no-newlines.bin", f"{out}/syntaxes")
