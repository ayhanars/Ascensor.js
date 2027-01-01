import itertools
import math

import manifold3d as m3
import numpy as np
import pytest

from studio import templates
from studio.design import Design, build, compile_design, split
from studio.errors import ParameterError

BED = (230, 230, 250)
HOUSES = [t["model_id"] for t in templates.latest() if t["generator"] == "roadhouse"]
SPECS = templates.get("TR30")["parameters"]


def parts(template="TR30", clearance=0.18, **params):
    return {p.role: p for p in split(template, "1.0", tuple(sorted(params.items())), BED, clearance)}


def looks():
    for side, things, roof, windows, up, lanes in itertools.product(SPECS["side_roads"]["options"], SPECS["equipment"]["options"], SPECS["roof"]["options"], SPECS["windows"]["options"], (0, 1, 2), (1, 2)):
        yield {"building": "hall", "side_roads": side, "equipment": things, "roof": roof, "windows": windows, "upstairs": up, "lanes": lanes}
    for side, things, lanes in itertools.product(SPECS["side_roads"]["options"], SPECS["equipment"]["options"], (1, 2)):
        yield {"building": "canopy", "side_roads": side, "equipment": things, "lanes": lanes}


def unsupported(solid):
    """Width and depth of every flat or steep downward face in the air."""
    mesh = solid.to_mesh()
    v, t = mesh.vert_properties[:, :3].astype(float), mesh.tri_verts
    a, b, c = v[t[:, 0]], v[t[:, 1]], v[t[:, 2]]
    n = np.cross(b - a, c - a)
    area = np.linalg.norm(n, axis=1)
    low = np.minimum(np.minimum(a[:, 2], b[:, 2]), c[:, 2])
    hit = (n[:, 2] / np.maximum(area, 1e-12) < -0.72) & (area > 0.02) & (low > solid.bounding_box()[2] + 0.01)
    return [sorted(np.ptp([a[i], b[i], c[i]], axis=0)[:2]) for i in np.where(hit)[0]]


@pytest.mark.parametrize("quarter", range(4))
def test_every_look_builds_as_sound_separate_parts(quarter):
    every = list(looks())
    assert len(every) == 1472
    for look in every[quarter::4]:
        pieces = parts(length=150, **look)
        assert set(pieces) == ({"", "building", "roof"} if look["building"] == "hall" else {"", "canopy"}), look
        for role, p in pieces.items():
            assert p.solid.status() == m3.Error.NoError and len(p.flat.decompose()) == 1, (look, role)


@pytest.mark.parametrize("template", HOUSES)
@pytest.mark.parametrize("clearance", [0.0, 0.18, 0.4])
def test_parts_go_together_by_hand(template, clearance):
    by = parts(template, clearance)
    for (a, p), (b, q) in itertools.combinations(by.items(), 2):
        # From above, without touching on the way down; and then it can't slide.
        for z in (0, 1, 3, 6):
            assert (p.solid ^ q.solid.translate((0, 0, z))).volume() < 1e-2, (a, b, z)
    for lower, upper in (("", "building"), ("building", "roof"), ("", "canopy")):
        if lower in by and upper in by:
            for move in ((1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, -0.1)):
                assert (by[lower].solid ^ by[upper].solid.translate(move)).volume() > 1, (lower, move)


@pytest.mark.parametrize("template", HOUSES)
@pytest.mark.parametrize("building", ["hall", "canopy"])
def test_nothing_needs_supports(template, building):
    for role, p in parts(template, building=building, windows="square", side_roads="none").items():
        for small, large in unsupported(p.flat):
            # Ledges of a nozzle line or two, or short flat bridges between two sides.
            assert small <= 0.85 or large <= 20.1, (role, small, large)


