"""Loads the JSON templates and validates user parameters against them."""

import json
import math
from functools import lru_cache
from pathlib import Path

import jsonschema

from ..errors import ParameterError
from .. import garage, gate, generators, giants, road_tower, roadhouse, themes, tower
from ..generators import Module
from ..mcs import STANDARDS

HERE = Path(__file__).parent

# Every product family adds its geometry rules here.
GENERATORS = {**{k: themes.themed(v) for k, v in {**generators.GENERATORS, "gate": gate.gate}.items()}, "storage_grid": garage.storage_grid, "parking_tower": tower.parking_tower, "roadhouse": roadhouse.roadhouse, "giant": giants.giant, "road_tower": road_tower.road_tower}


@lru_cache
def registry() -> dict[tuple[str, str], dict]:
    schema = json.loads((HERE / "_schema.json").read_text())
    found = {}
    for file in sorted(HERE.glob("[A-Z]*.json")):
        t = json.loads(file.read_text())
        jsonschema.validate(t, schema)
        if t["generator"] not in GENERATORS or t["connection_standard"] not in STANDARDS:
            raise ValueError(f"{file.name}: unknown generator or connection standard")
        found[t["model_id"], t["version"]] = t
    return found


def latest() -> list[dict]:
    newest: dict[str, dict] = {}
    for (model_id, version), t in registry().items():
        key = tuple(map(int, version.split(".")))
        if model_id not in newest or key > tuple(map(int, newest[model_id]["version"].split("."))):
            newest[model_id] = t
    return list(newest.values())


def get(model_id: str, version: str | None = None) -> dict | None:
    if version is None:
        return next((t for t in latest() if t["model_id"] == model_id), None)
    return registry().get((model_id, version))


def resolve(template: dict, given: dict) -> dict:
    """Fill in defaults and reject anything outside the template's limits."""
    specs = template["parameters"]
    for name in given:
        if name not in specs:
            raise ParameterError(name, f"{template['name']} has no setting called '{name}'.")
    out = {}
    for name, spec in specs.items():
        value = given.get(name, spec["default"])
        if spec["type"] == "choice":
            if value not in spec["options"]:
                raise ParameterError(name, f"{spec['label']} must be one of: {', '.join(spec['options'])}.")
        elif spec["type"] == "text":
            if not isinstance(value, str) or len(value) > spec["max_length"]:
                raise ParameterError(name, f"{spec['label']} can have up to {spec['max_length']} letters.")
        else:
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                raise ParameterError(name, f"{spec['label']} must be a number.")
            if not spec["min"] <= value <= spec["max"]:
                unit = {"deg": "°", "mm": " mm", "count": ""}[spec["unit"]]
                raise ParameterError(name, f"{spec['label']} must be between {spec['min']:g} and {spec['max']:g}{unit}.")
            if spec["unit"] == "count" and value != int(value):
                raise ParameterError(name, f"{spec['label']} must be a whole number.")
            value = float(value)
        out[name] = value
    return out


def generate(template: dict, given: dict) -> Module:
    return GENERATORS[template["generator"]](resolve(template, given))
