"""Buildings in the shape of one giant thing: cars drive through a burger, an
engine between two tires, a hydrant, a wave, a pair of pumps or traffic lights.

Every part has one colour, or a second one that starts at a certain height, so
nothing has to be painted. Everything prints without supports and goes together
by hand: feet drop into slots in the base, parts sit on pegs, and what slides
in from the side is held by the part above it.

Coordinates while building: lanes run along +X, the middle of the building is
the origin, the road is at BASE and the islands beside it at GROUND.
The lettering is Lilita One (LILITA-OFL.txt), stored in letters.json.
"""

import json
import math
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import manifold3d as m3
import numpy as np

from .errors import ParameterError
from .generators import BASE, Item, Module, Port
from .roadhouse import NOMINAL_GAP, _along_x, _along_y, _box, _curve, _flat, _round, _union

LETTERS = json.loads((Path(__file__).parent / "letters.json").read_text())
LONG = 60.0  # half the length of every building
GROUND = BASE + 8
FOOT = 5.0  # depth of the slots in the base
FLOOR = GROUND - FOOT
CURB = 2.0  # left of an island between the road and a slot
FLAT_TOP = 6.0  # half-width of a tunnel where its 45 degree slopes end
PEG, PEG_HIGH = 4.0, 5.0
HALF_SIGN, TONGUE, TONGUE_DEPTH = 4.0, 9.7, 8.0  # two signs stand back to back in one slot
PINK = "#ff4fa0"
WHITE, CREAM, DARK, CHROME = "#ffffff", "#fff1cf", "#1b2027", "#ccd3db"

Body = tuple[str, m3.Manifold]


@dataclass(frozen=True)
class Part:
    role: str
    bodies: list[Body]  # as assembled, by colour
    lay: Callable[[m3.Manifold], m3.Manifold] = lambda m: m  # turns it the way it prints
    comes: tuple[float, float, float] = (0, 0, 1)  # the side it goes in from, after the parts before it


# ------------------------------------------------------------------- shapes


def _turned(points: list, n: int = 64) -> m3.Manifold:
    """An outline of (radius, height), turned around the Z axis."""
    return m3.Manifold.revolve(m3.CrossSection([points]), n)


def _up(shape, height: float, z: float = 0) -> m3.Manifold:
    return m3.Manifold.extrude(shape if isinstance(shape, m3.CrossSection) else m3.CrossSection([shape]), height).translate((0, 0, z))


def _stack(levels: list) -> m3.Manifold:
    """The hull of round rectangles: (half x, half y, radius, z)."""
    rings = [(x, y, z) for hx, hy, r, z in levels for k in range(4) for x, y in _corner(hx, hy, r, k)]
    return m3.Manifold.hull_points(np.array(rings, dtype=float))


def _corner(hx: float, hy: float, r: float, k: int) -> list:
    cx, cy = (hx - r) * (1 if k in (0, 3) else -1), (hy - r) * (1 if k < 2 else -1)
    return [(cx + r * math.cos(math.radians(90 * k + 7.5 * i)), cy + r * math.sin(math.radians(90 * k + 7.5 * i))) for i in range(13)]


def _soft(shape: m3.CrossSection, height: float, r: float, z: float = 0) -> m3.Manifold:
    """Extruded, with a round upper edge."""
    out = []
    for k in range(7):
        a = math.radians(15 * k)
        inset = r * (1 - math.cos(a))
        level = shape.offset(-inset, m3.JoinType.Round, 2, 24) if k else shape
        if not level.is_empty():
            out.append(m3.Manifold.extrude(level, height - r + r * math.sin(a)))
    return _union(out).translate((0, 0, z))


def _circle(r: float, n: int = 48, x: float = 0, y: float = 0) -> list:
    return [(x + r * math.cos(2 * math.pi * k / n), y + r * math.sin(2 * math.pi * k / n)) for k in range(n)]


def _peg(x: float, y: float, z: float, high: float = PEG_HIGH) -> m3.Manifold:
    return _turned([(0, -1), (PEG, -1), (PEG, high - 0.8), (PEG - 0.8, high), (0, high)], 32).translate((x, y, z))


def _hole(x: float, y: float, z: float, gap: float, deep: float = PEG_HIGH + 0.5) -> m3.Manifold:
    return m3.Manifold.cylinder(deep + 1, PEG + gap, PEG + gap, 32).translate((x, y, z - 1))


def _spun(m: m3.Manifold, n: int, start: float = 0) -> m3.Manifold:
    return _union([m.rotate((0, 0, start + 360 * k / n)) for k in range(n)])


def _letters(text: str, high: float, room: float, field: str = "sign") -> tuple[m3.CrossSection, list[float]]:
    """A name on a baseline, centred on x = 0, and the middles of marks that float, like a dash."""
    for c in text:
        if c != " " and c not in LETTERS:
            raise ParameterError(field, "Signs can use letters, numbers, spaces and & - . ! '")
    wide = sum(LETTERS[c]["w"] if c != " " else 0.36 for c in text)
    high = min(high, room / (wide + 0.12))
    if high < 9:
        raise ParameterError(field, f"This name is too long for the sign. Use about {max(1, math.floor(len(text) * high / 9))} letters.")
    x, lines, loose = -wide / 2, [], []
    for c in text:
        if c == " ":
            x += 0.36
            continue
        for line in LETTERS[c]["lines"]:
            lines.append([((x + a + 0.12 * (b - 0.5)) * high, b * high) for a, b in line])
        if c in "-'":
            loose.append((x + LETTERS[c]["w"] / 2) * high)
        x += LETTERS[c]["w"]
    return m3.CrossSection(lines), loose


def _sign(text: str, high: float, room: float, tone: str = "main") -> list[Body]:
    """One of two signs, on its back with the tongue towards -y; y = 0 is where it leaves the slot."""
    shape, loose = _letters(text, high, room - 7)
    shape = shape.translate((0, 3.6))
    x0, y0, x1, y1 = shape.bounds()
    half = max(TONGUE, (x1 - x0) / 2)
    bar = [_round((x0 + x1) / 2 - half, 0.4, (x0 + x1) / 2 + half, 7, 2), _round(-TONGUE, -TONGUE_DEPTH, TONGUE, 6, 1)]
    bar += [_round(x - 2.5, 1, x + 2.5, (y0 + y1) / 2, 1) for x in loose]
    # Close the gaps between the letters, so that it is one piece.
    back = shape.offset(5.2, m3.JoinType.Round, 2, 24).offset(-2, m3.JoinType.Round, 2, 24) ^ m3.CrossSection([[(-200, 0.4), (200, 0.4), (200, 200), (-200, 200)]])
    back = (back + _flat(bar)).simplify(0.02)
    return [(tone, m3.Manifold.extrude(back, HALF_SIGN)), (WHITE, _soft(shape, 3.5, 1.2, HALF_SIGN - 0.5))]


