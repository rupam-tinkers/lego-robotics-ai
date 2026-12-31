"""Bundle everything docs/index.html needs to show the Stage 3 models without an LDraw installation.

    /opt/homebrew/Caskroom/miniconda/base/envs/lego-ai/bin/python scripts/bundle_ldraw_assets.py

Reads the sibling checkouts and ~/.ldraw (or $LDRAW_DIR) and writes only to docs/assets/:

* ldraw/          LDConfig.ldr, the LDraw licence files, and every part, subpart and primitive the
                  models use, with lowercase paths (GitHub Pages is case-sensitive)
* models/         the final rover, the five sub-assemblies, and manifest.json for the viewer
* stage3/         the Blender and SimStudio pictures (real_build_result/ is left alone)

manifest.json holds the library file index, short part names, and each model's part count, check
results and steps with the parts they add. The results are not typed in by hand: the rover's come from its saved report, the
sub-assemblies' from running lego-kg-mcp's assemble_and_collide on each of them.
"""

import asyncio
import json
import os
import re
import shutil
import sys
import tempfile
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORKSPACE = ROOT.parent
LDRAW = Path(os.environ.get("LDRAW_DIR", "~/.ldraw")).expanduser()
MCP = WORKSPACE / "lego-kg-mcp"
DEMO = MCP / "examples" / "closed_loop_demo"
MODULES = WORKSPACE / "lego-subassemblies-ldr"
ASSETS = ROOT / "docs" / "assets"

ROVER = "competition_rover_v3"

# Plain names for parts whose LDraw title doesn't help a builder pick them out of the box.
PLAIN_NAMES = {
    "Pin with Friction Type 2": "Short pin",
    "Pin Long with Friction and Slot": "Long pin",
    "Pin Long with Stop Bush": "Long pin with stop",
    "Bush with Two Flanges": "Bush",
    "Axle 2 Notched": "Axle 2",
    "Axle Pin": "Axle pin",
    "Colour Sensor": "Color sensor",
    "Large Angular Motor": "Large motor",
    "Medium Angular Motor": "Medium motor",
    "6 Port Hub": "Hub",
    "Ball 19mm for Ball Castor": "Castor ball",
    "Beam 5×3 H-shaped": "H-beam 5×3",
    "Beam 5×3 H-shaped with Ball Socket": "Castor holder",
    "Cross Block 1×3 (Pin/Pin/Pin) with 4 Pins": "Block 1×3 with 4 pins",
    "Wheel 14×48 with 4 Spokes": "Wheel",
}
PLAIN_COLORS = {"light bluish grey": "light gray", "dark bluish grey": "dark gray", "medium azure": "azure"}

# Shown with a module's step (counted from 1). Both steps went wrong when the rover was first built.
NOTES = {
    ("DriveBase_2Wheel", 6): "The frame goes on top, away from the castor ball. Its front bar sticks out past the motors.",
    ("DriveBase_2Wheel", 7): "The large center button goes at the back, above the castor ball.",
}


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


def color_names() -> dict[str, str]:
    """LDraw color code -> name, from LDConfig.ldr."""
    found = re.findall(r"^0 !COLOUR (\S+)\s+CODE\s+(\d+)", (LDRAW / "LDConfig.ldr").read_text(encoding="utf-8"), re.M)
    names = {code: name.replace("_", " ").lower() for name, code in found}
    return {code: PLAIN_COLORS.get(name, name) for code, name in names.items()}


def part_name(reference: str, files: dict[str, str]) -> str:
    """A part's LDraw title, shortened: "Technic Beam  5" -> "Beam 5"."""
    title = (ASSETS / "ldraw" / files[reference]).read_text(encoding="utf-8", errors="replace").splitlines()[0]
    name = re.sub(r"\s+", " ", title.removeprefix("0")).strip()
    name = re.sub(r"^(Technic|Electric Powered Up) ", "", name)
    name = re.sub(r" with (Integral Medium Azure Tyre|Coiled Cable|Medium Azure Back.*|Yellow Bottom.*"
                  r"|\d+ Perpendicular Holes|Pegholes and Axleholes)$", "", name)
    name = re.sub(r"(\d) x (\d)", r"\1×\2", name)
    name = PLAIN_NAMES.get(name, name)
    name = re.sub(r"^Beam (\S+) with Open Center.*", r"Frame \1", name)
    name = re.sub(r"^Beam (\S+) (?:Liftarm )?Bent.*", r"Bent beam \1", name)
    name = re.sub(r"^Gear (\d+) Tooth.*", r"Gear, \1 teeth", name)
    return name.replace("Gear Rack", "Gear rack").replace("Connector Block", "Connector block")


def steps(name: str, text: str, colors: dict[str, str]) -> list[dict]:
    """Module name and parts of every building step. Empty steps are dropped, as LDrawLoader does."""
    found, module, added = [], None, Counter()
    number = Counter()
    for line in [*text.splitlines(), "0 STEP"]:
        if match := re.match(r"0 // Module: (.+)", line):
            module = match[1].strip()
        elif line.startswith("1 "):
            added[references(line)[0].removesuffix(".dat"), colors[line.split()[1]]] += 1
        elif line.strip() == "0 STEP" and added:
            owner = module or name
            number[owner] += 1
            step = {"parts": added.total(), "module": module,
                    "new": [{"id": part, "color": color, "count": count} for (part, color), count in added.items()]}
            if note := NOTES.get((owner, number[owner])):
                step["note"] = note
            found.append(step)
            added = Counter()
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
            # The modules are made from SPIKE Prime parts. The server assumes no set by itself.
            await client.call_tool("load_inventory", {"mode": "single_kit", "kit_ids": ["45678-1"]})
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
    # The page shows SPIKE Prime only: the EV3 modules have no part pictures in docs/assets/parts/ yet.
    names = [n for n in json.loads((MODULES / "ports.json").read_text()) if not n.startswith("EV3_")]
    sources = {ROVER: DEMO / f"{ROVER}.ldr"} | {n: MODULES / "subassemblies" / f"{n}.ldr" for n in names}
    report = json.loads((DEMO / "v3_report.json").read_text())["response"]
    if not report["ok"] or not report["ldr_path"].endswith(f"{ROVER}.ldr"):
        sys.exit("v3_report.json is not a passing report for the rover.")
    checks = {ROVER: report} | asyncio.run(check_modules(names))

    files = copy_library(list(sources.values()))

    shutil.rmtree(ASSETS / "models", ignore_errors=True)
    (ASSETS / "models").mkdir(parents=True)
    models = []
    colors = color_names()
    for name, source in sources.items():
        shutil.copyfile(source, ASSETS / "models" / source.name)
        building = steps(name, source.read_text(), colors)
        models.append({"name": name, "file": source.name, "parts": sum(s["parts"] for s in building),
                       "steps": building, "status": status(checks[name])})
    used = sorted({part["id"] for model in models for step in model["steps"] for part in step["new"]})
    if unpictured := [part for part in used if not (ASSETS / "parts" / f"{part}.webp").exists()]:
        sys.exit(f"No picture in docs/assets/parts/ for: {', '.join(unpictured)}. Run build_kg_explorer.py first.")
    manifest = {"models": models, "names": {part: part_name(f"{part}.dat", files) for part in used}, "library": files}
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
