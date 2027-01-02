"""Geometry rules for each kind of track module.

A generator turns validated parameters into a `Module`: its connection points
and a `body(s0, s1)` function that builds any stretch of it.

Local coordinates: the first connection sits at the origin and travel is +X.
"""

import math
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from typing import Any

import manifold3d as m3
import numpy as np

from .errors import ParameterError
from .mcs import CURRENT as MCS
from .sweep import CHORD_TOLERANCE, Frame, Path, sweep

BASE = MCS.base_thickness
OVERCUT = 1.0
FLAT_END = 11.0  # level road at both ends of a slope: the hook of the next piece reaches in this far
MIN_PIECE = 2 * (MCS.key_half_length + 3)  # room for the pockets of both ends


@dataclass(frozen=True)
class Port:
    id: str
    direction: str  # in | out | both. Descriptive: MCS ends are interchangeable.
    x: float
    y: float
    rotation: float  # degrees, pointing out of the module
    elevation: float
    type: str = "track"  # see design.MATES for which types join
    width: float | None = None  # of the track here, if it changes along the module


@dataclass(frozen=True)
class Item:
    """One part of a module that always prints as several."""

    note: str  # added to the module's name
    role: str  # "" for the main parts
    solid: m3.Manifold  # as assembled
    flat: m3.Manifold | None = None  # as printed, if that differs


@dataclass(frozen=True)
class Module:
    params: dict
    ports: list[Port]
    length: float
    body: Callable[[float, float], m3.Manifold]
    # Where a joint may be placed: "anywhere", "nowhere", or explicit positions.
    split: str | list[float] = "anywhere"
    path: Path | None = None
    info: dict = field(default_factory=dict)  # facts used by design checks
    grid: Any = None  # a garage.Grid, for modules made of compartments
    parts: Callable[[float], list[Item]] | None = None  # for a given fit; None if it's a single body
    preview: Callable[[], list[tuple[str, m3.Manifold]]] | None = None  # coloured bodies, to show on screen; the first has the joints
    joined: bool = False  # parts() already has the joints, and only the built-in ones
    one_base: bool = False  # all ends are on the first part
    # For the road styles (themes.py):
    roads: list[tuple[Path, tuple[float, float, float]]] | None = None  # each with (x, y, rotation), if not just `path`
    zones: list[tuple[float, float, int]] | None = None  # stretches where things may stand on the walls, and on which part
    busy: tuple[float, float] | None = None  # stretch that has its own marks on the road
    eave: float | None = None  # height of the outer walls, if not wall_height
    ridge: float | None = None  # height of a roof over the road
    half_at: Callable[[float], float] | None = None  # half the width of the road, if it changes
    void: Callable[[], m3.Manifold] | None = None  # openings through the whole piece
    # Cuts for a piece that isn't one path: a plane (normal x, y, offset), and the road joints on it (x, y, heading in degrees).
    # A fourth value says that the part ahead stands on the joint and is lowered onto it.
    slices: list[tuple[tuple[float, float, float], list[tuple]]] = field(default_factory=list)
    hub: tuple[float, float] = (0.0, 0.0)  # parts that are equal when turned around here print as copies


# ---------------------------------------------------------------- sections


RAIL_STEPS = 6


def rail(p: dict) -> list[tuple[float, float]]:
    """Top of a side wall, from its outside to the road: (distance from the road, height from the top).

    Round, like the edge of a toy track. The road styles need flat walls to stand on.
    """
    t, high = p["wall_thickness"], min(p["wall_thickness"] / 2, p["wall_height"] - 1)
    if high < 0.4 or p.get("theme", "plain") != "plain":
        return [(t, 0), (0, 0)]
    angles = [math.pi * i / RAIL_STEPS for i in range(RAIL_STEPS + 1)]
    return [(t * (1 + math.cos(a)) / 2, -high * (1 - math.sin(a))) for a in angles]


def outer_section(p: dict):
    half, t, wall = p["width"] / 2, p["wall_thickness"], p["wall_height"]
    top = rail(p)

    def section(f: Frame):
        left, right = f.z + wall, f.z + wall + p["width"] * math.tan(f.bank)
        o = half + t
        return [(-o, 0), (o, 0), *[(half + u, left + z) for u, z in top], *[(-half - u, right + z) for u, z in top[::-1]]]

    return section


def channel_section(p: dict):
    half, up = p["width"] / 2, p["wall_height"] + OVERCUT

    def section(f: Frame):
        left, right = f.z, f.z + p["width"] * math.tan(f.bank)
        return [(-half, right), (half, left), (half, left + up), (-half, right + up)]

    return section