def _signs(p: dict, high: float, room: float, y: float, z: float, tone: str = "main") -> list[Part]:
    """The name on top of a building, to be read from both sides."""
    text = _name(p)
    if not text:
        return []
    flat = _sign(text, high, room, tone)
    out = []
    for turn in (0, 180):
        put = lambda m, turn=turn: m.rotate((90, 0, 0)).rotate((0, 0, turn)).translate((0, y, z))
        back = lambda m, turn=turn: m.translate((0, -y, -z)).rotate((0, 0, -turn)).rotate((-90, 0, 0))
        out.append(Part("sign", [(c, put(s)) for c, s in flat], back))
    return out


def _sign_slot(y: float, z: float, gap: float, room: float = 0) -> m3.Manifold:
    """For two signs. `room` is how wide the top of the slot is cut free."""
    t = HALF_SIGN + gap
    slot = _box(-TONGUE - gap, y - t, z - TONGUE_DEPTH - 0.4, TONGUE + gap, y + t, z + 60)
    return slot + _box(-room, y - t, z, room, y + t, z + 60) if room else slot


def _name(p: dict) -> str:
    return " ".join(str(p.get("sign", "")).upper().split())


# --------------------------------------------------------------------- base


@dataclass(frozen=True)
class Plan:
    """Sizes that all buildings share."""

    width: float
    lanes: int
    island: float
    clear: float
    sides: tuple = ()
    corner: float = 14.0  # of the base

    @property
    def half(self) -> float:
        return (self.lanes * self.width + (self.lanes + 1) * self.island) / 2

    @property
    def pitch(self) -> float:
        return self.width + self.island

    @property
    def top(self) -> float:
        return BASE + self.clear

    @property
    def centres(self) -> list[float]:
        return [(i - (self.lanes - 1) / 2) * self.pitch for i in range(self.lanes)]

    @property
    def islands(self) -> list[float]:
        return [(i - self.lanes / 2) * self.pitch for i in range(self.lanes + 1)]

    def door(self, grow: float = 0) -> list:
        """A tunnel from the front, as wide as the road and the curbs: 45 degree slopes and a short flat top."""
        h, t = self.width / 2 + CURB + grow, self.top + grow
        low = t - (h - FLAT_TOP)
        bend = min(8.0, (low - GROUND) / 2)
        right = [(h, 0), (h, low - bend), (h - 0.12 * bend, low - 0.35 * bend), (h - 0.5 * bend, low + 0.3 * bend), (h - bend, low + bend), (FLAT_TOP, t)]
        return [*right, *((-x, y) for x, y in right[::-1])]

    def tunnels(self) -> m3.Manifold:
        out = [_along_x([(y + c, z) for y, z in self.door()], -99, 99) for c in self.centres]
        for side in self.sides:
            road = _along_y([(x, z) for x, z in self.door()], 0, 299)
            road = road.rotate((0, 0, 0 if side > 0 else 180)).translate((0, side * self.centres[-1], 0))
            out.append(road)
        return _union(out)

    def base(self, slots: list) -> m3.Manifold:
        half = self.half
        solid = [_box(-LONG, -half, 0, LONG, half, BASE)]
        solid += [_box(-LONG, y - self.island / 2, 0, LONG, y + self.island / 2, GROUND) for y in self.islands]
        cuts = list(slots)
        for side in self.sides:
            a, b = sorted((side * self.centres[-1], side * (half + 1)))
            cuts.append(_box(-self.width / 2, a, BASE, self.width / 2, b, 50))
        marks = [x for x in (-45, -15, 15, 45) if not self.sides or abs(x) > 30]
        cuts += [_box(x - 8, y - 1.5, BASE - 0.6, x + 8, y + 1.5, BASE + 1) for x in marks for y in self.centres]
        r = self.corner
        edge = _stack([(LONG, half, r, 0), (LONG, half, r, GROUND - 2.4), (LONG - 0.7, half - 0.7, r - 0.7, GROUND - 0.7), (LONG - 2.4, half - 2.4, r - 2.4, GROUND)])
        return (_union(solid) ^ edge) - _union(cuts)


def _feet(m: m3.Manifold, gap: float) -> m3.Manifold:
    """The slot for everything of a part that reaches into the base. Its feet go straight down."""
    return _up(m.slice(GROUND - 0.5).offset(gap, m3.JoinType.Miter, 2, 24), FOOT + 1, FLOOR)


# ---------------------------------------------------------------- buildings


