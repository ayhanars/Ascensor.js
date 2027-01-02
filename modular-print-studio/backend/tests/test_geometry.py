import io
import itertools
import math

import manifold3d as m3
import numpy as np
import pytest
import trimesh

from studio import mcs, templates
from studio.design import Design, ModuleInstance, Part, Pose, _build, bed_rotation, build, compile_design, place, split
from studio.errors import ParameterError
from studio.export import check_stl, fit_test, mesh_of, stl_bytes, threemf_bytes
from studio.printers import PrinterChoice

ALL = templates.latest()
IDS = [t["model_id"] for t in ALL]
TRACKS = [t for t in ALL if t["category"] == "track"]
TRACK_IDS = [t["model_id"] for t in TRACKS]


def extremes(t):
    """Every min/default/max combination of the module's own settings."""
    specs = {k: v for k, v in t["parameters"].items() if k not in ("wall_thickness", "theme", "gate")}  # test_themes.py has the styles
    if t["category"] == "garage":
        # All sizes on a small grid, then all grids at the normal size.
        counts = {k: specs.pop(k) for k in ("columns", "rows")}
        for columns, rows in itertools.product(*[(v["min"], v["default"], v["max"]) for v in counts.values()]):
            yield {"columns": columns, "rows": rows}
        fixed = {"columns": 2, "rows": 3}
    elif t["generator"] == "giant":
        # Its own test covers what is on top; here, the sizes.
        specs = {k: v for k, v in specs.items() if k in ("lanes", "width", "clear_height", "island")}
        fixed = {"shape": t["parameters"]["shape"]["default"], "sign": "A1", "side_roads": "both"}
    elif t["generator"] == "roadhouse":
        # Its own test covers every look; here, the sizes.
        specs = {k: v for k, v in specs.items() if k in ("lanes", "length", "width", "clear_height", "island")}
        fixed = {"sign": "A1", "side_roads": "both", "equipment": "pumps", "upstairs": 2}
    else:
        fixed = {}
    choices = [
        v["options"] if v["type"] == "choice" else sorted({v["min"], v["default"], v["max"]}) for v in specs.values()
    ]
    for combo in itertools.product(*choices):
        yield {**fixed, **dict(zip(specs, combo))}


@pytest.mark.parametrize("t", ALL, ids=IDS)
def test_every_accepted_setting_gives_one_sound_solid(t):
    built_any = 0
    for params in extremes(t):
        try:
            module = templates.generate(t, params)
        except ParameterError:
            continue  # refused with an explanation, which is fine
        solid = module.body(0, module.length)
        built_any += 1
        if built_any > 1 and module.joined:
            assert solid.status() == m3.Error.NoError, params
            continue  # the same few shapes at other sizes; test_road_tower checks them
        assert solid.status() == m3.Error.NoError, params
        assert solid.volume() > 0, params
        if module.parts:
            for item in module.parts(0.2):
                assert len(item.solid.decompose()) == 1, (params, item.note)
        else:
            assert len(solid.decompose()) == 1, params
        assert solid.bounding_box()[2] == pytest.approx(0, abs=1e-6), params
    assert built_any


@pytest.mark.parametrize("t", ALL, ids=IDS)
def test_exported_stl_is_watertight_and_fits(t):
    for bed in [(210, 210, 250), (170, 170, 180)]:
        pieces = split(t["model_id"], "1.0", (), bed, 0.18)
        if pieces is None:
            assert t["generator"] in ("splitter", "merge"), "only junctions may be unsplittable"
            continue
        for piece in pieces:
            lying = piece.flat.rotate((0, 0, piece.turn))
            b = lying.bounding_box()
            part = Part("x", "x", lying.translate((-b[0], -b[1], -b[2])), 1)
            assert all(size <= limit + 1e-3 for size, limit in zip(part.size, bed))
            check_stl(stl_bytes(*mesh_of(part.solid)), part)


