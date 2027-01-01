"""A parking tower that is part of the road: cars climb from level to level.

Seen from above the road is an oval. Its straights are level and have parking
bays; its half turns climb. One turn is made of two decks and four quarter
turns, all with the same joint as the track. Every part stands on posts on the
same part one turn lower, so a taller tower is more copies of the same few
shapes. Short legs carry the parts that start off the ground.

Each part has a flat underside and prints as it stands, without supports: a
climbing quarter is a wedge, and the next one starts a quarter storey higher.

Cars come in through the first bay of the lowest deck and leave through the last
bay of the top one, both on the same side, so normal roads reach them.
"""

import math

import manifold3d as m3

from . import mcs
from .errors import ParameterError
from .generators import BASE, FLAT_END, Item, Module, Port, smoothstep, track_body
from .sweep import Path

NOMINAL_GAP = 0.2
POST, PEG, PEG_HEIGHT, SOCKET = 10.0, 5.0, 4.5, 5.0
BOSS = 8.0  # post stub of a part with nothing on top
FOOT = 18.0
SINK = 3.0  # the second quarter starts this much lower, so the hook that reaches back down the slope stays thick
CORE = 24.0  # between the road's inner wall and the centre of a turn


def _union(solids: list) -> m3.Manifold:
    return m3.Manifold.batch_boolean(solids, m3.OpType.Add)


def _box(x0, y0, z0, x1, y1, z1) -> m3.Manifold:
    return m3.Manifold.cube((x1 - x0, y1 - y0, z1 - z0)).translate((x0, y0, z0))


def _peg(z: float) -> m3.Manifold:
    """Narrows at the top, to find its socket easily."""
    a, b = PEG / 2, PEG / 2 - 1
    return m3.Manifold.batch_hull([_box(-a, -a, z - 1, a, a, z + 3.5), _box(-b, -b, z, b, b, z + PEG_HEIGHT)])


