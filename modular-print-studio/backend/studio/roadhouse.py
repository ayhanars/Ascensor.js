"""Buildings that stand over the road: cars drive in at one end and out at the other.

A base carries one or two lanes between raised islands. Every lane is a track
with a normal joint at both ends, and roads can also come in from the sides. On
the islands stands either a hall (walls and a roof) or an open canopy.

Everything prints flat without supports and goes together by hand:
- base: the lanes, with a groove in the islands for the walls, or with posts;
- building: walls only, standing up; the doors are cut right through it;
- roof: drops onto a step inside the top of the walls;
- canopy: prints upside down and sits on the pegs of the posts.
- topper: a big flat figure, printed lying down; it stands in a slot on the roof.
Names, stripes and flames are raised on the walls, so there is nothing to stick on.
The lettering and every figure are drawn in art.json, which the browser shares.

Coordinates: lanes run along +X, and y = 0 is the middle of the building.
"""

import json
import math
from pathlib import Path

import manifold3d as m3
import numpy as np

from .errors import ParameterError
from .generators import BASE, Item, Module, Port

ART = json.loads((Path(__file__).parent / "art.json").read_text())
NOMINAL_GAP = 0.2  # for the preview, which doesn't know the fit setting

ISLAND = 8.0  # height over the road
CORNER = 12.0  # radius of the base's corners, where the islands are wide enough
INSET, WALL = 3.0, 2.4
GROOVE = 4.0
STEP, STEP_DEPTH = 1.4, 2.0  # inside the top of the walls, for the roof
SIGN_BAND = 19.0
SIGN_HEIGHT = 7.5  # middle of the name over the doors
STOREY = 34.0
DOOR_TOP = 7.0  # half-width of a door where the 45 degree slope ends
BEND, TIP = 18.0, 6.0  # radii that round a door off
POST, PEG, PEG_HEIGHT, SOCKET = 8.0, 5.0, 4.5, 5.0
CANOPY = 16.0
RELIEF = 0.8  # of everything raised on a wall: a ledge that prints without support
FLARE = 1.6  # of the cornice
UNIT_MIN, UNIT_MAX = 0.8, 1.35  # of the lettering; a stroke is 1.3 units wide
SLANT = 0.18
PLATE, TONGUE, TONGUE_DEPTH = 4.0, 16.0, 8.0  # of a topper

Points = list  # of (x, y)


def _box(x0, y0, z0, x1, y1, z1) -> m3.Manifold:
    return m3.Manifold.cube((x1 - x0, y1 - y0, z1 - z0)).translate((x0, y0, z0))


def _union(solids: list) -> m3.Manifold:
    return m3.Manifold.batch_boolean(solids, m3.OpType.Add)


def _flat(outlines: list) -> m3.CrossSection:
    """Overlapping outlines as one shape, whichever way around each is drawn."""
    area = lambda p: sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(p, [*p[1:], p[0]]))
    return m3.CrossSection([p if area(p) > 0 else p[::-1] for p in outlines])


def _along_x(points: list, x0: float, x1: float) -> m3.Manifold:
    """An outline in y and z, extended from x0 to x1."""
    return m3.Manifold.extrude(m3.CrossSection([points]), x1 - x0).rotate((90, 0, 90)).translate((x0, 0, 0))


def _along_y(points: list, y0: float, y1: float) -> m3.Manifold:
    """An outline in x and z, extended from y0 to y1."""
    return m3.Manifold.extrude(m3.CrossSection([points]), y1 - y0).rotate((90, 0, 0)).translate((0, y1, 0))


def _round(x0, y0, x1, y1, r) -> Points:
    """A rectangle with round corners."""
    if r <= 0:
        return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
    out = []
    for cx, cy, a in ((x1 - r, y0 + r, -90), (x1 - r, y1 - r, 0), (x0 + r, y1 - r, 90), (x0 + r, y0 + r, 180)):
        out += [(cx + r * math.cos(math.radians(a + 11.25 * k)), cy + r * math.sin(math.radians(a + 11.25 * k))) for k in range(9)]
    return out


