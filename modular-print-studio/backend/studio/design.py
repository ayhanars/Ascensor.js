"""Turns a saved design (parameters and poses) into checked, printable parts."""

import itertools
import math
from dataclasses import dataclass, field, replace
from functools import lru_cache
from typing import Literal

import manifold3d as m3
import numpy as np
from pydantic import BaseModel, Field

from . import mcs, templates, tower
from .errors import ParameterError
from .generators import BASE, MIN_PIECE, Module, pockets_fit_curve
from .printers import PrinterChoice

# ------------------------------------------------------------ saved document


class Pose(BaseModel):
    x: float = Field(0, ge=-20000, le=20000)
    y: float = Field(0, ge=-20000, le=20000)
    z: float = Field(0, ge=0, le=5000)  # only for storage grids; tracks have their own height setting
    rotation: float = Field(0, ge=-3600, le=3600)  # degrees


class ModuleInstance(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    template_id: str = Field(max_length=16)
    template_version: str = Field("1.0", max_length=16)
    params: dict[str, float | str] = {}
    pose: Pose = Pose()
    printed: bool = False  # already made: kept in the design, left out of the files


class Vehicle(BaseModel):
    width: float = Field(32, ge=10, le=100)
    length: float = Field(75, ge=20, le=250)
    height: float = Field(25, ge=8, le=120)
    side_clearance: float = Field(4, ge=0, le=30)


class Fit(BaseModel):
    preset: Literal["tight", "standard", "loose", "custom"] = "standard"
    custom: float | None = None


class Design(BaseModel):
    schema_version: Literal[1] = 1
    mcs_version: Literal["MCS-1", "MCS-2", "MCS-3"] = "MCS-3"
    printer: PrinterChoice = PrinterChoice()
    vehicle: Vehicle = Vehicle()
    fit: Fit = Fit()
    modules: list[ModuleInstance] = Field([], max_length=150)


# ------------------------------------------------------------------ building


@dataclass
class Issue:
    severity: Literal["error", "warning"]  # errors block the download
    code: str
    message: str
    modules: list[str] = field(default_factory=list)


@lru_cache(maxsize=256)
def _build(template_id: str, version: str, params: tuple) -> tuple[Module, m3.Manifold]:
    template = templates.get(template_id, version)
    if template is None:
        raise ParameterError("template", f"Unknown piece {template_id} version {version}.")
    module = templates.generate(template, dict(params))
    return module, module.body(0, module.length)


def build(template_id: str, version: str, params: dict) -> tuple[Module, m3.Manifold]:
    return _build(template_id, version, tuple(sorted(params.items())))


@dataclass(frozen=True)
class Piece:
    """One printable part, in its module's local coordinates."""

    solid: m3.Manifold  # as assembled, with connector pockets
    turn: float  # degrees to rotate on the bed so that it fits
    flat: m3.Manifold  # as printed, before that turn
    local: m3.Manifold  # moved to a common origin, to recognise equal parts
    note: str = ""  # added to the label
    role: str = ""  # "cover" or "roof" for parts that aren't the main ones
    joints: tuple = ()  # track joints with the parts before: x, y, heading, road height
    rect: tuple[float, float, float, float] | None = None  # compartments, from the front
    edges: tuple = ()  # key positions around compartments


def bed_rotation(solid: m3.Manifold, bed: tuple[float, float, float]) -> float | None:
    """Smallest rotation that makes the part fit the build volume."""
    box = solid.bounding_box()
    if box[5] - box[2] > bed[2] + 1e-6:
        return None
    pts = np.concatenate([np.asarray(p) for p in solid.hull().project().to_polygons()])
    for deg in range(0, 180, 3):
        a = math.radians(deg)
        x = pts @ (math.cos(a), -math.sin(a))
        y = pts @ (math.sin(a), math.cos(a))
        if np.ptp(x) <= bed[0] + 1e-6 and np.ptp(y) <= bed[1] + 1e-6:
            return float(deg)
    return None


def _cut_plans(module: Module):
    """Candidate joint positions, fewest pieces first."""
    yield []
    if module.split == "nowhere":
        return
    if module.split == "anywhere":
        radius = module.info.get("radius")
        for n in range(2, 41):
            step = module.length / n
            if step < MIN_PIECE:
                return
            if radius and not pockets_fit_curve(radius, step / radius, module.params["width"]):
                return
            yield [step * i for i in range(1, n)]
        return
    spots = module.split
    for n in range(1, len(spots) + 1):
        yield [spots[round((i + 1) * (len(spots) + 1) / (n + 1)) - 1] for i in range(n)]


def _hook_up(module: Module, whole: m3.Manifold, solids: list, cuts: list, clearance: float) -> list[m3.Manifold]:
    """Gives every end of every part its hook and slot."""
    last = len(solids) - 1
    hooks, slots = [[] for _ in solids], [[] for _ in solids]
    for p in module.ports:
        # Buildings have all their ends on the first part.
        i = 0 if p.id == "a" or module.one_base else last
        top = BASE + p.elevation
        hooks[i].append(mcs.hook(p.x, p.y, p.rotation, 0, top))
        slots[i].append(mcs.slot(p.x, p.y, p.rotation, clearance, top + 12))
    for i, c in enumerate(cuts):
        f = module.path.frame(c)
        top = f.z + (module.params["width"] / 2 + 18) * math.tan(f.bank) + 12
        for k, heading in ((i, math.degrees(f.heading)), (i + 1, math.degrees(f.heading) + 180)):
            # Cut from the whole piece, so that the road surface runs on over it.
            hooks[k].append(whole ^ mcs.hook(f.x, f.y, heading, 0, top))
            slots[k].append(mcs.slot(f.x, f.y, heading, clearance, top))
    add = lambda solids: m3.Manifold.batch_boolean(solids, m3.OpType.Add)
    return [add([s, *h]) - add(c) if h else s for s, h, c in zip(solids, hooks, slots)]


def shown(module: Module, whole: m3.Manifold, standard: str = mcs.CURRENT.version) -> list[tuple[str, m3.Manifold]]:
    """Coloured bodies to draw, with their built-in joints."""
    bodies = module.preview() if module.preview else [("", whole)]
    if mcs.STANDARDS[standard].built_in and not module.grid and not module.joined:
        name, first = bodies[0]
        bodies[0] = (name, _hook_up(module, whole, [first], [], 0.2)[0])
    return bodies


@lru_cache(maxsize=256)
def split(template_id: str, version: str, params: tuple, bed: tuple, clearance: float, standard: str = mcs.CURRENT.version) -> list[Piece] | None:
    """Cut a module into parts that fit the bed, each with its own connectors.

    Returns None when no allowed split fits.
    """
    module, whole = _build(template_id, version, params)
    if module.grid:
        blocks = module.grid.split(bed, clearance)
        return blocks and [
            Piece(b.solid, b.turn, b.flat, b.flat, b.note, b.role, rect=b.rect, edges=tuple(b.edges))
            for b in blocks
        ]  # fmt: skip
    std, width = mcs.STANDARDS[standard], module.params["width"]
    items = module.parts(clearance) if module.parts else []
    for cuts in _cut_plans(module):
        edges = [0.0, *cuts, module.length]
        solids, turns = [i.solid for i in items] or [whole], []
        if cuts:
            solids = (module.body(a, b) for a, b in zip(edges, edges[1:]))
        built = []
        for i, s in enumerate(solids):  # stops at the first part that doesn't fit
            built.append(s)
            turns.append(bed_rotation(items[i].flat or s if items else s, bed))
            if turns[-1] is None:
                break
        if turns[-1] is None:
            continue
        solids = built
        if std.built_in and not module.joined:
            solids = _hook_up(module, whole, solids, cuts, clearance)
            turns = [bed_rotation(i.flat or s, bed) for i, s in zip(items, solids)] or [bed_rotation(s, bed) for s in solids]
            if any(t is None for t in turns):
                continue
        faces = [(p.x, p.y, p.rotation + 180, p.width or width) for p in module.ports]
        for c in cuts:
            f = module.path.frame(c)
            faces.append((f.x, f.y, math.degrees(f.heading), module.info.get("narrowest", width)))
        # Pockets are symmetric about the face, so one cutter serves both sides.
        cutter = m3.Manifold() if std.built_in else m3.Manifold.batch_boolean([mcs.pockets(x, y, h, w, clearance, std) for x, y, h, w in faces], m3.OpType.Add)
        out = []
        for i, (body, turn) in enumerate(zip(solids, turns)):
            solid = body - cutter
            if items:
                flat = items[i].flat or solid
                out.append(Piece(solid, turn, flat, flat, items[i].note, items[i].role))
                continue
            # Equal pieces of one module, and of different modules, are printed as copies.
            local, joint = solid, ()
            if module.path:
                f = module.path.frame(edges[i])
                if i:
                    joint = ((f.x, f.y, math.degrees(f.heading), min(module.path.frame(edges[i] + d).z for d in (-10, 10))),)
                local = solid.translate((-f.x, -f.y, 0)).rotate((0, 0, -math.degrees(f.heading)))
            note = f" (part {i + 1} of {len(solids)})" if len(solids) > 1 else ""
            out.append(Piece(solid, turn, solid, local, note, joints=joint))
        return out
    return _slice(module, whole, bed, clearance, std)


UNDER = 0.4  # room above a hook that has a part standing on it


def _slice(module: Module, whole: m3.Manifold, bed: tuple, clearance: float, std: mcs.Standard) -> list[Piece] | None:
    """Cuts a junction along planes. Each road that crosses one gets a joint."""
    top = BASE + module.params.get("elevation", 0.0)
    for n in range(1, len(module.slices) + 1):
        planes = [plane for plane, _ in module.slices[:n]]
        joints = [j for _, spots in module.slices[:n] for j in spots]
        sides = list(itertools.product((1, -1), repeat=n))
        # Every face that gets a hook and a slot: (x, y, heading), its part, and what it is:
        # an end of the whole piece, a cut, or a cut with a part "above" that is lowered onto the one "below".
        faces = []
        ends = [(p.x, p.y, p.rotation, "end") for p in module.ports]
        cuts = [(x, y, h + k, ("below", "above")[k // 180] if on else "cut") for x, y, h, *on in joints for k in (0, 180)]
        for x, y, heading, end in ends + cuts:
            a = math.radians(heading)
            inside = (x - math.cos(a), y - math.sin(a))
            faces.append((x, y, heading, tuple(1 if inside[0] * nx + inside[1] * ny > d else -1 for nx, ny, d in planes), end))
        out = []
        for side in sides:
            solid = whole
            for k, (nx, ny, d) in zip(side, planes):
                # A micron off, as a face that lies in the plane would leave a skin.
                solid = solid.trim_by_plane((k * nx, k * ny, 0), k * d + 1e-3)
            if solid.is_empty():
                continue
            mine = [f for f in faces if f[3] == side]
            if std.built_in:
                reach = {"end": top, "cut": top + 12, "below": top, "above": bed[2]}
                hooks = [(lambda hook: hook if kind == "end" else whole ^ hook)(mcs.hook(x, y, h, 0, reach[kind])) for x, y, h, _, kind in mine]
                cutter = [mcs.slot(x, y, h, clearance, {"above": top + UNDER, "below": bed[2]}.get(kind, top + 12)) for x, y, h, _, kind in mine]
                solid = m3.Manifold.batch_boolean([solid, *hooks], m3.OpType.Add)
            else:
                cutter = [mcs.pockets(x, y, h, module.params["width"], clearance, std) for x, y, h, _, _ in mine]
            solid = solid - m3.Manifold.batch_boolean(cutter, m3.OpType.Add)
            turn = bed_rotation(solid, bed)
            if turn is None:
                break
            b = solid.bounding_box()
            at = math.degrees(math.atan2((b[1] + b[4]) / 2 - module.hub[1], (b[0] + b[3]) / 2 - module.hub[0]))
            local = solid.translate((-module.hub[0], -module.hub[1], 0)).rotate((0, 0, -90 * math.floor((at + 20) / 90)))
            note = f" (part {len(out) + 1} of "
            # Parts that differ only by rounding print as copies of one.
            twin = next((p for p in out if np.allclose(_signature(p.local), _signature(local), atol=0.05, rtol=0)), None)
            turn, flat, local = (twin.turn, twin.flat, twin.local) if twin else (turn, solid, local)
            out.append(Piece(solid, turn, flat, local, note, joints=() if out else tuple((*j[:3], top) for j in joints)))
        else:
            return [replace(p, note=f"{p.note}{len(out)})") for p in out]
    return None


def place(solid: m3.Manifold, pose: Pose) -> m3.Manifold:
    return solid.rotate((0, 0, pose.rotation)).translate((pose.x, pose.y, pose.z))


@dataclass
class WorldPort:
    module_id: str
    port_id: str
    x: float
    y: float
    rotation: float
    elevation: float
    params: dict
    type: str
    width: float | None
    low: float  # underside of its hook


@dataclass
class Connection:
    a: WorldPort
    b: WorldPort
    compatible: bool


@dataclass
class Part:
    """A distinct printable shape and how many copies the design needs."""

    name: str
    label: str
    solid: m3.Manifold  # as it should lie on the bed, corner at the origin
    count: int

    @property
    def size(self) -> tuple[float, float, float]:
        b = self.solid.bounding_box()
        return b[3] - b[0], b[4] - b[1], b[5] - b[2]


@dataclass
class PlacedPiece:
    module_id: str
    part: int  # index into parts, or -1 if already printed
    solid: m3.Manifold  # in assembled position
    front: tuple | None = None  # compartments: (wall they face from, x0, z0, x1, z1)


@dataclass
class Result:
    issues: list[Issue]
    parts: list[Part]
    placed: list[PlacedPiece]
    joints: list[tuple[float, float]]  # track joints: two keys each
    grid_joints: list[tuple]  # between compartments: one key each, as (wall, x, z)
    keys: list[tuple]  # where every key goes; see `_key_at`
    hooks: list[tuple]  # every built-in joint, two hooks each: (x, y, rotation, from z, to z)
    connections: list[Connection]
    open_ends: int
    size: tuple[float, float, float]
    capacity: int = 0  # cars that have a compartment

    @property
    def ok(self) -> bool:
        return bool(self.parts) and not any(i.severity == "error" for i in self.issues)


# -------------------------------------------------------------------- checks

# Which connection types join. Each compartment side only takes its opposite.
MATES = {"track": "track", "grid_left": "grid_right", "grid_right": "grid_left", "grid_top": "grid_bottom", "grid_bottom": "grid_top", "tower_top": "tower_bottom", "tower_bottom": "tower_top"}
# Settings that must be equal on both sides of a joint.
MUST_MATCH = {
    "grid_left": ("opening_height", "wall_thickness"),
    "grid_right": ("opening_height", "wall_thickness"),
    "grid_top": ("opening_width", "wall_thickness"),
    "grid_bottom": ("opening_width", "wall_thickness"),
    "tower_top": ("bays", "bay_width", "bay_length"),
    "tower_bottom": ("bays", "bay_width", "bay_length"),
}

SNAP_DISTANCE = 0.5
SNAP_ANGLE = 1.0
NEAR_MISS = 15.0
STEP_LIMIT = 0.05
OVERLAP_LIMIT = 20.0  # mm3; ignores rounding where faces touch


def world_ports(inst: ModuleInstance, module: Module) -> list[WorldPort]:
    a = math.radians(inst.pose.rotation)
    c, s = math.cos(a), math.sin(a)
    return [
        WorldPort(inst.id, p.id, inst.pose.x + p.x * c - p.y * s, inst.pose.y + p.x * s + p.y * c,
                  (p.rotation + inst.pose.rotation) % 360, p.elevation + inst.pose.z, module.params, p.type, p.width or module.params.get("width"), p.elevation if module.joined else 0.0)
        for p in module.ports
    ]  # fmt: skip


def connect(ports: list[WorldPort], names: dict[str, str], std: mcs.Standard) -> tuple[list[Connection], int, list[Issue]]:
    connections, issues, used, near = [], [], set(), []
    for i, a in enumerate(ports):
        for j in range(i + 1, len(ports)):
            b = ports[j]
            if a.module_id == b.module_id or i in used or j in used or MATES[a.type] != b.type:
                continue
            track = a.type == "track"
            gap = math.hypot(a.x - b.x, a.y - b.y, 0 if track else a.elevation - b.elevation)
            turn = abs((a.rotation - b.rotation) % 360 - 180)
            if gap > SNAP_DISTANCE or turn > SNAP_ANGLE:
                if gap < NEAR_MISS and turn < 30:
                    near.append((i, j, gap))
                continue
            used |= {i, j}
            pair = [a.module_id, b.module_id]
            who = f"{names[a.module_id]} and {names[b.module_id]}"
            if not track:
                same = all(a.params[k] == b.params[k] for k in MUST_MATCH[a.type])
                if not same:
                    issues.append(Issue("error", "incompatible_connection", f"{who} don't connect: their sizes are different.", pair))
                connections.append(Connection(a, b, same))
                continue
            problems = []
            step = abs(a.elevation - b.elevation)
            if step > STEP_LIMIT:
                problems.append(f"one end is {step:.1f} mm higher than the other")
            if a.width != b.width and std.key_offset is None:
                problems.append("the track widths are different")
            if problems:
                issues.append(Issue("error", "incompatible_connection", f"{who} don't connect: {' and '.join(problems)}.", pair))
            elif a.width != b.width:
                issues.append(Issue("warning", "width_step", f"{who} have different widths, so cars can catch on the wall edge. Put a Width Change between them.", pair))
            elif any(a.params[k] != b.params[k] for k in ("wall_height", "wall_thickness")):
                issues.append(Issue("warning", "wall_mismatch", f"{who} have different side walls, so there will be a small step in the wall.", pair))
            connections.append(Connection(a, b, not problems))
    for i, j, gap in near:
        if i not in used and j not in used:
            a, b = ports[i], ports[j]
            issues.append(Issue("warning", "near_miss", f"{names[a.module_id]} and {names[b.module_id]} almost meet, but there is a {gap:.1f} mm gap.", [a.module_id, b.module_id]))
    return connections, sum(p.type == "track" and i not in used for i, p in enumerate(ports)), issues


def _wheelbase(v: Vehicle) -> float:
    return 0.6 * v.length


GROUND_CLEARANCE = 2.0  # typical 1:64 diecast; used only for warnings


def vehicle_issues(module: Module, v: Vehicle, name: str, id: str) -> list[Issue]:
    out = []
    warn = lambda code, text: out.append(Issue("warning", code, text, [id]))
    p, info = module.params, module.info
    if module.grid:
        if need := module.grid.too_small_for(v):
            warn("vehicle_fit", f"Your cars won't fit in {name}. {need}")
        return out
    lane, width = v.width + 2 * v.side_clearance, info.get("narrowest", p["width"])
    if width < v.width:
        warn("vehicle_width", f"{name} is narrower than your car ({v.width:g} mm).")
    elif width < lane:
        warn("vehicle_width", f"{name} leaves less side room than you asked for. Use a track at least {lane:g} mm wide.")
    elif "radius" in info:
        # A straight car sticks out over a curve: its middle hugs the inside
        # wall while its corners reach for the outside one.
        inner, outer = info["radius"] - p["width"] / 2, info["radius"] + p["width"] / 2
        reach = math.hypot(inner + v.side_clearance + v.width, v.length / 2)
        if reach > outer - v.side_clearance:
            warn("vehicle_curve", f"{name} may be too tight for a {v.length:g} mm long car. Use a larger curve radius or wider track.")
    crest = info.get("crest_radius")
    if crest and _wheelbase(v) ** 2 / (8 * crest) > GROUND_CLEARANCE:
        warn("vehicle_crest", f"Cars may scrape their underside on {name}. Make it longer or lower.")
    bend = info.get("dip_radius") or crest
    if bend and v.length**2 / (8 * bend) > GROUND_CLEARANCE + 6:
        warn("vehicle_nose", f"{name} bends up sharply, so car noses may touch the track.")
    if info.get("storey_clear", math.inf) < v.height + 3:
        warn("vehicle_fit", f"{name} is too low for a {v.height:g} mm high car. Put its storeys further apart.")
    if info.get("bay_length", math.inf) < v.length + 2:
        warn("vehicle_fit", f"Your cars are longer than the bays of {name}. Make the bays at least {v.length + 2:g} mm long.")
    if info.get("canopy_height", math.inf) < v.height + 2:
        warn("vehicle_fit", f"Your cars won't fit under the canopy of {name}. Raise its inside height.")
    if "tunnel_height" in info:
        half = p["width"] / 2
        at_edge = min(info["tunnel_height"], info["tunnel_side"] + half - v.width / 2)
        if at_edge < v.height + 3:
            warn("vehicle_tunnel", f"{name} is too low for a {v.height:g} mm high car. Raise its inside height.")
    return out


def _boxes_touch(a: tuple, b: tuple) -> bool:
    return all(a[i] < b[i + 3] - 0.05 and b[i] < a[i + 3] - 0.05 for i in range(3))


def _signature(solid: m3.Manifold) -> np.ndarray:
    return np.array([*solid.bounding_box(), solid.volume() / 1000, solid.surface_area() / 1000])


def _front(pose: Pose, x: float, z: float) -> tuple:
    """Where a point on a module's back is, seen from the front: (wall, along, up)."""
    a = math.radians(pose.rotation)
    along = pose.x * math.cos(a) + pose.y * math.sin(a) + x
    behind = pose.y * math.cos(a) - pose.x * math.sin(a)
    # Offset so that typical sizes don't sit on a rounding boundary.
    return (math.floor(pose.rotation % 360 + 0.377), math.floor(behind + 0.377)), along, z + pose.z


def _key_at(pose: Pose, x: float, y: float, z: float, heading: float, lies: int = 0) -> tuple:
    """A key in the scene: (x, y, z, rotation, lies).

    `lies` is 0 for flat under a track, or in the back of a garage: 1 along the
    row, 2 upright.
    """
    a = math.radians(pose.rotation)
    c, s = math.cos(a), math.sin(a)
    return pose.x + x * c - y * s, pose.y + x * s + y * c, pose.z + z, (heading + pose.rotation) % 360, lies


def _track_keys(x: float, y: float, heading: float, width: float, std: mcs.Standard) -> list[tuple]:
    a = math.radians(heading)
    return [_key_at(Pose(), x - o * math.sin(a), y + o * math.cos(a), 0, heading) for o in mcs.key_offsets(width, std)]


def grid_joints(edges: list[tuple[str, tuple, bool, tuple]]) -> list[tuple]:
    """Places where two compartment edges meet and at least one of them is new, each with its key."""
    spots: dict[tuple, dict] = {}
    for side, (wall, x, z), printed, key in edges:
        spot = spots.setdefault((wall, math.floor(x + 0.377), math.floor(z + 0.377)), {})
        spot[side] = ((wall, x, z), printed, key)
    out = []
    for spot in spots.values():
        for one, other in (("right", "left"), ("top", "bottom")):
            if one in spot and other in spot and not (spot[one][1] and spot[other][1]):
                out.append((spot[one][0], spot[one][2]))
    return out


# ------------------------------------------------------------------- compile


def compile_design(design: Design) -> Result:
    bed = design.printer.volume()
    clearance = mcs.clearance_for(design.fit.preset, design.fit.custom)
    std = mcs.STANDARDS[design.mcs_version]
    issues: list[Issue] = []
    parts: list[Part] = []
    signatures: list[tuple[str, np.ndarray]] = []  # with the role, as a left part can measure the same as a right one
    placed: list[PlacedPiece] = []
    joints: list[tuple[float, float]] = []
    ports: list[WorldPort] = []
    solids: list[tuple[str, m3.Manifold]] = []
    edges: list[tuple[str, tuple, bool, tuple]] = []
    keys: list[tuple] = []
    hooks: list[tuple] = []
    capacity = 0

    def join(x: float, y: float, heading: float, width: float, top: float, lows=(0.0, 0.0)) -> None:
        joints.append((x, y))
        if std.built_in:
            hooks.extend((x, y, h % 360, low, top) for h, low in zip((heading, heading + 180), lows))
        else:
            keys.extend(_track_keys(x, y, heading, width, std))

    def edges_of(inst: ModuleInstance, given) -> list[tuple]:
        lies = {"left": 1, "right": 1, "top": 2, "bottom": 2}
        return [(side, _front(inst.pose, x, z), inst.printed, _key_at(inst.pose, x, 0, z, 0, lies[side])) for side, x, z in given]

    ids = [m.id for m in design.modules]
    if len(set(ids)) != len(ids):
        raise ParameterError("modules", "Two pieces share the same id.")
    names = {}
    for n, inst in enumerate(design.modules, 1):
        t = templates.get(inst.template_id, inst.template_version)
        names[inst.id] = f"#{n} {t['name'] if t else inst.template_id}"

    for inst in design.modules:
        name = names[inst.id]
        try:
            module, whole = build(inst.template_id, inst.template_version, inst.params)
        except ParameterError as e:
            issues.append(Issue("error", "invalid_parameter", f"{name}: {e.message}", [inst.id]))
            continue
        ports += world_ports(inst, module)
        solids.append((inst.id, place(whole, inst.pose)))
        issues += vehicle_issues(module, design.vehicle, name, inst.id)
        t = templates.get(inst.template_id, inst.template_version)
        capacity += module.info.get("capacity", 0)
        if module.joined and not std.built_in:
            issues.append(Issue("error", "old_joint", f"{name} only comes with the built-in joint, but this project has printed tracks with loose keys. Use it in a new project.", [inst.id]))
        if module.grid:
            capacity += module.grid.capacity
            if isinstance(module.grid, tower.Tower) and tower.tips_over(inst.pose.z + module.grid.extent[1], module.grid):
                issues.append(Issue("warning", "tips_over", f"{name} is tall and narrow, so it could tip over. Use more bays or fewer levels.", [inst.id]))
        if inst.printed:
            front = None
            if grid := module.grid:
                front = (*_front(inst.pose, 0, 0), *_front(inst.pose, *grid.extent)[1:])
                edges += edges_of(inst, grid.outer_edges())
            placed.append(PlacedPiece(inst.id, -1, solids[-1][1], front))
            continue
        if module.params.get("wall_thickness", math.inf) < 2 * design.printer.nozzle:
            issues.append(Issue("error", "thin_wall", f"{name}: walls must be at least {2 * design.printer.nozzle:g} mm thick for your {design.printer.nozzle:g} mm nozzle.", [inst.id]))

        for x, y, turn, low, high in module.info.get("hooks", []):
            x, y, _, heading, _ = _key_at(inst.pose, x, y, 0, turn)
            hooks.append((x, y, heading, low, high))
        pieces = split(inst.template_id, inst.template_version, tuple(sorted(inst.params.items())), bed, clearance, std.version)
        if pieces is None:
            box = whole.bounding_box()
            tall = module.grid.height if module.grid else box[5] - box[2]
            if tall > bed[2]:
                text = f"{name} is {tall:.0f} mm tall on the print bed but your printer can only print {bed[2]:g} mm high."
            else:
                text = f"{name} is too big for your printer and can't be split. Try a smaller size."
            issues.append(Issue("error", "too_big", text, [inst.id]))
            continue
        bodies = sum(not p.role for p in pieces)
        if bodies > 1 and not module.parts and not (module.grid and module.grid.by_design):
            issues.append(Issue("warning", "split", f"{name} is larger than your print bed, so it will print in {bodies} connecting parts.", [inst.id]))

        for piece in pieces:
            for x, y, heading, top in piece.joints:
                x, y, _, heading, _ = _key_at(inst.pose, x, y, 0, heading)
                join(x, y, heading, module.info.get("narrowest", module.params["width"]), top)
            edges += edges_of(inst, piece.edges)
            sig = _signature(piece.local)
            index = next((k for k, s in enumerate(signatures) if s[0] == piece.role and np.allclose(s[1], sig, atol=0.01, rtol=0)), None)
            if index is None:
                index = len(parts)
                signatures.append((piece.role, sig))
                lying = piece.flat.rotate((0, 0, piece.turn))
                b = lying.bounding_box()
                slug = t["name"].lower().replace(" ", "_").replace("-", "_") + (f"_{piece.role}" if piece.role else "")
                parts.append(Part(f"{t['category']}_{index + 1:02d}_{slug}", t["name"] + piece.note, lying.translate((-b[0], -b[1], -b[2])), 0))
            parts[index].count += 1
            front = piece.rect and (*_front(inst.pose, *piece.rect[:2]), *_front(inst.pose, *piece.rect[2:])[1:])
            placed.append(PlacedPiece(inst.id, index, place(piece.solid, inst.pose), front))

    connections, open_ends, found = connect(ports, names, std)
    issues += found
    printed = {m.id for m in design.modules if m.printed}
    for c in connections:
        if c.compatible and c.a.type == "track" and not {c.a.module_id, c.b.module_id} <= printed:
            join(c.a.x, c.a.y, c.a.rotation, c.a.width, BASE + c.a.elevation, (c.a.low, c.b.low))
    found_joints = grid_joints(edges)
    between = [spot for spot, _ in found_joints]
    keys += [key for _, key in found_joints]
    held = {id for c in connections for id in (c.a.module_id, c.b.module_id)}
    for inst in design.modules:
        if inst.pose.z > SNAP_DISTANCE and inst.id not in held:
            issues.append(Issue("error", "floating", f"{names[inst.id]} is floating. Put it back on the ground or on another one.", [inst.id]))

    boxes = [s.bounding_box() for _, s in solids]
    for i, (id_a, a) in enumerate(solids):
        for j in range(i + 1, len(solids)):
            id_b, b = solids[j]
            if _boxes_touch(boxes[i], boxes[j]) and (a ^ b).volume() > OVERLAP_LIMIT:
                issues.append(Issue("error", "overlap", f"{names[id_a]} and {names[id_b]} run into each other.", [id_a, id_b]))

    if keys:
        k = mcs.key()
        b = k.bounding_box()
        parts.append(Part("connector_key", "Connector key", k.translate((-b[0], -b[1], 0)), len(keys)))

    size = (0.0, 0.0, 0.0)
    if boxes:
        arr = np.array(boxes)
        size = tuple(float(v) for v in arr[:, 3:].max(0) - arr[:, :3].min(0))
    issues.sort(key=lambda i: i.severity != "error")
    return Result(issues, parts, placed, joints, between, keys, hooks, connections, open_ends, size, capacity)


# ----------------------------------------------------------------- estimates

SHELL = 0.9  # mm of solid plastic behind every surface (about two outlines)
INFILL = 0.15
PLA_DENSITY = 1.24e-3  # g/mm3
FLOW = 7.0  # mm3/s averaged over a print, including travel


def estimate(part: Part) -> tuple[float, float]:
    """Rough (grams, minutes) for one copy. A slicer will give real numbers."""
    volume = part.solid.volume()
    shell = min(volume, part.solid.surface_area() * SHELL)
    plastic = shell + (volume - shell) * INFILL
    return plastic * PLA_DENSITY, plastic / FLOW / 60


def summary(result: Result) -> dict:
    parts, grams, minutes = [], 0.0, 0.0
    for p in result.parts:
        g, m = estimate(p)
        grams, minutes = grams + g * p.count, minutes + m * p.count
        parts.append({"name": p.name, "label": p.label, "count": p.count, "size": [round(v, 1) for v in p.size], "grams": round(g, 1)})
    return {
        "ok": result.ok,
        "issues": [vars(i) for i in result.issues],
        "parts": parts,
        "part_count": sum(p.count for p in result.parts),
        "size": [round(v, 1) for v in result.size],
        "connections": [
            {"a": [c.a.module_id, c.a.port_id], "b": [c.b.module_id, c.b.port_id], "compatible": c.compatible}
            for c in result.connections
        ],
        "open_ends": result.open_ends,
        "keys": [[round(v, 2) for v in k] for k in result.keys],
        "hooks": [[round(v, 2) for v in h] for h in result.hooks],
        "capacity": result.capacity,
        "estimate": {"grams": round(grams), "minutes": round(minutes), "note": "Approximate. Your slicer will give exact numbers."},
    }  # fmt: skip
