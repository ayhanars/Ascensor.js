"""Roadside buildings: a straight piece of track with a plot beside it.

One set of rules makes every shop, from a gas station to a fire station. A plot
carries a building that is put together from independent choices: front, windows,
floors, roof, forecourt, canopy and a sign with any name.

Parts print flat without supports, each in its own colour if wanted:
- plot: the road and the ground, with a groove for the walls of the building;
- building: walls only, standing up, with a step inside the top for the roof;
- roof: drops onto that step;
- canopy: prints upside down and sits on the pegs of its posts;
- sign: lies on its back and goes into a shallow recess over the doors.
Buildings with the same width and depth fit each other's plots.

Coordinates: the road runs along +X as for a straight, the plot is on its left
(+Y), and the building faces the road. "Turn around" puts it on the right.
"""

import json
import math
from pathlib import Path

import manifold3d as m3
import numpy as np

from .errors import ParameterError
from .generators import BASE, Item, Module, level, track_body, two_ended
from .sweep import Path as Line

FONT = json.loads((Path(__file__).parent / "font.json").read_text())
NOMINAL_GAP = 0.2  # for the preview, which doesn't know the fit setting

INSET = 2.0  # keeps the plot clear of the next piece
KERB, KERB_HEIGHT = 2.0, 3.0
WALL = 2.0
GROOVE = 1.5
STEP, STEP_DEPTH = 1.0, 2.0  # inside the top of the walls, for the roof
SIGN_BAND = 15.0  # wall over the openings of the ground floor
BAY = 42.0  # width of a drive-in door, and of a parking space
POST, PEG, PEG_HEIGHT, SOCKET = 8.0, 5.0, 4.5, 5.0
CANOPY = 6.5
BOARD, RECESS, LETTER = 1.2, 0.8, 0.8
PIXEL_MIN, PIXEL_MAX = 0.8, 1.2  # two nozzle lines at least


def _box(x0, y0, z0, x1, y1, z1) -> m3.Manifold:
    return m3.Manifold.cube((x1 - x0, y1 - y0, z1 - z0)).translate((x0, y0, z0))


def _union(solids: list) -> m3.Manifold:
    return m3.Manifold.batch_boolean(solids, m3.OpType.Add)


def _along_y(points: list, y0: float, y1: float) -> m3.Manifold:
    """An outline in x and z, extended from y0 to y1."""
    return m3.Manifold.extrude(m3.CrossSection([points]), y1 - y0).rotate((90, 0, 0)).translate((0, y1, 0))


def _along_x(points: list, x0: float, x1: float) -> m3.Manifold:
    """An outline in y and z, extended from x0 to x1."""
    return m3.Manifold.extrude(m3.CrossSection([points]), x1 - x0).rotate((90, 0, 90)).translate((x0, 0, 0))


def _opening(u: float, w: float, z0: float, z1: float, cut: float = 0) -> list:
    """A door or window. Slanted top corners keep wide ones printable."""
    a, b = u - w / 2, u + w / 2
    if not cut:
        return [(a, z0), (b, z0), (b, z1), (a, z1)]
    return [(a, z0), (b, z0), (b, z1 - cut), (b - cut, z1), (a + cut, z1), (a, z1 - cut)]


def _window(u: float, z: float, style: str) -> list:
    if style == "round":
        return [(u + 6 * math.cos(math.radians(a)), z + 6 * math.sin(math.radians(a))) for a in np.arange(0, 360, 22.5)]
    return _opening(u, 8, z - 9, z + 9, 3) if style == "tall" else _opening(u, 10, z - 6, z + 6)


def _spread(start: float, end: float, pitch: float) -> list[float]:
    """Evenly spaced centres, at least `pitch` apart."""
    n = max(1, math.floor((end - start) / pitch + 1e-9))
    return [start + (end - start) * (i + 0.5) / n for i in range(n)]