def _burger(p: dict, at: Plan, gap: float) -> list[Part]:
    hx, hy, r = LONG - 4, at.half + 4, 42.0
    bun = "#f2a541"
    foot = _stack([(hx - 9, hy - 7, r - 7, FLOOR), (hx - 9, hy - 7, r - 7, GROUND)])
    z = at.top + 4
    low = _stack([(hx - 9, hy - 7, r - 7, GROUND), (hx - 3, hy - 2, r - 2, GROUND + 6), (hx, hy, r, GROUND + 13), (hx, hy, r, z - 7), (hx - 1, hy - 1, r - 1, z - 3), (hx - 3, hy - 3, r - 3, z)])
    low = (foot + low) - at.tunnels()
    spots, others = [(-30, 0), (30, 0)], [(0, -26), (0, 26)]
    thin, thick, slice_ = 4.2, 13.0, 3.0
    low = low + _union([_peg(x, y, z, thin + PEG_HIGH) for x, y in spots])

    def leaf(rx: float, ry: float, wave: float) -> list:
        out = []
        for k in range(288):
            a = 2 * math.pi * k / 288
            e = (abs(math.cos(a)) ** 2.8 + abs(math.sin(a)) ** 2.8) ** (-1 / 2.8) * (1 + wave * math.sin(13 * a))
            out.append((rx * e * math.cos(a), ry * e * math.sin(a)))
        return out

    # It prints with its wide side down.
    lettuce = _union([_up(leaf(hx - 3.5 + 0.9 * k, hy - 3.5 + 0.9 * k, 0.012 + 0.004 * k), thin - 0.6 * k, 0.6 * k) for k in range(7)]).translate((0, 0, z))
    lettuce = lettuce - _union([_hole(x, y, z, gap, 9) for x, y in spots])
    z += thin
    patty = _stack([(hx - 4, hy - 4, r - 4, z), (hx - 0.5, hy - 0.5, r, z + 3.5), (hx - 0.5, hy - 0.5, r, z + thick - 3.5), (hx - 4, hy - 4, r - 4, z + thick)])
    patty = (patty - _union([_hole(x, y, z, gap) for x, y in spots])) + _union([_peg(x, y, z + thick, slice_ + PEG_HIGH) for x, y in others])
    z += thick
    cheese = [_stack([(hx + 1.6, hy + 1.6, 10, z), (hx + 1.6, hy + 1.6, 10, z + slice_)])]
    for turn, reach, out in ((0, hx, hy), (180, hx, hy), (90, hy, hx), (270, hy, hx)):
        for u, w, d in ((-0.45, 9, 8), (0.05, 11, 11), (0.5, 8, 7)):
            drip = _curve([(-w, 0.5, 1), (w, 0.5, 1), (0.62 * w, -0.35 * d), (0.3 * w, -0.85 * d), (0, -d), (-0.3 * w, -0.85 * d), (-0.62 * w, -0.35 * d)])[::-1]
            cheese.append(_along_y([(u * reach + a, z + 0.5 + b) for a, b in drip], -out - 1.6, -out + 0.3).rotate((0, 0, turn)))
    cheese = _union(cheese) - _union([_hole(x, y, z, gap, 9) for x, y in others])
    z += slice_
    levels = [(hx - 4, hy - 4, r - 4, z), (hx, hy, r, z + 4)]
    for k in range(1, 11):
        a = math.radians(9 * k)
        inset = 38 * (1 - math.cos(a))
        levels.append((hx - inset, hy - inset, max(5, r - inset), z + 4 + 27 * math.sin(a)))
    dome = _stack(levels)
    crown = z + 31
    holes = [_hole(x, y, z, gap) for x, y in others]
    if _name(p):
        holes.append(_sign_slot(0, crown - 3, gap, 99))
    seeds = []
    for i in range(30):
        a, q = 2.39996 * i, 0.8 * math.sqrt((i + 0.5) / 30)
        x, y = hx * q * math.cos(a), hy * q * math.sin(a)
        if abs(y) < 9 and _name(p):
            continue
        seed = [(c * math.cos(1.7 * a) - s * math.sin(1.7 * a), c * math.sin(1.7 * a) + s * math.cos(1.7 * a), h) for h, f in ((-9, 1), (0, 1), (0.9, 0.8), (1.5, 0.35)) for c, s in ((4 * f * math.cos(math.pi * k / 8), 2.3 * f * math.sin(math.pi * k / 8)) for k in range(16))]
        level = (dome ^ _box(x - 0.5, y - 0.5, 0, x + 0.5, y + 0.5, 300)).bounding_box()[5]
        seeds.append(m3.Manifold.hull_points(np.array(seed)).translate((x, y, level)))
    bare = dome - _union(holes)
    over = lambda m: m.rotate((180, 0, 0))
    return [
        Part("bottom_bun", [(bun, low)]),
        Part("lettuce", [("#58c43a", lettuce)], over),
        Part("patty", [("#6b3414", patty)]),
        Part("cheese", [("#ffcf24", cheese)], over),
        Part("top_bun", [(bun, bare), (CREAM, _union(seeds) ^ _box(-999, -999, z + 1, 999, 999, 999))]),
        *_signs(p, 25, 104, 0, crown - 3),
    ]


def _bore(at: Plan) -> float:
    """Inside of a tire: clears the road, and the height asked for unless two tires side by side would touch."""
    wanted = max(math.hypot(at.width / 2 + 1, 14), math.hypot(at.width / 3, at.clear - 14)) + 3.2
    return wanted if at.lanes == 1 else min(wanted, at.pitch / 2 - 0.5)


