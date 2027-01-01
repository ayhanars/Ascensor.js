"""Road styles: City, Race and Dragon.

A style is added to a finished track piece, so every piece has every style. It has
- marks: lines and shapes sunk 0.4 mm into the road, too shallow for a wheel to notice;
- ornaments: on top of and outside the side walls, never over the road.

Both are laid out along the road, at (s, u) = (distance along it, offset to the left),
and then bent to follow its curves, slopes and banking. They are placed for the whole
piece and cut off where it is split, so that the parts of a long piece match up.

Ornaments stay within 2.5 mm of the wall and about 9 mm above it, so that tracks still
pass under bridges, and everything that sticks out starts with a 45 degree slope.
"""

import math
from dataclasses import replace

import manifold3d as m3
import numpy as np

from .generators import OVERCUT, Module
from .sweep import Path

GROOVE = 0.4
SKIRT = 14.0  # how far ornaments reach down a wall
STEP = 2.5  # mm between points along a mark
NEAR = 2.0  # room that ornaments take outside the wall


def _spread(a: float, b: float, pitch: float) -> list[float]:
    n = max(0, math.floor((b - a) / pitch + 0.5))
    return [a + (b - a) * (i + 0.5) / n for i in range(n)]


class Road:
    """One road of a piece, for placing things along it."""

    def __init__(self, module: Module, path: Path, move: tuple[float, float, float]):
        p = module.params
        self.path, self.move, self.length = path, move, path.length
        self.thick, self.wall = p["wall_thickness"], p["wall_height"] if module.eave is None else module.eave
        self.half_at = module.half_at or (lambda s: p["width"] / 2)
        self.ridge = module.ridge
        self.frames = {}

    def frame(self, s: float):
        if s not in self.frames:
            f = self.path.frame(s)
            x, y, turn = self.move
            a = math.radians(turn)
            self.frames[s] = (f.x * math.cos(a) - f.y * math.sin(a) + x, f.x * math.sin(a) + f.y * math.cos(a) + y, f.heading + a, f.z, math.tan(f.bank))
        return self.frames[s]

    def at(self, s: float, u: float, z: float) -> tuple[float, float, float]:
        x, y, h, _, _ = self.frame(s)
        return x - u * math.sin(h), y + u * math.cos(h), z

    def surface(self, s: float, u: float) -> float:
        _, _, _, z, lean = self.frame(s)
        return z + (self.half_at(s) - u) * lean

    def beside(self, side: int, s: float, v: float, h: float) -> tuple[float, float, float]:
        """A point `v` outside the edge of the road and `h` over the wall."""
        if not side:  # along the ridge of a tunnel
            return self.at(s, v, self.surface(s, 0) + self.ridge + h)
        u = side * self.half_at(s)
        return self.at(s, side * (self.half_at(s) + v), self.surface(s, u) + self.wall + h)

    def bends(self, s: float) -> bool:
        for length, k in self.path.segments:
            if s <= length:
                return abs(k) > 1e-9
            s -= length
        return False


class Shape:
    """Closed bodies that don't touch each other, collected into one mesh."""

    def __init__(self):
        self.points, self.tris = [], []

    def loft(self, rings: list) -> None:
        """Joins convex outlines with equally many points, and closes both ends."""
        n, first = len(rings[0]), len(self.points)
        tris = []
        for r in range(len(rings) - 1):
            for i in range(n):
                a, b = r * n + i, r * n + (i + 1) % n
                tris += [(a, b, a + n), (b, b + n, a + n)]
        last = (len(rings) - 1) * n
        for i in range(1, n - 1):
            tris += [(0, i + 1, i), (last, last + i, last + i + 1)]
        points = [p for ring in rings for p in ring]
        v = np.array(points)
        t = np.array(tris)
        # Mirrored on the other side of the road, so check which way is out.
        o = v - v[0]
        if np.einsum("ij,ij->i", o[t[:, 0]], np.cross(o[t[:, 1]], o[t[:, 2]])).sum() < 0:
            tris = [(a, c, b) for a, b, c in tris]
        self.points += points
        self.tris += [(a + first, b + first, c + first) for a, b, c in tris]

    def solid(self, ground: float = -math.inf) -> m3.Manifold:
        points = np.array(self.points, dtype=float)
        whole = m3.Manifold(m3.Mesh64(points, np.array(self.tris, dtype=np.uint64)))
        return whole.trim_by_plane((0, 0, 1), ground) if points[:, 2].min() < ground else whole