def track_body(path: Path, p: dict, outer=None, channel=None):
    outer, channel = outer or outer_section(p), channel or channel_section(p)
    half = p["width"] / 2 + p["wall_thickness"]

    def body(s0: float, s1: float) -> m3.Manifold:
        return sweep(path, outer, s0, s1, half) - sweep(path, channel, s0 - OVERCUT, s1 + OVERCUT, half)

    return body


# ------------------------------------------------------------------ helpers


def deck(p: dict) -> float:
    return BASE + p.get("elevation", 0.0)


def level(z: float):
    return lambda s: z


def port_at(path: Path, s: float, id: str, direction: str) -> Port:
    f = path.frame(s)
    outward = f.heading if s > 0 else f.heading + math.pi
    return Port(id, direction, f.x, f.y, math.degrees(outward) % 360, f.z - BASE)


def two_ended(path: Path, p: dict, body=None, ends="ab", **kw) -> Module:
    ports = []
    if "a" in ends:
        ports.append(port_at(path, 0, "a", "in"))
    if "b" in ends:
        ports.append(port_at(path, path.length, "b", "out"))
    return Module(p, ports, path.length, body or track_body(path, p), path=path, **kw)


def pockets_fit_curve(radius: float, angle_rad: float, width: float) -> bool:
    """Pockets of both ends must not run into each other on the inside.

    Allows for MCS-1, whose pockets sit further out than MCS-2's on wide track.
    """
    inner = radius - width / 4 - MCS.head_half_width - 1
    return inner * math.tan(min(angle_rad, math.pi * 0.9) / 2) >= MCS.key_half_length + 2


def check_curve(p: dict, angle: float) -> None:
    smallest = math.ceil(p["width"] / 2 + p["wall_thickness"] + 5)
    if p["radius"] < smallest:
        raise ParameterError(
            "radius", f"A {p['width']:g} mm wide track needs a curve radius of at least {smallest} mm."
        )
    if not pockets_fit_curve(p["radius"], math.radians(angle), p["width"]):
        raise ParameterError("angle", "This curve is too short to hold its connectors. Increase the angle or radius.")


def smoothstep(t: float) -> float:
    t = min(max(t, 0.0), 1.0)
    return t * t * (3 - 2 * t)


# --------------------------------------------------------------- generators


def straight(p: dict) -> Module:
    return two_ended(Path([(p["length"], 0)], level(deck(p))), p)


def width_change(p: dict) -> Module:
    """A straight whose side walls ease from one width to another."""
    a, b, length = p["width"] / 2, p["end_width"] / 2, p["length"]
    # Walls may turn in by about 27 degrees, so cars are guided, not stopped.
    shortest = math.ceil(3 * abs(b - a))
    if length < shortest:
        raise ParameterError("length", f"This change of width must be at least {shortest} mm long.")
    sections = {}
    for name, make in (("outer", outer_section), ("channel", channel_section)):
        # On a straight, x is the distance along the track.
        sections[name] = lambda f, make=make: make({**p, "width": 2 * (a + (b - a) * smoothstep(f.x / length))})(f)
    path = Path([(length, 0)], level(deck(p)), flat=False)
    ports = [replace(port_at(path, 0, "a", "in"), width=2 * a), replace(port_at(path, length, "b", "out"), width=2 * b)]
    return Module(p, ports, length, track_body(path, p, sections["outer"], sections["channel"]), path=path, info={"narrowest": 2 * min(a, b)},
                  half_at=lambda s: a + (b - a) * smoothstep(s / length))  # fmt: skip


TRAVEL = 15.0  # how far the adjustable straight slides either way
FINGER = 40.0  # leaves 10 mm of overlap when fully pulled out
FINGER_WIDTH = 2.8  # at most, with its gaps: narrower than a wheel, so wheels never drop between them
SLIDE_GAP = 0.2  # per side


