"""Climbing Curve, Wall Curve, Roundabout and Turnaround."""

import itertools
import math

import manifold3d as m3
import numpy as np
import pytest

from studio import templates
from studio.design import Design, build, compile_design, split
from studio.errors import ParameterError

from .parity import chain
from .test_geometry import track
from .test_roadhouse import unsupported

BEDS = [(210, 210, 250), (170, 170, 180)]
SIZES = [
    *(("TR25", dict(zip(("direction", "radius", "angle", "height"), v))) for v in itertools.product(("left", "right"), (60, 140, 300), (60, 90, 180), (10, 45))),
    *(("TR26", dict(zip(("radius", "angle", "rise", "width"), v))) for v in itertools.product((60, 120, 250), (45, 90, 180), (20, 45, 80), (40, 60))),
    *(("TR27", dict(zip(("exits", "radius", "width", "elevation"), v))) for v in itertools.product((3, 4), (60, 90, 200), (40, 60, 80), (0, 45))),
    *(("TR29", dict(zip(("height", "incline", "width", "wall_height", "elevation"), v))) for v in itertools.product((20, 30, 60), (15, 35), (40, 60, 100), (0, 8, 20), (0, 25))),
    *(("TR36", dict(zip(("length", "height", "width", "wall_height", "elevation"), v))) for v in itertools.product((110, 140), (45, 60, 100), (40, 60), (0, 8), (0, 25))),
    *(("TR28", dict(zip(("radius", "width", "wall_height"), v))) for v in itertools.product((45, 55, 80), (40, 60, 120), (0, 8))),
]  # fmt: skip


def test_every_size_prints_without_supports():
    made = 0
    for id, params in SIZES:
        try:
            build(id, "1.0", params)
        except ParameterError:
            continue
        for bed in BEDS:
            pieces = split(id, "1.0", tuple(sorted(params.items())), bed, 0.18)
            if pieces is None:
                assert id in ("TR27", "TR28", "TR29"), (id, params)
                continue
            made += 1
            for p in pieces:
                assert p.solid.status() == m3.Error.NoError and len(p.solid.decompose()) == 1, (id, params)
                # Flat bridges up to 20.1 mm wide print in the air; anything else may stick out 0.85 mm.
                assert not [u for u in unsupported(p.flat) if u[0] > 0.85 and (id == "TR36" and u[0] > 12.01 or id != "TR36" and u[1] > 20.1)], (id, params)
            for a, b in itertools.combinations(pieces, 2):
                assert (a.solid ^ b.solid).volume() < 0.5, (id, params)
    assert made > 120


@pytest.mark.parametrize("id", ["TR27", "TR28"])
def test_cut_junctions_keep_the_whole_road(id):
    module, whole = build(id, "1.0", {})
    pieces = split(id, "1.0", (), BEDS[1], 0.18)
    assert len(pieces) == (4 if id == "TR27" else 2)
    missing = whole - m3.Manifold.batch_boolean([p.solid for p in pieces], m3.OpType.Add)
    # Only the gaps around the hooks, and the open slots at the ends.
    assert missing.volume() < 0.04 * whole.volume()
    assert sum(len(p.joints) for p in pieces) == len(pieces)


def test_equal_parts_are_copies():
    printer = {"profile_id": "bambu-lab-a1-mini"}
    for id, counts in (("TR27", [4]), ("TR28", [1, 1])):
        r = compile_design(track((id, {}, 0, 0, 0), printer=printer))
        assert r.ok and [p.count for p in r.parts] == counts, id
        assert len(r.hooks) == 2 * sum(counts)
        # Loose keys, in older projects, need less room, so two halves are enough.
        r = compile_design(track((id, {}, 0, 0, 0), printer=printer, mcs_version="MCS-2"))
        assert r.ok and [p.count for p in r.parts if p.name != "connector_key"] in ([2], [1, 1]), id


def test_climbing_curve_goes_up_and_back_down():
    for direction, side in (("left", 1), ("right", -1)):
        module, _ = build("TR25", "1.0", {"direction": direction})
        a, b = module.ports
        assert (a.elevation, b.elevation) == (0, pytest.approx(20))
        assert b.y == pytest.approx(side * 140) and b.rotation % 360 == pytest.approx(side * 90 % 360)
    with pytest.raises(ParameterError, match="too steeply"):
        build("TR25", "1.0", {"radius": 60, "height": 60})


def test_spiral_closes_over_a_bridge():
    """Three climbs up, a bridge over the first straight, three down: back where it began."""
    up = ("TR25", {"radius": 85, "height": 15})
    half = chain([("TR01", {"length": 170}), up, up, up, ("TR15", {"length": 170, "height": 45})])["modules"]
    for m, z in zip(half[1:4], (0, 15, 30)):
        m["params"] = {**m["params"], "elevation": z}
    # The way down is the same three pieces, driven from their high end.
    down = [{**m, "id": m["id"] + "d", "pose": {**m["pose"], "x": 170 - m["pose"]["x"], "y": -m["pose"]["y"], "rotation": m["pose"]["rotation"] + 180}} for m in half[1:4]]
    r = compile_design(Design.model_validate({"modules": half + down, "printer": {"profile_id": "bambu-lab-a1-mini"}}))
    assert r.ok, r.issues
    assert r.open_ends == 0 and len(r.connections) == 8


