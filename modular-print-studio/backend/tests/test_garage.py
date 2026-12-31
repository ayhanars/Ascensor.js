import manifold3d as m3
import pytest

from studio import mcs
from studio.design import Design, build, compile_design, split
from studio.errors import ParameterError
from studio.export import package

PITCH = 40 + 2 * 1.6, 31 + 2 * 1.6


def design(*modules, **rest):
    return Design.model_validate({"modules": [{"id": str(i), **m} for i, m in enumerate(modules)], **rest})


def grid(columns, rows, x=0, z=0, template="SG01", **rest):
    params = {"columns": columns, "rows": rows, **rest.pop("params", {})}
    return {"template_id": template, "params": params, "pose": {"x": x * PITCH[0], "z": z * PITCH[1]}, **rest}


def keys(result):
    return next((p.count for p in result.parts if p.name == "connector_key"), 0)


def test_a_car_fits_every_compartment():
    module, whole = build("SG01", "1.0", {})
    assert module.grid.columns * module.grid.rows == 20
    for c in range(4):
        for r in range(5):
            x, z = (c + 0.5) * PITCH[0], (r + 0.5) * PITCH[1]
            # A 32 x 25 x 75 mm car, standing on the lip on its way in.
            car = m3.Manifold.cube((32, 75, 25)).translate((x - 16, -4 - 87, z - 31 / 2 + 2.01))
            assert (whole ^ car).volume() < 1e-6


def test_the_lip_stops_a_parked_car():
    _, whole = build("SG06", "1.0", {})
    parked = m3.Manifold.cube((32, 75, 25)).translate((5.6, -4 - 75.5, 1.7))
    assert (whole ^ parked).volume() < 1e-6
    assert (whole ^ parked.translate((0, -5, 0))).volume() > 10


@pytest.mark.parametrize("cover", ["open", "window", "closed"])
@pytest.mark.parametrize("mount", ["table", "wall"])
def test_parts_print_flat_without_supports(cover, mount):
    for piece in split("SG01", "1.0", (("cover", cover), ("mount", mount)), (170, 170, 180), 0.18):
        mesh = piece.flat.to_mesh()
        v, t = mesh.vert_properties[:, :3].astype(float), mesh.tri_verts
        a, b, c = v[t[:, 0]], v[t[:, 1]], v[t[:, 2]]
        import numpy as np

        n = np.cross(b - a, c - a)
        area = np.linalg.norm(n, axis=1)
        down = n[:, 2] / np.maximum(area, 1e-12)
        centre = (a + b + c) / 3
        # Only the bed side, and the shallow roofs of the connector pockets, face down.
        steep = (down < -0.72) & (area > 0.02) & (centre[:, 2] > 0.01) & (abs(centre[:, 2] - 2.2) > 0.01)
        assert not steep.any()


def test_split_blocks_line_up_with_the_whole_and_join_with_keys():
    r = compile_design(design(grid(8, 9)))
    assert r.ok
    blocks = [p for p in r.placed if p.front]
    # 345.6 x 307.8 mm on a 210 mm bed: two by two, joined at 9 + 8 edges.
    assert len(blocks) == 4 and keys(r) == 17
    total = m3.Manifold.batch_boolean([p.solid for p in blocks], m3.OpType.Add)
    _, whole = build("SG01", "1.0", {"columns": 8, "rows": 9})
    assert total.bounding_box() == pytest.approx(whole.bounding_box())
    for i, a in enumerate(blocks):
        for b in blocks[i + 1 :]:
            assert (a.solid ^ b.solid).volume() < 1e-3


@pytest.mark.parametrize("dx,dz,heading", [(1, 0, 0), (0, 1, 90)])
def test_key_fills_the_pockets_of_two_neighbours(dx, dz, heading):
    r = compile_design(design(grid(1, 1), grid(1, 1, x=dx, z=dz)))
    [(_, x, z)] = r.grid_joints
    key = mcs.key().rotate((0, 0, heading)).rotate((90, 0, 0)).translate((x, 0, z))
    for p in r.placed:
        assert (p.solid ^ key).volume() < 1e-6  # goes in
        away = -0.5 if p.solid.bounding_box()[3] <= x + 1 and p.solid.bounding_box()[5] <= z + 20 and (dx and p.solid.bounding_box()[0] < 1 or dz and p.solid.bounding_box()[2] < 1) else 0.5
        assert (p.solid.translate((away * dx, 0, away * dz)) ^ key).volume() > 1  # can't pull apart


def test_expanding_prints_only_the_new_part():
    r = compile_design(design(grid(4, 5, printed=True), grid(4, 5, x=4)))
    assert r.ok and r.capacity == 40
    assert [(p.name, p.count) for p in r.parts] == [("garage_01_open_garage", 1), ("connector_key", 5)]
    # The new part is the same shape that was printed before.
    before = compile_design(design(grid(4, 5)))
    assert before.parts[0].solid.volume() == pytest.approx(r.parts[0].solid.volume())


def test_everything_printed_has_nothing_to_download():
    d = design(grid(4, 5, printed=True), grid(4, 5, x=4, printed=True))
    assert not compile_design(d).ok
    with pytest.raises(Exception, match="already printed"):
        package("x", d)


def test_different_compartments_do_not_connect():
    r = compile_design(design(grid(4, 5), grid(4, 5, x=4, params={"opening_height": 40})))
    assert [i.code for i in r.issues if i.severity == "error"] == ["incompatible_connection"]


def test_big_cars_are_reported_and_floating_garages_are_errors():
    assert [i.code for i in compile_design(design(grid(1, 1), vehicle={"width": 45})).issues] == ["vehicle_fit"]
    assert [i.code for i in compile_design(design(grid(1, 1, z=2))).issues] == ["floating"]


def test_counts_are_whole_and_screws_need_room():
    with pytest.raises(ParameterError, match="whole number"):
        build("SG01", "1.0", {"rows": 2.5})
    with pytest.raises(ParameterError, match="wall screws"):
        build("SG04", "1.0", {"opening_height": 22})


def test_one_project_mixes_garage_and_track():
    zipped, info = package("Both", design(grid(8, 5, template="SG02"), {"template_id": "TR01", "pose": {"y": -300}}))
    assert zipped and {p["name"].split("_")[0] for p in info["parts"]} == {"garage", "track", "connector"}