def _engine(p: dict, at: Plan, gap: float) -> list[Part]:
    thick, back = 18.0, LONG - 20.5
    c = BASE + 14  # height of the wheels' middle
    hole = _bore(at)
    r = hole + 17
    keep = _box(-999, -999, FLOOR, 999, 999, 999)
    each = lambda make: _union([make.translate((y, c, 0)) for y in at.centres])  # lying down: x is across the road

    solid = _turned([(hole, 0), (r - 5, 0), (r - 1.5, 1.5), (r, 5), (r, thick - 5), (r - 1.5, thick - 1.5), (r - 5, thick), (hole, thick)], 96)
    n = round(r * 0.68)
    lug = _box(r - 3.2, -1.3, -1, r + 9, 1.3, thick / 2 - 1.6)
    cuts = [_spun(lug, n), _spun(lug.translate((0, 0, thick / 2 + 2.6)), n, 180 / n), _turned([(r - 2.4, thick / 2 - 1), (r + 9, thick / 2 - 1), (r + 9, thick / 2 + 1), (r - 2.4, thick / 2 + 1)], 96), _turned([(hole + 2, thick - 1.4), (r - 4.4, thick - 1.4), (r - 4.4, 99), (hole + 2, 99)], 96)]
    gone = _union([m3.Manifold.cylinder(99, hole, hole, 96).translate((y, c, -1)) for y in at.centres])
    tire = each(solid) - _union([gone, each(_union(cuts))])
    words = []
    text, size, middle = _name(p), 9.0, (hole + r - 2.4) / 2
    if text:
        wide = sum(LETTERS[ch]["w"] if ch in LETTERS else 0.5 for ch in text)
        size = min(size, 2.5 * middle / wide)
        if size < 6.5:
            raise ParameterError("sign", f"This name is too long for the tires. Use about {math.floor(len(text) * size / 6.5)} letters.")
        a = math.pi / 2 + wide * size / middle / 2
        for ch in text:
            if ch == " ":
                a -= 0.5 * size / middle
                continue
            if ch not in LETTERS:
                raise ParameterError("sign", "Signs can use letters, numbers, spaces and & - . ! '")
            w = LETTERS[ch]["w"]
            a -= w * size / middle / 2
            glyph = m3.CrossSection([[((x - w / 2) * size, (y - 0.5) * size) for x, y in line] for line in LETTERS[ch]["lines"]])
            words.append(glyph.rotate(math.degrees(a) - 90).translate((middle * math.cos(a), middle * math.sin(a))))
            a -= w * size / middle / 2
    rim = _turned([(hole - 3, 0), (hole - gap, 0), (hole - gap, thick - 0.6), (hole - 1, thick + 0.4), (hole - 2.2, thick + 0.4), (hole - 3, thick - 0.4)], 96)
    level = lambda m: m.trim_by_plane((0, 1, 0), FLOOR)
    parts: list[Part] = []
    for s in (1, -1):
        stand = lambda m, s=s: m.rotate((90, 0, 90)).translate((back, 0, 0)).rotate((0, 0, 0 if s > 0 else 180))
        down = lambda m, s=s: m.rotate((0, 0, 0 if s > 0 else -180)).translate((-back, 0, 0)).rotate((0, 0, -90)).rotate((-90, 0, 0))
        rubber = [(DARK, stand(level(tire)))]
        if words:
            lettering = _union([m3.Manifold.extrude(w, 3.2).translate((0, 0, thick - 1.7)) for w in words])
            rubber.append((WHITE, stand(each(lettering) - gone)))
        parts.append(Part("tire", rubber, down))
        parts += [Part("rim", [("accent", stand(level(rim.translate((y, c, 0)))))], down, (s, 0, 0)) for y in at.centres]

    # The engine stands between the tires. Its cylinders lean out 45 degrees.
    hx, hy = back - 0.7, at.half - 6
    z0, top = at.top - 8, at.top + 13
    deck_ = hy - (top - z0)
    shape = [(-hy, FLOOR), (hy, FLOOR), (hy, z0), (deck_, top), (-deck_, top), (-hy, z0)]
    block = _along_x(shape, -hx, hx)
    ribs = [_along_x([(-hy - 1.2, GROUND + 1.2), (-hy, GROUND), (hy, GROUND), (hy + 1.2, GROUND + 1.2), (hy + 1.2, z0), (deck_ + 1.2, top), (-deck_ - 1.2, top), (-hy - 1.2, z0)], x - 1.6, x + 1.6) for x in (-hx + 1.6, hx - 1.6)]
    block = _union([block, *ribs]) - at.tunnels()
    lean = (hy + deck_) / 2, (z0 + top) / 2  # middle of a shoulder
    tilt = lambda m, s: m.rotate((-45, 0, 0)).translate((0, *lean)).rotate((0, 0, 0 if s > 0 else 180))
    pegs = [(-11, 0), (11, 0)]
    scoop_at = [(-15, 0), (15, 0)]
    block = _union([block, *(tilt(_peg(x, y, 0), s) for x, y in pegs for s in (1, -1)), *(_peg(x, y, top) for x, y in scoop_at)])
    parts.append(Part("engine", [("main", block)]))
    fins = [(0, 3), (7, 3)]
    for k in range(6):
        fins += [(7, 4.4 + 3 * k), (8.4, 5.8 + 3 * k), (8.4, 6.5 + 3 * k), (7, 6.8 + 3 * k)]
    fins += [(7, 23), (0, 23)]
    cap = [(0, 22.5), (5.5, 22.5), (5.5, 26.5), (4.3, 28), (0, 28)]
    rows = (-22, 0, 22)
    for s in (1, -1):
        bank = _union([_up(_round(-33, -9, 33, 9, 4), 4), *(_turned(fins, 40).translate((x, 0, 0)) for x in rows)]) - _union([_hole(x, y, 0, gap, 3) for x, y in pegs] + [_hole(x, y, 0, gap) for x, y in pegs])
        caps = _union([_turned(cap, 40).translate((x, 0, 0)) for x in rows])
        flat = lambda m, s=s: m.rotate((0, 0, 0 if s > 0 else -180)).translate((0, -lean[0], -lean[1])).rotate((45, 0, 0))
        parts.append(Part("cylinders", [(CHROME, tilt(bank, s)), ("accent", tilt(caps, s))], flat, (0, s, 1)))
    blower = _stack([(28, 9, 4, 0), (28, 9, 4, 13), (25, 7, 3, 16)]) - _union([_hole(x, y, 0, gap) for x, y in scoop_at])
    blower = blower + _union([_peg(x, 0, 16) for x in (-9, 1)])
    intake = _stack([(13, 11, 5, 0), (16, 14, 6, 3), (16, 14, 6, 13), (11, 9, 5, 18)]) - _union([_box(7, -9, 4.5, 40, 9, 13), *(_hole(x, 0, 0, gap) for x in (-9, 1))])
    parts.append(Part("blower", [(DARK, blower.translate((0, 0, top)))]))
    parts.append(Part("intake", [("accent", intake.translate((0, 0, top + 16)))]))
    # Exhaust pipes, flat at the back, in the same slot as the engine's wall.
    near = hy + gap + 1.4
    pipes = [_box(-30, 0, FLOOR, 30, 3, GROUND + 9)]
    ball = lambda x, z, r_: m3.Manifold.sphere(r_, 24).translate((x, 1, z))
    for x in (-19, -6, 7, 20):
        pipes.append(m3.Manifold.batch_hull([ball(x - 8, GROUND + 10, 3.8), ball(x + 3, z0 - 5, 3.8)]))
    pipes.append(m3.Manifold.batch_hull([ball(-29, GROUND + 10, 5.2), ball(29, GROUND + 10, 5.2)]))
    exhaust = (_union(pipes) - _box(-99, -99, 0, 99, 0, 999)) - _box(-99, 4, 0, 99, 99, GROUND + 0.3)
    for s in (1, -1):
        put = lambda m, s=s: m.translate((0, near, 0)).rotate((0, 0, 0 if s > 0 else 180))
        flat = lambda m, s=s: m.rotate((0, 0, 0 if s > 0 else -180)).translate((0, -near, 0)).rotate((90, 0, 0))
        parts.append(Part("exhaust", [(CHROME, put(exhaust))], flat))
    return parts