def adjustable(p: dict) -> Module:
    """Two halves whose floors interlock like combs and slide along each other.

    Fingers are as deep as the floor, so both halves print flat, and cars roll
    over the gap on them. The outer fingers carry the side walls.
    """
    length, half = p["length"], p["width"] / 2 + p["wall_thickness"]
    root = (length - FINGER - TRAVEL) / 2
    edge = max(FINGER_WIDTH, p["wall_thickness"] + SLIDE_GAP)
    inner = math.ceil(2 * (half - edge) / FINGER_WIDTH - 1e-9)
    inner += 1 - inner % 2  # odd, so that one half has both walls
    lane = 2 * (half - edge) / inner
    sides = [-half - 1, *(-half + edge + i * lane for i in range(inner + 1)), half + 1]
    lanes = inner + 2
    path = Path([(length, 0)], level(deck(p)))
    plain = track_body(path, p)(0, length)

    def part(x0: float, x1: float, fingers: range, tip: float) -> m3.Manifold:
        box = lambda a, b, y0, y1: m3.Manifold.cube((b - a, y1 - y0, 100)).translate((a, y0, -1))
        keep = [box(x0, x1, -half - 1, half + 1)]
        for i in fingers:
            keep.append(box(min(x0, tip), max(x1, tip), sides[i] + SLIDE_GAP, sides[i + 1] - SLIDE_GAP))
        return plain ^ m3.Manifold.batch_boolean(keep, m3.OpType.Add)

    def halves() -> list[m3.Manifold]:
        return [part(0, root, range(0, lanes, 2), root + FINGER), part(length - root, length, range(1, lanes, 2), length - root - FINGER)]

    whole = lambda *_: m3.Manifold.batch_boolean(halves(), m3.OpType.Add)
    parts = lambda _: [Item(f" (part {i} of 2)", "", solid) for i, solid in enumerate(halves(), 1)]
    return two_ended(path, p, whole, split="nowhere", parts=parts, zones=[(0, root, 0), (length - root, length, 1)])


def curve(p: dict) -> Module:
    check_curve(p, p["angle"])
    r, length = p["radius"], p["radius"] * math.radians(p["angle"])
    lean = math.radians(p.get("banking", 0.0))
    if not lean:
        return two_ended(Path([(length, 1 / r)], level(deck(p))), p, info={"radius": r})

    def bank(s: float) -> float:
        # Flat at both ends so it meets ordinary track without a step.
        return math.atan(math.tan(lean) * smoothstep((min(s, length - s) - FLAT_END) / max(1, (length - 2 * FLAT_END) * 0.35)))

    path = Path([(length, 1 / r)], level(deck(p)), bank, flat=False)
    return two_ended(path, p, info={"radius": r})


def climbing_curve(p: dict) -> Module:
    """A curve that rises on its way. Turned around, it goes down the other way."""
    check_curve(p, p["angle"])
    r, h, z0 = p["radius"], p["height"], deck(p)
    length = r * math.radians(p["angle"])
    run = length - 2 * FLAT_END
    # No steeper than 25 degrees half way.
    if run <= 0 or 1.5 * h / run > math.tan(math.radians(25)):
        raise ParameterError("height", "This curve climbs too steeply. Lower the climb, or increase the angle or radius.")
    side = 1 if p["direction"] == "left" else -1
    path = Path([(length, side / r)], lambda s: z0 + h * smoothstep((s - FLAT_END) / run), flat=False)
    return two_ended(path, p, info={"radius": r, "crest_radius": run**2 / (6 * h)})


WALL_TOP = math.radians(75)  # how steep a wall curve gets
WALL_STEPS = 12


def wall_curve(p: dict) -> Module:
    """A curve whose outer half rolls up into a wall, for cars to ride on.

    The profile is an arc that starts level in the middle of the road and ends at 75
    degrees. It grows out of the flat road, and back into it, near both ends.
    """
    check_curve(p, p["angle"])
    r, half, t, wall = p["radius"], p["width"] / 2, p["wall_thickness"], p["wall_height"]
    length = r * math.radians(p["angle"])
    ease = max(1.0, (length - 2 * FLAT_END) * 0.35)
    reach = max(half, p["rise"] * math.sin(WALL_TOP) / (1 - math.cos(WALL_TOP)))
    path = Path([(length, 1 / r)], level(deck(p)), flat=False)

    def arc(f: Frame) -> list[tuple[float, float]]:
        """The road surface from its middle to its outer edge."""
        s = math.atan2(math.sin(f.heading), math.cos(f.heading)) * r
        s = s if s >= -OVERCUT - 1 else s + 2 * math.pi * r
        up = smoothstep((min(s, length - s) - FLAT_END) / ease)
        wide, high = half + (reach - half) * up, p["rise"] * up
        angles = [WALL_TOP * i / WALL_STEPS for i in range(WALL_STEPS + 1)]
        return [(-wide * math.sin(a) / math.sin(WALL_TOP), f.z + high * (1 - math.cos(a)) / (1 - math.cos(WALL_TOP))) for a in angles]

    top = rail(p)

    def outer(f: Frame):
        u, z = arc(f)[-1]
        return [(u - t, 0), (half + t, 0), *[(half + a, f.z + wall + b) for a, b in top], *[(u - a, z + wall + b) for a, b in top[::-1]]]

    def channel(f: Frame):
        surface = arc(f)
        u, z = surface[-1]
        return [*surface[::-1], (half, f.z), (half, f.z + wall + OVERCUT), (u, z + wall + OVERCUT)]

    widest = reach + t
    body = lambda s0, s1: sweep(path, outer, s0, s1, widest) - sweep(path, channel, s0 - OVERCUT, s1 + OVERCUT, widest)
    return two_ended(path, p, body, info={"radius": r})