def _slab(hx, hy, r, z0, z1) -> m3.Manifold:
    """A block around the origin with round corners."""
    return m3.Manifold.extrude(m3.CrossSection([_round(-hx, -hy, hx, hy, r)]), z1 - z0).translate((0, 0, z0))


def _layers(levels: list) -> m3.Manifold:
    """The hull of round rectangles: (half x, half y, radius, z)."""
    return m3.Manifold.hull_points(np.array([(x, y, z) for hx, hy, r, z in levels for x, y in _round(-hx, -hy, hx, hy, r)], dtype=float))


def _curve(knots: list) -> Points:
    """A smooth closed line through points. Those marked with a 1 stay sharp."""
    n, out = len(knots), []
    for i, a in enumerate(knots):
        z, b, c = knots[i - 1], knots[(i + 1) % n], knots[(i + 2) % n]
        if len(a) > 2 and len(b) > 2:
            out.append((a[0], a[1]))
            continue
        for k in range(6):
            t = k / 6
            point = []
            for d in (0, 1):
                m0 = b[d] - a[d] if len(a) > 2 else (b[d] - z[d]) / 2
                m1 = b[d] - a[d] if len(b) > 2 else (c[d] - a[d]) / 2
                point.append((2 * t**3 - 3 * t**2 + 1) * a[d] + (t**3 - 2 * t**2 + t) * m0 + (3 * t**2 - 2 * t**3) * b[d] + (t**3 - t**2) * m1)
            out.append(tuple(point))
    return out


def _drawn(shape: list) -> Points:
    kind, *v = shape
    if kind == "curve":
        return _curve(v)
    if kind == "box":
        return _round(*v)
    x, y, r = v[:3]
    if kind == "circle":
        return [(x + r * math.cos(math.radians(11.25 * k)), y + r * math.sin(math.radians(11.25 * k))) for k in range(32)]
    return [(x + (v[3] if k % 2 else r) * math.sin(math.pi * k / v[4]), y + (v[3] if k % 2 else r) * math.cos(math.pi * k / v[4])) for k in range(2 * v[4])]


def _bend(corner: tuple, before: tuple, after: tuple, r: float) -> Points:
    """Replaces a corner by an arc."""
    (x, y), d = corner, []
    for px, py in (before, after):
        n = math.hypot(px - x, py - y)
        d.append(((px - x) / n, (py - y) / n))
    half = math.acos(max(-1, min(1, d[0][0] * d[1][0] + d[0][1] * d[1][1]))) / 2
    reach = r / math.tan(half)
    bx, by = d[0][0] + d[1][0], d[0][1] + d[1][1]
    n = math.hypot(bx, by)
    cx, cy = x + bx / n * r / math.sin(half), y + by / n * r / math.sin(half)
    a = math.atan2(y + d[0][1] * reach - cy, x + d[0][0] * reach - cx)
    b = math.atan2(y + d[1][1] * reach - cy, x + d[1][0] * reach - cx)
    turn = (b - a + math.pi) % (2 * math.pi) - math.pi
    return [(cx + r * math.cos(a + turn * k / 6), cy + r * math.sin(a + turn * k / 6)) for k in range(7)]


def _door(u: float, width: float, top: float, grow: float = 0) -> Points:
    """An arch that needs no support: round, but never flatter than 45 degrees until the last 20 mm."""
    h, c = width / 2, width / 2 - DOOR_TOP
    bend = min(BEND, 0.95 * c * math.sqrt(2) - 2.5)
    corners = [(-h, 0), (-h, top - c), (-DOOR_TOP, top), (DOOR_TOP, top), (h, top - c), (h, 0)]
    left = [corners[0], *_bend(corners[1], corners[0], corners[2], bend), *_bend(corners[2], corners[1], corners[3], TIP)]
    half = [(x - grow * (1 if x < -DOOR_TOP else -x / DOOR_TOP), y + grow * (0 if y == 0 else (y - top + c + 4) / (c + 4) if y > top - c - 4 else 0)) for x, y in left] if grow else left
    return [(u + x, y) for x, y in half] + [(u - x, y) for x, y in half[::-1]]