def _union(solids: list) -> m3.Manifold:
    return m3.Manifold.batch_boolean(solids, m3.OpType.Add)


class Theme:
    def __init__(self, module: Module):
        self.module, self.style = module, module.params["theme"]
        self.roads = [Road(module, path, move) for path, move in module.roads or [(module.path, (0, 0, 0))]]
        self.spots = [[road.frame(3 * i)[:2] for i in range(math.floor(road.length / 3) + 1)] for road in self.roads]
        self.zones = module.zones or [(0, module.length, 0)]

    # ------------------------------------------------------------- free room

    def _clear(self, i: int, s: float, u: float, room: float) -> bool:
        """Whether a spot on or beside road `i` keeps away from all others."""
        x, y, _ = self.roads[i].at(s, u, 0)
        return all(math.hypot(x - a, y - b) >= room for j, spots in enumerate(self.spots) if j != i for a, b in spots)

    def _runs(self, i: int, side: int, zone: tuple) -> list[tuple[float, float]]:
        """Stretches of a side of a road that no other road comes near."""
        road = self.roads[i]
        a, b = (0.0, road.length) if len(self.roads) > 1 else zone[:2]
        if len(self.roads) == 1:
            return [(a, b)]
        n, out, start = math.ceil((b - a) / 2), [], None
        for k in range(n + 1):
            s = a + (b - a) * k / n
            v = road.half_at(s) + road.thick + NEAR
            free = self._clear(i, s, side * v, v - 0.15)
            if free and start is None:
                start = s
            if start is not None and (not free or k == n):
                end = s if free else a + (b - a) * (k - 1) / n
                if end - start > 4:
                    out.append((start, end))
                start = None
        return out

    # ------------------------------------------------------------- ornaments

    def ornaments(self, part: int | None = None, s0: float = -1, s1: float = math.inf) -> list[tuple[str, m3.Manifold]]:
        """One solid per colour, for a stretch of the road or for one part of the piece."""
        out: dict[str, list] = {}
        for zone in self.zones:
            if part is not None and zone[2] != part:
                continue
            for i, road in enumerate(self.roads):
                for side in (1, -1):
                    for run in self._runs(i, side, zone):
                        for tone, pieces, band in STYLES[self.style](road, side, run):
                            shape = Shape()
                            if band:
                                for a, b in pieces:
                                    a, b = max(a, s0), min(b, s1)
                                    if b - a > 0.01:
                                        shape.loft([[road.beside(side, s, v, h) for v, h in band] for s in road.path.stations(a, b, road.half_at(0))])
                            else:
                                for s, reach, rings in pieces:
                                    a, b = s - reach, s + reach
                                    if a < run[0] or b > run[1] or b <= s0 or a >= s1:
                                        continue
                                    bent = [[road.beside(side, s + d, v, h) for d, v, h in ring] for ring in rings]
                                    if a >= s0 and b <= s1:
                                        shape.loft(bent)
                                        continue
                                    single = Shape()  # lies across a joint: cut it there
                                    single.loft(bent)
                                    cut = single.solid(0)
                                    for at, way in ((s0, 1), (s1, -1)):
                                        if a < at < b:
                                            x, y, h, _, _ = road.frame(at)
                                            cut = cut.trim_by_plane((way * math.cos(h), way * math.sin(h), 0), way * (x * math.cos(h) + y * math.sin(h)))
                                    out.setdefault(tone, []).append(cut)
                            if shape.points:
                                out.setdefault(tone, []).append(shape.solid(0))
                if road.ridge and self.style == "dragon":
                    shape = Shape()
                    for s, reach, rings in _spikes((0, road.length), -1.6, 1.6):
                        if s - reach >= max(s0, 0) and s + reach <= min(s1, road.length):
                            shape.loft([[road.beside(0, s + d, v, h) for d, v, h in ring] for ring in rings])
                    if shape.points:
                        out.setdefault("spike", []).append(shape.solid())
        void = self.module.void and self.module.void()
        return [(tone, _union(s) - void if void else _union(s)) for tone, s in out.items()]

    # ----------------------------------------------------------------- marks

    def marks(self, low: float, high: float, s0: float = 0, s1: float = math.inf) -> list[tuple[str, m3.Manifold]]:
        """The marks as bodies between two heights over the road."""
        out: dict[str, list] = {}
        for i, road in enumerate(self.roads):
            a, b = max(0.0, s0), min(road.length, s1)
            busy = self.module.busy or (0, 0)
            # In a junction, only marks that lie fully on their own road.
            keep = lambda s, us: not busy[0] < s < busy[1] and (len(self.roads) == 1 or all(self._clear(i, s + d, u, road.half_at(s) + 1) for u in us for d in (-6, 6)))
            drawn: dict[str, list] = {}
            for tone, s, us, outline in MARKS[self.style](road, self.module):
                if keep(s, us):
                    drawn.setdefault(tone, []).append(outline)
            for tone, outlines in drawn.items():
                flat = m3.CrossSection([o if _area(o) > 0 else o[::-1] for o in outlines])
                flat = flat ^ m3.CrossSection([[(a, -500), (b, -500), (b, 500), (a, 500)]])
                if not flat.is_empty():
                    out.setdefault(tone, []).append(self._bent(road, flat, low, high))
        return [(tone, _union(s)) for tone, s in out.items()]

    def _bent(self, road: Road, flat: m3.CrossSection, low: float, high: float) -> m3.Manifold:
        """A flat drawing as a thin plate that follows the road."""
        outlines = []
        for outline in flat.to_polygons():
            points = []
            for (ax, ay), (bx, by) in zip(outline, [*outline[1:], outline[0]]):
                n = max(1, math.ceil(math.hypot(bx - ax, by - ay) / STEP - 1e-6))
                points += [(ax + (bx - ax) * k / n, ay + (by - ay) * k / n) for k in range(n)]
            outlines.append(points)
        tris = np.asarray(m3.triangulate([np.array(o) for o in outlines])).tolist()
        flat_points = [p for o in outlines for p in o]
        n = len(flat_points)
        points = [road.at(s, u, road.surface(s, u) + h) for h in (low, high) for s, u in flat_points]
        faces = [(c, b, a) for a, b, c in tris] + [(a + n, b + n, c + n) for a, b, c in tris]
        first = 0
        for o in outlines:
            for k in range(len(o)):
                a, b = first + k, first + (k + 1) % len(o)
                faces += [(a, b, a + n), (b, b + n, a + n)]
            first += len(o)
        return m3.Manifold(m3.Mesh64(np.array(points, dtype=float), np.array(faces, dtype=np.uint64)))

    # ----------------------------------------------------------------- whole

    def dress(self, plain: m3.Manifold, part: int | None = None, s0: float = -1, s1: float = math.inf) -> m3.Manifold:
        solid = _union([plain, *(s for _, s in self.ornaments(part, s0, s1))])
        cuts = [s for _, s in self.marks(-GROOVE, 1, s0, s1)]
        return solid - _union(cuts) if cuts else solid

    def preview(self, plain: m3.Manifold) -> list[tuple[str, m3.Manifold]]:
        """The road, the walls, the marks as if filled with colour, and the ornaments."""
        middle = []
        for road in self.roads:
            shape = Shape()
            rings = []
            for s in road.path.stations(-OVERCUT, road.length + OVERCUT, road.half_at(0)):
                h = road.half_at(min(max(s, 0), road.length))
                rings.append([road.at(s, -h, -1), road.at(s, h, -1), road.at(s, h, road.surface(s, h) + 1), road.at(s, -h, road.surface(s, -h) + 1)])
            shape.loft(rings)
            middle.append(shape.solid())
        middle = _union(middle)
        cuts = [s for _, s in self.marks(-GROOVE, 1)]
        ground = plain ^ middle
        return [("road", ground - _union(cuts) if cuts else ground), ("wall", plain - middle), *self.marks(-GROOVE - 0.1, -0.1), *self.ornaments()]


