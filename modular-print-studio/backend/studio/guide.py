"""The printable assembly guide (PDF)."""

import io
from pathlib import Path

import numpy as np
import reportlab
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

from . import templates
from .design import Design, Result

FONTS = Path(reportlab.__file__).parent / "fonts"
W, H = A4
MARGIN = 48
INK, MUTED, LINE = "#1c2430", "#5b6675", "#c9d0d9"
COLORS = ["#ffd9a8", "#b9e3ff", "#c9f0c4", "#f6c6d8", "#dccbff", "#fff0a3", "#bdeee6", "#e3dccf"]


def _fonts() -> None:
    # Embedded fonts, so project names in any Latin script print correctly.
    if "Guide" not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont("Guide", FONTS / "Vera.ttf"))
        pdfmetrics.registerFont(TTFont("GuideBold", FONTS / "VeraBd.ttf"))


def _heading(c: canvas.Canvas, title: str, subtitle: str = "") -> float:
    c.setFillColor(INK)
    c.setFont("GuideBold", 18)
    c.drawString(MARGIN, H - MARGIN - 14, title)
    if subtitle:
        c.setFillColor(MUTED)
        c.setFont("Guide", 10)
        c.drawString(MARGIN, H - MARGIN - 32, subtitle)
    return H - MARGIN - 62


def _parts_page(c: canvas.Canvas, name: str, result: Result) -> None:
    y = _heading(c, name[:48], "Parts to print. Print every part flat, exactly as it loads.")

    def header(y: float) -> float:
        c.setFillColor(MUTED)
        c.setFont("GuideBold", 9)
        for x, text in ((MARGIN, "No."), (90, "Part"), (330, "Copies"), (400, "Size (mm)")):
            c.drawString(x, y, text)
        return y - 20

    y = header(y)
    for i, p in enumerate(result.parts, 1):
        if y < MARGIN + 20:
            c.showPage()
            y = header(_heading(c, "Parts to print"))
        key = p.name == "connector_key"
        c.setFillColor("#ffffff" if key else COLORS[(i - 1) % len(COLORS)])
        c.setStrokeColor(LINE)
        c.roundRect(MARGIN, y - 5, 24, 16, 4, fill=1)
        c.setFillColor(INK)
        c.setFont("GuideBold", 9)
        c.drawCentredString(MARGIN + 12, y, "K" if key else str(i))
        c.setFont("Guide", 10)
        c.drawString(90, y, p.label)
        c.drawString(330, y, f"{p.count}")
        c.drawString(400, y, " x ".join(f"{v:.0f}" for v in p.size))
        y -= 24
    c.showPage()


HOOK_STEPS = [
    "Put the first piece on a flat surface.",
    "Hold the next piece just above it, so that each hook is over the slot opposite.",
    "Press it straight down until both roads are level. Nothing else is needed, and no glue.",
    "To take a piece out, lift it straight up.",
]
TRACK_STEPS = [
    "Turn two neighbouring pieces upside down and push their ends together.",
    "Press one key into each of the two I-shaped pockets that cross the joint.",
    "Turn the joined pieces back over. Continue with the next piece.",
]
ADJUSTABLE_STEP = "Adjustable straights: slide the two halves together first, then set the length to fit."
GATE_STEP = "Big gates: join the base to the road first, then lower the two tongues of the face into its feet."
GRID_STEPS = [
    "Lay the parts face down, next to each other as in the front view, mirrored left to right.",
    "Press one key into every I-shaped pocket that crosses from one part to the next.",
    "Stand it up. Wall models: hold it level and mark the wall through the screw holes.",
    "Fix every part with its own 4 mm countersunk screws and plugs that suit your wall.",
]

TOWER_STEPS = [
    "Put the first level on a flat, steady surface, pegs up.",
    "Lower the next level onto the pegs until its posts touch. No glue is needed.",
    "Continue level by level. The roof goes on last.",
]


BUILDING_STEPS = [
    "Join the base to the road like any other piece.",
    "Halls: set the walls into the groove on the islands, then drop the roof into the top of the walls.",
    "Canopies: lower the canopy onto the pegs of the posts.",
    "Push the tongue of the big figure, if there is one, into the slot on top.",
    "Nothing needs glue, so you can lift the roof off to reach the cars.",
]
GIANT_STEPS = [
    "Join the base to the road like any other piece.",
    "Burger: bottom bun, lettuce, patty, cheese, top bun. The pegs show where each one goes.",
    "Engine: push the rims into the tires and lower both into the base. Then the engine, the exhausts, the cylinders and what goes on top.",
    "Hydrant: arches first, then lower the body over them. Add the ring, the dome and the nut, and push the caps on at the sides.",
    "Wave: put the brushes on their pins and lower the wave over them. Press the stripes into both ends and slide the foam onto its rails.",
    "Pumps: slide each front in from above, lower the canopy over the pegs, push the edges on and put the globes on top.",
    "Traffic lights: posts first, then the signs between them. Press the lights into the faces from behind, drop the faces in and close with the hats.",
    "Names are two equal signs, back to back in one slot. For white letters, change the filament where the letters begin.",
    "Nothing needs glue, so everything comes apart again.",
]
ROAD_TOWER_STEPS = [
    "Put the entrance deck down. Its closed end is on the left when you look in through the gate.",
    "Work in the direction cars drive: two turns, a deck, two turns, a deck. Each has a hook for the next.",
    "The first time around, put the legs under the parts that start off the ground: shortest legs first.",
    "From then on every part stands on the pegs of the same part below it.",
    "The top deck, with the second gate, goes on last. Connect a raised road to it.",
]


