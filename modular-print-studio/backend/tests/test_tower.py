import manifold3d as m3
import numpy as np
import pytest

from studio.design import Design, build, compile_design, split

BED = (210, 210, 250)


def design(*modules, **rest):
    return Design.model_validate({"modules": [{"id": str(i), **m} for i, m in enumerate(modules)], **rest})


def test_a_car_drives_in_and_the_lip_holds_it():
    _, whole = build("PT01", "1.0", {})
    for bay in range(3):
        for level in range(5):
            car = m3.Manifold.cube((32, 75, 25)).translate((10 + 4 + bay * 50, -2.4 - 77, level * 39 + 4.01))
            assert (whole ^ car).volume() < 1e-6
            assert (whole ^ car.translate((0, 0, 2.01))).volume() < 1e-6  # lifted over the lip
            assert (whole ^ car.translate((0, 0, 2.01)).translate((0, -60, 0))).volume() < 1e-6
            assert (whole ^ car.translate((0, -6, 0))).volume() > 10


@pytest.mark.parametrize("clearance", [0.0, 0.18, 0.6])
def test_levels_seat_on_their_posts_and_stay_put(clearance):
    levels = split("PT01", "1.0", (), BED, clearance)
    lower, upper, roof = levels[0].solid, levels[1].solid, levels[-1].solid
    for below, above in ((lower, upper), (levels[-2].solid, roof)):
        assert (below ^ above).volume() < 1e-3
        assert (below ^ above.translate((0, 0, -0.1))).volume() > 1  # rests on the posts
        assert (below ^ above.translate((clearance + 0.3, 0, 0))).volume() > 0.5  # can't slide off


@pytest.mark.parametrize("role", ["", "roof"])
def test_parts_print_without_supports(role):
    piece = next(p for p in split("PT01", "1.0", (), BED, 0.18) if p.role == role)
    mesh = piece.flat.to_mesh()
    v, t = mesh.vert_properties[:, :3].astype(float), mesh.tri_verts
    a, b, c = v[t[:, 0]], v[t[:, 1]], v[t[:, 2]]
    n = np.cross(b - a, c - a)
    area = np.linalg.norm(n, axis=1)
    z = ((a + b + c) / 3)[:, 2]
    # Apart from the bed side, only the 5 mm socket ceilings face down.
    assert not ((n[:, 2] / np.maximum(area, 1e-12) < -0.72) & (area > 0.02) & (z > 0.01) & (abs(z - 5) > 0.01)).any()


def test_adding_levels_prints_only_those():
    d = design({"template_id": "PT01", "params": {"roof": "open"}, "printed": True},
               {"template_id": "PT01", "params": {"levels": 2, "roof": "covered"}, "pose": {"z": 195}})  # fmt: skip
    r = compile_design(d)
    assert r.ok and r.capacity == 21 and not r.issues
    assert [(p.name, p.count) for p in r.parts] == [("tower_01_parking_tower", 2), ("tower_02_parking_tower_roof", 1)]


def test_problems_are_explained():
    codes = lambda *m, **k: [i.code for i in compile_design(design(*m, **k)).issues]
    assert codes({"template_id": "PT02", "params": {"levels": 12}}) == ["tips_over"]
    assert codes({"template_id": "PT01", "params": {"bays": 5}}) == ["too_big"]
    assert codes({"template_id": "PT01"}, vehicle={"length": 95}) == ["vehicle_fit"]
