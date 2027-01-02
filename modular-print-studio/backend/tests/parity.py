"""Reference results that the browser engine (web/src/engine) must reproduce.

After an intended geometry change: python -m tests.parity
"""

import json
import math
from concurrent.futures import ProcessPoolExecutor
from multiprocessing import get_context
from pathlib import Path

from studio import templates
from studio.design import Design, build, compile_design, split, summary
from studio.errors import ParameterError

FILE = Path(__file__).parents[2] / "shared" / "parity.json"
R = 4


def _settings(t):
    """Defaults, everything small, everything large, and each setting alone at its limits."""
    numbers = {k: v for k, v in t["parameters"].items() if v["type"] == "number"}
    yield {}
    if t["generator"] == "giant" and t["model_id"] != "TR37":
        yield {"lanes": 2, "sign": "A-1 'N!", "width": 80, "clear_height": 60}
        return  # the same settings, with another shape to start with
    yield {k: v["min"] for k, v in numbers.items()}
    yield {k: v["max"] for k, v in numbers.items()}
    for k, v in numbers.items():
        yield {k: v["min"]}
        yield {k: v["max"]}
    for k, v in t["parameters"].items():
        for option in v.get("options", []):
            yield {k: option}
    if "theme" in t["parameters"]:
        # Every style on the largest and smallest piece, and on sizes that don't come out even.
        for theme in ("city", "race", "dragon"):
            for pick in (lambda v: v["min"], lambda v: v["max"], lambda v: v["min"] + v["step"] * round(0.37 * (v["max"] - v["min"]) / v["step"])):
                yield {"theme": theme, **({"gate": theme} if "gate" in t["parameters"] else {}), **{k: pick(v) for k, v in numbers.items()}}
    if t["generator"] == "giant":
        for shape in t["parameters"]["shape"]["options"]:
            for look in ({"lanes": 2}, {"lanes": 2, "width": 80, "clear_height": 60, "sign": "A-1 'N!"}, {"side_roads": "both", "sign": "çığ"}, {"sign": "FAR TOO LONG NAMES"}, {"clear_height": 70, "sign": ""}):
                yield {"shape": shape, **look}
    elif "sign" in t["parameters"]:
        yield {"sign": ""}
        yield {"sign": "B&B-9!", "building": "hall", "upstairs": 2, "roof": "hip", "side_roads": "both", "equipment": "pumps", "length": 170}
        yield {"sign": "çay"}
        looks = {k: v["options"] for k, v in t["parameters"].items() if v["type"] == "choice" and k != "colors"}
        # Every option of every choice comes up, in changing company.
        for i in range(8):
            yield {"sign": "QUICK FOX 27", "upstairs": i % 3, "lanes": 1 + i % 2, **{k: v[(i + j) % len(v)] for j, (k, v) in enumerate(looks.items())}}


def _shape(solid):
    return [*(round(v, R) for v in solid.bounding_box()), round(solid.volume(), 1), round(solid.surface_area(), 1)]


def _module(t, params):
    try:
        module, whole = build(t["model_id"], "1.0", params)
    except ParameterError as e:
        return {"error": e.message, "field": e.field}
    pieces = split(t["model_id"], "1.0", tuple(sorted(params.items())), (170, 170, 180), 0.18)
    return {
        "ports": [[p.id, round(p.x, R), round(p.y, R), round(p.rotation, R), round(p.elevation, R)] for p in module.ports],
        "whole": _shape(whole),
        "pieces": pieces and [[*_shape(p.solid), p.turn] for p in pieces],
    }


def chain(items, **design):
    modules, x, y, h = [], 0.0, 0.0, 0.0
    for i, (tid, params) in enumerate(items):
        modules.append({"id": str(i), "template_id": tid, "params": params, "pose": {"x": round(x, 4), "y": round(y, 4), "rotation": h}})
        end = build(tid, "1.0", params)[0].ports[1]
        a = math.radians(h)
        x, y, h = x + end.x * math.cos(a) - end.y * math.sin(a), y + end.x * math.sin(a) + end.y * math.cos(a), (h + end.rotation) % 360
    return {"modules": modules, **design}