def s_curve(p: dict) -> Module:
    check_curve(p, p["angle"])
    r = p["radius"]
    arc = r * math.radians(p["angle"])
    return two_ended(Path([(arc, 1 / r), (arc, -1 / r)], level(deck(p))), p, info={"radius": r})


def chicane(p: dict) -> Module:
    # Out, back across and in again: four arcs that return to the centre line.
    a = math.radians(p["angle"])
    r = p["length"] / (4 * math.sin(a))
    q = {**p, "radius": r}
    try:
        check_curve(q, p["angle"] * 2)
    except ParameterError:
        raise ParameterError("length", "This chicane is too tight. Make it longer or reduce the angle.") from None
    path = Path([(r * a, 1 / r), (2 * r * a, -1 / r), (r * a, 1 / r)], level(deck(p)))
    return two_ended(path, p, info={"radius": r})


def ramp(p: dict) -> Module:
    z0, h, length = deck(p), p["height"], p["length"]
    run = length - 2 * FLAT_END
    path = Path([(length, 0)], lambda s: z0 + h * smoothstep((s - FLAT_END) / run), flat=False)
    return two_ended(path, p, info={"crest_radius": run**2 / (6 * h)})


def jump(p: dict) -> Module:
    z0, h, slope = deck(p), p["height"], math.tan(math.radians(p["incline"]))
    ease = min(80.0, 2 * h / slope)
    length = FLAT_END + ease + (h - ease * slope / 2) / slope

    def z(s: float) -> float:
        s = max(0.0, s - FLAT_END)
        return z0 + (slope * s * s / (2 * ease) if s < ease else slope * (s - ease / 2))

    # Only the entry connects; the far end is the take-off lip.
    path = Path([(length, 0)], z, flat=False)
    return two_ended(path, p, ends="a", info={"dip_radius": ease / slope})


def landing(p: dict) -> Module:
    z0, slope, length = deck(p), math.tan(math.radians(p["incline"])), p["length"]
    ease = (length - FLAT_END) / 2

    def z(s: float) -> float:
        left = max(0.0, length - FLAT_END - s)
        return z0 + (slope * left * left / (2 * ease) if left < ease else slope * (left - ease / 2))

    path = Path([(length, 0)], z, flat=False)
    return two_ended(path, p, ends="b", info={"dip_radius": ease / slope})


def _bump(p: dict, h: float) -> Path:
    z0, length = deck(p), p["length"]
    run = length - 2 * FLAT_END
    return Path([(length, 0)], lambda s: z0 + h * (1 - math.cos(2 * math.pi * min(max((s - FLAT_END) / run, 0), 1))) / 2, flat=False)


def hill(p: dict) -> Module:
    r = (p["length"] - 2 * FLAT_END) ** 2 / (2 * math.pi**2 * p["height"])
    return two_ended(_bump(p, p["height"]), p, info={"crest_radius": r})


def dip(p: dict) -> Module:
    if p["depth"] > p["elevation"]:
        raise ParameterError(
            "elevation", f"A {p['depth']:g} mm dip has to start at least {p['depth']:g} mm above the ground."
        )
    r = (p["length"] - 2 * FLAT_END) ** 2 / (2 * math.pi**2 * p["depth"])
    return two_ended(_bump(p, -p["depth"]), p, info={"crest_radius": r})


TUNNEL_FLAT = 6.0  # half-width of the flat ceiling; the rest slopes at 45 degrees


