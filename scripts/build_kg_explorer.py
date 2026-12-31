"""Build the parts maps in docs/assets/: each set's knowledge graph with filters and part popups.

    /opt/homebrew/Caskroom/miniconda/base/envs/lego-ai/bin/python scripts/build_kg_explorer.py

Takes the PyVis pages from ../lego-robotics-kg/viz/ (read only) and hooks in js/kg_explorer.js and
css/kg_explorer.css, which hold the filters and the popup. SETS lists the maps.

The popup pictures go to docs/assets/parts/. They are rendered in Blender through ldraw-mcp from
the LDraw library, in each part's kit color. A picture named after the part alone shows its SPIKE Prime
color; other colors have the LDraw color code in the name. Existing pictures are kept; delete one to
render it again. Set LDRAW_MCP_BLENDER if Blender is not in /Applications.
"""

import asyncio
import base64
import io
import json
import os
import re
from pathlib import Path

from fastmcp import Client
from fastmcp.client.transports import StdioTransport
from PIL import Image, ImageChops
from rdflib import Graph, Namespace

ROOT = Path(__file__).resolve().parents[1]
KG = ROOT.parent / "lego-robotics-kg"
ASSETS = ROOT / "docs" / "assets"
PICTURES = ASSETS / "parts"
LDRAW = Path(os.environ.get("LDRAW_DIR", "~/.ldraw")).expanduser()
BLENDER = os.environ.get("LDRAW_MCP_BLENDER", "/Applications/Blender.app/Contents/MacOS/Blender")

LR = Namespace("https://rupam-tinkers.github.io/lego-robotics-kg/ontology#")

# id as in index.html's ?set=, name in the switch, data file, page from the generator, page here.
SETS = [
    {"id": "spike", "name": "SPIKE Prime", "data": "spike_prime_45678.ttl",
     "source": "kg_explorer.html", "page": "kg_explorer.html"},
    {"id": "ev3", "name": "MINDSTORMS EV3", "data": "ev3_31313.ttl",
     "source": "kg_explorer_ev3_31313.html", "page": "kg_explorer_ev3.html"},
]

RENDER_SIZE = 640
PICTURE_WIDTH = 480
WHITE = 15
# The kit list names these after their accent color, but LDraw colors the white shell.
WHITE_SHELLS = {"45601", "54675c01", "54696p01c01"}

HEAD = """<meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>{title}</title>
        {icon}
        <link rel="stylesheet" href="./css/kg_explorer.css">"""
HEADER = """<header id="kg-header">
      <a class="kg-site" href="../index.html?set={id}">Back to the robots</a>
      <h1>{title}</h1>
      <nav class="kg-site" aria-label="Set">{switch}</nav>
      <p>Boxes are classes, dots are kit parts (sized by quantity), diamonds are port types. Click one for details.</p>
      <button type="button" id="kg-pan" aria-pressed="false" hidden>Pan and Zoom</button>
    </header>
    <script type="application/json" id="kg-parts">{parts}</script>
    <script src="./js/kg_explorer.js"></script>"""


def read_parts(data: str) -> list[dict]:
    """The parts of a kit file, each with the name of its picture."""
    graph = Graph().parse(KG / "data" / data)
    parts = []
    for part, number in graph.subject_objects(LR.rebrickablePartNum):
        ldraw = str(graph.value(part, LR.ldrawId))
        color = WHITE if ldraw in WHITE_SHELLS else graph.value(part, LR.ldrawColorCode)
        parts.append({"id": "lrdata:" + str(part).partition("#")[2], "number": str(number), "ldraw": ldraw,
                      "color": None if color is None else str(color)})
    return sorted(parts, key=lambda part: part["id"])


def name_pictures(parts: list[dict]) -> list[dict]:
    """Add each part's picture name: the part alone in its SPIKE Prime color, else part-color."""
    spike = {part["ldraw"]: part["color"] for part in read_parts(SETS[0]["data"])}
    return [part | {"picture": part["ldraw"] if spike.get(part["ldraw"]) == part["color"]
                    else f"{part['ldraw']}-{part['color']}"} for part in parts]


