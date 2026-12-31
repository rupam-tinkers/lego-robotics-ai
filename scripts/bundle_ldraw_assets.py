"""Bundle everything docs/index.html needs to show the robots without an LDraw installation.

    /opt/homebrew/Caskroom/miniconda/base/envs/lego-ai/bin/python scripts/bundle_ldraw_assets.py

Reads the sibling checkouts and ~/.ldraw (or $LDRAW_DIR) and writes only to docs/assets/:

* ldraw/          LDConfig.ldr, the LDraw licence files, and every part, subpart and primitive the
                  models use, with lowercase paths (GitHub Pages is case-sensitive)
* parts/          pictures of the parts in the models' colors, rendered in Blender if missing
* models/         every set's robot and modules, the robots' starter programs, and manifest.json
* stage3/         the Blender and SimStudio pictures (real_build_result/ is left alone)

manifest.json holds the library file index, short part names, the sets with their models, and each
model's part count, check results and steps with the parts they add. The results are not typed in by
hand: the SPIKE Prime rover's come from its saved report, all others from running lego-kg-mcp's
assemble_and_collide. To show another set, add it to SETS and give it a card in docs/index.html.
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

from build_kg_explorer import read_parts, render_pictures

ROOT = Path(__file__).resolve().parents[1]
WORKSPACE = ROOT.parent
LDRAW = Path(os.environ.get("LDRAW_DIR", "~/.ldraw")).expanduser()
MCP = WORKSPACE / "lego-kg-mcp"
DEMO = MCP / "examples" / "closed_loop_demo"
MODULES = WORKSPACE / "lego-subassemblies-ldr"
ASSETS = ROOT / "docs" / "assets"

ROVER = "competition_rover_v3"
EV3_ROVER = "ev3_rover"

# What the page shows for each set: its robot first, then the modules the robot is made of or can be
# changed with. The GearBox uses only parts that are in both sets.
SETS = [
    {"id": "spike", "kit": "45678-1", "models": {
        ROVER: "SPIKE Prime Rover", "DriveBase_2Wheel": "Drive Base", "RackPinionLift": "Rack Lift",
        "ColorSensorMount": "Color Sensor", "GearBox_3to1": "Gearbox 3:1", "SimpleGrabber": "Grabber"}},
    {"id": "ev3", "kit": "31313-1", "models": {
        EV3_ROVER: "EV3 Rover", "EV3_DriveBase": "Drive Base", "EV3_ArmLift": "Arm Lift",
        "EV3_ColorSensorMount": "Color Sensor", "GearBox_3to1": "Gearbox 3:1"}},
]
EV3_ROVER_REQUEST = {
    "base_module": "EV3_DriveBase",
    "attachments": [
        {"module": "EV3_ArmLift", "from_port": "rear_right", "to_module": "EV3_DriveBase", "to_port": "rear_left"},
        {"module": "EV3_ColorSensorMount", "from_port": "rear_left", "to_module": "EV3_DriveBase", "to_port": "front_lower_left"},
    ],
    "output_filename": f"{EV3_ROVER}.ldr",
}
# How far each lift may turn from the middle of its travel, in degrees.
LIFT_LIMIT = {ROVER: 90, EV3_ROVER: 50}
# Models that stand on their wheels at LDraw's y = 0 and have a front.
ON_WHEELS = {ROVER, EV3_ROVER, "DriveBase_2Wheel", "EV3_DriveBase"}
# Its motor is held by the pins that join it to the drive base, so alone it breaks the two-pin rule.
HELD_BY_BASE = {"EV3_ArmLift"}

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
    "Pin with Friction and Slots": "Short pin",
    "Pin": "Smooth pin",
    "Bush 1/2 Smooth with Axle Hole Semi-Reduced": "Half bush",
    "Cross Block 1×3 (Axle/Pin/Pin)": "Cross block 1×3",
    "Wheel Rim 8×11.2 with Centre Groove": "Small wheel",
    "Wheel Rim 20×30 with 6 Dual Spokes and External Ribs": "Wheel rim",
    "Tyre 22/ 30×30 ZR": "Tire",
    "Axle 4 with Stop": "Axle 4 with stop",
    "Axle 8 with Stop": "Axle 8 with stop",
    "Electric Mindstorms EV3 with Rechargeable Battery": "EV3 brick",
    "Electric Mindstorms EV3 Medium Motor": "Medium motor",
    "Electric Mindstorms EV3 Large Motor": "Large motor",
    "Electric Mindstorms EV3 Colour Sensor": "Color sensor",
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


async def ask_server(scratch: Path) -> tuple[dict[str, dict], dict[str, str]]:
    """Check every model with its own set, build the EV3 rover, and write both starter programs."""
    sys.dont_write_bytecode = True  # The sibling repositories are read-only here.
    sys.path.insert(0, str(MCP))
    import server
    from fastmcp import Client

    server.OUTPUT_DIR = scratch
    results, programs = {}, {}
    async with Client(server.mcp) as client:

        async def call(tool: str, **arguments) -> dict:
            return (await client.call_tool(tool, arguments)).data

        for lego_set in SETS:
            await call("load_inventory", mode="single_kit", kit_ids=[lego_set["kit"]])
            buildable = {m["name"] for m in (await call("list_subassemblies"))["subassemblies"] if m["buildable"]}
            for name in lego_set["models"]:
                if name == ROVER:
                    path = str((DEMO / f"{ROVER}.ldr").resolve())
                elif name == EV3_ROVER:
                    results[name] = await call("assemble_and_collide", **EV3_ROVER_REQUEST)
                    if not results[name]["ok"]:
                        sys.exit(f"The EV3 rover does not pass: {results[name]['problems']}")
                    path = results[name]["ldr_path"]
                else:
                    if name not in buildable:
                        sys.exit(f"Set {lego_set['kit']} does not have the parts for {name}.")
                    results[name] = await call("assemble_and_collide", base_module=name, attachments=[],
                                               output_filename=f"{name}.ldr", run_gravity_check=False)
                    continue
                program = await call("generate_pybricks_stub", design=path, attachment_limit_deg=LIFT_LIMIT[name])
                if not program["ok"]:
                    sys.exit(f"No starter program for {name}: {program['error']}")
                programs[name] = program["code"]
    for name in HELD_BY_BASE:
        broken = {violation["source_shape"].removeprefix("lrsh:") for violation in results[name]["shacl"]["violations"]}
        if broken != {"MotorDualAnchorShape"}:
            sys.exit(f"{name} breaks other rules than the one that joining it to the base fixes: {broken}")
    return results, programs


def status(result: dict) -> dict:
    stability = result["stability"]
    return {"shacl_conforms": result["shacl"]["conforms"], "collisions": result["collision_count"],
            "stands": stability["stable"] if stability["checked"] else None}


def main() -> None:
    report = json.loads((DEMO / "v3_report.json").read_text())["response"]
    if not report["ok"] or not report["ldr_path"].endswith(f"{ROVER}.ldr"):
        sys.exit("v3_report.json is not a passing report for the rover.")
    names = list(dict.fromkeys(name for lego_set in SETS for name in lego_set["models"]))
    with tempfile.TemporaryDirectory() as scratch:
        checks, programs = asyncio.run(ask_server(Path(scratch)))
        ev3_rover = (Path(scratch) / f"{EV3_ROVER}.ldr").read_text()
    checks[ROVER] = report

    shutil.rmtree(ASSETS / "models", ignore_errors=True)
    (ASSETS / "models").mkdir(parents=True)
    sources = {name: ASSETS / "models" / f"{name}.ldr" for name in names}
    for name, path in sources.items():
        if name == EV3_ROVER:
            path.write_text(ev3_rover)
        else:
            shutil.copyfile((DEMO if name == ROVER else MODULES / "subassemblies") / path.name, path)
    for name, code in programs.items():
        (ASSETS / "models" / f"{name}.py").write_text(code)

    files = copy_library(list(sources.values()))

    models = []
    colors = color_names()
    for name, source in sources.items():
        building = steps(name, source.read_text(), colors)
        models.append({"name": name, "file": source.name, "parts": sum(s["parts"] for s in building),
                       "steps": building, "status": status(checks[name]) | {"held_by_base": name in HELD_BY_BASE},
                       "on_wheels": name in ON_WHEELS} | ({"program": f"{name}.py"} if name in programs else {}))
    # The explorer has one picture per part, in its SPIKE Prime color. Other colors get their own.
    explorer = {part["ldraw"]: str(part["color"]) for part in read_parts()}
    codes = {name: code for code, name in colors.items()}
    pictures = {}
    for part in (part for model in models for step in model["steps"] for part in step["new"]):
        code = codes[part["color"]]
        part["picture"] = part["id"] if explorer.get(part["id"]) == code else f"{part['id']}-{code}"
        pictures[part["picture"]] = {"ldraw": part["id"], "color": code, "picture": part["picture"]}
    asyncio.run(render_pictures(list(pictures.values())))
    used = sorted({part["ldraw"] for part in pictures.values()})
    names = {part: part_name(f"{part}.dat", files) for part in used}
    manifest = {"sets": SETS, "models": models, "names": names, "library": files}
    (ASSETS / "models" / "manifest.json").write_text(json.dumps(manifest, indent=1) + "\n")

    # Only the pictures themselves: stage3/real_build_result/ holds photos added by hand.
    (ASSETS / "stage3").mkdir(parents=True, exist_ok=True)
    for old in (ASSETS / "stage3").glob("*.png"):
        old.unlink()
    renders = sorted(DEMO.glob("*.png"))
    for picture in renders:
        shutil.copyfile(picture, ASSETS / "stage3" / picture.name)

    size = sum(p.stat().st_size for p in (ASSETS / "ldraw").rglob("*") if p.is_file())
    print(f"{len(files)} LDraw files ({size / 1e6:.1f} MB), {len(models)} models, {len(renders)} pictures")
    for model in models:
        print(f"  {model['name']}: {model['parts']} parts, {len(model['steps'])} steps, {model['status']}")


if __name__ == "__main__":
    main()