def _window(u: float, z: float, style: str, grow: float = 0) -> Points:
    g = grow
    if style == "round":
        return _drawn(["circle", u, z, 6 + g])
    if style == "tall":
        return [(u - 4 - g, z - 9 - g), (u + 4 + g, z - 9 - g), (u + 4 + g, z + 5), (u + 2.8 + g, z + 7.6 + g / 2), (u + 1, z + 9 + g), (u - 1, z + 9 + g), (u - 2.8 - g, z + 7.6 + g / 2), (u - 4 - g, z + 5)]
    if style == "slanted":
        return [(u - 6.5 - g, z - 5.5 - g), (u + 3 + g, z - 5.5 - g), (u + 6.5 + g, z + 5.5 + g), (u - 3 - g, z + 5.5 + g)]
    return _round(u - 5 - g, z - 6 - g, u + 5 + g, z + 6 + g, 2 + g)


def _spread(start: float, end: float, pitch: float) -> list[float]:
    """Evenly spaced centres, at least `pitch` apart; none if there is no room."""
    n = math.floor((end - start) / pitch + 1e-9)
    return [start + (end - start) * (i + 0.5) / n for i in range(n)]


def _letters(text: str, room: float) -> tuple[m3.CrossSection, float]:
    """The name as one shape around the origin, and its width."""
    for c in text:
        if c not in ART["font"]:
            raise ParameterError("sign", "Signs can use A to Z, 0 to 9, spaces and & - . ! '")
    unit = min(UNIT_MAX, room / (6 * len(text)))
    if unit < UNIT_MIN:
        raise ParameterError("sign", f"This sign has room for {math.floor(room / UNIT_MIN / 6)} letters. Use a shorter name or a longer building.")
    return _flat(_strokes(text, unit)), 6 * len(text) * unit


def _strokes(text: str, unit: float) -> list[Points]:
    """Every stroke of some words around the origin. Capitals are 6 units high."""
    strokes, r = [], 0.65 * unit
    for i, c in enumerate(text):
        for line in ART["font"][c]:
            spots = [((6 * i - 3 * len(text) + 1 + x + SLANT * (y - 3)) * unit, (y - 3) * unit) for x, y in line]
            for (ax, ay), (bx, by) in zip(spots, spots[1:]):
                a = math.atan2(by - ay, bx - ax)
                cap = lambda x, y, turn: [(x + r * math.cos(a + turn + math.pi * k / 6), y + r * math.sin(a + turn + math.pi * k / 6)) for k in range(7)]
                strokes.append(cap(bx, by, -math.pi / 2) + cap(ax, ay, math.pi / 2))
    return strokes


def _topper(name: str, size: float) -> list[tuple[str, m3.Manifold]]:
    """A figure lying on its back, one body per colour. Its tongue points to -y."""
    out = []
    at = lambda s: [(x * size, y * size) for x, y in _drawn(s)]
    for i, layer in enumerate(ART["toppers"][name]):
        shape = _flat([at(s) for s in layer["add"]])
        if layer["cut"]:
            shape = shape - _flat([at(s) for s in layer["cut"]])
        if i == 0:
            shape = shape + m3.CrossSection([_round(-TONGUE / 2, -0.3 - TONGUE_DEPTH, TONGUE / 2, 6, 1)])
        low = PLATE - 0.3 if i else 0
        out.append((layer["color"], m3.Manifold.extrude(shape, PLATE + i - low).translate((0, 0, low))))
    return out


