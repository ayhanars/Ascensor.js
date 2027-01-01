"""The ready-made tracks of the app (shared/sets.json), laid out piece by piece.

After a change here or to a piece they use: python -m tests.sets
"""

import json
import math
from pathlib import Path

from studio import templates
from studio.design import Design, build, compile_design, summary

FILE = Path(__file__).parents[2] / "shared" / "sets.json"
MAP = (72, 44)  # size of the little drawing of each set


class Layout:
    """Lays pieces end to end, like someone driving along the new road."""

    def __init__(self):
        self.modules, self.ports = [], []
        self.at = (0.0, 0.0, 0.0, 0.0)  # x, y, heading, elevation

    def add(self, id, enter="a", leave="b", **params):
        x, y, heading, z = self.at
        t = templates.get(id)
        module, _ = build(id, "1.0", params)
        port = next(p for p in module.ports if p.id == enter)
        if change := round(z - port.elevation, 4):
            name = "elevation" if "elevation" in t["parameters"] else "height"
            params[name] = params.get(name, t["parameters"][name]["default"]) + change
        module, _ = build(id, "1.0", params)
        port = next(p for p in module.ports if p.id == enter)
        turn = (heading + 180 - port.rotation) % 360
        a = math.radians(turn)
        place = lambda u, v: (u * math.cos(a) - v * math.sin(a), u * math.sin(a) + v * math.cos(a))
        dx, dy = place(port.x, port.y)
        ox, oy = x - dx, y - dy
        full = {k: int(v) if isinstance(v, float) and v.is_integer() else v for k, v in templates.resolve(t, params).items()}
        clean = lambda v: round(v, 4) + 0.0
        self.modules.append({"template_id": id, "template_version": "1.0", "params": full, "pose": {"x": clean(ox), "y": clean(oy), "z": 0, "rotation": round(turn, 4) % 360}})
        self.ports.append({p.id: (ox + place(p.x, p.y)[0], oy + place(p.x, p.y)[1], (p.rotation + turn) % 360, p.elevation) for p in module.ports})
        return self.go(leave)

    def go(self, leave, piece=-1):
        """Carry on from an end of a piece that is there already."""
        if leave in self.ports[piece]:
            self.at = self.ports[piece][leave]
        return self

    def through(self, piece, enter, leave):
        """Drive through a piece a second time."""
        x, y, heading, z = self.ports[piece][enter]
        gap = math.dist((x, y, z), (self.at[0], self.at[1], self.at[3]))
        assert gap < 0.01 and abs((self.at[2] - heading) % 360 - 180) < 0.01, f"misses by {gap:.2f} mm: {self.at} {self.ports[piece][enter]}"
        return self.go(leave, piece)

    def each(self, n, id, *ends, **params):
        for _ in range(n):
            self.add(id, *ends, **params)
        return self


DOWN = ("b", "a")  # drive a piece from its far end


def oval():
    return Layout().add("TR20").each(2, "TR05").add("TR01", length=100).each(2, "TR05")


def hills():
    return Layout().add("TR03").add("TR09").add("TR15").add("TR09", *DOWN).add("TR20")


def jump():
    """Over the road, round, and through under the jump."""
    way = Layout().add("TR29", "a", "b").add("TR05").add("TR01", length=50).add("TR05").add("TR01", length=70).add("TR05").add("TR01", length=87)
    way.through(0, "left", "right")
    right = dict(enter="b", leave="a")
    way.add("TR01", length=87).add("TR05", **right).add("TR20", length=87).add("TR05", **right).add("TR01", length=50).add("TR05", **right)
    return way


def flyover():
    curve = {"radius": 120, "height": 15}
    way = Layout().add("TR36", height=45).add("TR01", length=50).each(3, "TR25", **curve).add("TR01", length=50)
    return way.through(0, "left", "right").add("TR01", length=50).each(3, "TR25", *DOWN, **curve).add("TR01", length=50)


def eight():
    curve = {"radius": 85, "height": 15}
    return Layout().add("TR01", length=170).each(3, "TR25", **curve).add("TR15", length=170, height=45).each(3, "TR25", *DOWN, **curve)


def mountain():
    up, down = {"radius": 100, "height": 20}, {"radius": 100, "height": 20, "direction": "right"}
    return Layout().add("TR20", length=150).add("TR01", length=110).each(2, "TR25", **up).add("TR13").each(2, "TR25", *DOWN, **down)


def wall():
    return Layout().add("TR20", length=150).add("TR26", angle=180).add("TR01").add("TR26", angle=180)


def prix():
    return Layout().add("TR20", length=140).add("TR12").each(2, "TR06").add("TR19").add("TR01", length=160).each(2, "TR06")


def city():
    way = Layout().add("TR30").add("TR03", length=80).add("TR31").add("TR05").add("TR35").add("TR03", length=60).add("TR05")
    return way.add("TR32").add("TR03", length=74).add("TR33").add("TR05").add("TR34").add("TR05").go("right", 7).add("TR28")


