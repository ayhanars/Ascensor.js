"""Buildings that stand over the road: cars drive in at one end and out at the other.

A base carries one or two lanes between raised islands. Every lane is a track
with a normal joint at both ends, and roads can also come in from the sides. On
the islands stands either a hall (walls and a roof) or an open canopy.

Everything prints flat without supports and goes together by hand:
- base: the lanes, with a groove in the islands for the walls, or with posts;
- building: walls only, standing up; the doors are cut right through it;
- roof: drops onto a step inside the top of the walls;
- canopy: prints upside down and sits on the pegs of the posts.
Names are raised letters on the walls or the canopy, so there is no loose sign.

Coordinates: lanes run along +X, and y = 0 is the middle of the building.
"""

import json
import math
from pathlib import Path

import manifold3d as m3
import numpy as np

from .errors import ParameterError
from .generators import BASE, Item, Module, Port

FONT = json.loads((Path(__file__).parent / "font.json").read_text())
NOMINAL_GAP = 0.2  # for the preview, which doesn't know the fit setting

ISLAND = 8.0  # height over the road
INSET, WALL = 3.0, 2.0
GROOVE = 4.0
STEP, STEP_DEPTH = 1.0, 2.0  # inside the top of the walls, for the roof
SIGN_BAND = 14.0
STOREY = 34.0
DOOR_TOP = 10.0  # half-width of the flat top of a door; the rest slopes at 45 degrees
POST, PEG, PEG_HEIGHT, SOCKET = 8.0, 5.0, 4.5, 5.0
CANOPY = 13.0
LETTER = 0.6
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


def _door(u: float, width: float, top: float) -> list:
    h, c = width / 2, width / 2 - DOOR_TOP
    return [(u - h, 0), (u + h, 0), (u + h, top - c), (u + DOOR_TOP, top), (u - DOOR_TOP, top), (u - h, top - c)]


def _window(u: float, z: float, style: str) -> list:
    if style == "round":
        return [(u + 6 * math.cos(math.radians(a)), z + 6 * math.sin(math.radians(a))) for a in np.arange(0, 360, 22.5)]
    if style == "tall":
        return [(u - 4, z - 9), (u + 4, z - 9), (u + 4, z + 6), (u + 1, z + 9), (u - 1, z + 9), (u - 4, z + 6)]
    return [(u - 5, z - 6), (u + 5, z - 6), (u + 5, z + 6), (u - 5, z + 6)]


def _spread(start: float, end: float, pitch: float) -> list[float]:
    """Evenly spaced centres, at least `pitch` apart; none if there is no room."""
    n = math.floor((end - start) / pitch + 1e-9)
    return [start + (end - start) * (i + 0.5) / n for i in range(n)]


def _letters(text: str, room: float) -> m3.Manifold:
    """Raised letters standing on the plane y = 0, read from -Y, centred on the origin."""
    for c in text:
        if c not in FONT:
            raise ParameterError("sign", "Signs can use A to Z, 0 to 9, spaces and & - . ! '")
    pixel = min(PIXEL_MAX, room / (6 * len(text) - 1))
    if pixel < PIXEL_MIN:
        raise ParameterError("sign", f"This sign has room for {math.floor((room / PIXEL_MIN + 1) / 6)} letters. Use a shorter name or a longer building.")
    bars, e = [], 0.05  # a little overlap, so that corners never just touch
    left = -(6 * len(text) - 1) * pixel / 2
    for i, c in enumerate(text):
        for row, bits in enumerate(FONT[c]):
            col = 0
            while col < 5:
                end = col
                while end < 5 and bits[end] == "#":
                    end += 1
                if end > col:
                    x, z = left + (6 * i + col) * pixel, (2.5 - row) * pixel
                    bars.append(_box(x - e, -LETTER, z - e, x + (end - col) * pixel + e, 0.3, z + pixel + e))
                col = end + 1
    return _union(bars)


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