def _hydrant(p: dict, at: Plan, gap: float) -> list[Part]:
    r = 52.0
    across = (at.half + 2) / r
    neck = max(45.0, (at.half - at.island + CURB + 7) / across)  # leaves a wall beside wide roads
    oval = lambda m: m.scale((1, across, 1))
    z = at.top + 13
    body = oval(_turned([(0, FLOOR), (r, FLOOR), (r, GROUND + 5), (r - 2, GROUND + 7.5), (neck, GROUND + 9), (neck, z - 11), (r - 1.5, z - 4), (r, z - 2), (r, z), (0, z)], 96))
    front, deep = 41.0, 7.0  # the arches stand in front of this
    around = [[(y + c, h) for y, h in at.door(6.3)] for c in at.centres]
    notch = _union([_along_x(o, front - 0.4, 99) + _along_x(o, -99, 0.4 - front) for o in around])
    # Room for the caps at the sides, with a pointed top that needs no support.
    cap_r, high = 13.0, GROUND + 23
    flat_y = neck * across - 3.2
    ring = [((cap_r + 0.6) * math.cos(math.radians(a)), high + (cap_r + 0.6) * math.sin(math.radians(a))) for a in range(135, 406, 10)]
    bay = [*ring, (0, high + (cap_r + 0.6) * math.sqrt(2))]
    bays = _union([_along_y(bay, flat_y, 999), _along_y(bay, -999, -flat_y)])
    diamond = lambda e: [(8 + e, high), (0, high + 8 + e), (-8 - e, high), (0, high - 8 - e)]
    plugs = _along_y(diamond(0), -flat_y - 7, 1 - flat_y) + _along_y(diamond(0), flat_y - 1, flat_y + 7)
    pegs = [(-24, 0), (24, 0)]
    body = _union([(body - _union([at.tunnels(), notch, bays])), plugs, *(_peg(x, y, z) for x, y in pegs)])
    parts = []
    for s in (1, -1):
        for c in at.centres:
            hoop = m3.CrossSection([at.door(6)]) - m3.CrossSection([at.door()])
            hoop = hoop ^ m3.CrossSection([[(-500, FLOOR), (500, FLOOR), (500, 500), (-500, 500)]])
            arch = _soft(hoop.translate((c, 0)), deep, 1.5)
            stand = lambda m, s=s: m.rotate((90, 0, 90)).translate((front, 0, 0)).rotate((0, 0, 0 if s > 0 else 180))
            down = lambda m, s=s: m.rotate((0, 0, 0 if s > 0 else -180)).translate((-front, 0, 0)).rotate((0, 0, -90)).rotate((-90, 0, 0))
            parts.append(Part("arch", [("accent", stand(arch))], down))
    parts.append(Part("hydrant", [("main", body)]))  # lowered over the arches
    for s in (1, -1):
        cap = _union([_turned([(0, 0), (cap_r, 0), (cap_r, 3), (cap_r - 1, 4), (10, 4), (10, 11), (8.6, 12.4), (0, 12.4)], 48), _spun(_stack([(1.7, 1.7, 0.8, 0), (1.7, 1.7, 0.8, 10.5), (1.1, 1.1, 0.6, 11.5)]).translate((10.6, 0, 0)), 8)])
        cap = cap - _up([(8 + gap, 0), (0, 8 + gap), (-8 - gap, 0), (0, -8 - gap)], 8.5, -1)
        nut = m3.Manifold.cylinder(5.5, 5.6, 5, 5).translate((0, 0, 12))
        put = lambda m, s=s: m.rotate((90, 0, 0)).translate((0, -flat_y - 0.1, high)).rotate((0, 0, 0 if s < 0 else 180))
        flat = lambda m, s=s: m.rotate((0, 0, 0 if s < 0 else -180)).translate((0, flat_y + 0.1, -high)).rotate((-90, 0, 0))
        parts.append(Part("cap", [("accent", put(cap)), ("main", put(nut))], flat, (0, s, 0)))
    inner = 43.0
    flange = oval(_turned([(inner + 0.6, z), (r, z), (r, z + 3), (r - 1, z + 4), (inner + 0.6, z + 4)], 96))
    bolts = [_stack([(2.6, 2.6, 1.2, z + 3), (2.6, 2.6, 1.2, z + 7.5), (1.8, 1.8, 1, z + 8.3)]).translate((47.9 * math.cos(math.radians(22.5 * k + 11.25)), across * 47.9 * math.sin(math.radians(22.5 * k + 11.25)), 0)) for k in range(16)]
    parts.append(Part("flange", [("accent", _union([flange, *bolts]))]))
    arc = [(math.cos(math.radians(6 * k)) ** 0.9, math.sin(math.radians(6 * k))) for k in range(15)]
    dome = _turned([(0, z), (inner, z), (inner, z + 6), *((inner - 2 - (inner - 2) * (1 - a), z + 7 + 32 * b) for a, b in arc), (0, z + 39)], 96)
    fin = [(6, z + 2), (inner, z + 2), (inner, z + 7), *(((inner - 0.5) * a, z + 8 + 33 * b) for a, b in arc[1:-1]), (6, z + 41)]
    ribs = _spun(_along_y(fin, -1.9, 1.9), 8)
    solid = oval(dome + ribs)
    solid = (solid - _union([_hole(x, y, z, gap) for x, y in pegs])) + _stack([(11, 11, 10.9, z + 36), (11, 11, 10.9, z + 41)]) + _peg(0, 0, z + 41)
    parts.append(Part("dome", [("main", solid)]))
    nut = _turned([(0, 0), (11, 0), (12.5, 1.5), (12.5, 5), (11.5, 6), (0, 6)], 48) + m3.Manifold.cylinder(14, 8, 7, 5).translate((0, 0, 5))
    parts.append(Part("nut", [("accent", (nut - _hole(0, 0, 0, gap)).translate((0, 0, z + 41)))]))
    return parts