def _steps_page(c: canvas.Canvas, title: str, intro: str, steps: list[str]) -> None:
    y = _heading(c, title, intro)
    for i, text in enumerate(steps, 1):
        c.setFillColor(INK)
        c.setFont("GuideBold", 11)
        c.drawString(MARGIN, y, f"{i}.")
        c.setFont("Guide", 10)
        c.drawString(MARGIN + 20, y, text)
        y -= 20
    c.showPage()


def _hook_page(c: canvas.Canvas, steps: list[str]) -> None:
    y = _heading(c, "How track pieces join", "Every end has one hook and one slot, so any end fits any other.")
    for i, text in enumerate(steps, 1):
        c.setFillColor(INK)
        c.setFont("GuideBold", 11)
        c.drawString(MARGIN, y, f"{i}.")
        c.setFont("Guide", 10)
        c.drawString(MARGIN + 20, y, text)
        y -= 20
    # From above, just before the right piece goes down.
    s, x0, y0 = 3.2, MARGIN + 30, y - 250
    left = [(0, 0), (60, 0), (60, 15.5), (55, 15.5), (55, 12), (50, 12), (50, 27), (55, 27), (55, 23.5), (60, 23.5), (60, 36), (65, 36), (65, 32.5), (70, 32.5), (70, 47.5), (65, 47.5), (65, 44), (60, 44), (60, 60), (0, 60)]
    c.setStrokeColor(INK)
    for color, points in ((COLORS[0], left), (COLORS[1], [(146 - px, 60 - py) for px, py in left])):
        path = c.beginPath()
        for i, (px, py) in enumerate(points):
            (path.lineTo if i else path.moveTo)(x0 + px * s, y0 + py * s)
        path.close()
        c.setFillColor(color)
        c.drawPath(path, fill=1)
    c.showPage()


def _joint_page(c: canvas.Canvas, title: str, steps: list[str]) -> None:
    y = _heading(c, title, "The same connector key is used everywhere.")
    for i, text in enumerate(steps, 1):
        c.setFillColor(INK)
        c.setFont("GuideBold", 11)
        c.drawString(MARGIN, y, f"{i}.")
        c.setFont("Guide", 10)
        c.drawString(MARGIN + 20, y, text)
        y -= 20
    # Underside of a joint, with one key in place and one still to go in.
    s, x0, y0 = 3.2, MARGIN + 40, y - 270
    c.setStrokeColor(INK)
    for i, color in enumerate(COLORS[:2]):
        c.setFillColor(color)
        c.rect(x0 + i * 60 * s, y0, 60 * s, 66 * s, fill=1)
    cx = x0 + 60 * s
    outline = [(-10, -7.5), (-5, -7.5), (-5, -4), (5, -4), (5, -7.5), (10, -7.5), (10, 7.5), (5, 7.5), (5, 4), (-5, 4), (-5, 7.5), (-10, 7.5)]
    for offset, fill in ((18, "#ff6b2c"), (48, "#ffffff")):
        path = c.beginPath()
        for i, (px, py) in enumerate(outline):
            (path.lineTo if i else path.moveTo)(cx + px * s, y0 + (offset + py) * s)
        path.close()
        c.setFillColor(fill)
        c.drawPath(path, fill=1)
    c.setFillColor(INK)
    c.setFont("Guide", 9)
    c.drawString(cx + 14 * s, y0 + 47 * s, "Empty pocket")
    c.drawString(cx + 14 * s, y0 + 17 * s, "Key pressed in")
    c.setFillColor(MUTED)
    c.drawString(x0, y0 - 18, "Seen from below, or from behind for a garage.")
    c.drawString(x0, y0 - 32, "Keys too tight or too loose? Print the fit test and change the fit setting.")
    c.showPage()


ON_TOP = ("_cover", "_building", "_roof", "_canopy", "_leg", "_topper", "_face",
          "_bottom_bun", "_lettuce", "_patty", "_cheese", "_top_bun", "_sign", "_tire", "_rim", "_engine", "_cylinders", "_blower", "_intake", "_exhaust", "_arch", "_hydrant", "_cap", "_flange", "_dome", "_nut", "_brush", "_wave", "_long_stripe", "_short_stripe", "_crest_foam", "_back_foam", "_pump", "_front", "_left_edge", "_right_edge", "_globe", "_post", "_green_light", "_yellow_light", "_red_light", "_hat")  # would hide what is under them


def _is_cover(p, result: Result) -> bool:
    return p.part >= 0 and result.parts[p.part].name.endswith(ON_TOP)


def _color(part: int) -> str:
    return "#ffffff" if part < 0 else COLORS[part % len(COLORS)]