def _designs():
    mini = {"profile_id": "bambu-lab-a1-mini"}
    yield chain([("TR20", {}), ("TR05", {}), ("TR05", {}), ("TR01", {"length": 100}), ("TR05", {}), ("TR05", {})])
    yield chain([("TR03", {}), ("TR09", {}), ("TR15", {}), ("TR14", {"elevation": 60})], printer=mini)
    yield chain([("TR01", {}), ("TR13", {}), ("TR04", {"width": 70, "radius": 60}), ("TR19", {}), ("TR17", {})], printer=mini)
    yield chain([("TR07", {}), ("TR06", {}), ("TR12", {"height": 60}), ("TR05", {"radius": 45, "angle": 180}), ("TR14", {})],
                vehicle={"width": 45, "length": 110, "height": 40, "side_clearance": 4}, printer={"profile_id": "prusa-mk4", "nozzle": 0.8})  # fmt: skip
    yield chain([("TR01", {}), ("TR22", {}), ("TR05", {"width": 80}), ("TR23", {"width": 80}), ("TR01", {"width": 100})], printer=mini)
    yield chain([("TR02", {"width": 80}), ("TR05", {"width": 80}), ("TR01", {})], mcs_version="MCS-1")
    yield chain([("TR02", {"width": 80}), ("TR06", {}), ("TR22", {}), ("TR05", {"width": 80})], printer=mini, mcs_version="MCS-2")
    yield chain([("TR31", {}), ("TR31", {"sign": "TOYS", "colors": "blue"}), ("TR32", {}), ("TR08", {}), ("TR05", {"elevation": 30})])
    yield chain([("TR24", {"theme": "dragon"}), ("TR06", {"theme": "dragon"}), ("TR12", {"theme": "dragon"}), ("TR23", {"theme": "race"}), ("TR24", {"gate": "city", "theme": "city"})], printer=mini)
    yield chain([("TR24", {"theme": "race"}), ("TR02", {"theme": "city"}), ("TR05", {"theme": "dragon"})], mcs_version="MCS-2")
    yield chain([("TR01", {"elevation": 5}), ("TR25", {"elevation": 5, "height": 40, "angle": 150}), ("TR26", {"elevation": 45, "angle": 180}), ("TR27", {"exits": 3, "elevation": 45})], printer=mini)
    for a, b in (("TR37", "TR38"), ("TR39", "TR40"), ("TR41", "TR42")):
        yield chain([(a, {}), ("TR05", {}), (b, {}), (a, {"colors": "blue"})], printer=mini)
    for printer in (mini, {"profile_id": "creality-ender-3"}):
        yield dict(modules=[{"id": str(i), "template_id": id, "pose": {"x": 400 * i, "rotation": 30 * i}} for i, id in enumerate(("TR29", "TR36", "TR30", "TR35"))], printer=printer, vehicle={"width": 34, "length": 80, "height": 42, "side_clearance": 4})
    yield dict(modules=[{"id": str(i), "template_id": id, "pose": {"x": 300 * i, "rotation": 20 * i}} for i, id in enumerate(("TR27", "TR28", "TR25"))], printer=mini, mcs_version="MCS-2")
    yield dict(modules=[{"id": str(i), "template_id": id, "pose": {"x": 140 * i}} for i, id in enumerate(("TR30", "TR33", "TR35"))], vehicle={"width": 40, "length": 90, "height": 42, "side_clearance": 4}, mcs_version="MCS-2")
    yield {"modules": [
        {"id": "t", "template_id": "PT03", "pose": {"x": 30, "y": 10, "rotation": 90}},
        {"id": "r", "template_id": "TR01", "params": {"elevation": 96}, "pose": {"x": 142.4, "y": 120, "rotation": 0}},
    ]}  # fmt: skip
    yield {"modules": [{"id": "t", "template_id": "PT03", "params": {"turns": 1}}], "mcs_version": "MCS-1", "vehicle": {"length": 90, "height": 30}}
    crossing = chain([("TR01", {})])
    crossing["modules"] += [{**crossing["modules"][0], "id": "b", "pose": {"x": 60, "y": -50, "rotation": 80}},
                            {**crossing["modules"][0], "id": "c", "pose": {"x": 156, "y": 2, "rotation": 5}}]  # fmt: skip
    yield crossing
    small = {"rows": 4, "columns": 2}
    pitch = 34.2
    yield {
        "modules": [
            {"id": "a", "template_id": "SG01", "printed": True},
            {"id": "b", "template_id": "SG02", "params": {"rows": 5, "columns": 6}, "pose": {"x": 172.8}},
            {"id": "c", "template_id": "SG01", "params": small, "pose": {"z": 5 * pitch}},
            {"id": "d", "template_id": "SG05", "pose": {"x": -400, "y": 30, "rotation": 90}},
            {"id": "t", "template_id": "TR01", "pose": {"x": 0, "y": -200}},
        ],
    }  # fmt: skip
    top = {"bays": 3, "levels": 2, "clear_height": 50, "roof": "covered"}
    yield {
        "modules": [
            {"id": "a", "template_id": "PT01", "params": {"roof": "open"}, "printed": True},
            {"id": "b", "template_id": "PT01", "params": top, "pose": {"z": 195}},
            {"id": "c", "template_id": "PT02", "params": {"levels": 11}, "pose": {"x": 400}},
            {"id": "d", "template_id": "PT01", "params": {"roof": "open", "bays": 5}, "pose": {"x": 800}},
            {"id": "e", "template_id": "PT02", "params": {"bay_length": 50}, "pose": {"x": 800, "z": 195}},
        ],
    }  # fmt: skip
    yield {
        "modules": [
            {"id": "a", "template_id": "SG04"},
            {"id": "b", "template_id": "SG04", "params": {"opening_height": 40}, "pose": {"x": 172.8}},
            {"id": "c", "template_id": "SG06", "pose": {"x": 900, "z": 50}},
            {"id": "d", "template_id": "SG03", "params": {"depth": 260, "opening_width": 80}, "pose": {"x": 1200}},
        ],
    }  # fmt: skip


def generate() -> dict:
    cases = [(t, p) for t in templates.latest() for p in _settings(t)]
    with ProcessPoolExecutor(mp_context=get_context("spawn")) as pool:
        modules = pool.map(_module, *zip(*cases), chunksize=8)
        designs = pool.map(_design, _designs())
        return {
            "modules": [{"template": t["model_id"], "params": p, **m} for (t, p), m in zip(cases, modules)],
            "designs": list(designs),
        }


def _design(d):
    design = Design.model_validate(d)
    return {"design": design.model_dump(), "summary": summary(compile_design(design))}


if __name__ == "__main__":
    FILE.parent.mkdir(exist_ok=True)
    data = generate()
    lines = lambda rows: ",\n".join(json.dumps(r, ensure_ascii=False) for r in rows)
    FILE.write_text(f'{{"modules": [\n{lines(data["modules"])}\n], "designs": [\n{lines(data["designs"])}\n]}}\n')