def _roof(style: str, w: float, d: float, r: float) -> m3.Manifold:
    """Around the origin. Everything stands on a flat plate and only gets narrower, so it needs no supports."""
    t, hx, hy = STEP_DEPTH, w / 2, d / 2
    plate = _slab(hx, hy, r, 0, t)
    if style == "rounded":
        inset, rise = 0.3 * min(w, d), min(22, 0.28 * min(w, d))
        levels = [(hx, hy, r, 0)]
        for k in range(8):
            a = math.radians(90 * k / 7)
            e = inset * (1 - math.cos(a))
            levels.append((hx - e, hy - e, r + 0.3 * e, t + rise * math.sin(a)))
        return _layers(levels)
    if style == "stepped":
        return _union([_slab(hx - 7 * k, hy - 7 * k, r + k, 0, t + 5 * k) for k in range(4)])
    if style == "gable":
        body = _along_x([(-hy, 0), (hy, 0), (hy, t), (3, t + min(24, 0.35 * d)), (-3, t + min(24, 0.35 * d)), (-hy, t)], -hx, hx)
    elif style == "barrel":
        rise = min(24, 0.3 * d)
        arc = [(hy * math.cos(math.pi * k / 24), t + rise * math.sin(math.pi * k / 24)) for k in range(25)]
        body = _along_x([(-hy, 0), (hy, 0), *arc], -hx, hx)
    elif style == "sawtooth":
        n = max(2, math.floor(w / 28 + 0.5))
        teeth = [p for i in range(n - 1, -1, -1) for p in (((i + 1) * w / n - hx, t + 9), ((i + 0.93) * w / n - hx, t + 10), (i * w / n - hx, t))]
        body = _along_y([(-hx, 0), (hx, 0), *teeth], -hy, hy)
    elif style == "hip":
        half, top = min(w, d) / 2, t + min(20, 0.35 * min(w, d))
        return _layers([(hx, hy, r, 0), (hx, hy, r, t), (hx - half + 4, hy - half + 4, 3, top)])
    else:
        vents = [_layers([(6, 4.5, 2, 0), (6, 4.5, 2, t + 5), (5, 3.5, 1.5, t + 6)]).translate((x, y, 0)) for x in (-0.33 * w, 0.33 * w) for y in (-0.25 * d, 0.25 * d)]
        return _union([plate, *vents])
    return body ^ _slab(hx, hy, r, -1, 99)


def _stand(top: float, gap: float) -> tuple[m3.Manifold, m3.Manifold]:
    """The block on a roof that holds a topper, and the slot in it."""
    return _layers([(17, 9, 4, 0), (17, 9, 4, 1), (12, 5.5, 3, top)]), _slot(gap).translate((0, 0, top))


def _slot(gap: float) -> m3.Manifold:
    x, y = TONGUE / 2 + gap, PLATE / 2 + gap
    return _box(-x, -y, -TONGUE_DEPTH - 0.5, x, y, 1)