@pytest.mark.parametrize("building", ["hall", "canopy"])
@pytest.mark.parametrize("equipment", SPECS["equipment"]["options"])
@pytest.mark.parametrize("lanes", [1, 2])
def test_cars_drive_through_every_lane_and_side_road(building, equipment, lanes):
    module, whole = build("TR30", "1.0", {"building": building, "equipment": equipment, "lanes": lanes, "side_roads": "both", "length": 150, "clear_height": 50})
    assert len(module.ports) == 2 * lanes + 2
    # 36 mm wide and 27 mm high, along the whole lane and well beyond both ends.
    for y in {p.y for p in module.ports if p.id[0] in "ab"}:
        assert (whole ^ m3.Manifold.cube((400, 36, 27)).translate((-100, y - 18, 4.01))).volume() < 1e-6
    edge = max(p.y for p in module.ports)
    for side in (1, -1):
        lane = max(side * p.y for p in module.ports if p.id[0] in "ab")
        road = m3.Manifold.cube((36, 200, 27)).translate((75 - 18, lane if side > 0 else -lane - 200, 4.01))
        assert (whole ^ road).volume() < 1e-6
    # A normal track on every port touches nothing and joins.
    at = []
    for i, p in enumerate(module.ports):
        at.append({"id": str(i), "template_id": "TR03", "pose": {"x": p.x, "y": p.y, "rotation": p.rotation}})
    house = {"id": "h", "template_id": "TR30", "params": {"building": building, "equipment": equipment, "lanes": lanes, "side_roads": "both", "length": 150, "clear_height": 50}}
    r = compile_design(Design.model_validate({"modules": [house, *at], "printer": {"profile_id": "custom", "custom": {"x": 250, "y": 250, "z": 250}}}))
    assert r.ok and not r.issues and len(r.connections) == len(module.ports) and edge > 0
    for a, b in itertools.combinations([p.solid for p in r.placed], 2):
        assert (a ^ b).volume() < 1e-2


def test_sign_reads_the_right_way_on_both_sides():
    shell = parts("TR31", sign="L", windows="round")["building"].solid
    b = shell.bounding_box()
    for face, left in ((-1, -1), (1, 1)):  # which side it is on, and where its left is
        y = b[1] - 0.1 if face < 0 else b[4] - 0.5
        letter = shell ^ m3.Manifold.cube((300, 0.6, 300)).translate((-50, y, 0))
        x0, _, z0, x1, _, z1 = letter.bounding_box()
        assert z1 - z0 > 8
        foot = letter ^ m3.Manifold.cube((300, 300, 1)).translate((-50, -150, z0))
        stem = letter ^ m3.Manifold.cube((300, 300, 1)).translate((-50, -150, z1 - 1))
        fx, sx = foot.bounding_box(), stem.bounding_box()
        assert sx[3] - sx[0] < 2 < fx[3] - fx[0]
        assert (sx[0] == pytest.approx(x0, abs=0.01)) if left < 0 else (sx[3] == pytest.approx(x1, abs=0.01))


def test_problems_are_explained():
    for params in ({"sign": "ÇAY"}, {"sign": "X" * 21}, {"sign": "FAR TOO LONG A NAME", "length": 60}, {"side_roads": "left", "length": 100}, {"building": "hall", "width": 120, "clear_height": 40}):
        with pytest.raises(ParameterError):
            build("TR30", "1.0", params)
    build("TR30", "1.0", {"sign": ""})
    d = lambda id, **v: compile_design(Design.model_validate({"modules": [{"id": "a", "template_id": id}], "vehicle": v}))
    assert [i.code for i in d("TR30", height=44).issues] == ["vehicle_fit"]
    assert [i.code for i in d("TR31", height=46).issues] == ["vehicle_tunnel"]
    old = {"modules": [{"id": "a", "template_id": "TR31"}, {"id": "b", "template_id": "TR01", "pose": {"x": 140}}], "mcs_version": "MCS-2"}
    r = compile_design(Design.model_validate(old))
    assert r.ok and len(r.keys) == 2 and not math.isnan(r.size[0])