@pytest.mark.parametrize("t", TRACKS, ids=TRACK_IDS)
def test_split_loses_and_adds_no_material(t):
    module, whole = _build(t["model_id"], "1.0", ())
    pieces = split(t["model_id"], "1.0", (), (128, 128, 250), 0.18)
    if pieces is None:
        pytest.skip("not splittable to this bed")
    if module.parts and module.preview:
        pytest.skip("its parts have gaps between them")
    # Every hook fills the slot opposite, so only the gaps around them go missing.
    total = sum(p.solid.volume() for p in pieces)
    for port in module.ports:
        top = mcs.CURRENT.base_thickness + port.elevation
        total += (whole ^ mcs.slot(port.x, port.y, port.rotation, 0.18, top)).volume()
        total -= mcs.hook(port.x, port.y, port.rotation, 0, top).volume() - (whole ^ mcs.hook(port.x, port.y, port.rotation, 0, top)).volume()
    inside = sum(len(p.joints) for p in pieces)
    # Around 45 mm of gap per hook, 0.18 mm wide, as high as the road is there.
    gap = 2 * inside * 55 * 0.18 * (whole.bounding_box()[5])
    assert whole.volume() - gap - 2 <= total <= whole.volume() + 2


@pytest.mark.parametrize("t", TRACKS, ids=TRACK_IDS)
def test_connection_faces_match_the_standard(t):
    """Just inside each port the cross-section must equal a plain straight's."""
    module, solid = _build(t["model_id"], "1.0", ())
    if t["generator"] in ("roadhouse", "giant"):
        pytest.skip("wider than a track: their own tests check the roads")
    for port in module.ports:
        # Move the port to the origin, facing +X.
        local = solid.translate((-port.x, -port.y, 0)).rotate((0, 0, -port.rotation))
        probe = m3.Manifold.cube((0.02, 200, 200)).translate((-0.021, -100, -1))
        b = (local ^ probe).bounding_box()
        half = (port.width or module.params["width"]) / 2 + module.params["wall_thickness"]
        assert b[1] == pytest.approx(-half, abs=0.02) and b[4] == pytest.approx(half, abs=0.02)
        # Driving surface height, measured on the centre line.
        centre = local ^ m3.Manifold.cube((0.02, 0.5, 200)).translate((-0.021, 0.1, -1))
        top = centre.bounding_box()[5]
        if t["generator"] == "tunnel":
            top = min(m.bounding_box()[5] for m in centre.decompose())
        assert top == pytest.approx(mcs.MCS_1.base_thickness + port.elevation, abs=0.02)


@pytest.mark.parametrize("preset", ["tight", "standard", "loose"])
def test_ends_drop_together_and_hold(preset):
    c = mcs.clearance_for(preset)
    [a] = split("TR01", "1.0", (), (210, 210, 250), c)
    [b] = split("TR05", "1.0", (), (210, 210, 250), c)
    at = lambda *move: (a.solid ^ b.solid.translate(move)).volume()
    # Free to come straight down, however high it starts.
    for z in (0, 0.5, 2, 3.9, 10):
        assert at(150, 0, z) < 1e-6
    # Once down, it has only the play that the fit allows, in every direction.
    assert at(150 + c - 0.02, 0, 0) < 1e-6 and at(150 + c + 0.1, 0, 0) > 0.5
    for side in (1, -1):
        assert at(150 + 0.01, side * (c - 0.02), 0) < 1e-6 and at(150.01, side * (c + 0.1), 0) > 0.5


@pytest.mark.parametrize("old", ["MCS-1", "MCS-2"])
def test_printed_projects_keep_their_loose_keys(old):
    std = mcs.STANDARDS[old]
    [a] = split("TR01", "1.0", (), (210, 210, 250), 0.18, old)
    [b] = split("TR05", "1.0", (), (210, 210, 250), 0.18, old)
    joined = a.solid + b.solid.translate((150, 0, 0))
    for y in mcs.key_offsets(60, std):
        assert (joined ^ mcs.key().translate((150, y, 0.05))).volume() < 1e-6
        assert (joined ^ mcs.key().translate((153, y, 0.05))).volume() > 0.5