def tunnel(p: dict) -> Module:
    half, t = p["width"] / 2, p["wall_thickness"]
    side = p["height"] - (half - TUNNEL_FLAT)  # where the vertical wall ends
    if side < p["wall_height"]:
        need = math.ceil(p["wall_height"] + half - TUNNEL_FLAT)
        raise ParameterError("height", f"A {p['width']:g} mm wide tunnel must be at least {need} mm high to print without supports.")
    slant = math.sqrt(2) - 1

    def outer(f: Frame):
        o, eave, top, tf = half + t, f.z + side + slant * t, f.z + p["height"] + t, TUNNEL_FLAT + slant * t
        return [(-o, 0), (o, 0), (o, eave), (tf, top), (-tf, top), (-o, eave)]

    def channel(f: Frame):
        return [(-half, f.z), (half, f.z), (half, f.z + side), (TUNNEL_FLAT, f.z + p["height"]),
                (-TUNNEL_FLAT, f.z + p["height"]), (-half, f.z + side)]  # fmt: skip

    path = Path([(p["length"], 0)], level(deck(p)))
    return two_ended(path, p, track_body(path, p, outer, channel), info={"tunnel_side": side, "tunnel_height": p["height"]}, eave=side + slant * t, ridge=p["height"] + t)


ARCH_ROOF = 5.0