def roadhouse(p: dict) -> Module:
    length, width, lanes, island, clear = p["length"], p["width"], int(p["lanes"]), p["island"], p["clear_height"]
    upstairs, text, decor = int(p["upstairs"]), str(p["sign"]).strip().upper(), p["decor"]
    hall, half = p["building"] == "hall", (lanes * width + (lanes + 1) * island) / 2
    sides = {"none": (), "left": (1,), "right": (-1,), "both": (1, -1)}[p["side_roads"]]
    if sides and length < width + 56:
        raise ParameterError("length", f"With side roads this building must be at least {math.ceil(width + 56)} mm long.")
    shoulder = clear - (width / 2 - DOOR_TOP)  # where a door starts to slope
    if hall and shoulder < ISLAND + 2:
        need = math.ceil(width / 2 - DOOR_TOP + ISLAND + 2)
        raise ParameterError("clear_height", f"Doors {width:g} mm wide must be at least {need} mm high to print without supports.")
    corner = min(CORNER, island - 3)
    name = _letters(text, length - 2 * INSET - 2 * corner + 2) if text else None

    # Everything is built around the middle and moved into place at the end.
    long, pitch = length / 2, width + island
    centres = [(i - (lanes - 1) / 2) * pitch for i in range(lanes)]
    ground, ceiling = BASE + ISLAND, BASE + clear
    top = ceiling + SIGN_BAND + upstairs * STOREY
    ports = []
    for i, y in enumerate(centres, 1):
        n = str(i) if i > 1 else ""
        ports += [Port(f"a{n}", "both", 0, y, 180, 0), Port(f"b{n}", "both", length, y, 0, 0)]
    for side in sides:
        ports.append(Port("left" if side > 0 else "right", "both", long, side * half, 90 * side % 360, 0))
    posts = [] if hall else [(x, -half + island / 2 + i * pitch) for x in (11 - long, long - 11) for i in range(lanes + 1)]
    wx, wy, wr = long - INSET, half - INSET, corner - INSET  # outside of the walls
    cx, cy = long - 1, half - 1  # of a canopy
    size = min(1.5, max(1, length / 100))  # of the topper
    place = lambda m: m.translate((long, 0, 0))

    def free(start: float, end: float, pitch: float, side: int) -> list[float]:
        """Places along an island that leave its side road open."""
        if side not in sides:
            return _spread(start, end, pitch)
        gap = width / 2 + 5
        return _spread(start, -gap, pitch) + _spread(gap, end, pitch)

    def raised(shape: m3.CrossSection, turn: int, wall: float, out: float = RELIEF) -> m3.Manifold:
        """A shape on a wall: turn 0 is the front, 90 the far end, 180 the back."""
        return m3.Manifold.extrude(shape, out + 0.3).rotate((90, 0, 0)).translate((0, 0.3 - wall, 0)).rotate((0, 0, turn))

    def equipment() -> list[m3.Manifold]:
        out, z = [], ground - 1
        # On the island between two lanes, or else on both outer ones, inside the walls.
        rows = [(0, 0)] if lanes == 2 else [(s, s * (half - island + (island - INSET - WALL) / 2)) for s in (1, -1)]
        add = lambda m, x, y: out.append(m.translate((x, y, z)))
        end = long - 19
        for side, y in rows:
            if p["equipment"] == "pumps":
                for x in free(-end, end, 22, side):
                    add(_slab(4.5, 3.5, 2, 0, 3), x, y)
                    add(_layers([(3.6, 2.8, 1.8, 0), (3.6, 2.8, 1.8, 13), (2, 1.6, 1.5, 15)]), x, y)
                    ball = [(0.9, 0.9, 0.9, 14.5)] + [(3.2 * math.cos(math.radians(a)),) * 3 + (18.5 + 3.2 * math.sin(math.radians(a)),) for a in (-45, -20, 0, 20, 40, 60, 80)]
                    add(_layers(ball), x, y)
            elif p["equipment"] == "brushes":
                star = m3.CrossSection([_drawn(["star", 0, 0, 4, 2.6, 9])])
                for x in free(-end, end, 18, side):
                    add(m3.Manifold.extrude(star, 24, 12, 80), x, y)
                    add(m3.Manifold.cylinder(27, 1.5, 1.5, 16), x, y)
            elif p["equipment"] == "booths":
                for x in free(-end, end, 40, side):
                    add(_slab(7, 3.5, 3, 0, 15), x, y)
                    add(_layers([(7, 3.5, 3, 14.5), (8, 4.5, 4, 15.5), (8, 4.5, 4, 17), (6.5, 3.5, 3, 19.5), (4, 2, 1.5, 21)]), x, y)
            elif p["equipment"] == "tires":
                for i, x in enumerate(free(-end, end, 20, side)):
                    tire = _layers([(3, 3, 3, 0), (4, 4, 4, 1), (4, 4, 4, 2.6), (3, 3, 3, 3.6)])
                    for k in range(4 + i % 2):
                        add(tire.translate((0, 0, 3.4 * k)), x, y)
        return out

    def base(gap: float) -> list[tuple[str, m3.Manifold]]:
        solid = [_box(-long, -half, 0, long, half, BASE)]
        solid += [_box(-long, -half + i * pitch, 0, long, -half + i * pitch + island, ground) for i in range(lanes + 1)]
        cuts = []
        for side in sides:
            inner, outer = side * centres[-1], side * (half + 1)
            cuts.append(_box(-width / 2, min(inner, outer), BASE, width / 2, max(inner, outer), 50))
        if hall:
            ring = _slab(wx + gap, wy + gap, wr + gap, ground - GROOVE, 50)
            cuts.append(ring - _slab(wx - WALL - gap, wy - WALL - gap, wr - WALL - gap, 0, 60))
        # Arrows in the road, between the wheels.
        arrow = [(-6, -7), (-1, -7), (5, 0), (-1, 7), (-6, 7), (0, 0)]
        spots = [x for x in _spread(18 - long, long - 18, 30) if not sides or abs(x) > width / 2]
        cuts += [m3.Manifold.extrude(m3.CrossSection([arrow]), 3).translate((x, y, BASE - 0.6)) for x in spots for y in centres]
        # Round corners, and a soft edge along the top.
        outside = _layers([(long, half, corner, 0), (long, half, corner, ground - 1.2), (long - 1.2, half - 1.2, corner - 1.2, ground)])
        out = [("plot", (_union(solid) ^ outside) - _union(cuts))]
        if posts:
            low = ground - 1
            foot = min(6.0, island / 2 - 1)
            shapes = []
            for x, y in posts:
                shapes += [m3.Manifold.cylinder(ceiling - low, POST / 2, POST / 2, 32).translate((x, y, low)), m3.Manifold.cylinder(foot, foot, POST / 2, 32).translate((x, y, low)),
                           _box(x - PEG / 2, y - PEG / 2, low, x + PEG / 2, y + PEG / 2, ceiling + PEG_HEIGHT)]  # fmt: skip
            out.append(("posts", _union(shapes)))
        if things := equipment():
            out.append(("pumps", _union(things)))
        return out

    def named(z: float, wall: float) -> list[tuple[str, m3.Manifold]]:
        """The name on both long sides, each on a rounded panel."""
        if name is None:
            return []
        shape, wide = name
        panel = m3.CrossSection([_round(-wide / 2 - 3, -6.3, wide / 2 + 3, 6.3, 6.2)])
        up = lambda m: m.translate((0, 0, z))
        return [("panel", up(_union([raised(panel, t, wall) for t in (0, 180)]))), ("letters", up(_union([raised(shape, t, wall, 2 * RELIEF) for t in (0, 180)])))]

    def pattern(span: float, z: float, tall: float) -> m3.CrossSection | None:
        """The chosen decoration, repeated along a wall."""
        if decor not in ART["decor"] or tall < 5:
            return None
        art = ART["decor"][decor]
        n = max(1, math.floor(span / art["pitch"] + 0.5))
        sx, sy = span / n / art["pitch"], min(1, tall / 13)
        return _flat([[(-span / 2 + (i * art["pitch"] + x) * sx, z + y * sy) for x, y in _drawn(s)] for i in range(n) for s in art["shapes"]])

    def building() -> list[tuple[str, m3.Manifold]]:
        low, style = ground - GROOVE, p["windows"]
        shell = _slab(wx, wy, wr, low, top) - _slab(wx - WALL, wy - WALL, wr - WALL, 0, top + 1)
        # The cornice grows out at 45 degrees, so it prints without supports.
        cornice = _layers([(wx - 0.1, wy - 0.1, wr, top - 5), (wx + FLARE, wy + FLARE, wr + FLARE, top - 3.3), (wx + FLARE, wy + FLARE, wr + FLARE, top)])
        trim = [cornice - _slab(wx - 0.3, wy - 0.3, wr - 0.3, 0, top + 1)]
        if p["crest"] != "none":
            span = wx - wr
            edge = _curve([(-span + 2 * span * k[0], top + k[1], *k[2:]) for k in ART["crests"][p["crest"]]])[::-1]
            trim += [_along_y(edge, *sorted((s * (wy - STEP), s * (wy + FLARE)))) for s in (1, -1)]
        holes, frames = [], []
        floors = [ceiling + SIGN_BAND + (i + 0.5) * STOREY - 4 for i in range(upstairs)]
        sill = min(ground + 7 + (clear - ISLAND) / 2, ceiling - 10)
        for turn, wall, reach, side in ((0, wy, wx, -1), (180, wy, wx, 1), (90, wx, wy, 0), (270, wx, wy, 0)):
            doors = ([0] if side in sides else []) if side else centres
            panes = [(u, z) for z in floors for u in _spread(5 - reach, reach - 5, 20)]
            if side:
                panes += [(u, sill) for u in free(5 - reach, reach - 5, 20, side)]
            open_ = [_door(u, width, ceiling) for u in doors] + [_window(u, z, style) for u, z in panes]
            if not open_:
                continue
            around = [_door(u, width, ceiling, 2.5) for u in doors] + [_window(u, z, style, 1.4) for u, z in panes]
            frames.append(raised(_flat(around), turn, wall))
            holes.append(m3.Manifold.extrude(_flat(open_), WALL + 3).rotate((90, 0, 0)).translate((0, WALL + 1 - wall, 0)).rotate((0, 0, turn)))
        bands = []
        if decor == "stripes":
            core = _slab(wx - 0.3, wy - 0.3, wr - 0.3, 0, top)
            bands = [_slab(wx + RELIEF, wy + RELIEF, wr + RELIEF, z, z + tall) - core for z, tall in ((ground + 1.5, 4), (ground + 7, 1.6))]
        elif (shape := pattern(2 * (wx - wr), ground + 0.5, sill - ground - 11.5)) is not None:
            bands = [raised(shape, turn, wy) for turn in (0, 180)]
        below = _box(-2 * long, -2 * half, 0, 2 * long, 2 * half, ground + 0.3)  # where the walls stand in the groove
        holes_ = _union(holes)
        step = _slab(wx - STEP, wy - STEP, wr - STEP, top - STEP_DEPTH, top + 99)
        out = [("building", shell - _union([step, holes_])), ("trim", _union([*trim, *frames]) - _union([step, holes_, below]))]
        if bands:
            out.append(("decor", _union(bands) - _union([holes_, below])))
        return out

    def topper(z: float) -> list[tuple[str, m3.Manifold]]:
        """Standing in its slot, whose rim is at z."""
        if p["topper"] == "none":
            return []
        return [(color, m.rotate((90, 0, 0)).translate((0, PLATE / 2, z))) for color, m in _topper(p["topper"], size)]

    def lid(gap: float) -> tuple[list[tuple[str, m3.Manifold]], float]:
        """The roof or canopy as printed, one body per colour, and where its topper stands."""
        figure = p["topper"] != "none"
        if hall:
            e = STEP + gap
            hx, hy, r = wx - e, wy - e, wr - e
            roof = _roof(p["roof"], 2 * hx, 2 * hy, r)
            out, high = [], roof.bounding_box()[5]
            stand, cut = _stand(max(11, high + 3), gap)
            if p["roof"] not in ("sawtooth", "flat"):
                stripes = _union([_box(-99, y - 2.5, STEP_DEPTH, 99, y + 2.5, 99) for y in (-4.5, 4.5)])
                out = [("trim", (roof.translate((0, 0, 0.8)) ^ stripes) - cut if figure else roof.translate((0, 0, 0.8)) ^ stripes)]
            if figure:
                roof = (roof + stand) - cut
            return [("roof", roof), *out], max(11, high + 3)
        s = PEG / 2 + gap
        shell = _layers([(cx - 3, cy - 3, corner - 3, 0), (cx, cy, corner, 3), (cx, cy, corner, CANOPY)]) - _layers([(cx - 4, cy - 4, corner - 4, 2.4), (cx - 1.8, cy - 1.8, corner - 1.8, 4.6), (cx - 1.8, cy - 1.8, corner - 1.8, CANOPY + 1)])
        solid = [shell, *(m3.Manifold.cylinder(CANOPY - 1, POST / 2 + 0.6, POST / 2 + 0.6, 32).translate((a, b, 1)) for a, b in posts)]
        cuts = [_box(a - s, b - s, CANOPY - SOCKET, a + s, b + s, CANOPY + 1) for a, b in posts]
        if figure:
            solid.append(_slab(TONGUE / 2 + 3, PLATE / 2 + 3, 3, 0.5, TONGUE_DEPTH + 2.5))
            cuts.append(_slot(gap).rotate((180, 0, 0)))
        # Two racing stripes, sunk into the top. They are narrow enough to print over thin air.
        for y in (-4.5, 4.5):
            for a, b in ((corner - cx, -TONGUE / 2 - 6), (TONGUE / 2 + 6, cx - corner)) if figure else ((corner - cx, cx - corner),):
                if b - a > 8:
                    cuts.append(m3.Manifold.extrude(m3.CrossSection([_round(a, y - 2.5, b, y + 2.5, 2.4)]), 1.6).translate((0, 0, -1)))
        solid = _union(solid) - _union(cuts)
        core = _slab(cx - 0.3, cy - 0.3, corner - 0.3, 0, CANOPY + 1)
        bands = [_slab(cx + RELIEF, cy + RELIEF, corner + RELIEF, z, z + 1.6) - core for z in (3, CANOPY - 1.6)]
        if decor == "stripes":
            bands.append(_slab(cx + RELIEF, cy + RELIEF, corner + RELIEF, 7, 11) - core)
        elif (shape := pattern(2 * (cy - corner), 2.2 - CANOPY, CANOPY - 6.5)) is not None:
            bands += [raised(shape, turn, cx).rotate((180, 0, 0)) for turn in (90, 270)]
        return [("canopy", solid), ("trim", _union(bands))], 0

    lift = top - STEP_DEPTH if hall else ceiling + CANOPY

    def stood(m: m3.Manifold) -> m3.Manifold:
        """From the print bed to its place. A canopy is turned over, back to front, which the posts don't mind."""
        return place((m if hall else m.rotate((180, 0, 0))).translate((0, 0, lift)))

    sign_at = (ceiling + SIGN_HEIGHT, wy) if hall else (ceiling + 7.2, cy)

    def parts(gap: float) -> list[Item]:
        out = [Item(" base", "", place(_union([s for _, s in base(gap)])))]
        bodies, seat = lid(gap)
        flat = _union([s for _, s in bodies])
        letters = [s for _, s in named(*sign_at)]
        if hall:
            out.append(Item(" building", "building", place(_union([*(s for _, s in building()), *letters]))))
            out.append(Item(" roof", "roof", stood(flat), flat))
        else:
            if letters:
                flat = _union([flat, *(s.translate((0, 0, -lift)).rotate((180, 0, 0)) for s in letters)])
            out.append(Item(" canopy", "canopy", stood(flat), flat))
        if figure := topper(lift + seat):
            out.append(Item(" topper", "topper", place(_union([s for _, s in figure])), _union([s for _, s in _topper(p["topper"], size)])))
        return out

    def preview() -> list[tuple[str, m3.Manifold]]:
        bodies, seat = lid(NOMINAL_GAP)
        rest = [*base(NOMINAL_GAP), *(building() if hall else []), *named(*sign_at), *topper(lift + seat)]
        return [(tone, place(s)) for tone, s in rest] + [(tone, stood(s)) for tone, s in bodies]

    # A round shoulder takes a little of the door's corner.
    info = {"tunnel_side": shoulder - 2, "tunnel_height": clear} if hall else {"canopy_height": clear}
    return Module(p, ports, length, lambda *_: _union([i.solid for i in parts(NOMINAL_GAP)]), "nowhere", info=info, parts=parts, preview=preview, one_base=True)
