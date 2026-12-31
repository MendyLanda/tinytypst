"""Collects the resources that are loaded on demand from the original crates."""
import os, shutil, sys

registry, out = sys.argv[1:]
hyph = os.path.join(registry, "hypher-0.1.5")
os.makedirs(f"{out}/hyph", exist_ok=True)
for f in os.listdir(f"{hyph}/tries"):
    shutil.copyfile(f"{hyph}/tries/{f}", f"{out}/hyph/{f.removesuffix('.bin')}")
shutil.copyfile(f"{registry}/lipsum-0.9.1/src/liber-primus.txt", f"{out}/lorem")
