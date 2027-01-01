import itertools

import manifold3d as m3
import numpy as np
import pytest

from studio import templates
from studio.design import Design, build, compile_design, split
from studio.errors import ParameterError

BED = (210, 210, 250)
SHOPS = [t["model_id"] for t in templates.latest() if t["generator"] == "roadside"]
SPECS = templates.get("TR24")["parameters"]


def parts(template="TR24", clearance=0.18, **params):
    return {p.role: p for p in split(template, "1.0", tuple(sorted(params.items())), BED, clearance)}


def looks():
    names = ("front", "roof", "outside", "canopy", "windows")
    for combo in itertools.product(*(SPECS[n]["options"] for n in names), (1, 2, 3)):
        yield dict(zip((*names, "floors"), combo))


def steep(solid):
    """Downward faces that would need supports: (height, area, size of its patch)."""
    mesh = solid.to_mesh()
    v, t = mesh.vert_properties[:, :3].astype(float), mesh.tri_verts
    a, b, c = v[t[:, 0]], v[t[:, 1]], v[t[:, 2]]
    n = np.cross(b - a, c - a)
    area = np.linalg.norm(n, axis=1)
    z = np.minimum(np.minimum(a[:, 2], b[:, 2]), c[:, 2])
    hit = (n[:, 2] / np.maximum(area, 1e-12) < -0.72) & (area > 0.02) & (z > solid.bounding_box()[2] + 0.01)
    return [(np.ptp([a[i], b[i], c[i]], axis=0)) for i in np.where(hit)[0]]


@pytest.mark.parametrize("front", SPECS["front"]["options"])
def test_every_look_builds_as_sound_separate_parts(front):
    made = 0
    for look in looks():
        if look["front"] != front:
            continue
        pieces = parts(**look)
        assert {"", "building", "roof", "sign"} <= set(pieces) and ("canopy" in pieces) == (look["canopy"] == "yes")
        for role, p in pieces.items():
            assert p.solid.status() == m3.Error.NoError and len(p.flat.decompose()) == 1, (look, role)
        made += 1
    assert made == 360


@pytest.mark.parametrize("template", SHOPS)
@pytest.mark.parametrize("clearance", [0.0, 0.18, 0.4])
def test_parts_go_together_without_touching(template, clearance):
    pieces = list(parts(template, clearance).items())
    for (a, p), (b, q) in itertools.combinations(pieces, 2):
        assert (p.solid ^ q.solid).volume() < 1e-2, (a, b)
    by = dict(pieces)
    # The building can't slide on its plot, nor the roof on its walls.
    for lower, upper in (("", "building"), ("building", "roof")):
        for move in ((1, 0, 0), (0, 1, 0), (0, 0, -0.1)):
            assert (by[lower].solid ^ by[upper].solid.translate(move)).volume() > 1, (lower, move)


@pytest.mark.parametrize("template", SHOPS)
@pytest.mark.parametrize("roof", SPECS["roof"]["options"])
def test_nothing_needs_supports(template, roof):
    for role, p in parts(template, roof=roof, windows="square").items():
        for size in steep(p.flat):
            # Only flat bridges across doors, windows and pockets, or the shallow top of the sign's recess.
            assert min(size[0], size[1]) <= 0.85 or (min(size[0], size[1]) <= 5.5 and max(size[0], size[1]) <= 24), (role, size)


def test_same_sized_buildings_swap_plots():
    a, b = parts("TR24", sign="GAS"), parts("TR24", sign="CAFE 24", front="showroom", floors=3, roof="hip", outside="trees", canopy="no")
    assert (a[""].solid ^ b["building"].solid).volume() < 1e-2


def test_cars_drive_in_and_under():
    _, whole = build("TR26", "1.0", {})
    car = m3.Manifold.cube((32, 75, 25))
    half = 32.4
    for x in (130 / 2 - 26, 130 / 2 + 26):
        for y in (half - 20, half, half + 23):
            assert (whole ^ car.translate((x - 16, y, 4.01))).volume() < 1e-3
    _, gas = build("TR24", "1.0", {})
    assert (gas ^ m3.Manifold.cube((75, 32, 25)).translate((40, half - 12, 4.01))).volume() < 1e-3


def test_sign_reads_from_the_road():
    sign = parts(sign="L")["sign"].solid
    b = sign.bounding_box()
    mid = (b[0] + b[3]) / 2
    letters = sign ^ m3.Manifold.cube((50, 0.3, 50)).translate((mid - 25, b[1], b[2]))
    low = letters ^ m3.Manifold.cube((50, 50, 3)).translate((mid - 25, b[1] - 1, b[2]))
    # Seen from the road, left is -x: an L has its stem there and its foot at the bottom.
    assert letters.bounding_box()[0] == pytest.approx(low.bounding_box()[0]) and low.volume() > 0.4 * letters.volume()
    stem = letters ^ m3.Manifold.cube((2, 50, 50)).translate((letters.bounding_box()[0] - 0.5, b[1] - 1, b[2]))
    assert stem.bounding_box()[5] - stem.bounding_box()[2] > 8


def test_problems_are_explained():
    for params in ({"sign": "ÇAY"}, {"sign": "X" * 21}, {"sign": "FAR TOO LONG FOR IT", "building_width": 60}, {"building_width": 140}, {"forecourt": 30}):
        with pytest.raises(ParameterError):
            build("TR24", "1.0", params)
    build("TR24", "1.0", {"sign": ""})
    d = lambda id, **v: compile_design(Design.model_validate({"modules": [{"id": "a", "template_id": id}], "vehicle": v}))
    assert [i.code for i in d("TR26", length=95).issues] == ["vehicle_fit"]
    assert [i.code for i in d("TR24", height=40).issues] == ["vehicle_fit"]


def test_a_street_shares_plots_and_keys():
    at = lambda i, **k: {"id": str(i), "template_id": "TR25", "pose": {"x": 110 * i}, "params": k}
    r = compile_design(Design.model_validate({"modules": [at(0), at(1, sign="BOOKS", roof="hip"), at(2, sign="TOYS", colors="red")]}))
    assert r.ok and not r.issues and len(r.keys) == 4
    counts = {p.label: p.count for p in r.parts}
    assert counts["Shop plot"] == 3 and counts["Shop building"] == 1