def bridge(p: dict, most: int = 99) -> Module:
    """A raised straight with openings wide enough for the same track below."""
    q = {**p, "elevation": p["height"]}
    length, z = p["length"], deck(q)
    opening = p["width"] + 2 * p["wall_thickness"] + 6
    pier = MIN_PIECE
    count = min(most, int((length - 2 * 15 + pier) // (opening + pier)))
    if count < 1:
        raise ParameterError("length", f"This bridge must be at least {math.ceil(opening + 30)} mm long to have an opening.")
    slope_rise = opening / 2 - TUNNEL_FLAT
    leg = z - ARCH_ROOF - slope_rise
    if leg < BASE + p["wall_height"]:
        need = math.ceil(ARCH_ROOF + slope_rise + p["wall_height"])
        raise ParameterError("height", f"Raise the bridge to at least {need} mm so a track fits underneath.")

    abutment = (length - count * opening - (count - 1) * pier) / 2
    starts = [abutment + i * (opening + pier) for i in range(count)]
    depth = p["width"] + 2 * p["wall_thickness"] + 8  # also through what stands out from the walls
    top = z - ARCH_ROOF
    arches = []
    for x in starts:
        c, h = x + opening / 2, opening / 2
        outline = m3.CrossSection(
            [[(c - h, -OVERCUT), (c + h, -OVERCUT), (c + h, leg), (c + TUNNEL_FLAT, top), (c - TUNNEL_FLAT, top), (c - h, leg)]]
        )
        arches.append(m3.Manifold.extrude(outline, depth).rotate((90, 0, 0)).translate((0, depth / 2, 0)))
    cutter = m3.Manifold.batch_boolean(arches, m3.OpType.Add)

    path = Path([(length, 0)], level(z))
    deck_body = track_body(path, q)
    # Joints may only go through the middle of a pier.
    piers = [x - pier / 2 for x in starts[1:]]
    return two_ended(path, q, lambda a, b: deck_body(a, b) - cutter, split=piers, void=lambda: cutter)


def finish_line(p: dict) -> Module:
    path = Path([(p["length"], 0)], level(deck(p)))
    plain = track_body(path, p)
    if p["decoration"] == "none":
        return two_ended(path, p, plain)

    groove, z, mid = 0.4, deck(p), p["length"] / 2
    if p["decoration"] == "line":
        cells = [(mid - 4, -p["width"] / 2 + 2, 8, p["width"] - 4)]
    else:
        across = max(4, round(p["width"] / 8))
        size = p["width"] / across
        # Cells are a hair smaller than the grid so corners never touch.
        cells = [
            (mid + (row - 1.5) * size + 0.1, -p["width"] / 2 + col * size + 0.1, size - 0.2, size - 0.2)
            for row in range(3) for col in range(across) if (row + col) % 2 == 0
        ]  # fmt: skip
    cutter = m3.Manifold.batch_boolean(
        [m3.Manifold.cube((sx, sy, groove + OVERCUT)).translate((x, y, z - groove)) for x, y, sx, sy in cells],
        m3.OpType.Add,
    )
    reach = 7 if p["decoration"] == "line" else 1.5 * size + 3
    return two_ended(path, p, lambda a, b: plain(a, b) - cutter, busy=(mid - reach, mid + reach))


def _branched(p: dict, branches: list[tuple[Path, tuple[float, float, float]]], ports: list[Port], info: dict) -> Module:
    half = p["width"] / 2 + p["wall_thickness"]
    outer, channel = outer_section(p), channel_section(p)

    def body(_s0: float, _s1: float) -> m3.Manifold:
        solids, voids = [], []
        for path, (x, y, angle) in branches:
            turn = lambda m: m.rotate((0, 0, angle)).translate((x, y, 0))
            solids.append(turn(sweep(path, outer, 0, path.length, half)))
            voids.append(turn(sweep(path, channel, -OVERCUT, path.length + OVERCUT, half)))
        return m3.Manifold.batch_boolean(solids, m3.OpType.Add) - m3.Manifold.batch_boolean(voids, m3.OpType.Add)

    return Module(p, ports, max(b[0].length for b in branches), body, split="nowhere", info=info, roads=branches)


def splitter(p: dict) -> Module:
    half_angle = math.radians(p["angle"] / 2)
    stem, r = 16.0, p["radius"]
    outer = p["width"] / 2 + p["wall_thickness"]
    if r < outer + 5:
        raise ParameterError("radius", f"A {p['width']:g} mm wide track needs a curve radius of at least {math.ceil(outer + 5)} mm.")
    # Run the arms on until their end faces are fully clear of each other.
    apart = outer * math.cos(half_angle) + 2 - r * (1 - math.cos(half_angle))
    run = max(MIN_PIECE / 2, apart / math.sin(half_angle))
    paths = [Path([(stem, 0), (r * half_angle, side / r), (run, 0)], level(deck(p))) for side in (1, -1)]
    merging = p["_merge"]
    ports = [
        port_at(paths[0], 0, "a", "out" if merging else "in"),
        port_at(paths[0], paths[0].length, "left", "in" if merging else "out"),
        port_at(paths[1], paths[1].length, "right", "in" if merging else "out"),
    ]
    return _branched(p, [(path, (0, 0, 0)) for path in paths], ports, {"radius": r})


def crossroad(p: dict) -> Module:
    length = p["length"]
    smallest = math.ceil(p["width"] + 2 * p["wall_thickness"] + MIN_PIECE)
    if length < smallest:
        raise ParameterError("length", f"This crossroad must be at least {smallest} mm long.")
    path = Path([(length, 0)], level(deck(p)))
    e = p["elevation"]
    ports = [Port("a", "both", 0, 0, 180, e), Port("b", "both", length, 0, 0, e),
             Port("left", "both", length / 2, length / 2, 90, e), Port("right", "both", length / 2, -length / 2, 270, e)]  # fmt: skip
    return _branched(p, [(path, (0, 0, 0)), (path, (length / 2, -length / 2, 90))], ports, {})


def _cube(x0: float, x1: float, y0: float, y1: float, z0: float, z1: float) -> m3.Manifold:
    return m3.Manifold.cube((x1 - x0, y1 - y0, z1 - z0)).translate((x0, y0, z0))


def overpass(p: dict) -> Module:
    """Two roads that cross, one over the other, as one part."""
    length, base = p["length"], p["elevation"]
    over = bridge({**p, "height": p["height"] + base}, most=1)
    opening = p["width"] + 2 * p["wall_thickness"] + 6
    leg = deck({"elevation": p["height"]}) - ARCH_ROOF - (opening / 2 - TUNNEL_FLAT)
    if leg < BASE + p["wall_height"]:
        need = math.ceil(ARCH_ROOF + opening / 2 - TUNNEL_FLAT + p["wall_height"])
        raise ParameterError("height", f"Raise the upper road to at least {need} mm so cars fit underneath.")
    half, outer = p["width"] / 2, p["width"] / 2 + p["wall_thickness"]
    path = Path([(length, 0)], level(deck(p)))

    def body(*_) -> m3.Manifold:
        # Fills the gap between the walls of the lower road and the legs of the bridge.
        fill = [_cube(length / 2 - outer + 0.5, length / 2 + outer - 0.5, *y, 0, deck(p) + p["wall_height"]) for y in ((half + 1, opening / 2 + 1), (-opening / 2 - 1, -half - 1))]
        return m3.Manifold.batch_boolean([over.body(0, length).rotate((0, 0, 90)).translate((length / 2, -length / 2, 0)), track_body(path, p)(0, length), *fill], m3.OpType.Add)

    at = length / 2
    ports = [Port("a", "both", 0, 0, 180, base), Port("b", "both", length, 0, 0, base),
             Port("left", "both", at, at, 90, base + p["height"]), Port("right", "both", at, -at, 270, base + p["height"])]  # fmt: skip
    return Module(p, ports, length, body, split="nowhere", info={"tunnel_height": p["height"] - ARCH_ROOF, "tunnel_side": leg - BASE + p["wall_thickness"] + 3})


DROP = 6.0  # a landing starts this much lower than the take-off ends


def jump_over(p: dict) -> Module:
    """A take-off and a landing with another road between them, on one line of joints."""
    z0, slope, h = deck(p), math.tan(math.radians(p["incline"])), p["height"]
    half, outer = p["width"] / 2, p["width"] / 2 + p["wall_thickness"]
    gap = 2.0 * math.ceil(outer)
    across = gap + 2 * STEM

    def rise(h: float) -> tuple[float, float, Callable[[float], float]]:
        """Length, easing and height of a slope up to h. Whole millimetres, so that the parts share a face."""
        ease = min(80.0, 2 * h / slope)
        run = ease + (h - ease * slope / 2) / slope
        length = float(math.ceil(FLAT_END + run))

        def z(s: float) -> float:
            s = max(0.0, s - (length - run))
            return z0 + (slope * s * s / (2 * ease) if s < ease else slope * (s - ease / 2))

        return length, ease, z

    up, ease, z_up = rise(h)
    down, ease_down, z_down = rise(h - DROP)
    start, end = up + gap, up + gap + down
    middle = up + gap / 2
    take_off = Path([(up, 0)], z_up, flat=False)
    landing = Path([(down, 0)], lambda s: z_down(down - s), flat=False)

    def body(*_) -> m3.Manifold:
        top = z0 + p["wall_height"]
        # Between the ramps, the walls of the lower road are wide enough to touch them.
        walls = sweep(Path([(across, 0)], level(z0)), outer_section(p), 0, across, outer).rotate((0, 0, 90)).translate((middle, -across / 2, 0))
        road = (walls + _cube(up, start, -outer, outer, 0, top)) - _cube(middle - half, middle + half, -across, across, z0, z0 + p["wall_height"] + OVERCUT)
        return m3.Manifold.batch_boolean([track_body(take_off, p)(0, up), road, track_body(landing, p)(0, down).translate((start, 0, 0))], m3.OpType.Add)

    e = p["elevation"]
    ports = [Port("a", "in", 0, 0, 180, e), Port("b", "out", end, 0, 0, e), Port("left", "both", middle, across / 2, 90, e), Port("right", "both", middle, -across / 2, 270, e)]
    slices = [((1, 0, up), [(up, 0, 180, True)]), ((1, 0, start), [(start, 0, 0, True)])]
    return Module(p, ports, end, body, split="nowhere", info={"dip_radius": min(ease, ease_down) / slope}, slices=slices, hub=(middle, 0))


STEM = 10.0  # straight road at every end of a roundabout


def _sector(x: float, y: float, r: float, half: float, a0: float, a1: float) -> list[tuple[float, float]]:
    """A curved stretch of road, as an outline."""
    n = math.ceil((a1 - a0) / (2 * math.acos(1 - CHORD_TOLERANCE / (r + half))))
    edge = lambda q: [(x + q * math.cos(a0 + (a1 - a0) * i / n), y + q * math.sin(a0 + (a1 - a0) * i / n)) for i in range(n + 1)]
    return [*edge(r + half), *edge(r - half)[::-1]]


def _disc(r: float) -> m3.CrossSection:
    n = 4 * math.ceil(math.pi / math.acos(1 - CHORD_TOLERANCE / r) / 4)  # the same in every quarter
    return m3.CrossSection([[(r * math.cos(2 * math.pi * i / n), r * math.sin(2 * math.pi * i / n)) for i in range(n)]])


def _tube(line: m3.CrossSection, edge: list[tuple[float, float]]) -> m3.Manifold:
    """A round rail along an outline. The edge is given as (distance to the outside, height)."""
    (right, low), (left, _) = edge[0], edge[-1]
    profile = [(left, low - 0.5), (right, low - 0.5), *edge]
    n, out = len(profile), []
    for loop in line.to_polygons():
        points, m = [], len(loop)
        for k in range(m):
            (ax, ay), (x, y), (bx, by) = loop[k - 1], loop[k], loop[(k + 1) % m]
            a, b = math.hypot(x - ax, y - ay), math.hypot(bx - x, by - y)
            nx, ny = (y - ay) / a + (by - y) / b, -(x - ax) / a - (bx - x) / b
            s = 2 / max(nx * nx + ny * ny, 2)  # so that the sides stay parallel to the line
            points += [(x + u * nx * s, y + u * ny * s, h) for u, h in profile]
        tris = []
        for k in range(m):
            i, j = k * n, (k + 1) % m * n
            for a in range(n):
                b = (a + 1) % n
                tris += [(i + a, j + a, j + b), (i + a, j + b, i + b)]
        out.append(m3.Manifold(m3.Mesh64(np.array(points), np.array(tris, dtype=np.uint64))))
    return m3.Manifold.batch_boolean(out, m3.OpType.Add)


def _ring(p: dict, ends: list[tuple[str, int]], closed: bool) -> Module:
    """A round road with ends (name, degrees) that curve into it both ways.

    Level, so it is drawn from above: first the roads, then the walls around them.
    `closed` is a full circle. Otherwise the part that faces the only end is left
    out, so that cars go round once and leave.
    """
    r, half, t, z = p["radius"], p["width"] / 2, p["wall_thickness"], deck(p)
    smallest = math.ceil(half + t + 5)
    if r < smallest:
        raise ParameterError("radius", f"A {p['width']:g} mm wide track needs a curve radius of at least {smallest} mm.")
    turn = max(half + t + 6, r * 2 / 3)  # radius of the curves at the ends
    far = math.sqrt((r + turn) ** 2 - turn**2)
    size, meet = far + STEM, math.asin(turn / (r + turn))

    def body(*_) -> m3.Manifold:
        roads = []
        for _, angle in ends:
            a = math.radians(angle)
            put = lambda q: [(x * math.cos(a) - y * math.sin(a), x * math.sin(a) + y * math.cos(a)) for x, y in q]
            roads.append(put([(far - 1, -half), (size + 3, -half), (size + 3, half), (far - 1, half)]))
            roads.append(put(_sector(far, turn, turn, half, math.pi + meet, math.pi * 1.5)))
            roads.append(put(_sector(far, -turn, turn, half, math.pi / 2, math.pi - meet)))
            if not closed:
                roads.append(put(_sector(0, 0, r, half, meet, 2 * math.pi - meet)))
        area = lambda q: sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(q, [*q[1:], q[0]]))
        road = m3.CrossSection([q if area(q) > 0 else q[::-1] for q in roads])
        if closed:
            road = road + _disc(r + half) - _disc(r - half)
        # No slivers of wall between roads that run close together.
        grow = lambda c, d: c.offset(d, m3.JoinType.Round, 2, 48)
        road = grow(grow(road, t + 0.5), -t - 0.5)
        ground = grow(road, t) ^ m3.CrossSection([[(-size, -size), (size, -size), (size, size), (-size, size)]])
        top, edge = z + p["wall_height"], rail(p)
        solid = m3.Manifold.extrude(ground, top + edge[0][1])
        if edge[0][1]:
            # A little wider than the wall: what stands out is cut off, without surfaces that almost touch.
            solid = (solid + _tube(grow(road, t / 2).simplify(0.005), [((u - t / 2) * (1 + 0.04 / t), top + h) for u, h in edge])) ^ m3.Manifold.extrude(ground, top)
        return (solid - m3.Manifold.extrude(road, p["wall_height"] + OVERCUT).translate((0, 0, z))).translate((size, 0, 0))

    ports = [Port(id, "both", size + size * math.cos(math.radians(a)), size * math.sin(math.radians(a)), a, p["elevation"]) for id, a in ends]
    if closed:
        slices = []
        for a in (45, 135):
            c, s = math.cos(math.radians(a)), math.sin(math.radians(a))
            slices.append(((-s, c, -s * size), [(size + r * c, r * s, a + 90), (size - r * c, -r * s, a + 270)]))
    else:
        slices = [((1, 0, size), [(size, r, 0), (size, -r, 0)])]
    return Module(p, ports, 2 * size, body, split="nowhere", info={"radius": min(r, turn)}, slices=slices, hub=(size, 0))


def roundabout(p: dict) -> Module:
    ends = [("a", 180), ("b", 0), ("left", 90), ("right", 270)]
    return _ring(p, ends[: int(p["exits"])], True)


def turnaround(p: dict) -> Module:
    return _ring(p, [("a", 180)], False)


GENERATORS: dict[str, Callable[[dict], Module]] = {
    "straight": straight,
    "width_change": width_change,
    "adjustable": adjustable,
    "curve": curve,
    "s_curve": s_curve,
    "chicane": chicane,
    "ramp": ramp,
    "jump": jump,
    "landing": landing,
    "hill": hill,
    "dip": dip,
    "tunnel": tunnel,
    "bridge": bridge,
    "finish_line": finish_line,
    "splitter": lambda p: splitter({**p, "_merge": False}),
    "merge": lambda p: splitter({**p, "_merge": True}),
    "crossroad": crossroad,
    "climbing_curve": climbing_curve,
    "wall_curve": wall_curve,
    "roundabout": roundabout,
    "turnaround": turnaround,
    "overpass": overpass,
    "jump_over": jump_over,
}
