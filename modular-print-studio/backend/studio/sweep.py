"""Track paths, and solids swept along them.

A path is a plan-view centre line (straights and arcs) plus a height and a
banking profile along its length `s`. Any stretch [s0, s1] can be swept on its
own, which is how oversized modules are split: by rebuilding shorter pieces,
not by slicing a finished mesh.
"""

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

import manifold3d as m3
import numpy as np

CHORD_TOLERANCE = 0.04  # mm between a true arc and its facets
PROFILE_STEP = 3.0  # mm between sections where height or banking varies


@dataclass(frozen=True)
class Frame:
    x: float
    y: float
    heading: float  # radians
    z: float  # driving surface at the low edge
    bank: float  # radians; > 0 raises the right-hand edge


@dataclass(frozen=True)
class Path:
    """segments: (length, curvature); positive curvature turns left."""

    segments: Sequence[tuple[float, float]]
    z: Callable[[float], float]
    bank: Callable[[float], float] = field(default=lambda s: 0.0)
    flat: bool = True  # height and banking are constant

    @property
    def length(self) -> float:
        return sum(l for l, _ in self.segments)

    def frame(self, s: float) -> Frame:
        x = y = h = 0.0
        left = s
        last = len(self.segments) - 1
        for i, (length, k) in enumerate(self.segments):
            # Outside the path, continue straight on from the end.
            step = min(left, length)
            if step < 0 or abs(k) < 1e-12:
                x += step * math.cos(h)
                y += step * math.sin(h)
            else:
                x += (math.sin(h + k * step) - math.sin(h)) / k
                y -= (math.cos(h + k * step) - math.cos(h)) / k
                h += k * step
            left -= step
            if step < 0 or left <= 1e-9:
                break
            if i == last:
                x += left * math.cos(h)
                y += left * math.sin(h)
        on_path = min(max(s, 0.0), self.length)
        return Frame(x, y, h, self.z(on_path), self.bank(on_path))

    def stations(self, s0: float, s1: float, half_width: float) -> list[float]:
        points = {s0, s1}
        start = 0.0
        for length, k in self.segments:
            end = start + length
            a, b = max(s0, start), min(s1, end)
            if b > a:
                points |= {a, b}
                step = b - a
                if abs(k) > 1e-12:
                    outer = 1 / abs(k) + half_width
                    step = 2 * math.acos(1 - CHORD_TOLERANCE / outer) / abs(k)
                if not self.flat:
                    step = min(step, PROFILE_STEP)
                n = math.ceil((b - a) / step - 1e-9)
                points |= {a + (b - a) * i / n for i in range(1, n)}
            start = end
        ordered = sorted(points)
        kept = [ordered[0]]
        for p in ordered[1:]:
            if p - kept[-1] > 1e-6:
                kept.append(p)
        return kept


# Outline as [(offset to left, z)], counter-clockwise.
Section = Callable[[Frame], Sequence[tuple[float, float]]]


def sweep(path: Path, section: Section, s0: float, s1: float, half_width: float) -> m3.Manifold:
    rings = []
    for s in path.stations(s0, s1, half_width):
        f = path.frame(s)
        pts = np.asarray(section(f), dtype=float)
        sin, cos = math.sin(f.heading), math.cos(f.heading)
        rings.append(np.column_stack([f.x - pts[:, 0] * sin, f.y + pts[:, 0] * cos, pts[:, 1]]))
    n, m = len(rings), len(rings[0])

    i = np.arange((n - 1) * m)
    nxt = i - i % m + (i % m + 1) % m
    sides = np.concatenate([np.column_stack([i, nxt, i + m]), np.column_stack([nxt, nxt + m, i + m])])
    cap = np.asarray(m3.triangulate([np.asarray(section(path.frame(s0)), dtype=float)]))
    cap_end = np.asarray(m3.triangulate([np.asarray(section(path.frame(s1)), dtype=float)]))
    tris = np.concatenate([sides, cap[:, ::-1], cap_end + (n - 1) * m])

    solid = m3.Manifold(m3.Mesh64(np.concatenate(rings), tris.astype(np.uint64)))
    if solid.status() != m3.Error.NoError or solid.volume() <= 0:
        raise RuntimeError(f"Sweep produced an invalid solid: {solid.status()}, {solid.volume()}")
    return solid
