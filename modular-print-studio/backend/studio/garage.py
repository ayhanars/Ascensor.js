"""Storage grids: garages, wall organisers and display cases.

A grid is `columns` x `rows` of equal compartments, one car each. It prints
lying on its back with the openings facing up, so nothing needs supports.

Every compartment takes up exactly one pitch (opening + two walls), however the
grid is cut up. So a grid can be split between any two compartments to fit a
printer, and one printed next year lines up with one printed today. In the
middle of every outer edge of every compartment, the back has an MCS-1 pocket;
a key pressed across two of them joins the neighbours.

Print coordinates: X along the columns, Y up the rows, Z from back to front.
Assembled coordinates: X along the columns, Z up, back at y = 0, front at -Y.
"""

import math
from dataclasses import dataclass

import manifold3d as m3

from . import mcs
from .errors import ParameterError
from .generators import BASE, Module, Port

LIP = 2.0  # keeps cars from rolling out
LIP_BACK, LIP_FRONT = 9.0, 5.0  # its distance behind the front edge
PAD = 3.5  # how far a cover reaches into the openings
PLATE = 2.0
POCKET_REACH = mcs.CURRENT.key_half_length + mcs.MAX_CLEARANCE
SCREW, SCREW_HEAD = 4.5, 9.0  # hole for a 4 mm countersunk screw


@dataclass(frozen=True)
class Block:
    """One printable part of a grid."""

    role: str  # "" for the main parts, otherwise "cover" or "roof"
    note: str  # added to the product's name on the parts list
    flat: m3.Manifold  # as printed
    solid: m3.Manifold  # as assembled, in the module's coordinates
    turn: float
    rect: tuple[float, float, float, float] | None  # seen from the front: x0, z0, x1, z1
    edges: list[tuple[str, float, float]]  # key positions: side, x, z


def rectangle_turn(w: float, h: float, bed) -> float | None:
    for deg in range(0, 180, 3):
        c, s = abs(math.cos(math.radians(deg))), abs(math.sin(math.radians(deg)))
        if w * c + h * s <= bed[0] + 1e-6 and w * s + h * c <= bed[1] + 1e-6:
            return float(deg)
    return None