def street():
    return Layout().add("TR30").add("TR03", length=60).each(2, "TR05").add("TR31").add("TR03", length=60).each(2, "TR05")


def tower():
    return Layout().add("TR01").add("PT03", turns=1).add("TR09", *DOWN, height=48).add("TR20")


def there_and_back():
    return Layout().add("TR28", leave="a").add("TR01").add("TR27", exits=3).add("TR01").add("TR28").go("left", 2).add("TR01").add("TR28")


SETS = [
    ("jump", "Sky jump", "Jump over the road, then drive under your own jump", jump),
    ("flyover", "Flyover", "Climb round and cross over the road below", flyover),
    ("city", "Big city", "Six buildings to drive through on one loop", city),
    ("prix", "Grand prix", "Banked corners, a hill and a chicane", prix),
    ("mountain", "Mountain pass", "Wind up, dip and roll back down", mountain),
    ("wall", "Wall ride", "Round and round, up on the walls", wall),
    ("eight", "Figure eight", "Climb, cross a bridge and wind down", eight),
    ("town", "Main street", "A loop through a gas station and a car wash", street),
    ("climb", "Tower run", "Up a parking tower and down a ramp", tower),
    ("round", "There and back", "Three turnarounds around a roundabout", there_and_back),
    ("hills", "Up and over", "Climb, cross a bridge, come down", hills),
    ("oval", "Oval", "A small racing loop to begin with", oval),
]


def _drawing(layout):
    """The roads as lines, and the buildings as blocks, from above."""
    lines, blocks = [], []
    for m, ports in zip(layout.modules, layout.ports):
        id, p = m["template_id"], m["params"]
        ends = list(ports.values())
        cx, cy = (sum(e[i] for e in ends) / len(ends) for i in (0, 1))
        if id in ("TR27", "TR28"):
            module, _ = build(id, "1.0", p)
            x, y, heading, _ = ends[0]
            a = math.radians(heading + 180)
            cx, cy, r = x + module.hub[0] * math.cos(a), y + module.hub[0] * math.sin(a), p["radius"]
            for ex, ey, *_ in ends:
                d = math.dist((ex, ey), (cx, cy))
                lines.append([(ex, ey), (cx + (ex - cx) * r / d, cy + (ey - cy) * r / d)])
            lines.append([(cx + r * math.cos(i * math.pi / 12), cy + r * math.sin(i * math.pi / 12)) for i in range(25)])
            continue
        for k in range(0, len(ends) - 1, 2):
            (x0, y0, h0, _), (x1, y1, h1, _) = ends[k], ends[k + 1]
            # An arc between the two ends, or a line if they face away from each other.
            bend = (h1 - h0) % 360 - 180
            turn = math.radians(180 if bend < -179 else bend)
            line = []
            for i in range(13):
                t = i / 12
                if abs(turn) < 0.01:
                    line.append((x0 + (x1 - x0) * t, y0 + (y1 - y0) * t))
                else:
                    chord, face = math.dist((x0, y0), (x1, y1)), math.atan2(y1 - y0, x1 - x0) - turn / 2
                    r = chord / (2 * math.sin(abs(turn) / 2))
                    side = math.copysign(1, turn)
                    line.append((x0 + r * side * (math.sin(face + turn * t) - math.sin(face)), y0 - r * side * (math.cos(face + turn * t) - math.cos(face))))
            lines.append(line if abs(turn) >= 0.01 else [line[0], line[-1]])
        if id.startswith("TR3") and id < "TR36" or id.startswith("PT"):
            blocks.append([(cx - 55, cy - 55), (cx + 55, cy - 55), (cx + 55, cy + 55), (cx - 55, cy + 55)])
    points = [q for line in lines + blocks for q in line]
    (x0, x1), (y0, y1) = ((min(q[i] for q in points), max(q[i] for q in points)) for i in (0, 1))
    scale = min((MAP[0] - 8) / max(x1 - x0, 1), (MAP[1] - 8) / max(y1 - y0, 1))
    put = lambda q: f"{MAP[0] / 2 + (q[0] - (x0 + x1) / 2) * scale:.1f} {MAP[1] / 2 - (q[1] - (y0 + y1) / 2) * scale:.1f}"
    path = lambda shapes, end: "".join("M" + "L".join(put(q) for q in s) + end for s in shapes)
    return path(lines, ""), path(blocks, "Z")


def design(modules, **more):
    return Design.model_validate({"modules": [{**m, "id": str(i)} for i, m in enumerate(modules)], **more})


def generate():
    out = []
    for id, name, text, make in SETS:
        layout = make()
        roads, blocks = _drawing(layout)
        grams = summary(compile_design(design(layout.modules)))["estimate"]["grams"]
        out.append({"id": id, "name": name, "text": text, "pieces": len(layout.modules), "grams": int(round(grams, -1)), "roads": roads, "blocks": blocks, "modules": layout.modules})
    return out


if __name__ == "__main__":
    FILE.write_text(json.dumps(generate(), indent=1, ensure_ascii=False) + "\n")
