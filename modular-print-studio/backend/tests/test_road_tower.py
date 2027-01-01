import itertools
import math

import manifold3d as m3
import pytest

from studio.design import Design, build, compile_design, split

from .test_geometry import assert_hooks_fit
from .test_roadhouse import unsupported

BED = (210, 210, 250)


def pieces(clearance=0.18, **params):
    return split("PT03", "1.0", tuple(sorted(params.items())), BED, clearance)


def design(**params):
    return {"id": "t", "template_id": "PT03", "params": params}


@pytest.mark.parametrize("params", [{}, {"turns": 1}, {"turns": 3, "storey": 64}, {"width": 45, "bay_length": 90, "bays": 3}])
def test_parts_meet_without_touching(params):
    r = compile_design(Design.model_validate({"modules": [design(**params)], "vehicle": {"width": 30}}))
    assert r.ok, r.issues
    assert_hooks_fit(r)
    for p in r.parts:
        assert len(p.solid.decompose()) == 1


def test_it_is_built_from_few_shapes():
    count = lambda n: {p.label: p.count for p in compile_design(Design.model_validate({"modules": [design(turns=n)]})).parts}
    three, five = count(3), count(5)
    # A taller tower only needs more copies.
    assert set(three) == set(five) and sum(five.values()) == sum(three.values()) + 12


def test_nothing_needs_supports():
    for p in pieces():
        assert all(small <= 0.85 or large <= 8 for small, large in unsupported(p.flat)), p.note


def test_every_part_stands_on_something():
    placed = [p.solid for p in pieces(turns=2)]
    for i, p in enumerate(placed):
        x0, y0, z0, x1, y1, _ = p.bounding_box()
        if z0 < 0.01:
            continue
        under = m3.Manifold.batch_boolean([q for j, q in enumerate(placed) if j != i], m3.OpType.Add)
        # Posts that carry it: contact areas just below its underside, in all corners.
        foot = [m.bounding_box() for m in (p ^ under.translate((0, 0, 0.1))).decompose() if m.volume() > 1]
        assert len(foot) >= 3, i
        assert max(b[3] for b in foot) - min(b[0] for b in foot) > 0.4 * (x1 - x0) and max(b[4] for b in foot) - min(b[1] for b in foot) > 0.4 * (y1 - y0)


def test_a_car_can_drive_all_the_way_up():
    module, whole = build("PT03", "1.0", {"turns": 2})
    r, span, climb = module.info["radius"], 2 * 70 + 10, 24
    step = lambda t: t * t * (3 - 2 * t)
    # A 32 mm wide, 25 mm high slice of car along the centre line, decks and turns.
    for turn, half in itertools.product(range(2), range(2)):
        z = (2 * turn + half) * climb + 4
        spots = [(x, 0, 0, z) for x in range(5, span, 8)]
        arc = math.pi * r
        for s in range(0, int(arc), 6):
            a = s / r
            up = climb * step(min(max((s - 11) / (arc - 22), 0), 1))
            spots.append((span + r * math.sin(a), r - r * math.cos(a), math.degrees(a), z + up))
        for x, y, a, h in spots:
            if half:
                x, y, a = span - x, 2 * r - y, a + 180
            car = m3.Manifold.cube((1, 32, 25)).translate((-0.5, -16, 0.4)).rotate((0, 0, a)).translate((x, y, h))
            assert (whole ^ car).volume() < 1e-3, (turn, half, x, y)
            floor = m3.Manifold.cube((1, 32, 1)).translate((-0.5, -16, -1.5)).rotate((0, 0, a)).translate((x, y, h))
            assert (whole ^ floor).volume() > 28
    # And cars park in every bay, and pass both gates.
    for deck in range(5):
        for bay in range(2):
            x, y = 10 + 30 + 70 * bay, -30 - 79
            if deck % 2:
                x, y = span - x, 2 * r + 30 + 4
            car = m3.Manifold.cube((32, 75, 25)).translate((x - 16, y, deck * climb + 4.1))
            assert (whole ^ car).volume() < 1e-3, (deck, bay)
    for port in module.ports:
        assert (whole ^ m3.Manifold.cube((32, 150, 25)).translate((port.x - 16, port.y - 50, port.elevation + 4.1))).volume() < 1e-3


def test_roads_join_at_the_bottom_and_the_top():
    module, _ = build("PT03", "1.0", {"turns": 2})
    a, b = module.ports
    road = lambda id, p: {"id": id, "template_id": "TR01", "params": {"elevation": p.elevation}, "pose": {"x": p.x, "y": p.y, "rotation": 270}}
    r = compile_design(Design.model_validate({"modules": [design(turns=2), road("a", a), road("b", b)]}))
    assert r.ok and not r.issues and len(r.connections) == 2 and r.capacity == 8
    assert_hooks_fit(r)
    old = compile_design(Design.model_validate({"modules": [design()], "mcs_version": "MCS-2"}))
    assert [i.code for i in old.issues if i.severity == "error"] == ["old_joint"]


def test_it_warns_about_big_cars():
    for vehicle in ({"height": 28}, {"length": 85}):
        r = compile_design(Design.model_validate({"modules": [design()], "vehicle": vehicle}))
        assert "vehicle_fit" in {i.code for i in r.issues}
