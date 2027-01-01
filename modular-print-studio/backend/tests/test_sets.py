"""Every ready-made track must close, print on a small printer and suit a normal car."""

import json

import pytest

from studio.design import compile_design

from .sets import FILE, SETS, design, generate

OPEN = {"hills": 2, "climb": 2}  # from start to finish; the others have no loose ends


def test_the_saved_sets_are_up_to_date():
    assert json.loads(FILE.read_text()) == json.loads(json.dumps(generate()))


@pytest.mark.parametrize("make", [s[3] for s in SETS], ids=[s[0] for s in SETS])
def test_a_set_closes_and_prints(make):
    id = next(s[0] for s in SETS if s[3] is make)
    for printer in ("bambu-lab-a1-mini", "creality-ender-3"):
        r = compile_design(design(make().modules, printer={"profile_id": printer}))
        assert r.ok and {i.code for i in r.issues} <= {"split"}, [i.message for i in r.issues]
        assert r.open_ends == OPEN.get(id, 0)
        assert all(c.compatible for c in r.connections)
