import json

from .parity import FILE, generate


def test_shared_reference_is_up_to_date():
    now = json.loads(json.dumps(generate()))
    assert now == json.loads(FILE.read_text()), "Geometry changed. Run: python -m tests.parity, then the web tests."