def sign_pixel(text: str, width: float) -> float:
    for c in text:
        if c not in FONT:
            raise ParameterError("sign", "Signs can use A to Z, 0 to 9, spaces and & - . ! '")
    pixel = min(PIXEL_MAX, (width - 10) / (6 * len(text) - 1))
    if pixel < PIXEL_MIN:
        fits = math.floor(((width - 10) / PIXEL_MIN + 1) / 6)
        raise ParameterError("sign", f"This sign has room for {fits} letters. Use a shorter name or a wider building.")
    return pixel


def _letters(text: str, pixel: float) -> m3.Manifold | None:
    """Raised letters, lying on the face of the board."""
    bars, e = [], 0.05  # a little overlap, so that corners never just touch
    for i, c in enumerate(text):
        for row, bits in enumerate(FONT[c]):
            col = 0
            while col < 5:
                end = col
                while end < 5 and bits[end] == "#":
                    end += 1
                if end > col:
                    x, y = (6 * i + col) * pixel + 2, (6 - row) * pixel + 1.5
                    bars.append(_box(x - e, y - e, BOARD, x + (end - col) * pixel + e, y + pixel + e, BOARD + LETTER))
                col = end + 1
    return _union(bars) if bars else None


def _roof(style: str, w: float, d: float) -> m3.Manifold:
    """Everything stands on a flat plate and only gets narrower, so it needs no supports."""
    t = STEP_DEPTH
    if style == "gable":
        return _along_x([(0, 0), (d, 0), (d, t), (d / 2, t + min(24, 0.35 * d)), (0, t)], 0, w)
    if style == "barrel":
        rise = min(24, 0.3 * d)
        arc = [(d / 2 + d / 2 * math.cos(math.pi * k / 24), t + rise * math.sin(math.pi * k / 24)) for k in range(25)]
        return _along_x([(0, 0), (d, 0), *arc], 0, w)
    if style == "sawtooth":
        n = max(2, math.floor(w / 28 + 0.5))
        teeth = [p for i in range(n - 1, -1, -1) for p in (((i + 1) * w / n, t + 10), (i * w / n, t))]
        return _along_y([(0, 0), (w, 0), *teeth], 0, d)
    if style == "hip":
        half, top = min(w, d) / 2, t + min(20, 0.35 * min(w, d))
        ridge = [(half, half, top), (w - half, d - half, top)] if w != d else [(half, half, top)]
        corners = [(x, y, z) for x in (0, w) for y in (0, d) for z in (0, t)]
        return m3.Manifold.hull_points(np.array([*corners, *ridge], dtype=float))
    unit = _box(w * 0.6, d * 0.4, t - 0.5, w * 0.6 + 12, d * 0.4 + 9, t + 6)  # an air conditioner
    return _box(0, 0, 0, w, d, t) + unit