def roadhouse(p: dict) -> Module:
    length, width, lanes, island, clear = p["length"], p["width"], int(p["lanes"]), p["island"], p["clear_height"]
    upstairs, text = int(p["upstairs"]), str(p["sign"]).strip().upper()
    hall, half = p["building"] == "hall", (lanes * width + (lanes + 1) * island) / 2
    sides = {"none": (), "left": (1,), "right": (-1,), "both": (1, -1)}[p["side_roads"]]
    if sides and length < width + 56:
        raise ParameterError("length", f"With side roads this building must be at least {math.ceil(width + 56)} mm long.")
    shoulder = clear - (width / 2 - DOOR_TOP)  # where a door starts to slope
    if hall and shoulder < ISLAND + 2:
        need = math.ceil(width / 2 - DOOR_TOP + ISLAND + 2)
        raise ParameterError("clear_height", f"Doors {width:g} mm wide must be at least {need} mm high to print without supports.")
    name = _letters(text, length - 2 * INSET - 10) if text else None

    mid, pitch = length / 2, width + island
    centres = [(i - (lanes - 1) / 2) * pitch for i in range(lanes)]
    ceiling = BASE + clear
    top = ceiling + SIGN_BAND + upstairs * STOREY
    ports = []
    for i, y in enumerate(centres, 1):
        n = str(i) if i > 1 else ""
        ports += [Port(f"a{n}", "both", 0, y, 180, 0), Port(f"b{n}", "both", length, y, 0, 0)]
    for side in sides:
        ports.append(Port("left" if side > 0 else "right", "both", mid, side * half, 90 * side % 360, 0))
    posts = [] if hall else [(x, -half + island / 2 + i * pitch) for x in (9, length - 9) for i in range(lanes + 1)]
    x0, x1, y1 = INSET, length - INSET, half - INSET

    def free(start: float, end: float, pitch: float, side: int) -> list[float]:
        """Places along an island that leave its side road open."""
        if side not in sides:
            return _spread(start, end, pitch)
        gap = width / 2 + 5
        return _spread(start, mid - gap, pitch) + _spread(mid + gap, end, pitch)

    def equipment() -> list[m3.Manifold]:
        out, z = [], BASE + ISLAND - 1
        # On the island between two lanes, or else on both outer ones, inside the walls.
        rows = [(0, 0)] if lanes == 2 else [(s, s * (half - island + (island - INSET - WALL) / 2)) for s in (1, -1)]
        for side, y in rows:
            if p["equipment"] == "pumps":
                for x in free(18, length - 18, 22, side):
                    out += [_box(x - 4, y - 3, z, x + 4, y + 3, z + 5), _box(x - 3.5, y - 2.5, z, x + 3.5, y + 2.5, z + 17)]
            elif p["equipment"] == "brushes":
                out += [m3.Manifold.cylinder(24, 4, 4, 24).translate((x, y, z)) for x in free(18, length - 18, 20, side)]
            elif p["equipment"] == "booths":
                for x in free(18, length - 18, 40, side):
                    out += [_box(x - 7, y - 3.5, z, x + 7, y + 3.5, z + 18), _box(x - 8, y - 4, z + 18, x + 8, y + 4, z + 20)]
        return out

    def base(gap: float) -> list[tuple[str, m3.Manifold]]:
        solid = [_box(0, -half, 0, length, half, BASE)]
        solid += [_box(0, -half + i * pitch, 0, length, -half + i * pitch + island, BASE + ISLAND) for i in range(lanes + 1)]
        cuts = []
        for side in sides:
            inner, outer = side * centres[-1], side * (half + 1)
            cuts.append(_box(mid - width / 2, min(inner, outer), BASE, mid + width / 2, max(inner, outer), 50))
        if hall:
            ring = _box(x0 - gap, -y1 - gap, BASE + ISLAND - GROOVE, x1 + gap, y1 + gap, 50)
            cuts.append(ring - _box(x0 + WALL + gap, -y1 + WALL + gap, 0, x1 - WALL - gap, y1 - WALL - gap, 60))
        solid = _union(solid)
        out = [("plot", solid - _union(cuts) if cuts else solid)]
        if posts:
            low = BASE + ISLAND - 1
            square = lambda x, y, s, z: _box(x - s / 2, y - s / 2, low, x + s / 2, y + s / 2, z)
            out.append(("posts", _union([square(x, y, s, z) for x, y in posts for s, z in ((POST, ceiling), (PEG, ceiling + PEG_HEIGHT))])))
        if things := equipment():
            out.append(("pumps", _union(things)))
        return out

    def named(z: float, y: float) -> list[m3.Manifold]:
        """The name on both long sides."""
        if name is None:
            return []
        front = name.translate((mid, -y, z))
        return [front, name.rotate((0, 0, 180)).translate((mid, y, z))]

    def building(gap: float) -> m3.Manifold:
        shell = _box(x0, -y1, BASE + ISLAND - GROOVE, x1, y1, top) - _box(x0 + WALL, -y1 + WALL, 0, x1 - WALL, y1 - WALL, top + 1)
        cuts = [_box(x0 + STEP, -y1 + STEP, top - STEP_DEPTH, x1 - STEP, y1 - STEP, top + 1)]
        cuts += [_along_x(_door(y, width, ceiling), -1, length + 1) for y in centres]
        style = p["windows"]
        for side in (1, -1):
            through = lambda points: cuts.append(_along_y(points, *sorted((side * (y1 - WALL - 1), side * (y1 + 1)))))
            if side in sides:
                through(_door(mid, width, ceiling))
            for x in free(x0 + 5, x1 - 5, 20, side):
                through(_window(x, BASE + ISLAND + 2 + (clear - ISLAND) / 2, style))
            for i in range(upstairs):
                for x in _spread(x0 + 5, x1 - 5, 20):
                    through(_window(x, ceiling + SIGN_BAND + (i + 0.5) * STOREY - 2, style))
        for i in range(upstairs):
            for y in _spread(5 - y1, y1 - 5, 20):
                cuts.append(_along_x(_window(y, ceiling + SIGN_BAND + (i + 0.5) * STOREY - 2, style), -1, length + 1))
        return shell - _union(cuts)

    def lid(gap: float) -> tuple[m3.Manifold, m3.Manifold]:
        """The roof or canopy: as assembled, and as printed."""
        if hall:
            e = STEP + gap
            flat = _roof(p["roof"], x1 - x0 - 2 * e, 2 * y1 - 2 * e)
            return flat.translate((x0 + e, -y1 + e, top - STEP_DEPTH)), flat
        y, s = half - 1, PEG / 2 + gap
        plate = _box(1, -y, 0, length - 1, y, CANOPY) - _box(2.8, 1.8 - y, 2.4, length - 2.8, y - 1.8, CANOPY + 1)
        bosses = [_box(a - POST / 2, b - POST / 2, 1, a + POST / 2, b + POST / 2, CANOPY) for a, b in posts]
        sockets = [_box(a - s, b - s, CANOPY - SOCKET, a + s, b + s, CANOPY + 1) for a, b in posts]
        flat = _union([plate, *bosses]) - _union(sockets)
        # Turned over about the long axis: back to front, which the posts don't mind.
        return flat.rotate((180, 0, 0)).translate((0, 0, ceiling + CANOPY)), flat

    sign_at = (ceiling + SIGN_BAND / 2, y1) if hall else (ceiling + CANOPY / 2, half - 1)

    def parts(gap: float) -> list[Item]:
        out = [Item(" base", "", _union([s for _, s in base(gap)]))]
        solid, flat = lid(gap)
        letters = named(*sign_at)
        if hall:
            out.append(Item(" building", "building", _union([building(gap), *letters])))
            out.append(Item(" roof", "roof", solid, flat))
        else:
            back = [s.translate((0, 0, -ceiling - CANOPY)).rotate((180, 0, 0)) for s in letters]
            out.append(Item(" canopy", "canopy", _union([solid, *letters]), _union([flat, *back])))
        return out

    def preview() -> list[tuple[str, m3.Manifold]]:
        out = base(NOMINAL_GAP)
        if hall:
            out.append(("building", building(NOMINAL_GAP)))
        out.append(("roof" if hall else "canopy", lid(NOMINAL_GAP)[0]))
        return out + [("letters", s) for s in named(*sign_at)]

    info = {"tunnel_side": shoulder, "tunnel_height": clear} if hall else {"canopy_height": clear}
    return Module(p, ports, length, lambda *_: _union([i.solid for i in parts(NOMINAL_GAP)]), "nowhere", info=info, parts=parts, preview=preview)