def crop(png: bytes) -> Image.Image:
    """Trim the empty margin: 4:3 around the center, or a square for tall parts."""
    image = Image.open(io.BytesIO(png)).convert("RGB")
    backdrop = Image.new("RGB", image.size, image.getpixel((0, 0)))
    contrast = ImageChops.difference(image, backdrop).convert("L").point(lambda value: 255 if value > 12 else 0)
    _, top, _, bottom = contrast.getbbox()
    size = image.width
    width = round(size * 0.94)
    height = width * 3 // 4
    edge = (size - height) // 2
    if top < edge or bottom > size - edge:
        height = width
    left, upper = (size - width) // 2, (size - height) // 2
    picture = image.crop((left, upper, left + width, upper + height))
    return picture.resize((PICTURE_WIDTH, round(PICTURE_WIDTH * height / width)), Image.Resampling.LANCZOS)


async def render_pictures(parts: list[dict]) -> None:
    """Render every missing picture. Parts without an LDraw model are skipped.

    Each part needs its picture name; see name_pictures().
    """
    library = {path.name.lower() for path in (LDRAW / "parts").glob("*.dat")}
    modelled = [part for part in parts if f"{part['ldraw']}.dat".lower() in library]
    todo = [part for part in modelled if not (PICTURES / f"{part['picture']}.webp").exists()]
    without = [part["ldraw"] for part in parts if part not in modelled]
    print(f"Pictures: {len(todo)} to render, {len(modelled) - len(todo)} kept. No LDraw model: {', '.join(without)}")
    if not todo:
        return
    PICTURES.mkdir(parents=True, exist_ok=True)
    server = StdioTransport("uvx", ["ldraw-mcp"], env={**os.environ, "LDRAW_MCP_BLENDER": BLENDER})
    async with Client(server, timeout=600) as client:
        for count, part in enumerate(todo, 1):
            result = await client.call_tool(
                "render_ldraw_text",
                {
                    "ldr": f"0 {part['ldraw']}\n1 {part['color']} 0 0 0 1 0 0 0 1 0 0 0 1 {part['ldraw']}.dat\n",
                    "azimuths": "-40",
                    "resolution": RENDER_SIZE,
                    "samples": 24,
                },
            )
            notes = [item.text for item in result.content if item.type == "text"]
            png = next(base64.b64decode(item.data) for item in result.content if item.type == "image")
            crop(png).save(PICTURES / f"{part['picture']}.webp", quality=82, method=6)
            print(f"  {count}/{len(todo)} {part['ldraw']}", *notes, flush=True)


def replace_once(page: str, old: str, new: str) -> str:
    if page.count(old) != 1:
        raise SystemExit(f"The PyVis page has changed: expected one {old[:60]!r}, found {page.count(old)}")
    return page.replace(old, new)


def build_page(lego_set: dict, parts: list[dict]) -> str:
    page = (KG / "viz" / lego_set["source"]).read_text(encoding="utf-8")
    index = (ROOT / "docs" / "index.html").read_text(encoding="utf-8")
    icon = next(line.strip() for line in index.splitlines() if '<link rel="icon"' in line)
    title = re.search(r"<h1 style='[^']*'>(.*?)</h1>", page)[1]
    current = ' aria-current="page"'
    switch = "".join(
        f'<a href="./{other["page"]}"{current if other is lego_set else ""}>{other["name"]}</a>'
        for other in SETS
    )
    details = {
        part["id"]: {
            "number": part["number"],
            **({"picture": f"./parts/{part['picture']}.webp"} if (PICTURES / f"{part['picture']}.webp").exists() else {}),
        }
        for part in parts
    }
    data = json.dumps(details, separators=(",", ":")).replace("<", "\\u003c")
    page = replace_once(page, '<meta charset="utf-8">', HEAD.format(icon=icon, title=title))

    # The generator's color legend becomes the filter list.
    start = page.index("<body><div style=") + len("<body>")
    end = page.index("Hover for details.</span></div>", start) + len("Hover for details.</span></div>")
    page = page[:start] + HEADER.format(parts=data, id=lego_set["id"], title=title, switch=switch) + page[end:]

    page = page.replace("Colour\\u003c/td", "Color\\u003c/td")  # Spelled as in the rest of the blog.
    page = replace_once(page, "data = {nodes: nodes, edges: edges};", "data = kgExplorer.views(nodes, edges);")
    return replace_once(page, "              drawGraph();\n", "              drawGraph();\n              kgExplorer.start(network);\n")


def main() -> None:
    for lego_set in SETS:
        parts = name_pictures(read_parts(lego_set["data"]))
        asyncio.run(render_pictures(parts))
        target = ASSETS / lego_set["page"]
        target.write_text(build_page(lego_set, parts), encoding="utf-8")
        print(f"Wrote {target.relative_to(ROOT)} ({len(parts)} parts)")


if __name__ == "__main__":
    main()
