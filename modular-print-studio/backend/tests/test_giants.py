import itertools

import manifold3d as m3
import pytest

from studio import giants, templates
from studio.design import Design, build, compile_design, split
from studio.errors import ParameterError
from studio.roadhouse import _union

from .test_roadhouse import unsupported

GIANTS = {t["parameters"]["shape"]["default"]: t["model_id"] for t in templates.latest() if t["generator"] == "giant"}
SHAPES = templates.get("TR37")["parameters"]["shape"]["options"]
LOOKS = [{}, {"lanes": 2}, {"lanes": 2, "width": 80, "clear_height": 60}, {"width": 40, "clear_height": 40, "sign": ""}, {"clear_height": 90, "island": 30, "sign": "B&B-9!"}]


def made(shape, clearance=0.18, **params):
    return giants.pieces(build(GIANTS[shape], "1.0", params)[0].params, clearance)


def test_every_shape_has_its_own_building():
    assert sorted(GIANTS) == sorted(SHAPES)


@pytest.mark.parametrize("look", LOOKS, ids=str)
@pytest.mark.parametrize("shape", SHAPES)
def test_parts_are_sound_and_print_without_supports(shape, look):
    p = build(GIANTS[shape], "1.0", look)[0].params
    roof = giants.BASE + p["clear_height"]
    for part in giants.pieces(p, 0.18):
        whole = _union([s for _, s in part.bodies])
        flat = part.lay(whole)
        assert flat.status() == m3.Error.NoError and len(flat.decompose()) == 1, part.role
        on_bed = flat.translate((0, 0, -flat.bounding_box()[2]))
        bed = (on_bed ^ m3.Manifold.cube((999, 999, 0.05), True).translate((0, 0, 0.025))).volume() / 0.05
        assert bed > 40, (part.role, "stands on too little", bed)
        tunnel = None
        if part.role in ("bottom_bun", "engine", "hydrant"):  # the flat middle of the tunnel is a 12 mm bridge
            tunnel = roof - whole.bounding_box()[2]
        for small, large, z in unsupported(on_bed, True):
            bridge = part.role.endswith("foam") and small <= 11.3  # over the rail
            bridge = bridge or tunnel is not None and abs(z - tunnel) < 0.01 and small <= 12.3
            assert small <= 0.85 or large <= 20.1 or small <= 5.01 or bridge, (part.role, small, large)


@pytest.mark.parametrize("clearance", [0.0, 0.18, 0.4])
@pytest.mark.parametrize("look", [LOOKS[0], LOOKS[2]], ids=str)
@pytest.mark.parametrize("shape", SHAPES)
def test_parts_go_together_by_hand(shape, look, clearance):
    """Each part goes in from above, or from the side it is meant to, past all that is there already."""
    parts = made(shape, clearance, **look)
    solids = [_union([s for _, s in p.bodies]) for p in parts]
    boxes = [s.bounding_box() for s in solids]
    for i, j in itertools.combinations(range(len(parts)), 2):
        a, b = boxes[i], boxes[j]
        if any(a[k] > b[k + 3] + 8 or b[k] > a[k + 3] + 8 for k in range(3)):
            continue
        ways = {parts[j].comes, (0, 0, 1)}
        hits = [max((solids[i] ^ solids[j].translate(tuple(d * c for c in way))).volume() for d in (0, 1, 3, 7)) for way in ways]
        assert min(hits) < 1e-2, (parts[i].role, parts[j].role, hits)


@pytest.mark.parametrize("shape", SHAPES)
def test_nothing_falls_over(shape):
    """Parts in the base stand in slots, or against each other, that hold them from all sides."""
    _, *parts = all_ = made(shape)
    held = 0
    for part in parts:
        whole = _union([s for _, s in part.bodies])
        if whole.bounding_box()[2] < giants.GROUND - 1 and part.role not in ("rim", "green_light"):
            held += 1
            ground = _union([s for p in all_ if p is not part for _, s in p.bodies])
            for move in ((1.2, 0, 0), (-1.2, 0, 0), (0, 0, -0.5)):
                assert (ground ^ whole.translate(move)).volume() > 0.5, (part.role, move)
    assert held


@pytest.mark.parametrize("look", [{}, {"lanes": 2, "clear_height": 55}], ids=str)
@pytest.mark.parametrize("shape", SHAPES)
def test_cars_drive_through_and_roads_join(shape, look):
    params = {**look, **({"side_roads": "both"} if shape == "burger" else {})}
    module, whole = build(GIANTS[shape], "1.0", params)
    for y in {p.y for p in module.ports if p.id[0] in "ab"}:
        assert (whole ^ m3.Manifold.cube((400, 36, 27)).translate((-100, y - 18, 4.01))).volume() < 1e-6
    roads = [{"id": str(i), "template_id": "TR03", "pose": {"x": p.x, "y": p.y, "rotation": p.rotation}} for i, p in enumerate(module.ports)]
    house = {"id": "h", "template_id": GIANTS[shape], "params": params}
    r = compile_design(Design.model_validate({"modules": [house, *roads], "printer": {"profile_id": "custom", "custom": {"x": 260, "y": 260, "z": 260}}}))
    assert r.ok and not r.issues and len(r.connections) == len(module.ports), r.issues
    for a, b in itertools.combinations([p.solid for p in r.placed], 2):
        assert (a ^ b).volume() < 1e-2


@pytest.mark.parametrize("shape", SHAPES)
def test_one_lane_fits_the_smallest_printer(shape):
    """And parts that look the same are printed as copies of one file."""
    pieces = split(GIANTS[shape], "1.0", (), (170, 170, 180), 0.18)
    assert pieces and len(pieces) == len(made(shape))
    d = compile_design(Design.model_validate({"modules": [{"id": "a", "template_id": GIANTS[shape]}], "printer": {"profile_id": "bambu-lab-a1-mini"}}))
    assert d.ok and not d.issues
    roles = {p.role for p in made(shape)}
    assert len(d.parts) == len(roles), [(p.name, p.count) for p in d.parts]


def test_problems_are_explained():
    for params in ({"sign": "ЖЖ"}, {"sign": "WWWWWWWWWWWWWWWW"}, {"width": 120, "clear_height": 50}):
        with pytest.raises(ParameterError):
            build("TR37", "1.0", params)
    build("TR38", "1.0", {"sign": "ŞIĞ ÖÇ"})