def _area(p: list) -> float:
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(p, [*p[1:], p[0]]))


# ------------------------------------------------------------ what each style has
#
# Ornaments: (colour, pieces, band). With a band, an outline of (v, h), the pieces are
# stretches of road; without, they are (s, half length, rings of (d, v, h)).


def _post(s: float, turns: list, v: float, sides: int = 12) -> tuple:
    """Something round on the wall, `v` from the road: (radius, height) from the bottom up. Flat where it would reach over the road."""
    ring = lambda r, h: [(r * math.cos(2 * math.pi * k / sides), max(0.1, v + r * math.sin(2 * math.pi * k / sides)), h) for k in range(sides)]
    return s, max(r for r, _ in turns), [ring(r, h) for r, h in turns]


def _city(road: Road, side: int, run: tuple) -> list:
    t, (a, b) = road.thick, run
    rail = [(0.3, -0.5), (t - 0.2, -3.9), (t + 0.9, -2.8), (t + 0.9, 0.9), (0.3, 0.9)]
    rib = lambda s: (s, 1.7, [[(d, t - 0.2, -SKIRT), (d, t + 0.9, -SKIRT + 1.1), (d, t + 0.9, -1), (d, t - 0.2, -1)] for d in (-1.7, 1.7)])
    lamps = _spread(a, b, 55)
    pole = [(0.3, -SKIRT), (1.9, -SKIRT + 1.6), (1.9, 1), (1.3, 1.6), (1.3, 4), (2.2, 4.9), (2.2, 5.5)]
    lamp = [(1.9, 5.3), (2.1, 7.3), (1.3, 8.5), (0.4, 9)]
    return [
        ("rail", [run], rail),
        ("rib", [rib(s) for s in _spread(a, b, 11)], None),
        ("post", [_post(s, pole, t - 0.1) for s in lamps], None),
        ("lamp", [_post(s, lamp, t - 0.1) for s in lamps], None),
    ]


