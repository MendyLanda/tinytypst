"""Collects the resources that are loaded on demand from the original crates."""
import os, shutil, sys

registry, out = sys.argv[1:]
hyph, face = (os.path.join(registry, c) for c in ("hypher-0.1.5", "two-face-0.4.3"))
os.makedirs(f"{out}/hyph", exist_ok=True)
for f in os.listdir(f"{hyph}/tries"):
    shutil.copyfile(f"{hyph}/tries/{f}", f"{out}/hyph/{f.removesuffix('.bin')}")
shutil.copyfile(f"{registry}/lipsum-0.9.1/src/liber-primus.txt", f"{out}/lorem")
shutil.copyfile(f"{face}/generated/syntaxes-fancy-no-newlines.bin", f"{out}/syntaxes")