def road_tower(p: dict) -> Module:
    turns, bays, rise = int(p["turns"]), int(p["bays"]), p["storey"]
    half, t, wall, bay = p["width"] / 2, p["wall_thickness"], BASE + p["wall_height"], p["bay_length"]
    clear = 0.75 * rise - BASE - 3
    if clear < 15:
        raise ParameterError("storey", "Storeys must be at least 30 mm apart.")
    radius = half + t + CORE
    pitch = p["width"] + POST
    span = bays * pitch + POST
    back = half + bay + t
    step = rise / 4
    quarter = radius * math.pi / 2
    climb = lambda s: 2 * step * smoothstep((s - FLAT_END) / (2 * quarter - 2 * FLAT_END))
    lift = step - SINK  # of the second quarter over the first
    paths = [Path([(2 * quarter, 1 / radius)], lambda s, low=low: BASE + climb(s) - low, flat=False) for low in (0, lift)]
    gate_x = lambda i: i * pitch + POST + half

    def finish(solid: list, spots: list, above: bool, hooks: list, slots: list, gap: float, joints: bool, cuts=()) -> m3.Manifold:
        """Adds posts with pegs and sockets, and the road joints."""
        post = [_box(-POST / 2, -POST / 2, 0, POST / 2, POST / 2, rise if above else max(BOSS, wall))]
        if above:
            post.append(_peg(rise))
        column, s = _union(post), PEG / 2 + gap
        hole = _box(-s, -s, -1, s, s, SOCKET)
        at = lambda m, spot: m.rotate((0, 0, spot[2])).translate((spot[0], spot[1], 0))
        solid = _union([*solid, *(at(column, q) for q in spots), *(hooks if joints else [])])
        holes = [at(hole, q) for q in spots]
        return solid - _union([*holes, *cuts, *([mcs.slot(*q, gap, wall + 20) for q in slots] if joints else [])])

    def deck(first: bool, last: bool, above: bool, gap: float, joints: bool) -> m3.Manifold:
        """A level straight with bays on its right. The first and last have a gate instead of one end."""
        solid = [
            _box(0, -back, 0, span, half + t, BASE),
            _box(0, half, 0, span, half + t, wall),
            _box(0, -back, 0, span, -back + t, wall),
            *(_box(i * pitch, -back, 0, i * pitch + POST, -half, wall) for i in range(bays + 1)),
        ]
        ends = [(0, 0, 180), (span, 0, 0)]
        # A raised road at the exit reaches down past the decks below it.
        cuts = [] if last else [mcs.slot(gate_x(bays - 1), -back, 270, gap + 0.3, wall)]
        if first or last:
            gate = gate_x(0 if first else bays - 1)
            cuts.append(_box(gate - half, -back - 1, BASE, gate + half, -back + t + 1, wall + 1))
            ends[0 if first else 1] = (gate, -back, 270)
            solid.append(_box(0, -half - 1, 0, t, half + 1, wall) if first else _box(span - t, -half - 1, 0, span, half + 1, wall))
        spots = [(POST / 2 + i * pitch, -back + POST / 2, 0) for i in range(bays + 1)]
        spots += [(x, half + t + POST / 2 - 0.5, 0) for x in (15, span - 15)]
        hooks = [mcs.hook(*e, 0, BASE) for e in ends]
        return finish(solid, spots, above, hooks, ends, gap, joints, cuts)

    def turn(second: bool, above: bool, gap: float, joints: bool) -> m3.Manifold:
        """A quarter of the climb, in the coordinates of its half turn."""
        path, s0 = paths[second], quarter * second
        body = track_body(path, p)
        outside, inside = radius + half + t + POST / 2 - 0.5, radius - half - t - POST / 2 + 0.5
        spots = []
        for deg, r in ((22, outside), (68, outside), (45, inside)):
            a = math.radians(deg + 90 * second)
            spots.append((r * math.sin(a), radius - r * math.cos(a), deg + 90 * second))
        ends = []
        for s, turned in ((s0, 180), (s0 + quarter, 0)):
            f = path.frame(s)
            ends.append((f.x, f.y, math.degrees(f.heading) + turned))
        top = BASE + rise
        # Cut from the road as it continues, so the joint follows the slope.
        hooks = [body(s0 - 12, s0 + 1) ^ mcs.hook(*ends[0], 0, top), body(s0 + quarter - 1, s0 + quarter + 12) ^ mcs.hook(*ends[1], 0, top)]
        return finish([body(s0, s0 + quarter)], spots, above, hooks, ends, gap, joints)

    def leg(height: float) -> m3.Manifold:
        return _union([_box(-FOOT / 2, -FOOT / 2, 0, FOOT / 2, FOOT / 2, 2), _box(-POST / 2, -POST / 2, 0, POST / 2, POST / 2, height), _peg(height)])

    over = lambda m, z: m.rotate((0, 0, 180)).translate((span, 2 * radius, z))  # the far side of the oval

    def parts(gap: float, joints: bool = True) -> list[Item]:
        out = []
        made = {}

        def add(key: tuple, note: str, role: str, make, put) -> None:
            flat = made.setdefault(key, None) or make()
            made[key] = flat
            out.append(Item(note, role, put(flat), flat))

        for k in range(turns):
            z, above = k * rise, k < turns - 1
            add(("deck", k == 0, True), " entrance deck" if k == 0 else " deck", "entrance" if k == 0 else "deck", lambda: deck(k == 0, False, True, gap, joints), lambda m: m.translate((0, 0, z)))
            add(("deck", False, above), " deck" if above else " last deck", "deck", lambda: deck(False, False, above, gap, joints), lambda m: over(m, z + 2 * step))
            for second in (False, True):
                note = f" {'' if above else 'last '}turn {'B' if second else 'A'}"
                make = lambda: turn(second, above, gap, joints)
                add(("turn", second, above), note, "turn", make, lambda m: m.translate((span, 0, z + lift * second)))
                add(("turn", second, above), note, "turn", make, lambda m: m.rotate((0, 0, 180)).translate((0, 2 * radius, z + 2 * step + lift * second)))
        add(("top",), " top deck", "top", lambda: deck(False, True, False, gap, joints), lambda m: m.translate((0, 0, turns * rise)))
        # Legs under the parts of the first turn that start in the air.
        outside, inside = radius + half + t + POST / 2 - 0.5, radius - half - t - POST / 2 + 0.5
        arc = [(r * math.sin(math.radians(d)), radius - r * math.cos(math.radians(d)), d) for d, r in ((22, outside), (68, outside), (45, inside))]
        arc2 = [(r * math.sin(math.radians(d)), radius - r * math.cos(math.radians(d)), d) for d, r in ((112, outside), (158, outside), (135, inside))]
        straight = [(POST / 2 + i * pitch, -back + POST / 2, 0) for i in range(bays + 1)] + [(x, half + t + POST / 2 - 0.5, 0) for x in (15, span - 15)]
        far = lambda q: (-q[0], 2 * radius - q[1], q[2])
        for height, spots in (
            (lift, [(x + span, y, a) for x, y, a in arc2]),
            (2 * step, [(span - x, 2 * radius - y, a) for x, y, a in straight] + [far(q) for q in arc]),
            (2 * step + lift, [far(q) for q in arc2]),
        ):
            for x, y, a in spots:
                add(("leg", height), f" leg, {height:g} mm", "leg", lambda: leg(height), lambda m: m.rotate((0, 0, a)).translate((x, y, 0)))
        return out

    def preview() -> list[tuple[str, m3.Manifold]]:
        tones = {"entrance": "deck", "top": "deck"}
        groups: dict[str, list] = {}
        for item in parts(NOMINAL_GAP):
            groups.setdefault(tones.get(item.role, item.role), []).append(item.solid)
        return [(name, _union(solids)) for name, solids in groups.items()]

    hooks = []  # every joint inside the tower, for the joint view: (x, y, rotation, from z, to z)
    slope = climb(quarter) - climb(quarter - 10)
    for k in range(turns):
        # For each joint: where the part before and the part after have their undersides, and how high the road is.
        for x, y, a, before, after, road in (
            (span, 0, 0, 0, 0, 0), (span + radius, radius, 90, 0, lift, step - slope), (span, 2 * radius, 180, lift, 2 * step, 2 * step),
            (0, 2 * radius, 180, 2 * step, 2 * step, 2 * step), (-radius, radius, 270, 2 * step, 2 * step + lift, 3 * step - slope), (0, 0, 0, 2 * step + lift, 4 * step, 4 * step),
        ):  # fmt: skip
            z = k * rise
            hooks += [(x, y, a, z + before, z + road + BASE), (x, y, (a + 180) % 360, z + after, z + road + BASE)]
    ports = [Port("a", "both", gate_x(0), -back, 270, 0), Port("b", "both", gate_x(bays - 1), -back, 270, turns * rise)]
    info = {"radius": radius, "crest_radius": (2 * quarter - 2 * FLAT_END) ** 2 / (12 * step), "storey_clear": clear, "bay_length": bay,
            "capacity": bays * (2 * turns + 1) - 2, "hooks": hooks}  # fmt: skip
    return Module(p, ports, 0, lambda *_: _union([i.solid for i in parts(NOMINAL_GAP, False)]), "nowhere", info=info, parts=parts, preview=preview, joined=True)