def _wave(p: dict, at: Plan, gap: float) -> list[Part]:
    dy, dz, end = at.half - 48, at.clear - 45, 50.0

    def moved(points: list) -> list:
        return [(y + dy * max(-1, min(1, y / 15)), z + dz * max(0, min(1, (z - 26) / 8)), *k) for y, z, *k in points]

    crest, back = moved([(40, 93), (57, 73)]), moved([(-45.6, 22), (-44, 46)])

    def rail(a: tuple, b: tuple, e: float = 0) -> tuple[list, tuple]:
        """A dovetail on the straight stretch from a to b, and its middle with the direction along it."""
        n = math.hypot(b[0] - a[0], b[1] - a[1])
        t = (b[0] - a[0]) / n, (b[1] - a[1]) / n
        mid = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
        out = [(mid[0] + u * t[0] + v * -t[1], mid[1] + u * t[1] + v * t[0]) for u, v in ((-3 - e, -1), (-3 - e, 0), (-5.4 - e, 2.4 + e), (5.4 + e, 2.4 + e), (3 + e, 0), (3 + e, -1))]
        return out, (*mid, math.degrees(math.atan2(t[1], t[0])))

    outline = _curve([(-46 - dy, FLOOR, 1), (-46 - dy, GROUND, 1), (*back[0], 1), (*back[1], 1), *moved([(-38, 68), (-22, 89), (4, 102), (24, 101)]), (*crest[0], 1), (*crest[1], 1), *moved([(61, 55, 1), (54, 61), (49, 56), (47, 46), (46.4, 30)]), (46.4 + dy, GROUND, 1), (46.4 + dy, FLOOR, 1), (42.8 + dy, FLOOR, 1), (42.8 + dy, GROUND, 1), *moved([(42.4, 29), (37, 43), (24, 53), (6, 57), (-12, 55), (-25, 47), (-31.5, 34)]), (-33 - dy, GROUND, 1), (-33 - dy, FLOOR, 1)])[::-1]
    rails = [rail(*crest), rail(*back)]
    body = _along_x(outline, -end, end) + _union([_along_x(o[::-1], -end, end) for o, _ in rails])
    low, tall = GROUND + 4, 24 + max(0, dz)
    window = [(34, low + tall / 2), (34 - tall / 2, low + tall), (tall / 2 - 34, low + tall), (-34, low + tall / 2), (tall / 2 - 34, low), (34 - tall / 2, low)]
    body = body - _along_y(window, 38 + dy, 60 + dy)
    lines = []
    for side_a, side_b in (([(-40.5, 20), (-39, 44), (-32, 64), (-18, 80), (3, 91), (22, 90), (38, 81), (50, 67)], [(-37.5, 20), (-35, 42), (-28, 61), (-15, 76), (4, 86.5), (20, 86), (35, 78), (50, 67)]), ([(-30, 52), (-22, 64), (-8, 74), (8, 78), (22, 76), (36, 66), (44, 56)], [(-30, 52), (-20, 61), (-6, 69.5), (8, 73), (20, 71.5), (34, 63), (44, 56)])):
        a, b = moved(side_a), moved(side_b)
        knots = [(*a[0], 1), *a[1:-1], (*a[-1], 1), *b[-2:0:-1]] + ([(*b[0], 1)] if b[0] != a[0] else [])
        # Without tips too thin to print.
        lines.append(m3.CrossSection([_curve(knots)[::-1]]).offset(-0.4, m3.JoinType.Round, 2, 24).offset(0.4, m3.JoinType.Round, 2, 24))
    grooves = []
    for o in lines:
        cut = o.offset(gap / 2, m3.JoinType.Round, 2, 24)
        grooves += [_up(cut, 9).rotate((90, 0, 90)).translate((x, 0, 0)) for x in (end - 2, -end - 7)]
    crown = max(z for y, z in outline if abs(y - 8) < 6) - 2
    cuts = [*grooves]
    if _name(p):
        cuts.append(_sign_slot(8, crown, gap, 99))
    body = body - _union(cuts)
    upright = lambda m: m.rotate((0, -90, 0))
    parts = []
    y = at.half - 12
    star = [((6.3 if k % 2 else 4.2) * math.cos(math.pi * k / 11), (6.3 if k % 2 else 4.2) * math.sin(math.pi * k / 11)) for k in range(22)]
    for x in (-14.5, 0, 14.5):
        brush = m3.Manifold.extrude(m3.CrossSection([star]), 22, 20, 60) - m3.Manifold.cylinder(7, 2.5 + gap + 0.15, 2.5 + gap + 0.15, 24).translate((0, 0, -1))
        parts.append(Part("brush", [(PINK, brush.translate((x, y, GROUND + 0.1)))]))
    parts.append(Part("wave", [("main", body)], upright))
    for name, o in zip(("long_stripe", "short_stripe"), lines):
        for x in (end - 2, -end - 0.8):
            stripe = _up(o, 2.8).rotate((90, 0, 90)).translate((x, 0, 0))
            parts.append(Part(name, [("#6fd3ff", stripe)], lambda m, x=x: m.translate((-x, 0, 0)).rotate((0, 0, -90)).rotate((-90, 0, 0)), (1 if x > 0 else -1, 0, 0)))
    # Foam slides onto the rails. It is flat at the back.
    for i, (_, (my, mz, turn)) in enumerate(rails):
        bubbles = [_up(_round(-46, -8, 46, 8, 4), 5)]
        for k in range(11):
            x = -45 + 9 * k
            size = 7.5 + 2.2 * math.sin(2.4 * k + i)
            bubbles.append(m3.Manifold.sphere(size, 28).translate((x * 0.93, 3.4 * math.sin(1.9 * k + 1), 2.5)))
            if k % 2:
                bubbles.append(m3.Manifold.sphere(0.62 * size, 24).translate((x * 0.93 + 4, -9 * math.cos(3.1 * k), 2)))
        channel = _along_x([(-3 - gap, -1), (-3 - gap, 0), (-5.4 - gap - 0.1, 2.4 + 0.1), (-5.4 - gap, 2.5 + gap), (5.4 + gap, 2.5 + gap), (5.4 + gap + 0.1, 2.5), (3 + gap, 0), (3 + gap, -1)][::-1], -99, 99)
        foam = (_union(bubbles) ^ _box(-49, -99, 0, 49, 99, 99)) - channel
        put = lambda m, my=my, mz=mz, turn=turn: m.rotate((turn, 0, 0)).translate((0, my, mz))
        flat = lambda m, my=my, mz=mz, turn=turn: m.translate((0, -my, -mz)).rotate((-turn, 0, 0))
        parts.append(Part(("crest_foam", "back_foam")[i], [(WHITE, put(foam))], flat, (1, 0, 0)))
    return [*parts, *_signs(p, 20, 112, 8, crown, PINK)]