def test_straight_dimensions_follow_parameters():
    _, solid = build("TR01", "1.0", {"length": 123, "width": 71, "wall_height": 9, "wall_thickness": 2})
    b = solid.bounding_box()
    assert (b[3] - b[0], b[4] - b[1], b[5] - b[2]) == pytest.approx((123, 75, 13))


def test_impossible_settings_are_explained():
    for template, params in [
        ("TR01", {"length": 5000}), ("TR01", {"nope": 1}), ("TR01", {"length": float("nan")}), ("TR01", {"length": "x"}),
        ("TR05", {"radius": 40, "width": 100}), ("TR13", {"elevation": 0}), ("TR14", {"height": 25}),
        ("TR15", {"length": 100, "width": 120}), ("TR20", {"decoration": "flames"}),
    ]:  # fmt: skip
        with pytest.raises(ParameterError):
            build(template, "1.0", params)


def test_bed_rotation_uses_the_diagonal():
    bar = m3.Manifold.cube((250, 20, 10))
    assert bed_rotation(bar, (210, 210, 200)) not in (None, 0.0)
    assert bed_rotation(bar, (150, 150, 200)) is None
    assert bed_rotation(m3.Manifold.cube((10, 10, 300)), (210, 210, 200)) is None


def track(*items, **kw):
    return Design(modules=[ModuleInstance(id=str(i), template_id=t, params=p, pose=Pose(x=x, y=y, rotation=r)) for i, (t, p, x, y, r) in enumerate(items)], **kw)


def codes(design):
    return {i.code for i in compile_design(design).issues if i.severity == "error"}


def test_poc_straight_plus_curve_on_220_bed():
    r = compile_design(track(("TR01", {}, 0, 0, 0), ("TR05", {}, 150, 0, 0)))
    assert r.ok and len(r.connections) == 1 and r.open_ends == 2
    assert [(p.name, p.count) for p in r.parts] == [("track_01_straight_track", 1), ("track_02_sharp_curve", 1)]


def test_reversed_piece_connects():
    # The same curve entered from its other end bends the other way.
    r = compile_design(track(("TR01", {}, 0, 0, 0), ("TR05", {}, 150 + 80, -80, 90)))
    assert r.ok and len(r.connections) == 1


def test_height_mismatch_blocks_export():
    assert codes(track(("TR01", {}, 0, 0, 0), ("TR01", {"elevation": 20}, 150, 0, 0))) == {"incompatible_connection"}


def test_printed_projects_keep_the_connector_they_were_made_with():
    pair = (("TR01", {}, 0, 0, 0), ("TR01", {"width": 80}, 150, 0, 0))
    assert codes(track(*pair, mcs_version="MCS-1")) == {"incompatible_connection"}
    old = compile_design(track(pair[0], ("TR01", {}, 150, 0, 0), mcs_version="MCS-1"))
    assert sorted(k[1] for k in old.keys) == [-15, 15]


@pytest.mark.parametrize("widths", [(40, 120), (60, 80), (120, 60)])
def test_any_width_joins_any_other(widths):
    r = compile_design(track(("TR01", {"width": widths[0]}, 0, 0, 0), ("TR05", {"width": widths[1], "radius": 100}, 150, 0, 0)))
    assert r.ok and [i.code for i in r.issues if i.code == "width_step"]
    assert not r.keys and len(r.hooks) == 2
    assert_hooks_fit(r)


def assert_hooks_fit(r):
    """Parts touch nowhere, every hook shown is real plastic, and sits in a slot."""
    solids = [p.solid for p in r.placed]
    for a, b in itertools.combinations(solids, 2):
        assert (a ^ b).volume() < 1e-2
    joined = m3.Manifold.batch_boolean(solids, m3.OpType.Add)
    for x, y, turn, low, high in r.hooks:
        hook = mcs.hook(x, y, turn, low, high).trim_by_plane((math.cos(math.radians(turn)), math.sin(math.radians(turn)), 0), x * math.cos(math.radians(turn)) + y * math.sin(math.radians(turn)) + 0.3)
        assert (joined ^ hook).volume() > 0.9 * hook.volume()
        # Nothing but the hook itself in the slot: a thin gap all around it.
        ring = mcs.slot(x, y, turn + 180, 0.15, high - 0.5) - mcs.slot(x, y, turn + 180, 0.03, high + 1)
        outside = m3.Manifold.cube((9, 60, high - low - 1)).translate((0.5, -30, low + 0.2)).rotate((0, 0, turn)).translate((x, y, 0))
        assert (joined ^ ring ^ outside).volume() < 1e-2


