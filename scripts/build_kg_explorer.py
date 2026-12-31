"""Build docs/assets/kg_explorer.html: the knowledge graph with filters and part popups.

    /opt/homebrew/Caskroom/miniconda/base/envs/lego-ai/bin/python scripts/build_kg_explorer.py

Takes the PyVis page from ../lego-robotics-kg/viz/ (read only) and hooks in js/kg_explorer.js and
css/kg_explorer.css, which hold the filters and the popup.

The popup pictures go to docs/assets/parts/. They are rendered in Blender through ldraw-mcp from
the LDraw library, in each part's kit color. Existing pictures are kept; delete one to render it
again. Set LDRAW_MCP_BLENDER if Blender is not in /Applications.
"""

import asyncio
import base64
import io
import json
import os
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
LRDATA = "https://rupam-tinkers.github.io/lego-robotics-kg/data/45678-1#"

RENDER_SIZE = 640
PICTURE_WIDTH = 480
WHITE = 15
# The kit list names these after their accent color, but LDraw colors the white shell.
WHITE_SHELLS = {"45601", "54675c01", "54696p01c01"}

HEAD = """<meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>LEGO SPIKE Prime 45678-1 Knowledge Graph</title>
        {icon}
        <link rel="stylesheet" href="./css/kg_explorer.css">"""
HEADER = """<header id="kg-header">
      <a href="../index.html" target="_top">Back to the robots</a>
      <h1>LEGO SPIKE Prime 45678-1 Knowledge Graph</h1>
      <p>Boxes are classes, dots are kit parts (sized by quantity), diamonds are port types. Click one for details.</p>
      <button type="button" id="kg-pan" aria-pressed="false" hidden>Pan and Zoom</button>
    </header>
    <script type="application/json" id="kg-parts">{parts}</script>
    <script src="./js/kg_explorer.js"></script>"""


def read_parts() -> list[dict]:
    graph = Graph().parse(KG / "data" / "spike_prime_45678.ttl")
    return sorted(
        (
            {
                "id": "lrdata:" + str(part).removeprefix(LRDATA),
                "number": str(number),
                "ldraw": str(graph.value(part, LR.ldrawId)),
                "color": WHITE if str(graph.value(part, LR.ldrawId)) in WHITE_SHELLS else graph.value(part, LR.ldrawColorCode),
            }
            for part, number in graph.subject_objects(LR.rebrickablePartNum)
        ),
        key=lambda part: part["id"],
    )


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

    A picture is named after its part, or after the entry's "picture" if it has one.
    """
    library = {path.name.lower() for path in (LDRAW / "parts").glob("*.dat")}
    modelled = [part for part in parts if f"{part['ldraw']}.dat".lower() in library]
    todo = [part for part in modelled if not (PICTURES / f"{part.get('picture', part['ldraw'])}.webp").exists()]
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
            crop(png).save(PICTURES / f"{part.get('picture', part['ldraw'])}.webp", quality=82, method=6)
            print(f"  {count}/{len(todo)} {part['ldraw']}", *notes, flush=True)


def replace_once(page: str, old: str, new: str) -> str:
    if page.count(old) != 1:
        raise SystemExit(f"The PyVis page has changed: expected one {old[:60]!r}, found {page.count(old)}")
    return page.replace(old, new)


def build_page(parts: list[dict]) -> str:
    page = (KG / "viz" / "kg_explorer.html").read_text(encoding="utf-8")
    index = (ROOT / "docs" / "index.html").read_text(encoding="utf-8")
    icon = next(line.strip() for line in index.splitlines() if '<link rel="icon"' in line)
    details = {
        part["id"]: {
            "number": part["number"],
            **({"picture": f"./parts/{part['ldraw']}.webp"} if (PICTURES / f"{part['ldraw']}.webp").exists() else {}),
        }
        for part in parts
    }
    data = json.dumps(details, separators=(",", ":")).replace("<", "\\u003c")
    page = replace_once(page, '<meta charset="utf-8">', HEAD.format(icon=icon))

    # The generator's color legend becomes the filter list.
    start = page.index("<body><div style=") + len("<body>")
    end = page.index("Hover for details.</span></div>", start) + len("Hover for details.</span></div>")
    page = page[:start] + HEADER.format(parts=data) + page[end:]

    page = page.replace("Colour\\u003c/td", "Color\\u003c/td")  # Spelled as in the rest of the blog.
    page = replace_once(page, "data = {nodes: nodes, edges: edges};", "data = kgExplorer.views(nodes, edges);")
    return replace_once(page, "              drawGraph();\n", "              drawGraph();\n              kgExplorer.start(network);\n")


def main() -> None:
    parts = read_parts()
    asyncio.run(render_pictures(parts))
    target = ASSETS / "kg_explorer.html"
    target.write_text(build_page(parts), encoding="utf-8")
    print(f"Wrote {target.relative_to(ROOT)} ({len(parts)} parts, {len(list(PICTURES.glob('*.webp')))} pictures)")


if __name__ == "__main__":
    main()
