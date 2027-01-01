"""A big themed gate over the road: a dragon's mouth, a race start arch or a city skyline.

Two parts, without glue: a straight piece of road with a foot on either side, and a face.
The face is a relief that prints lying on its back, so even the teeth need no supports.
Its two tongues drop into the feet from above. The drawings are in art.json, in mm for a
road 60 mm wide, with y = 0 on top of the feet. They grow and shrink with the road.
"""

import math

import manifold3d as m3

from .errors import ParameterError
from .generators import BASE, Item, Module, deck, level, track_body, two_ended
from .roadhouse import ART, NOMINAL_GAP, _box, _drawn, _flat, _slab, _strokes, _union
from .sweep import Path

OPENING = 33.0  # half the opening in the drawings
STRAIGHT = 26.0  # height up to which its sides are upright
LEG = 52.0  # outside of the legs in the drawings
FOOT = 6.0  # height of the feet over the road
BACK, FRONT = 8.0, 11.0  # where the face's back and the end of the feet are, from the middle
PLATE, TONGUE = 8.0, 7.0  # thickness of the face at the feet; depth of its tongues


def _outlines(shape: list, k: float) -> list:
    """One drawn shape, scaled; `sym` gives its right half only, `pair` also draws its mirror image."""
    kind, *v = shape
    if kind == "text":
        word, y, unit = v
        return [[(a * k, (b + y) * k) for a, b in line] for line in _strokes(word, unit)]
    if kind == "sym":
        left = [(-q[0], *q[1:]) for q in reversed(v) if q[0]]
        return _outlines(["curve", *v, *left], k)
    if kind == "pair":
        one = _outlines(v[0], k)
        return [*one, *([(-x, y) for x, y in o] for o in one)]
    return [[(x * k, y * k) for x, y in _drawn(shape)]]


def face(style: str, k: float) -> list[tuple[str, m3.Manifold]]:
    """The face lying on its back, one body per colour."""
    art = ART["gates"][style]
    flat = lambda shapes: _flat([o for s in shapes for o in _outlines(s, k)])
    opening = flat([art["opening"]])
    out = []
    for layer in art["layers"]:
        shape = flat(layer["add"])
        if "cut" in layer:
            shape = shape - flat(layer["cut"])
        if not layer.get("inside"):
            shape = shape - opening
        low, high, r = layer["low"], layer["high"], layer.get("round", 0)
        steps = [(0, high)] if not r else [(r * (1 - math.cos(math.radians(22.5 * j))), high - r + r * math.sin(math.radians(22.5 * j))) for j in range(5)]
        solids = []
        for inset, top in steps:
            level_ = shape.offset(-inset, m3.JoinType.Round, 2, 24) if inset else shape
            if not level_.is_empty():
                solids.append(m3.Manifold.extrude(level_, top - low).translate((0, 0, low)))
        out.append((layer["color"], _union(solids)))
    return out


def gate(p: dict) -> Module:
    wide = p["width"] / 2 + p["wall_thickness"]
    k = (wide + 0.6) / OPENING
    if p["wall_height"] + BASE > BASE + FOOT + STRAIGHT * k:
        raise ParameterError("wall_height", f"Side walls can be up to {math.floor(FOOT + STRAIGHT * k)} mm high for this gate.")
    length, mid = p["length"], p["length"] / 2
    path = Path([(length, 0)], level(deck(p)))
    plain = track_body(path, p)
    z = deck(p) + FOOT
    y0, y1 = 36.5 * k, 48.5 * k  # of a tongue

    def base(gap: float) -> m3.Manifold:
        feet, slots = [], []
        for side in (1, -1):
            middle, half = side * (wide - 0.5 + (LEG + 3) * k) / 2, ((LEG + 3) * k - wide + 0.5) / 2
            feet.append(_slab((BACK + FRONT) / 2, half, 3, 0, z).translate((mid + (FRONT - BACK) / 2, middle, 0)))
            a, b = sorted((side * (y0 - gap), side * (y1 + gap)))
            slots.append(_box(mid + BACK - PLATE - gap, a, z - TONGUE - 0.5, mid + BACK + gap, b, z + 1))
        return _union([plain(0, length), *feet]) - _union(slots)

    def lying() -> list:
        bodies = face(p["gate"], k)
        tongues = [_box(min(s * y0, s * y1), -TONGUE, 0, max(s * y0, s * y1), 1, PLATE) for s in (1, -1)]
        # Narrower towards the tip, to find its slot.
        return [(bodies[0][0], _union([bodies[0][1], *tongues])), *bodies[1:]]

    stand = lambda m: m.rotate((90, 0, -90)).translate((mid + BACK, 0, z))

    def parts(gap: float) -> list[Item]:
        flat = _union([s for _, s in lying()])
        flat = flat.translate((0, 0, 0))
        return [Item(" base", "", base(gap)), Item(" face", "face", stand(flat), flat)]

    def preview() -> list:
        return [("road", base(NOMINAL_GAP)), *((tone, stand(s)) for tone, s in lying())]

    clear = FOOT + ART["gates"][p["gate"]]["clear"] * k
    whole = lambda *_: _union([i.solid for i in parts(NOMINAL_GAP)])
    return two_ended(
        path, p, whole, split="nowhere", parts=parts, preview=preview, one_base=True,
        zones=[(0, mid - 15, 0), (mid + 15, length, 0)],
        info={"tunnel_side": min(clear, FOOT + STRAIGHT * k), "tunnel_height": clear},
    )  # fmt: skip