def _shares(total: int, parts: int) -> list[int]:
    return [total // parts + (i < total % parts) for i in range(parts)]


@dataclass(frozen=True)
class Grid:
    columns: int
    rows: int
    opening: tuple[float, float]
    depth: float
    wall: float
    cover: str
    screws: bool
    side_on: bool = False

    by_design = False  # a grid is only cut up if the printer is too small

    @property
    def extent(self) -> tuple[float, float]:
        """Width and height as seen from the front."""
        return self.columns * self.pitch[0], self.rows * self.pitch[1]

    @property
    def capacity(self) -> int:
        return self.columns * self.rows

    @property
    def pitch(self) -> tuple[float, float]:
        return self.opening[0] + 2 * self.wall, self.opening[1] + 2 * self.wall

    @property
    def height(self) -> float:
        """How tall it stands on the print bed."""
        return BASE + self.depth

    def _cavity(self, c: int, r: int, columns: int, rows: int) -> tuple[float, float, float, float]:
        """Inner walls are shared, outer walls are full. Never smaller than the opening asked for."""
        (pw, ph), t = self.pitch, self.wall
        x0, x1 = c * pw + (t / 2 if c else t), (c + 1) * pw - (t / 2 if c < columns - 1 else t)
        y0, y1 = r * ph + (t / 2 if r else t), (r + 1) * ph - (t / 2 if r < rows - 1 else t)
        return x0, y0, x1, y1

    def edges(self, columns: int, rows: int) -> list[tuple[str, float, float]]:
        pw, ph = self.pitch
        out = []
        for r in range(rows):
            out += [("left", 0.0, (r + 0.5) * ph), ("right", columns * pw, (r + 0.5) * ph)]
        for c in range(columns):
            out += [("bottom", (c + 0.5) * pw, 0.0), ("top", (c + 0.5) * pw, rows * ph)]
        return out

    def outer_edges(self) -> list[tuple[str, float, float]]:
        return self.edges(self.columns, self.rows)

    def body(self, columns: int, rows: int, clearance: float | None = None) -> m3.Manifold:
        (pw, ph), t, top = self.pitch, self.wall, self.height
        w, h = columns * pw, rows * ph
        outline = [[(0, 0), (w, 0), (w, h), (0, h)]]
        for r in range(rows):
            for c in range(columns):
                x0, y0, x1, y1 = self._cavity(c, r, columns, rows)
                outline.append([(x0, y0), (x0, y1), (x1, y1), (x1, y0)])  # clockwise: a hole
        walls = m3.Manifold.extrude(m3.CrossSection(outline), top - 1).translate((0, 0, 1))
        body = walls + m3.Manifold.cube((w, h, BASE))
        # A ridge along each floor with 45 degree sides, so it prints cleanly.
        z0, z1 = top - LIP_BACK, top - LIP_FRONT
        lips = []
        for r in range(rows):
            y = self._cavity(0, r, columns, rows)[1]
            ridge = m3.CrossSection([[(y - 0.4, z0), (y, z0), (y + LIP, z0 + LIP), (y, z1), (y - 0.4, z1)]])
            lips.append(m3.Manifold.extrude(ridge, w - 1.2).rotate((90, 0, 90)).translate((0.6, 0, 0)))
        body += m3.Manifold.batch_boolean(lips, m3.OpType.Add)
        holes = []
        if self.screws:
            for c in sorted({0, columns - 1}):
                hole = m3.Manifold.cylinder(BASE + 2, SCREW / 2, SCREW / 2, 24).translate((0, 0, -1))
                head = m3.Manifold.cylinder(2.25, SCREW / 2, SCREW_HEAD / 2, 24).translate((0, 0, BASE - 2.25))
                holes.append((hole + head).translate(((c + 0.5) * pw, (rows - 0.5) * ph, 0)))
        if clearance is not None:
            for side, x, y in self.edges(columns, rows):
                holes.append(mcs.pocket(x, y, 0 if side in ("left", "right") else 90, clearance))
        return body - m3.Manifold.batch_boolean(holes, m3.OpType.Add) if holes else body

    def lid(self, columns: int, rows: int, gap: float) -> m3.Manifold:
        """A lift-off front. Its rims press lightly into the openings."""
        pw, ph = self.pitch
        inset = 0.2
        solid = [m3.Manifold.cube((columns * pw - 2 * inset, rows * ph - 2 * inset, PLATE)).translate((inset, inset, 0))]
        cuts = []

        def slab(box, by, z0, z1):
            x0, y0, x1, y1 = box
            return m3.Manifold.cube((x1 - x0 - 2 * by, y1 - y0 - 2 * by, z1 - z0)).translate((x0 + by, y0 + by, z0))

        for r in range(rows):
            for c in range(columns):
                box = self._cavity(c, r, columns, rows)
                solid.append(slab(box, gap, PLATE - 0.5, PLATE + PAD))
                cuts.append(slab(box, gap + 1.6, PLATE, PLATE + PAD + 1))
                if self.cover == "window":
                    cuts.append(slab(box, 5, -1, PLATE + 1))
                elif (c, r) == ((columns - 1) // 2, (rows - 1) // 2):
                    grip = m3.Manifold.cylinder(PLATE + 2, 8, 8, 48)
                    cuts.append(grip.translate(((box[0] + box[2]) / 2, (box[1] + box[3]) / 2, -1)))
        return m3.Manifold.batch_boolean(solid, m3.OpType.Add) - m3.Manifold.batch_boolean(cuts, m3.OpType.Add)

    def _stand(self, flat: m3.Manifold) -> m3.Manifold:
        return flat.rotate((90, 0, 0))

    def _close(self, flat: m3.Manifold, columns: int) -> m3.Manifold:
        return flat.rotate((90, 0, 180)).translate((columns * self.pitch[0], -self.height - PLATE, 0))

    def whole(self) -> m3.Manifold:
        solid = self._stand(self.body(self.columns, self.rows))
        if self.cover != "open":
            solid += self._close(self.lid(self.columns, self.rows, 0.3), self.columns)
        return solid

    def split(self, bed, clearance: float) -> list[Block] | None:
        """The fewest equal-as-possible blocks that fit the bed."""
        if self.height > bed[2] + 1e-6:
            return None
        pw, ph = self.pitch
        plans = [(a * b, abs(a - b), a, b) for a in range(1, self.columns + 1) for b in range(1, self.rows + 1)]
        for _, _, across, up in sorted(plans):
            widths, heights = _shares(self.columns, across), _shares(self.rows, up)
            if rectangle_turn(widths[0] * pw, heights[0] * ph, bed) is not None:
                break
        else:
            return None
        made, out = {}, []
        for j, rows in enumerate(heights):
            for i, columns in enumerate(widths):
                if (columns, rows) not in made:
                    flat = self.body(columns, rows, clearance)
                    lid = self.lid(columns, rows, clearance + 0.1) if self.cover != "open" else None
                    made[columns, rows] = flat, lid, rectangle_turn(columns * pw, rows * ph, bed)
                flat, lid, turn = made[columns, rows]
                x, z = sum(widths[:i]) * pw, sum(heights[:j]) * ph
                rect = (x, z, x + columns * pw, z + rows * ph)
                edges = [(side, x + ex, z + ez) for side, ex, ez in self.edges(columns, rows)]
                out.append(Block("", f", {columns} × {rows}", flat, self._stand(flat).translate((x, 0, z)), turn, rect, edges))
                if lid:
                    out.append(Block("cover", f" cover, {columns} × {rows}", lid, self._close(lid, columns).translate((x, 0, z)), turn, None, []))
        return out

    def too_small_for(self, v) -> str | None:
        across, along = (v.length, v.width) if self.side_on else (v.width, v.length)
        w, h, d = across + 1, v.height + LIP + 1, along + LIP_BACK + 1
        if self.opening[0] >= w and self.opening[1] >= h and self.depth >= d:
            return None
        return f"Openings need to be at least {w:g} × {h:g} mm and {d:g} mm deep."


def storage_grid(p: dict) -> Module:
    grid = Grid(int(p["columns"]), int(p["rows"]), (p["opening_width"], p["opening_height"]), p["depth"],
                p["wall_thickness"], p["cover"], p["mount"] == "wall", p["parking"] == "side-on")  # fmt: skip
    pw, ph = grid.pitch
    room = 2 * POCKET_REACH + SCREW_HEAD + 0.2
    if grid.screws and ph < room:
        need = math.ceil(room - 2 * grid.wall)
        raise ParameterError("opening_height", f"Openings must be at least {need} mm high to leave room for the wall screws.")
    # The last port is where a new garage goes by default: on the right.
    ports = [
        Port("bottom", "both", 0, 0, 270, 0, "grid_bottom"),
        Port("left", "both", 0, 0, 180, 0, "grid_left"),
        Port("top", "both", 0, 0, 90, grid.rows * ph, "grid_top"),
        Port("right", "both", grid.columns * pw, 0, 0, 0, "grid_right"),
    ]
    return Module(p, ports, 0, lambda *_: grid.whole(), "nowhere", grid=grid)

