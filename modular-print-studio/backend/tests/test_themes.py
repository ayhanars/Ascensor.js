"""Road styles and the Big Gate."""

import math

import manifold3d as m3
import pytest
from .test_roadhouse import unsupported

from studio import templates
from studio.design import Design, build, compile_design, split
from studio.errors import ParameterError
from studio.sweep import sweep
from studio.themes import GROOVE, Theme

from .parity import chain

STYLES = ("city", "race", "dragon")
PIECES = [t["model_id"] for t in templates.latest() if "theme" in t["parameters"]]
BED = (210, 210, 250)


def pieces(template, **params):
    return split(template, "1.0", tuple(sorted(params.items())), BED, 0.18)


def sizes(template):
    numbers = {k: v for k, v in templates.get(template, "1.0")["parameters"].items() if v["type"] == "number"}
    yield {}
    for end in ("min", "max"):
        yield {k: v[end] for k, v in numbers.items()}
        for k in numbers:
            yield {k: numbers[k][end]}


@pytest.mark.parametrize("style", STYLES)
@pytest.mark.parametrize("template", PIECES)
def test_every_piece_wears_every_style(template, style):
    built = 0
    for size in sizes(template):
        try:
            module, plain = build(template, "1.0", size)
            _, whole = build(template, "1.0", {**size, "theme": style})
        except ParameterError:
            continue
        built += 1
        assert whole.status() == m3.Error.NoError, size
        assert len(whole.decompose()) == len(plain.decompose()), size
        if module.parts is None or size == {}:
            assert (whole - plain).volume() > 100, size
        # Within reach of the wall, so that pieces still pass each other and go under bridges.
        a, b = plain.bounding_box(), whole.bounding_box()
        assert all(abs(p - q) < 2.6 for p, q in zip(a[:2] + a[3:5], b[:2] + b[3:5])), size
        assert b[2] == 0 and b[5] < a[5] + 9.1, size
    assert built > 1


@pytest.mark.parametrize("style", STYLES)
@pytest.mark.parametrize("template", PIECES)
def test_nothing_stands_on_the_road(template, style):
    module, _ = build(template, "1.0", {"theme": style})
    theme = Theme(module)
    for tone, solid in theme.ornaments():
        for road in theme.roads:
            h = min(road.half_at(0), road.half_at(road.length)) - 0.1
            top = lambda f, u: f.z + (road.half_at(0) - u) * math.tan(f.bank)
            lane = lambda f: [(-h, top(f, -h) - 3), (h, top(f, h) - 3), (h, top(f, h) + 30), (-h, top(f, -h) + 30)]
            x, y, turn = road.move
            room = sweep(road.path, lane, 0, road.length, 30).rotate((0, 0, turn)).translate((x, y, 0))
            if not module.ridge:
                assert (solid ^ room).volume() < 0.01, tone


@pytest.mark.parametrize("style", STYLES)
@pytest.mark.parametrize("template", PIECES)
def test_styles_need_no_supports(template, style):
    plain = {} if template == "TR24" else {"theme": "plain"}
    for p, q in zip(pieces(template, theme=style), pieces(template, **plain)):
        assert len(p.flat.decompose()) == 1
        known = max((large for small, large in unsupported(q.flat) if small > 0.85), default=0)
        for small, large in unsupported(p.flat):
            assert small <= 0.9 or large <= max(20.1, known + 2.6), (small, large)


@pytest.mark.parametrize("style", STYLES)
def test_marks_are_too_shallow_to_feel(style):
    plain, whole = (build("TR01", "1.0", {"theme": t})[1] for t in ("plain", style))
    assert (plain - whole).bounding_box()[2] == pytest.approx(4 - GROOVE, abs=1e-3)


def test_styled_parts_don_t_overlap():
    for style in STYLES:
        s = {"theme": style}
        track = [("TR24", {**s, "gate": style}), ("TR06", s), ("TR02", s), ("TR05", s), ("TR08", s), ("TR12", s), ("TR23", s), ("TR22", s)]
        design = Design(**chain(track, printer={"profile_id": "bambu-lab-a1-mini"}))
        placed = compile_design(design).placed
        boxes = [p.solid.bounding_box() for p in placed]
        for i, p in enumerate(placed):
            for j in range(i):
                if all(boxes[i][k] < boxes[j][k + 3] and boxes[j][k] < boxes[i][k + 3] for k in range(3)):
                    assert (p.solid ^ placed[j].solid).volume() < 0.5, (style, i, j)


def test_styled_track_passes_under_a_bridge():
    for style in STYLES:
        bridge = build("TR15", "1.0", {"theme": style})[1]
        under = build("TR01", "1.0", {"theme": style, "length": 100})[1].translate((-50, 0, 0)).rotate((0, 0, 90))
        assert min((bridge ^ under.translate((x, 0, 0))).volume() for x in range(30, 130, 2)) == 0, style


@pytest.mark.parametrize("gate", STYLES)
@pytest.mark.parametrize("width", [45, 60, 100])
def test_the_gate_drops_into_its_feet(gate, width):
    base, face = pieces("TR24", gate=gate, width=width)
    for z in (0, 1, 4, 8):
        assert (base.solid ^ face.solid.translate((0, 0, z))).volume() < 0.01
    for move in ((1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, -1)):
        assert (base.solid ^ face.solid.translate(move)).volume() > 1
    assert face.flat.bounding_box()[2] == 0 and len(face.flat.decompose()) == 1
    # A car as tall as the gate says it can be fits through, teeth included.
    info = build("TR24", "1.0", {"gate": gate, "width": width})[0].info
    car = m3.Manifold.cube((200, 32, info["tunnel_height"] - 0.1)).translate((-50, -16, 4.01))
    assert (car ^ face.solid).volume() == 0 and info["tunnel_height"] > 30


def test_a_gate_too_low_for_its_walls_is_refused():
    with pytest.raises(ParameterError):
        build("TR24", "1.0", {"width": 45, "wall_height": 30})
    assert math.isfinite(build("TR24", "1.0", {})[1].volume())