def roadside(p: dict) -> Module:
    length, front_space, floors = p["length"], p["forecourt"], int(p["floors"])
    bw, bd, tall = p["building_width"], p["building_depth"], p["floor_height"]
    text = str(p["sign"]).strip().upper()
    half = p["width"] / 2 + p["wall_thickness"]
    if bw > length - 16:
        raise ParameterError("building_width", f"A {bw:g} mm wide building needs a piece at least {bw + 16:g} mm long.")
    if (p["canopy"] == "yes" or p["outside"] == "pumps") and front_space < 40:
        raise ParameterError("forecourt", "Pumps and canopies need at least 40 mm in front of the building.")
    pixel = sign_pixel(text, bw) if text else 0.0

    mid = length / 2
    x0, x1 = mid - bw / 2, mid + bw / 2
    y0 = half + front_space  # front of the building
    y1 = y0 + bd
    edge = y1 + 2 + KERB  # back of the plot
    ceiling = BASE + tall  # of the ground floor
    open_top = ceiling - SIGN_BAND
    upper = 0.75 * tall
    top = ceiling + (floors - 1) * upper + 3
    yard = half + front_space / 2  # middle of the forecourt
    reach = bw / 2 - POST
    posts = ([mid - reach, mid + reach] if bw <= 130 else [mid - reach, mid, mid + reach]) if p["canopy"] == "yes" else []
    shoulder = ceiling - 13 - CANOPY

    path = Line([(length, 0)], level(BASE))

    def ground(gap: float) -> m3.Manifold:
        road = track_body(path, p)(0, length) - _box(10, p["width"] / 2, BASE, length - 10, half + 1, 200)
        a, b = INSET, length - INSET
        solid = _union([
            road,
            _box(a, half - 1, 0, b, edge, BASE),
            _box(a, half - 0.5, 0, a + KERB, edge, BASE + KERB_HEIGHT),
            _box(b - KERB, half - 0.5, 0, b, edge, BASE + KERB_HEIGHT),
            _box(a, edge - KERB, 0, b, edge, BASE + KERB_HEIGHT),
        ])  # fmt: skip
        floor = BASE - GROOVE
        inside = _box(x0 + WALL + gap, y0 + WALL + gap, 0, x1 - WALL - gap, y1 - WALL - gap, 20)
        cuts = [_box(x0 - gap, y0 - gap, floor, x1 + gap, y1 + gap, 10) - inside]
        if p["outside"] == "parking":
            n = math.floor((length - 12) / BAY)
            cuts += [_box(x - 0.5, half + 2, BASE - 0.4, x + 0.5, y0 - 3, 10) for x in (mid + (i - n / 2) * BAY for i in range(n + 1))]
        return solid - _union(cuts)

    def extras() -> list[tuple[str, m3.Manifold]]:
        out, low = [], BASE - 1
        if posts:
            pegs = [_box(x - PEG / 2, yard - PEG / 2, low, x + PEG / 2, yard + PEG / 2, shoulder + PEG_HEIGHT) for x in posts]
            out.append(("posts", _union([*pegs, *(_box(x - POST / 2, yard - POST / 2, low, x + POST / 2, yard + POST / 2, shoulder) for x in posts)])))
        if p["outside"] == "pumps":
            a, b = mid - reach + POST, mid + reach - POST
            island = _box(a, yard - 5, low, b, yard + 5, BASE + 1.5)
            pumps = []
            for x in _spread(a, b, 20):
                pumps += [_box(x - 3.5, yard - 2.5, low, x + 3.5, yard + 2.5, BASE + 17), _box(x - 4.5, yard - 3.5, low, x + 4.5, yard + 3.5, BASE + 4)]
            out.append(("pumps", _union([island, *pumps])))
        if p["outside"] == "trees":
            n = max(1, math.floor((front_space - 16) / 13 + 1e-9) + 1)
            cones = [m3.Manifold.cylinder(19, 5, 0.8, 24).translate((x, half + 9 + i * 13, low)) for x in (10, length - 10) for i in range(n) if half + 9 + i * 13 <= y0 - 5]
            out.append(("trees", _union(cones)))
        return out

    def building(gap: float) -> m3.Manifold:
        shell = _box(x0, y0, BASE - GROOVE, x1, y1, top) - _box(x0 + WALL, y0 + WALL, 0, x1 - WALL, y1 - WALL, top + 1)
        cuts = [_box(x0 + STEP, y0 + STEP, top - STEP_DEPTH, x1 - STEP, y1 - STEP, top + 1)]
        through = lambda points: cuts.append(_along_y(points, y0 - 1, y0 + WALL + 1))
        style, z = p["windows"], BASE + (tall - SIGN_BAND) / 2 + 1
        if p["front"] == "drive-in":
            for x in _spread(x0 + 3, x1 - 3, BAY + 6):
                through(_opening(x, BAY, BASE, open_top, 10))
        elif p["front"] == "showroom":
            panes = _spread(x0 + 3, x1 - 3, 30)
            for i, x in enumerate(panes):
                door = i == len(panes) // 2
                through(_opening(x, (bw - 6) / len(panes) - 4, BASE if door else BASE + 3, open_top, 6))
        elif p["front"] == "shop":
            through(_opening(mid, 16, BASE, min(open_top, BASE + 32)))
            pane = min(28, bw / 2 - 8 - 4 - 5)
            for side in (-1, 1):
                through(_opening(mid + side * (bw / 2 + 7) / 2, pane, BASE + 7, open_top, 4))
        else:
            through(_opening(x0 + 14, 14, BASE, min(open_top, BASE + 32)))
            for x in _spread(x0 + 24, x1 - 3, 18):
                through(_window(x, z, style))
        levels = [ceiling + (i + 0.5) * upper for i in range(floors - 1)]
        for h in levels:
            for x in _spread(x0 + 4, x1 - 4, 18):
                through(_window(x, h, style))
        for h in [z, *levels]:
            for y in _spread(y0 + 4, y1 - 4, 18):
                hole = _window(y, h, style)
                cuts.append(_along_x(hole, x0 - 1, x0 + WALL + 1))
                cuts.append(_along_x(hole, x1 - WALL - 1, x1 + 1))
        if text:
            w, h = sign_size
            cuts.append(_box(mid - w / 2 - gap, y0 - 1, sign_z - gap, mid + w / 2 + gap, y0 + RECESS, sign_z + h + gap))
        return shell - _union(cuts)

    sign_size = ((6 * len(text) - 1) * pixel + 4, 7 * pixel + 3)
    sign_z = ceiling - 6.5 - sign_size[1] / 2

    def canopy(gap: float) -> m3.Manifold:
        w, d, s = bw / 2, front_space / 2 - 3, PEG / 2 + gap
        plate = _box(-w, -d, 0, w, d, CANOPY) - _box(1.2 - w, 1.2 - d, CANOPY - 3.5, w - 1.2, d - 1.2, CANOPY + 1)
        bosses = [_box(x - mid - POST / 2, -POST / 2, 1, x - mid + POST / 2, POST / 2, CANOPY) for x in posts]
        sockets = [_box(x - mid - s, -s, CANOPY - SOCKET, x - mid + s, s, CANOPY + 1) for x in posts]
        return _union([plate, *bosses]) - _union(sockets)

    stand = lambda flat: flat.rotate((90, 0, 0)).translate((mid - sign_size[0] / 2, y0 + RECESS, sign_z))

    def pieces(gap: float) -> dict[str, tuple[m3.Manifold, m3.Manifold | None]]:
        """Each part but the plot: as assembled, and as printed if that differs."""
        out = {"building": (building(gap), None)}
        lid = _roof(p["roof"], bw - 2 * (STEP + gap), bd - 2 * (STEP + gap))
        out["roof"] = (lid.translate((x0 + STEP + gap, y0 + STEP + gap, top - STEP_DEPTH)), lid)
        if posts:
            flat = canopy(gap)
            out["canopy"] = (flat.rotate((180, 0, 0)).translate((mid, yard, shoulder + CANOPY)), flat)
        if text:
            board = _box(0, 0, 0, *sign_size, BOARD)
            letters = _letters(text, pixel)
            out["sign"] = (stand(board), board)
            if letters:
                out["letters"] = (stand(letters), letters)
        return out

    def parts(gap: float) -> list[Item]:
        made = pieces(gap)
        if "letters" in made:
            # Sunk in a little, to become one part with the board.
            letters = made.pop("letters")[1]
            flat = made["sign"][1] + letters.translate((0, 0, -0.05))
            made["sign"] = (stand(flat), flat)
        plot = _union([ground(gap), *(solid for _, solid in extras())])
        return [Item(" plot", "", plot), *(Item(f" {role}", role, solid, flat) for role, (solid, flat) in made.items())]

    def preview() -> list[tuple[str, m3.Manifold]]:
        return [("plot", ground(NOMINAL_GAP)), *extras(), *((role, solid) for role, (solid, _) in pieces(NOMINAL_GAP).items())]

    info = {}
    if p["front"] == "drive-in":
        info["bay"] = (BAY, open_top - BASE, bd - 2 * WALL)
    if posts:
        info["canopy_height"] = shoulder - BASE
    whole = lambda *_: _union([i.solid for i in parts(NOMINAL_GAP)])
    return two_ended(path, p, whole, split="nowhere", parts=parts, preview=preview, info=info)