def _number(part: int) -> str:
    return "printed" if part < 0 else str(part + 1)


def _front_page(c: canvas.Canvas, result: Result, wall: tuple) -> None:
    top = _heading(c, "View from the front", "Numbers match the parts list. An orange dot marks a key at the back.")
    fronts = [(p.part, *p.front[1:]) for p in result.placed if p.front and p.front[0] == wall]
    x0, z0 = min(f[1] for f in fronts), min(f[2] for f in fronts)
    w, h = max(f[3] for f in fronts) - x0, max(f[4] for f in fronts) - z0
    s = min((W - 2 * MARGIN) / w, (top - MARGIN) / h, 2.0)
    page = lambda x, z: (MARGIN + (x - x0) * s, top - h * s + (z - z0) * s)
    c.setStrokeColor(INK)
    for part, a, b, d, e in fronts:
        c.setFillColor(_color(part))
        c.rect(*page(a, b), (d - a) * s, (e - b) * s, fill=1)
        c.setFillColor(INK)
        c.setFont("GuideBold", 10)
        c.drawCentredString(page((a + d) / 2, 0)[0], page(0, (b + e) / 2)[1] - 3, _number(part))
    c.setFillColor("#ff6b2c")
    for w, x, z in result.grid_joints:
        if w == wall:
            c.circle(*page(x, z), 3, stroke=0, fill=1)
    c.showPage()


def _plan_page(c: canvas.Canvas, result: Result) -> None:
    top = _heading(c, "Layout from above", "Numbers match the parts list. An orange dot marks a joint.")
    placed = [p for p in result.placed if p.front is None and not _is_cover(p, result)]
    outlines = [[np.asarray(poly) for poly in p.solid.project().to_polygons()] for p in placed]
    pts = np.concatenate([poly for polys in outlines for poly in polys])
    lo, span = pts.min(0), np.maximum(np.ptp(pts, axis=0), 1)
    box_w, box_h = W - 2 * MARGIN, top - MARGIN
    turn = (span[0] > span[1]) != (box_w > box_h)  # rotate long layouts to fill the page
    size = span[::-1] if turn else span
    s = min(box_w / size[0], box_h / size[1], 2.0)

    def to_page(p) -> tuple[float, float]:
        x, y = (np.asarray(p) - lo) * s
        if turn:
            x, y = span[1] * s - y, x
        return MARGIN + float(x), top - float(size[1]) * s + float(y)

    # Low pieces first, so a bridge is drawn over what passes under it.
    order = sorted(range(len(outlines)), key=lambda i: placed[i].solid.bounding_box()[5])
    for i in order:
        path = c.beginPath()
        for poly in outlines[i]:
            for k, p in enumerate(poly):
                (path.lineTo if k else path.moveTo)(*to_page(p))
            path.close()
        c.setFillColor(_color(placed[i].part))
        c.setStrokeColor(INK)
        c.setLineWidth(0.8)
        c.drawPath(path, fill=1)
    c.setFillColor("#ff6b2c")
    for j in result.joints:
        c.circle(*to_page(j), 3, stroke=0, fill=1)
    c.setFillColor(INK)
    c.setFont("GuideBold", 10)
    for i in order:
        # Label at the outline point-average, which stays on or beside curves.
        x, y = to_page(max(outlines[i], key=len).mean(0))
        c.drawCentredString(x, y - 3, _number(placed[i].part))
    c.showPage()


def assembly_guide(name: str, design: Design, result: Result) -> bytes:
    _fonts()
    out = io.BytesIO()
    c = canvas.Canvas(out, pagesize=A4)
    c.setTitle(f"{name} - assembly guide")
    _parts_page(c, name, result)
    if result.joints:
        used = {m.template_id for m in design.modules}
        first = [step for id, step in (("TR23", ADJUSTABLE_STEP), ("TR24", GATE_STEP)) if id in used]
        if design.mcs_version == "MCS-3":
            _hook_page(c, [*first, *HOOK_STEPS])
        else:
            _joint_page(c, "How track pieces join", [*first, *TRACK_STEPS])
    kinds = {templates.get(m.template_id, m.template_version)["category"] for m in design.modules}
    made = {templates.get(m.template_id, m.template_version)["generator"] for m in design.modules}
    if "road_tower" in made:
        _steps_page(c, "How the road tower goes together", "Everything lifts off again.", ROAD_TOWER_STEPS)
    if "parking_tower" in made:
        _steps_page(c, "How towers stack", "Levels lift off again, so you can add more later.", TOWER_STEPS)
    if "roadhouse" in made:
        _steps_page(c, "How buildings go together", "Cars drive in at one end and out at the other.", BUILDING_STEPS)
    if "giant" in made:
        _steps_page(c, "How giant buildings go together", "Cars drive in at one end and out at the other.", GIANT_STEPS)
    if "garage" in kinds:
        _joint_page(c, "How garages join", GRID_STEPS)
    if any(p.front is None and not _is_cover(p, result) for p in result.placed):
        _plan_page(c, result)
    for wall in dict.fromkeys(p.front[0] for p in result.placed if p.front):
        _front_page(c, result, wall)
    c.save()
    return out.getvalue()