def _race(road: Road, side: int, run: tuple) -> list:
    t, (a, b) = road.thick, run
    band = lambda v, out, up: [(v, -SKIRT), (t - 0.2, -SKIRT), (t + out, -SKIRT + 0.2 + out), (t + out, up), (v, up)]
    n = 2 * max(1, math.floor((b - a) / 20 + 0.5))
    red = [(a + (b - a) * k / n, a + (b - a) * (k + 1) / n) for k in range(0, n, 2)]
    tyres = [(0.3, -SKIRT), (1.7, -SKIRT + 1.4)]
    for k in range(6):
        h = -SKIRT + 1.5 + 2.9 * k
        tyres += [(1.6, h), (2.15, h + 0.7), (2.15, h + 2.1), (1.6, h + 2.8)]
    stacks = [s + d for s in _spread(a, b, 60) for d in (-4.6, 0, 4.6)]
    return [("white", [run], band(0.3, 0.5, 0.4)), ("stripe", red, band(0.2, 1.1, 1)), ("tyre", [_post(s, tyres, t - 0.1) for s in stacks], None)]


def _spikes(run: tuple, v0: float, v1: float) -> list:
    out, mid = [], (v0 + v1) / 2
    for k, s in enumerate(_spread(*run, 12)):
        tall = 6 if k % 2 else 9
        ring = lambda a, b, w, h: [(a, mid + (v0 - mid) * w, h), (b, mid + (v0 - mid) * w, h), (b, mid + (v1 - mid) * w, h), (a, mid + (v1 - mid) * w, h)]
        out.append((s, 5.2, [ring(-5, 5, 1, -0.5), ring(-4.8, 2, 0.8, 0.45 * tall), ring(-5.2, -4.6, 0.3, tall)]))
    return out


def _dragon(road: Road, side: int, run: tuple) -> list:
    t, (a, b) = road.thick, run
    scales, n = [], max(1, math.floor((b - a) / 7.5 + 0.5))
    wide = (b - a) / n
    for row in range(3):
        h = -4.1 - 3.8 * row
        for k in range(n - row % 2):
            s = a + wide * (k + (1 if row % 2 else 0.5))
            if road.surface(s, side * road.half_at(s)) + road.wall + h < 3.8:
                continue
            x = wide / 2 - 0.06
            kite = lambda f, v, up=0: [(-x * f, v, h + up), (0, v, h - 3.7 * f + up), (x * f, v, h + up), (0, v, h + 3.7 * f + up)]
            scales.append((s, x, [kite(1, t - 0.3), kite(1, t + 0.25), kite(0.12, t + 1.5, 0.5)]))
    return [("scale", scales, None), ("spike", _spikes(run, 0.15, t - 0.05), None)]


STYLES = {"city": _city, "race": _race, "dragon": _dragon}

# Marks: (colour, middle s, offsets to check for other roads, outline of (s, u)).


def _box(s0: float, s1: float, u0: float, u1: float) -> list:
    return [(s0, u0), (s1, u0), (s1, u1), (s0, u1)]


