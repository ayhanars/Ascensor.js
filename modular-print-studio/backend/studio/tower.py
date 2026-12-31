"""Parking towers: open levels that stack without tools.

Each level is a deck with a post on every bay line, front and back. A peg on top
of each post drops into a socket under the level above, so gravity holds the
tower together and levels can be added at any time. Every level is identical and
prints upright as it stands; the roof prints upside down. Neither needs supports.

Coordinates, printed and assembled: X across the bays, Z up, back at y = 0,
cars drive in from the front at -Y.
"""

import math
from dataclasses import dataclass

import manifold3d as m3

from .garage import Block, rectangle_turn
from .generators import BASE, Module, Port

POST = 10.0
PEG, PEG_HEIGHT = 5.0, 4.5
SOCKET_DEPTH = 5.0
RAIL, RAIL_HEIGHT = 2.4, 8.0  # low wall at the back and sides
LIP = 2.0  # ridge at the front edge that stops cars rolling out
LIP_LENGTH = 4.0
ROOF = 3.0
NOMINAL_GAP = 0.2  # for the preview, which doesn't know the fit setting


@dataclass(frozen=True)
class Tower:
    bays: int
    levels: int
    bay: tuple[float, float]
    clear: float
    roof: bool

    by_design = True  # always several parts, whatever the printer

    @property
    def extent(self) -> tuple[float, float]:
        """Width and height as seen from the front."""
        return self.bays * (self.bay[0] + POST) + POST, self.levels * self.rise + (ROOF + 3.5 if self.roof else 0)

    @property
    def rise(self) -> float:
        return BASE + self.clear

    @property
    def deep(self) -> float:
        return self.bay[1] + RAIL + LIP_LENGTH

    @property
    def height(self) -> float:
        return self.rise + PEG_HEIGHT

    @property
    def capacity(self) -> int:
        return self.bays * self.levels

    def outer_edges(self) -> list:
        return []

    def _posts(self, solid: m3.Manifold) -> m3.Manifold:
        """A copy of something centred on each post."""
        xs = [POST / 2 + i * (self.bay[0] + POST) for i in range(self.bays + 1)]
        ys = (-POST / 2, POST / 2 - self.deep)
        return m3.Manifold.batch_boolean([solid.translate((x, y, 0)) for x in xs for y in ys], m3.OpType.Add)

    def _socket(self, gap: float) -> m3.Manifold:
        size = PEG + 2 * gap
        return m3.Manifold.cube((size, size, SOCKET_DEPTH + 1)).translate((-size / 2, -size / 2, -1))

    def level(self, gap: float) -> m3.Manifold:
        w, d, rise = self.extent[0], self.deep, self.rise
        box = lambda x, y, sx, sy, h: m3.Manifold.cube((sx, sy, h)).translate((x, y, 0))
        ridge = m3.CrossSection([[(-d, BASE - 1), (-d + LIP_LENGTH, BASE - 1), (-d + LIP_LENGTH, BASE), (-d + LIP, BASE + LIP), (-d, BASE)]])
        # The peg narrows at the top, to find its socket easily.
        low, high = m3.Manifold.cube((PEG, PEG, 3.5)), m3.Manifold.cube((PEG - 2, PEG - 2, PEG_HEIGHT + 1))
        peg = m3.Manifold.batch_hull([low.translate((-PEG / 2, -PEG / 2, 0)), high.translate((1 - PEG / 2, 1 - PEG / 2, 0))])
        peg = peg.trim_by_plane((0, 0, -1), -PEG_HEIGHT).translate((0, 0, rise))
        solid = [
            box(0, -d, w, d, BASE),
            box(0, -RAIL, w, RAIL, BASE + RAIL_HEIGHT),
            box(0, -d, RAIL, d, BASE + RAIL_HEIGHT),
            box(w - RAIL, -d, RAIL, d, BASE + RAIL_HEIGHT),
            m3.Manifold.extrude(ridge, w).rotate((90, 0, 90)),
            self._posts(box(-POST / 2, -POST / 2, POST, POST, rise)),
            self._posts(peg),
        ]
        return m3.Manifold.batch_boolean(solid, m3.OpType.Add) - self._posts(self._socket(gap))

    def top(self, gap: float) -> m3.Manifold:
        """The roof, as printed: outside down."""
        w, d = self.extent[0], self.deep
        plate = m3.Manifold.cube((w, d, ROOF)).translate((0, -d, 0))
        boss = m3.Manifold.cube((POST, POST, ROOF + 3.5)).translate((-POST / 2, -POST / 2, 0))
        socket = self._socket(gap).rotate((180, 0, 0)).translate((0, 0, ROOF + 3.5))
        return plate + self._posts(boss) - self._posts(socket)

    def _cap(self, flat: m3.Manifold) -> m3.Manifold:
        return flat.rotate((180, 0, 0)).translate((0, -self.deep, self.levels * self.rise + ROOF + 3.5))

    def whole(self) -> m3.Manifold:
        one = self.level(NOMINAL_GAP)
        solids = [one.translate((0, 0, i * self.rise)) for i in range(self.levels)]
        if self.roof:
            solids.append(self._cap(self.top(NOMINAL_GAP)))
        return m3.Manifold.batch_boolean(solids, m3.OpType.Add)

    def split(self, bed, clearance: float) -> list[Block] | None:
        w, h = self.extent
        turn = rectangle_turn(w, self.deep, bed)
        if self.height > bed[2] + 1e-6 or turn is None:
            return None
        flat = self.level(clearance)
        out = []
        for i in range(self.levels):
            z = i * self.rise
            out.append(Block("", " level", flat, flat.translate((0, 0, z)), turn, (0.0, z, w, z + self.rise), []))
        if self.roof:
            lid = self.top(clearance)
            out.append(Block("roof", " roof", lid, self._cap(lid), turn, (0.0, self.levels * self.rise, w, h), []))
        return out

    def too_small_for(self, v) -> str | None:
        w, d, h = v.width + 1, v.length + 1, v.height + LIP + 1
        if self.bay[0] >= w and self.bay[1] >= d and self.clear >= h:
            return None
        return f"Bays need to be at least {w:g} mm wide, {d:g} mm long and {h:g} mm high."


def parking_tower(p: dict) -> Module:
    tower = Tower(int(p["bays"]), int(p["levels"]), (p["bay_width"], p["bay_length"]), p["clear_height"], p["roof"] == "covered")
    ports = [Port("bottom", "both", 0, 0, 270, 0, "tower_bottom")]
    if not tower.roof:
        ports.append(Port("top", "both", 0, 0, 90, tower.levels * tower.rise, "tower_top"))
    return Module(p, ports, 0, lambda *_: tower.whole(), "nowhere", grid=tower)


def tips_over(top: float, tower: Tower) -> bool:
    return top > 5 * min(tower.extent[0], tower.deep)


assert math.isclose(PEG_HEIGHT + 0.5, SOCKET_DEPTH)  # posts carry the weight, not pegs