def _pumps(p: dict, at: Plan, gap: float) -> list[Part]:
    under = at.top + 3  # of the canopy
    thick, hx, hy = 10.0, 13.5, 7.0
    sides = [(y, 0 if y <= 0 else 180) for y in at.islands]
    spots = [(x, y, turn) for x in (-34, 34) for y, turn in sides]
    body = _stack([(hx, hy, 3.5, FLOOR), (hx, hy, 3.5, under)])
    sill = GROUND + 4
    wide, lip = 10.6, 2.2  # the front plate slides in from above behind two lips
    channel = _up([(-wide - gap, -hy + lip + gap), (-wide + lip - gap, -hy), (-wide + lip - gap, -hy - 1), (wide - lip + gap, -hy - 1), (wide - lip + gap, -hy), (wide + gap, -hy + lip + gap)], 99, sill)
    pump = (body - channel) + _peg(0, 0, under, thick + PEG_HIGH)
    tall = under - sill - 0.4
    plate = _along_y([(-wide, 0), (wide, 0), (wide - lip, lip), (lip - wide, lip)], 0, tall)
    shapes = [_round(-7.6, tall - 14.5, 7.6, tall - 3.5, 2)]
    face = _soft(_flat(shapes), 1.6, 0.6, lip - 0.3)
    digits = _union([_box(x - 1.7, tall - 12.2, 0, x + 1.7, tall - 5.8, 9) for x in (-4.9, 0, 4.9)])
    face = face - digits.translate((0, 0, lip + 0.5))
    button = _soft(_flat([_round(-7.6, tall - 20, -3.4, tall - 17, 1), _round(-2.1, tall - 20, 2.1, tall - 17, 1), _round(3.4, tall - 20, 7.6, tall - 17, 1)]), 1.6, 0.6, lip - 0.3)
    hose = _curve([(6.9, 15, 1), (5.2, 9), (1, 6.2), (-3.4, 8.4), (-4.6, 12, 1), (-6.9, 11.4, 1), (-5, 5.4), (0.9, 2.8), (7.2, 6.4), (8.2, 14.6, 1)])[::-1]
    nozzle = _curve([(-7.6, 11, 1), (-7.6, 14.6, 1), (-4, 16.4), (1.2, 16.2, 1), (1.2, 13.4, 1), (-2.6, 13.2), (-3.6, 11, 1)])
    grip = _union([_soft(_flat([hose]), 3, 1, lip - 0.3), _soft(_flat([nozzle]), 3.4, 1, lip - 0.3), _soft(_flat([_round(4.9, 13.5, 8.2, 16.8, 1)]), 3, 1, lip - 0.3)])
    parts = [Part("pump", [("main", pump.rotate((0, 0, turn)).translate((x, y, 0)))], lambda m, t=turn: m.rotate((0, 0, -t))) for x, y, turn in spots]
    for x, y, turn in spots:
        put = lambda m, x=x, y=y, t=turn: m.rotate((90, 0, 0)).translate((0, lip - hy, sill)).rotate((0, 0, t)).translate((x, y, 0))
        flat = lambda m, x=x, y=y, t=turn: m.translate((-x, -y, 0)).rotate((0, 0, -t)).translate((0, hy - lip, -sill)).rotate((-90, 0, 0))
        parts.append(Part("front", [(WHITE, put(plate)), (DARK, put(_union([face, button, grip])))], flat))
    wing = _curve([(-64, under + 5, 1), (-58, under, 1), (57, under, 1), (66, under + 7), (72, under + 22, 1), (62, under + 14), (47, under + thick, 1), (-47, under + thick, 1), (-58, under + thick)])[::-1]
    reach = at.half + 3
    wing = m3.CrossSection([wing if sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(wing, [*wing[1:], wing[0]])) > 0 else wing[::-1]])
    canopy = _up(wing, 2 * reach).rotate((90, 0, 0)).translate((0, reach, 0))
    cuts = [_hole(x, y, under, gap, thick + 9) for x, y, _ in spots]
    pins = [(-50, under + 5), (50, under + 5)]
    pin = lambda x, z, e, y0, y1: _along_y(_circle(3 + e, 24, x, z), y0, y1)
    for x, z in pins:
        cuts += [pin(x, z, gap, reach - 6.5, 999), pin(x, z, gap, -999, 6.5 - reach)]
    if _name(p):
        cuts.append(_sign_slot(at.centres[0], under + thick, gap))
    canopy = canopy - _union(cuts)
    parts.append(Part("canopy", [(WHITE, canopy)], lambda m: m.rotate((-90, 0, 0))))
    edge = wing.offset(2.4, m3.JoinType.Round, 2, 24)
    for s, role in ((1, "left_edge"), (-1, "right_edge")):
        strip = _soft(edge, 5, 1.5)
        strip = strip.rotate((90, 0, 0)) if s < 0 else strip.mirror((0, 0, 1)).rotate((90, 0, 0))
        strip = strip.translate((0, s * (reach + 0.1), 0)) + _union([pin(x, z, 0, *sorted((s * (reach - 6), s * (reach + 1)))) for x, z in pins])
        parts.append(Part(role, [("main", strip)], lambda m, s=s: m.rotate((-90 * s, 0, 0)), (0, s, 0)))
    globe = [(0, 5), (8.13, 5)] + [(11.5 * math.cos(math.radians(a)), 13.13 + 11.5 * math.sin(math.radians(a))) for a in range(-45, 90, 9)] + [(0, 24.63)]
    foot = [(0, 0), (10.5, 0), (10.5, 2.4), (8.13, 5), (0, 5)]
    for x, y, _ in spots:
        hole = _hole(0, 0, 0, gap)
        parts.append(Part("globe", [("accent", (_turned(foot, 48) - hole).translate((x, y, under + thick))), (CREAM, (_turned(globe, 48) - hole).translate((x, y, under + thick)))]))
    return [*parts, *_signs(p, 34, 96, at.centres[0], under + thick)]


def _lights(p: dict, at: Plan, gap: float) -> list[Part]:
    lift = max(0.0, at.clear - 45)
    top, core, half = GROUND + 88 + lift, 6.0, 10.8
    levels = [(GROUND + 19 + lift, "green_light", "#25d366"), (GROUND + 43 + lift, "yellow_light", "#ffae00"), (GROUND + 67 + lift, "red_light", "#ff2d2d")]
    thick = 6.0
    near = core + 0.3  # back of a face
    low, high = at.top + 12, at.top + 12 + 27  # of the sign
    grip, t = 5.0, HALF_SIGN + gap
    parts = []
    for i, y in enumerate(at.islands):
        post = _stack([(core, half, 1.5, FLOOR), (core, half, 1.5, top)])
        for s in (1, -1):
            if 0 <= i + s < len(at.islands):
                post = post - _box(-t, min(s * (half - grip - 0.4), s * 99), low, t, max(s * (half - grip - 0.4), s * 99), 999)
        parts.append(Part("post", [("accent", post.translate((0, y, 0)))]))
    text = _name(p)
    for y in at.centres:
        reach = at.width / 2 + at.island / 2 - half + grip
        for s in (1, -1):
            panel = m3.CrossSection([_round(-reach, 0, reach, high - low, 2)])
            bodies = [("main", m3.Manifold.extrude(panel, HALF_SIGN))]
            if text:
                shape, _ = _letters(text, 18, 2 * (reach - grip) - 7)
                x0, y0, x1, y1 = shape.bounds()
                bodies.append((WHITE, _soft(shape.translate((-(x0 + x1) / 2, (high - low) / 2 - (y0 + y1) / 2)), 3.3, 1, HALF_SIGN - 0.3)))
            put = lambda m, s=s, y=y: m.rotate((90, 0, 90)).rotate((0, 0, 0 if s > 0 else 180)).translate((0, y, low))
            flat = lambda m, s=s, y=y: m.translate((0, -y, -low)).rotate((0, 0, 0 if s > 0 else -180)).rotate((0, 0, -90)).rotate((-90, 0, 0))
            parts.append(Part("sign", [(c, put(b)) for c, b in bodies], flat))
    lens = _turned([(0, 0), (10.2, 0), (8.2, 2), (8.2, thick), *((8.2 * math.cos(math.radians(a)), thick + 5 * math.sin(math.radians(a))) for a in range(10, 90, 10)), (0, thick + 5)], 48)
    socket = _turned([(0, -1), (10.3 + gap + 1, -1), (10.3 + gap, 0), (8.3 + gap, 2), (8.3 + gap, 99), (0, 99)], 48)
    hood = m3.Manifold.extrude(m3.CrossSection([_circle(10.6)]) - m3.CrossSection([_circle(8.9)]), 18)
    hood = hood ^ _along_x([(-3, 0), (12, 0), (12, 18), (9, 18), (-3, thick + 1)], -99, 99)
    for y in at.islands:
        for s in (1, -1):
            stand = lambda m, s=s, y=y: m.rotate((90, 0, 90)).translate((near, 0, 0)).rotate((0, 0, 0 if s > 0 else 180)).translate((0, y, 0))
            down = lambda m, s=s, y=y: m.translate((0, -y, 0)).rotate((0, 0, 0 if s > 0 else -180)).translate((-near, 0, 0)).rotate((0, 0, -90)).rotate((-90, 0, 0))
            plate = _soft(m3.CrossSection([_round(-half, FLOOR, half, top, 1.5)]), thick, 1)
            hoods = _union([plate, *(hood.translate((0, z, 0)) for z, _, _ in levels)]) ^ _box(-half, -999, 0, half, 999, 99)
            cover = hoods - _union([socket.translate((0, z, 0)) for z, _, _ in levels])
            parts.append(Part("face", [(DARK, stand(cover))], down))
            for z, role, color in levels:  # into the face from behind, before it goes into its slot
                parts.append(Part(role, [(color, stand(lens.translate((0, z, 0.1))))], down, (-s, 0, 0)))
    outer = near + thick
    for y in at.islands:
        hat = _stack([(outer + 2.2, half + 2.2, 3, top - 5), (outer + 5, half + 5, 4, top - 2), (outer + 5, half + 5, 4, top + 2), (outer - 1, half - 1, 4, top + 11), (7, 6, 3, top + 14)])
        g_ = gap + 0.1
        room = _stack([(outer + g_, half + g_, 0.5, top - 6), (outer + g_, half + g_, 0.5, top + g_), (3, 1.4, 0.5, top + 10)])
        parts.append(Part("hat", [("accent", (hat - room).translate((0, y, 0)))]))
    return parts