def _city_marks(road: Road, module: Module) -> list:
    L, out = road.length, []
    crossing = L >= 100 and not module.busy and not module.roads and not module.zones
    for side in (1, -1):
        spots = _spread(0, L, 10)
        w = L / len(spots) / 2
        for s in spots:
            # Follows the edge where the width changes; neighbours overlap a little.
            edge = lambda s: side * (road.half_at(min(max(s, 0), L)) - 3)
            a, b = edge(s - w), edge(s + w)
            out.append(("edge", s, [edge(s)], [(s - w - 0.01, a - 0.6), (s + w + 0.01, b - 0.6), (s + w + 0.01, b + 0.6), (s - w - 0.01, a + 0.6)]))
    for s in _spread(0, L, 20):
        if not crossing or abs(s - L / 2) > 20:
            out.append(("line", s, [0], _box(s - 6, s + 6, -1, 1)))
    if crossing:
        h = road.half_at(L / 2) - 6
        for u in _spread(-h, h, 8):
            out.append(("edge", L / 2, [u], _box(L / 2 - 7, L / 2 + 7, u - 2, u + 2)))
        for d in (-11, 11):
            out.append(("edge", L / 2, [0], _box(L / 2 + d - 0.8, L / 2 + d + 0.8, -h, h)))
    if L >= 70:
        s, u = 0.2 * L, -road.half_at(0.2 * L) / 2
        arc = lambda r, a0, a1, n: [(s + r * math.cos(math.radians(a0 + (a1 - a0) * k / n)), u + r * math.sin(math.radians(a0 + (a1 - a0) * k / n))) for k in range(n + 1)]
        for q in range(4):
            out.append(("cover", s, [u], arc(5.4, 90 * q + 4, 90 * q + 86, 6) + arc(4.2, 90 * q + 86, 90 * q + 4, 6)))
        for d in (-2, 0, 2):
            out.append(("cover", s, [u], _box(s + d - 0.5, s + d + 0.5, u - 2.6, u + 2.6)))
    return out


def _race_marks(road: Road, module: Module) -> list:
    out = []
    for k, s in enumerate(_spread(0, road.length, 27)):
        h = road.half_at(s)
        if road.bends(s) or module.roads:
            for d in (-5, 1.5):
                out.append(("line", s, [-8, 8], [(s + d, -8), (s + d + 3, -8), (s + d + 7, 0), (s + d + 3, 8), (s + d, 8), (s + d + 4, 0)]))
        else:
            # A box on the starting grid, left and right in turn.
            u, w = (1 if k % 2 else -1) * h * 0.48, h * 0.34
            out.append(("line", s, [u], [(s - 3, u - w), (s + 6, u - w), (s + 6, u + w), (s - 3, u + w), (s - 3, u + w - 1.5), (s + 4.2, u + w - 1.5), (s + 4.2, u - w + 1.5), (s - 3, u - w + 1.5)]))
    return out


def _dragon_marks(road: Road, module: Module) -> list:
    out = []
    for s in _spread(0, road.length, 11):
        h = road.half_at(s) - 4
        curve = lambda d: [(s - 2.5 + d + 5 * (1 - (k / 6) ** 2), h * k / 6) for k in range(-6, 7)]
        out.append(("belly", s, [-h, 0, h], curve(0) + curve(1.3)[::-1]))
    return out


MARKS = {"city": _city_marks, "race": _race_marks, "dragon": _dragon_marks}


# ------------------------------------------------------------------------- use


def themed(generator):
    """Adds the road styles to a generator of track pieces."""

    def make(p: dict) -> Module:
        plain = generator(p)
        if p.get("theme", "plain") == "plain":
            return plain
        theme = Theme(plain)
        whole = lambda: plain.body(0, plain.length)
        parts = None
        if plain.parts:
            zoned = {z[2] for z in theme.zones}
            parts = lambda gap: [replace(i, solid=theme.dress(i.solid, n)) if n in zoned else i for n, i in enumerate(plain.parts(gap))]
        body = (lambda a, b: theme.dress(plain.body(a, b), None, a, b)) if plain.split != "nowhere" else lambda *_: theme.dress(whole())

        def preview():
            extra = plain.preview()[1:] if plain.preview else []
            base = plain.preview()[0][1] if plain.preview else whole()
            return [*theme.preview(base), *extra]

        return replace(plain, body=body, parts=parts, preview=preview)

    return make