def _surface(solid, x, y):
    """Height of the road at a point."""
    return (solid ^ m3.Manifold.cube((0.05, 0.05, 300), True).translate((x, y, 0))).bounding_box()[5]


def test_wall_curve_is_smooth_and_steep():
    module, solid = build("TR26", "1.0", {"radius": 120, "rise": 45, "wall_height": 0})
    a = math.radians(45)
    at = lambda u: _surface(solid, (120 + u) * math.sin(a), 120 - (120 + u) * math.cos(a))
    base = at(-25)
    reach = 45 * math.sin(math.radians(75)) / (1 - math.cos(math.radians(75)))
    assert at(-5) == pytest.approx(base, abs=0.01)
    heights = np.array([at(u) for u in np.arange(0, reach - 0.5, 2)])
    slopes = np.degrees(np.arctan(np.diff(heights) / 2))
    assert (np.diff(slopes) > -0.5).all() and slopes[0] < 5 and slopes[-1] > 60
    assert np.diff(slopes).max() < 9  # no step that a wheel could catch on
    assert heights[-1] == pytest.approx(base + 45, abs=6)


def _clear(solid, points, width, top):
    """A car that follows the points meets neither a wall nor a hole."""
    for (x0, y0), (x1, y1) in zip(points, points[1:]):
        turn = math.degrees(math.atan2(y1 - y0, x1 - x0))
        block = lambda z, h: m3.Manifold.cube((1, width, h)).translate((-0.5, -width / 2, z)).rotate((0, 0, turn)).translate((x0, y0, 0))
        assert (solid ^ block(top + 0.05, 20)).volume() < 1e-3, (x0, y0)
        assert (solid ^ block(top - 1.05, 1)).volume() == pytest.approx(width, rel=1e-3), (x0, y0)


@pytest.mark.parametrize("exits", [3, 4, None])
def test_cars_can_follow_every_way_round(exits):
    """In along a curve, round the middle, and out along another curve, both ways round."""
    for radius in (45, 60, 80):
        id, params = ("TR27", {"exits": exits, "radius": radius}) if exits else ("TR28", {"radius": radius})
        module, solid = build(id, "1.0", params)
        half = module.params["width"] / 2
        turn = max(half + module.params["wall_thickness"] + 6, radius * 2 / 3)
        centre, meet = module.hub[0], math.asin(turn / (radius + turn))
        far = math.sqrt((radius + turn) ** 2 - turn**2)
        entry = [(far + turn * math.cos(t), turn + turn * math.sin(t)) for t in np.linspace(1.5 * math.pi, math.pi + meet, 12)]
        for port in module.ports:
            last = 2 * math.pi - meet if not exits else meet + math.pi / 2
            route = entry + [(radius * math.cos(t), radius * math.sin(t)) for t in np.linspace(meet + 0.01, last, 40)]
            a = math.radians(port.rotation)
            for side in (1, -1):
                spots = [(centre + x * math.cos(a) - side * y * math.sin(a), x * math.sin(a) + side * y * math.cos(a)) for x, y in route]
                _clear(solid, spots, module.params["width"] - 1.5, 4 + module.params["elevation"])


def test_themes_are_hidden_but_still_work():
    shown = {t["model_id"] for t in templates.latest() if not t.get("hidden")}
    assert {"TR25", "TR26", "TR27", "TR28"} <= shown and "TR24" not in shown
    build("TR24", "1.0", {"theme": "dragon"})


def test_jump_parts_drop_onto_the_road():
    """Both ramps are lowered onto the road: nothing in the way, and then they can't slide off."""
    for params in ({}, {"wall_height": 20, "elevation": 20}):
        parts = [p.solid for p in split("TR29", "1.0", tuple(sorted(params.items())), BEDS[1], 0.18)]
        road = min(parts, key=lambda s: s.bounding_box()[5])
        for ramp in parts:
            if ramp is road:
                continue
            for lift in (0, 0.5, 2, 5, 10, 25, 60):
                assert (ramp.translate((0, 0, lift)) ^ road).volume() < 0.01, (params, lift)
            for pull in (-2, 2):
                assert (ramp.translate((pull, 0, 0)) ^ road).volume() > 5
                assert (ramp.translate((0, pull, 0)) ^ road).volume() > 5


def test_cars_pass_over_and_under():
    for id, params in (("TR29", {}), ("TR29", {"height": 60, "elevation": 10}), ("TR36", {}), ("TR36", {"height": 45})):
        module, solid = build(id, "1.0", params)
        ends = {p.id: p for p in module.ports}
        for one, other in (("a", "b"), ("left", "right")):
            p, q = ends[one], ends[other]
            if id == "TR29" and one == "a":
                continue
            line = [(p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t) for t in np.linspace(0.01, 0.99, 30)]
            _clear(solid, line, 58 if one == "left" and id == "TR36" else 32, 4 + p.elevation)
    # In the air between the ramps there is only the road below.
    module, solid = build("TR29", "1.0", {})
    x = module.hub[0]
    assert (solid ^ m3.Manifold.cube((60, 60, 100), True).translate((x, 0, 4 + 50.05))).volume() < 1e-3
    # A car with just enough speed for the landing flies well over the walls below.
    assert solid.bounding_box()[5] == pytest.approx(4 + 30 + 8, abs=0.1)
