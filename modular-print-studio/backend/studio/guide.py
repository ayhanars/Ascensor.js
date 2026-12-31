"""The printable assembly guide (PDF)."""

import io
from pathlib import Path

import numpy as np
import reportlab
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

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


def _joint_page(c: canvas.Canvas) -> None:
    y = _heading(c, "How the pieces join", "Every joint is the same and uses two connector keys.")
    steps = [
        "Turn two neighbouring pieces upside down and push their ends together.",
        "Press one key into each of the two I-shaped pockets that cross the joint.",
        "Turn the joined pieces back over. Continue with the next piece.",
    ]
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
    c.drawString(x0, y0 - 18, "Seen from below. Keys too tight or too loose? Print the fit test and change the fit setting.")
    c.showPage()


def _plan_page(c: canvas.Canvas, result: Result) -> None:
    top = _heading(c, "Layout from above", "Numbers match the parts list. An orange dot marks a joint: two keys underneath.")
    outlines = [[np.asarray(poly) for poly in p.solid.project().to_polygons()] for p in result.placed]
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
    order = sorted(range(len(outlines)), key=lambda i: result.placed[i].solid.bounding_box()[5])
    for i in order:
        path = c.beginPath()
        for poly in outlines[i]:
            for k, p in enumerate(poly):
                (path.lineTo if k else path.moveTo)(*to_page(p))
            path.close()
        c.setFillColor(COLORS[result.placed[i].part % len(COLORS)])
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
        c.drawCentredString(x, y - 3, str(result.placed[i].part + 1))
    c.showPage()


def assembly_guide(name: str, design: Design, result: Result) -> bytes:
    _fonts()
    out = io.BytesIO()
    c = canvas.Canvas(out, pagesize=A4)
    c.setTitle(f"{name} - assembly guide")
    _parts_page(c, name, result)
    if result.joints:
        _joint_page(c)
    _plan_page(c, result)
    c.save()
    return out.getvalue()