def test_every_end_and_split_of_every_track_joins():
    small = PrinterChoice(profile_id="custom", custom={"x": 140, "y": 140, "z": 200})
    for id in ("TR02", "TR06", "TR08", "TR09", "TR12", "TR13", "TR14", "TR19", "TR22", "TR15"):
        module, _ = build(id, "1.0", {})
        e = [p.elevation for p in module.ports]
        r = compile_design(track(("TR01", {"elevation": e[0]}, -150, 0, 0), (id, {}, 0, 0, 0), printer=small))
        assert r.ok, (id, r.issues)
        assert_hooks_fit(r)


@pytest.mark.parametrize("id, params", [("TR08", {"height": 60, "length": 100}), ("TR10", {"incline": 35}), ("TR12", {"height": 60, "length": 150}), ("TR06", {"banking": 35})])
def test_a_slope_starts_after_the_joint(id, params):
    """The hook of the next piece is level, so the road around it must be too."""
    _, whole = build(id, "1.0", params)
    near = whole ^ m3.Manifold.cube((10.3, 36, 100)).translate((0, -18, 0))
    assert near.bounding_box()[5] == pytest.approx(4, abs=0.05)


def assert_keys_fit(r):
    """Every key goes in without touching, and fills pockets that are really there."""
    solid = m3.Manifold.batch_boolean([p.solid for p in r.placed], m3.OpType.Add)
    assert r.keys and sum(p.count for p in r.parts if p.name == "connector_key") == len(r.keys)
    for x, y, z, turn, lies in r.keys:
        key = mcs.key()
        if lies:
            # Its outer face sinks just below the back.
            key = key.rotate((0, 0, 0 if lies == 1 else 90)).rotate((90, 0, 0)).translate((0, -0.05, 0))
        else:
            key = key.translate((0, 0, 0.05))
        placed = key.rotate((0, 0, turn)).translate((x, y, z))
        assert (solid ^ placed).volume() < 1e-3, (x, y, z, turn, lies)
        away = placed.translate((0, 0, 3)) if not lies else placed.rotate((0, 0, 0)).translate((3 * math.sin(math.radians(turn)), -3 * math.cos(math.radians(turn)), 0))
        assert (solid ^ away).volume() > 50


def test_every_key_shown_sits_in_a_real_pocket():
    small = PrinterChoice(profile_id="custom", custom={"x": 130, "y": 130, "z": 200})
    r = compile_design(track(("TR02", {}, 0, 0, 30), ("TR22", {"length": 200}, 400, 0, 0), ("TR05", {"radius": 150, "angle": 90}, 700, -500, 200), printer=small, mcs_version="MCS-2"))
    assert r.ok and len(r.keys) >= 6
    assert_keys_fit(r)
    d = {"modules": [{"id": "a", "template_id": "SG04", "pose": {"rotation": 90, "x": 50}}], "printer": small.model_dump()}
    r = compile_design(Design.model_validate(d))
    assert r.ok and {k[4] for k in r.keys} == {1, 2}
    assert_keys_fit(r)


def test_width_change_makes_a_smooth_run():
    r = compile_design(track(("TR01", {}, 0, 0, 0), ("TR22", {}, 150, 0, 0), ("TR01", {"width": 80}, 250, 0, 0)))
    assert r.ok and not r.issues
    with pytest.raises(ParameterError):
        build("TR22", "1.0", {"width": 40, "end_width": 120, "length": 100})