SHAPES = {"burger": _burger, "engine": _engine, "hydrant": _hydrant, "wave": _wave, "pumps": _pumps, "lights": _lights}


def _island(p: dict) -> float:
    """Traffic lights need more room to stand."""
    return max(p["island"], 26) if p["shape"] == "lights" else p["island"]


def _plan(p: dict) -> Plan:
    """Only the burger can have side roads. Tires need square corners to stand behind."""
    sides = {"none": (), "left": (1,), "right": (-1,), "both": (1, -1)}[p["side_roads"]] if p["shape"] == "burger" else ()
    return Plan(p["width"], int(p["lanes"]), _island(p), p["clear_height"], sides, 4.0 if p["shape"] == "engine" else 14.0)


def _slots(shape: str, p: dict, at: Plan, parts: list[Part], gap: float) -> tuple[list, list]:
    """What the base loses and gains for this building."""
    cuts, extra = [], []
    if shape == "engine":
        # The tires are round, so their slots take the whole island but the curbs.
        for y in at.islands:
            a = y - at.island / 2 + (CURB - 0.5 if y > at.islands[0] + 1 else -99)
            b = y + at.island / 2 - (CURB - 0.5 if y < at.islands[-1] - 1 else -99)
            cuts += [_box(x0, a, FLOOR, x1, b, 99) for x0, x1 in ((LONG - 20.5 - gap, LONG - 2.1 + gap), (-LONG + 2.1 - gap, 20.5 - LONG + gap))]
    for part in parts:
        if part.role in ("tire", "rim"):
            continue
        whole = _union([s for _, s in part.bodies])
        if whole.bounding_box()[2] < GROUND - 1:
            cuts.append(_feet(whole, gap))
    if shape == "engine":
        # One slot for the engine's wall and the exhaust beside it.
        for s in (1, -1):
            cuts.append(_box(-30 - gap, min(s * (at.half - 9), s * (at.half - 1.6 + 2 * gap)), FLOOR, 30 + gap, max(s * (at.half - 9), s * (at.half - 1.6 + 2 * gap)), 99))
    if shape == "wave":
        extra = [_turned([(0, GROUND - 1), (2.5, GROUND - 1), (2.5, GROUND + 5), (1.9, GROUND + 5.6), (0, GROUND + 5.6)], 24).translate((x, at.half - 12, 0)) for x in (-14.5, 0, 14.5)]
    return cuts, extra


def pieces(p: dict, gap: float) -> list[Part]:
    """Every part in the order it goes together, the base first."""
    at = _plan(p)
    if at.clear < at.width / 2 + 8:
        raise ParameterError("clear_height", f"Openings for a track {at.width:g} mm wide must be at least {math.ceil(at.width / 2 + 8)} mm high to print without supports.")
    parts = SHAPES[p["shape"]](p, at, gap)
    cuts, extra = _slots(p["shape"], p, at, parts, gap)
    return [Part("", [("plot", _union([at.base(cuts), *extra]))]), *parts]


def giant(p: dict) -> Module:
    at = _plan(p)
    made = pieces(p, NOMINAL_GAP)
    place = lambda m: m.translate((LONG, 0, 0))
    ports = []
    for i, y in enumerate(at.centres, 1):
        n = str(i) if i > 1 else ""
        ports += [Port(f"a{n}", "both", 0, y, 180, 0), Port(f"b{n}", "both", 2 * LONG, y, 0, 0)]
    for side in at.sides:
        ports.append(Port("left" if side > 0 else "right", "both", LONG, side * at.half, 90 * side % 360, 0))

    def parts(gap: float) -> list[Item]:
        out = []
        for part in pieces(p, gap):
            whole = _union([s for _, s in part.bodies])
            flat = part.lay(whole)
            x, y, z = flat.bounding_box()[:3]
            flat = flat.translate((-x, -y, -z))
            note = " " + (part.role.replace("_", " ") or "base")
            out.append(Item(note, part.role, place(whole), flat if part.role else None))
        return out

    def preview() -> list[Body]:
        return [(tone, place(s)) for part in made for tone, s in part.bodies]

    whole = lambda *_: _union([place(s) for part in made for _, s in part.bodies])
    info = {"tunnel_side": at.clear - (at.width / 2 + CURB - FLAT_TOP), "tunnel_height": at.clear}
    if p["shape"] == "engine":
        r = _bore(at) - 3
        info = {"tunnel_side": min(info["tunnel_side"], 14 + math.sqrt(r * r - at.width**2 / 4)), "tunnel_height": min(at.clear, 14 + r)}
    return Module(p, ports, 2 * LONG, whole, "nowhere", info=info, parts=parts, preview=preview, one_base=True)
