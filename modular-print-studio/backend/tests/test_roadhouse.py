import itertools
import math
import random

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


CHOICES = {k: v["options"] for k, v in SPECS.items() if v["type"] == "choice" and k != "colors"}


def looks(n, seed):
    """Random looks that between them use every option many times."""
    rng = random.Random(seed)
    for _ in range(n):
        yield {**{k: rng.choice(v) for k, v in CHOICES.items()}, "upstairs": rng.randrange(3), "lanes": rng.randrange(1, 3), "sign": rng.choice(["", "GO!", "QUICK FOX 27"])}


def unsupported(solid, heights=False):
    """Width and depth of every flat or steep downward face in the air, and its height if asked."""
    mesh = solid.to_mesh()
    v, t = mesh.vert_properties[:, :3].astype(float), mesh.tri_verts
    a, b, c = v[t[:, 0]], v[t[:, 1]], v[t[:, 2]]
    n = np.cross(b - a, c - a)
    area = np.linalg.norm(n, axis=1)
    low = np.minimum(np.minimum(a[:, 2], b[:, 2]), c[:, 2])
    hit = (n[:, 2] / np.maximum(area, 1e-12) < -0.72) & (area > 0.02) & (low > solid.bounding_box()[2] + 0.01)
    return [[*sorted(np.ptp([a[i], b[i], c[i]], axis=0)[:2]), *([low[i]] if heights else [])] for i in np.where(hit)[0]]


@pytest.mark.parametrize("part", range(4))
def test_every_look_builds_as_sound_separate_parts_without_supports(part):
    seen = set()
    for look in looks(90, part):
        seen |= {*look.items()}
        pieces = parts(length=150, **look)
        want = {"", "building", "roof"} if look["building"] == "hall" else {"", "canopy"}
        assert set(pieces) == want | ({"topper"} if look["topper"] != "none" else set()), look
        for role, p in pieces.items():
            assert p.solid.status() == m3.Error.NoError and len(p.flat.decompose()) == 1, (look, role)
            assert_printable(p.flat, (look, role))
    assert len(seen) == sum(len(v) for v in CHOICES.values()) + 3 + 2 + 3


def assert_printable(solid, label):
    for small, large in unsupported(solid):
        # Ledges of a nozzle line or two, short flat bridges between two sides, and narrow grooves in the face on the bed.
        assert small <= 0.85 or large <= 20.1 or small <= 5.01, (label, small, large)


@pytest.mark.parametrize("name", CHOICES["topper"][1:])
@pytest.mark.parametrize("building", ["hall", "canopy"])
def test_figures_stand_in_their_slot(name, building):
    by = parts("TR31", building=building, topper=name)
    figure, host = by["topper"], by["roof" if building == "hall" else "canopy"]
    for z in (0, 1, 4, 9):
        assert (host.solid ^ figure.solid.translate((0, 0, z))).volume() < 1e-2
    for move in ((1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, -1)):
        assert (host.solid ^ figure.solid.translate(move)).volume() > 1
    assert figure.flat.bounding_box()[2] == 0 and figure.flat.bounding_box()[5] <= 7.01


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
    look = {"windows": "round", "crest": "none", "decor": "none", "topper": "none", "roof": "flat"}
    plain = parts("TR31", sign="", **look)["building"].solid
    # Only the letters stand out further than their panel, 0.8 mm.
    for face in (-1, 1):
        y = face * (46 - 3 + 1.2)
        letter = (parts("TR31", sign="L", **look)["building"].solid - plain) ^ m3.Manifold.cube((300, 0.6, 300)).translate((-50, y - 0.3, 0))
        x0, _, z0, x1, _, z1 = letter.bounding_box()
        assert z1 - z0 > 8
        foot = (letter ^ m3.Manifold.cube((300, 300, 1)).translate((-50, -150, z0 + 0.3))).bounding_box()
        stem = (letter ^ m3.Manifold.cube((300, 300, 1)).translate((-50, -150, z1 - 1.3))).bounding_box()
        assert stem[3] - stem[0] < 3 < foot[3] - foot[0]
        # The foot of an L runs to the reader's right.
        assert (foot[3] > stem[3] + 1) if face < 0 else (foot[0] < stem[0] - 1)


def test_problems_are_explained():
    for params in ({"sign": "ÇAY"}, {"sign": "X" * 21}, {"sign": "FAR TOO LONG A NAME", "length": 60}, {"side_roads": "left", "length": 100}, {"building": "hall", "width": 120, "clear_height": 50}):
        with pytest.raises(ParameterError):
            build("TR30", "1.0", params)
    build("TR30", "1.0", {"sign": ""})
    d = lambda id, **v: compile_design(Design.model_validate({"modules": [{"id": "a", "template_id": id}], "vehicle": v}))
    assert [i.code for i in d("TR30", height=44).issues] == ["vehicle_fit"]
    assert [i.code for i in d("TR31", height=46).issues] == ["vehicle_tunnel"]
    old = {"modules": [{"id": "a", "template_id": "TR31"}, {"id": "b", "template_id": "TR01", "pose": {"x": 140}}], "mcs_version": "MCS-2"}
    r = compile_design(Design.model_validate(old))
    assert r.ok and len(r.keys) == 2 and not math.isnan(r.size[0])