@pytest.mark.parametrize("wall", [1.2, 2.4, 5])
@pytest.mark.parametrize("width", [40, 60, 120])
def test_adjustable_straight_slides_and_carries_wheels(width, wall):
    a, b = (p.solid for p in split("TR23", "1.0", (("wall_thickness", wall), ("width", width)), (210, 210, 250), 0.18))
    assert len(a.decompose()) == len(b.decompose()) == 1
    for by in (-15, -7, 0, 15):
        moved = b.translate((by, 0, 0))
        assert (a ^ moved).volume() < 1e-3
        # Both halves still guide each other sideways.
        assert (a ^ moved.translate((0, 1, 0))).volume() > 5
        # A 4 mm wide wheel always finds floor under it, wherever it rolls.
        both = a + moved
        for x in range(12, 120 + by - 12, 3):
            for y in range(int(-width / 2) + 3, int(width / 2) - 3, 2):
                floor = both ^ m3.Manifold.cube((1, 4, 1)).translate((x, y - 2, 3))
                assert floor.volume() > 0.6, (by, x, y)
    assert (a ^ b.translate((-15.2, 0, 0))).volume() > 1



def test_overlap_is_found_but_a_bridge_may_cross():
    assert codes(track(("TR01", {}, 0, 0, 0), ("TR01", {}, 75, -75, 90))) == {"overlap"}
    bridge, _ = build("TR15", "1.0", {})
    middle_of_first_opening = bridge.split[0] - 13 - 37
    assert codes(track(("TR15", {}, 0, 0, 0), ("TR01", {}, middle_of_first_opening, -75, 90))) == set()


def test_near_miss_is_reported():
    r = compile_design(track(("TR01", {}, 0, 0, 0), ("TR01", {}, 153, 0, 0)))
    assert "near_miss" in {i.code for i in r.issues}


def test_closed_oval_connects_all_the_way_round():
    items, x, y, h = [], 0.0, 0.0, 0.0
    for tid in ["TR01", "TR05", "TR05", "TR01", "TR05", "TR05"]:
        items.append((tid, {}, round(x, 4), round(y, 4), h))
        end = build(tid, "1.0", {})[0].ports[1]
        a = math.radians(h)
        x, y, h = x + end.x * math.cos(a) - end.y * math.sin(a), y + end.x * math.sin(a) + end.y * math.cos(a), (h + end.rotation) % 360
    r = compile_design(track(*items))
    assert r.ok and r.open_ends == 0 and len(r.connections) == 6
    assert {p.name: p.count for p in r.parts} == {"track_01_straight_track": 2, "track_02_sharp_curve": 4}


def test_long_piece_splits_and_equal_pieces_are_shared():
    r = compile_design(track(("TR02", {"length": 480}, 0, 0, 0)))
    assert r.ok
    # One shape repeated, and nothing loose.
    assert len(r.parts) == 1 and r.parts[0].count == len(r.joints) + 1


def test_too_tall_and_thin_walls_block_export():
    small = PrinterChoice(profile_id="custom", custom={"x": 220, "y": 220, "z": 50})
    assert "too_big" in codes(track(("TR09", {}, 0, 0, 0), printer=small))
    assert "thin_wall" in codes(track(("TR01", {"wall_thickness": 1.2}, 0, 0, 0), printer=PrinterChoice(nozzle=0.8)))


def test_vehicle_warnings():
    r = compile_design(track(("TR05", {"radius": 45, "angle": 180}, 0, 0, 0), vehicle={"length": 110, "width": 45}))
    assert "vehicle_curve" in {i.code for i in r.issues}


def test_3mf_opens_with_every_copy():
    r = compile_design(track(("TR01", {}, 0, 0, 0), ("TR01", {}, 150, 0, 0)))
    scene = trimesh.load(io.BytesIO(threemf_bytes('A & B <"x">', [(p, *mesh_of(p.solid)) for p in r.parts])), file_type="3mf")
    assert len(scene.graph.nodes_geometry) == 2
    assert all(g.is_watertight for g in scene.geometry.values())


def test_fit_test_builds():
    assert len(fit_test()) > 1000
