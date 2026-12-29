"""Bundle everything docs/index.html needs to show the Stage 3 models without an LDraw installation.

    /opt/homebrew/Caskroom/miniconda/base/envs/lego-ai/bin/python scripts/bundle_ldraw_assets.py

Reads the sibling checkouts and ~/.ldraw (or $LDRAW_DIR) and writes only to docs/assets/:

* ldraw/          LDConfig.ldr, the LDraw licence files, and every part, subpart and primitive the
                  models use, with lowercase paths (GitHub Pages is case-sensitive)
* models/         the final rover, the five sub-assemblies, and manifest.json for the viewer
* stage3/         the Blender and SimStudio pictures (real_build_result/ is left alone)

manifest.json holds the library file index, and each model's part count, step names and check
results. The results are not typed in by hand: the rover's come from its saved report, the
sub-assemblies' from running lego-kg-mcp's assemble_and_collide on each of them.
"""

import asyncio
import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORKSPACE = ROOT.parent
LDRAW = Path(os.environ.get("LDRAW_DIR", "~/.ldraw")).expanduser()
MCP = WORKSPACE / "lego-kg-mcp"
DEMO = MCP / "examples" / "closed_loop_demo"
MODULES = WORKSPACE / "lego-subassemblies-ldr"
ASSETS = ROOT / "docs" / "assets"

ROVER = "competition_rover_v3"


def references(text: str) -> list[str]:
    """Files named by a model's or part's type-1 lines, lowercase with forward slashes."""
    lines = (line.split(None, 14) for line in text.splitlines())
    return [line[14].strip().replace("\\", "/").lower() for line in lines if len(line) == 15 and line[0] == "1"]


def index_library(*folders: str) -> dict[str, Path]:
    """Lowercase reference ("stud.dat", "s/3713s01.dat", "48/4-4cyli.dat") -> file, parts first."""
    found: dict[str, Path] = {}
    for folder in folders:
        for path in (LDRAW / folder).rglob("*"):
            if path.suffix.lower() == ".dat":
                found.setdefault(path.relative_to(LDRAW / folder).as_posix().lower(), path)
    return found


def copy_library(models: list[Path]) -> dict[str, str]:
    """Copy every file the models need. Returns reference -> path below assets/ldraw/."""
    library = index_library("parts", "p")
    target = ASSETS / "ldraw"
    shutil.rmtree(target, ignore_errors=True)
    target.mkdir(parents=True)
    for name in ("LDConfig.ldr", "CAreadme.txt", "CAlicense.txt", "CAlicense4.txt"):
        shutil.copyfile(LDRAW / name, target / name)

    files: dict[str, str] = {}
    missing: dict[str, str] = {}
    queue = [(name, model.name) for model in models for name in references(model.read_text())]
    while queue:
        name, parent = queue.pop()
        if name in files or name in missing:
            continue
        if name not in library:
            missing[name] = parent
            continue
        source = library[name]
        files[name] = source.relative_to(LDRAW).as_posix().lower()
        copy = target / files[name]
        copy.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, copy)
        queue += [(child, name) for child in references(source.read_text(encoding="utf-8", errors="replace"))]
    if missing:
        sys.exit("Not in the LDraw library: " + ", ".join(f"{n} (used by {p})" for n, p in missing.items()))
    return dict(sorted(files.items()))


def steps(text: str) -> list[dict]:
    """Parts and module name of every building step. Empty steps are dropped, as LDrawLoader does."""
    found, module, count = [], None, 0
    for line in [*text.splitlines(), "0 STEP"]:
        if match := re.match(r"0 // Module: (.+)", line):
            module = match[1].strip()
        elif line.startswith("1 "):
            count += 1
        elif line.strip() == "0 STEP" and count:
            found.append({"parts": count, "module": module})
            count = 0
    return found


async def check_modules(names: list[str]) -> dict[str, dict]:
    """Run the assembly checks on each sub-assembly on its own."""
    sys.dont_write_bytecode = True  # The sibling repositories are read-only here.
    sys.path.insert(0, str(MCP))
    import server
    from fastmcp import Client

    results = {}
    with tempfile.TemporaryDirectory() as scratch:
        server.OUTPUT_DIR = Path(scratch)
        async with Client(server.mcp) as client:
            for name in names:
                request = {"base_module": name, "attachments": [], "output_filename": f"{name}.ldr",
                           "run_gravity_check": False}
                results[name] = (await client.call_tool("assemble_and_collide", request)).data
    return results


def status(result: dict) -> dict:
    stability = result["stability"]
    return {"shacl_conforms": result["shacl"]["conforms"], "collisions": result["collision_count"],
            "stands": stability["stable"] if stability["checked"] else None}


def main() -> None:
    names = list(json.loads((MODULES / "ports.json").read_text()))
    sources = {ROVER: DEMO / f"{ROVER}.ldr"} | {n: MODULES / "subassemblies" / f"{n}.ldr" for n in names}
    report = json.loads((DEMO / "v3_report.json").read_text())["response"]
    if not report["ok"] or not report["ldr_path"].endswith(f"{ROVER}.ldr"):
        sys.exit("v3_report.json is not a passing report for the rover.")
    checks = {ROVER: report} | asyncio.run(check_modules(names))

    files = copy_library(list(sources.values()))

    shutil.rmtree(ASSETS / "models", ignore_errors=True)
    (ASSETS / "models").mkdir(parents=True)
    models = []
    for name, source in sources.items():
        shutil.copyfile(source, ASSETS / "models" / source.name)
        building = steps(source.read_text())
        models.append({"name": name, "file": source.name, "parts": sum(s["parts"] for s in building),
                       "steps": building, "status": status(checks[name])})
    manifest = {"models": models, "library": files}
    (ASSETS / "models" / "manifest.json").write_text(json.dumps(manifest, indent=1) + "\n")

    # Only the pictures themselves: stage3/real_build_result/ holds photos added by hand.
    (ASSETS / "stage3").mkdir(parents=True, exist_ok=True)
    for old in (ASSETS / "stage3").glob("*.png"):
        old.unlink()
    pictures = sorted(DEMO.glob("*.png"))
    for picture in pictures:
        shutil.copyfile(picture, ASSETS / "stage3" / picture.name)

    size = sum(p.stat().st_size for p in (ASSETS / "ldraw").rglob("*") if p.is_file())
    print(f"{len(files)} LDraw files ({size / 1e6:.1f} MB), {len(models)} models, {len(pictures)} pictures")
    for model in models:
        print(f"  {model['name']}: {model['parts']} parts, {len(model['steps'])} steps, {model['status']}")


if __name__ == "__main__":
    main()
