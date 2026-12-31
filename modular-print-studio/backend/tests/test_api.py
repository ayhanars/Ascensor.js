import io
import json
import time
import zipfile

import pytest
from fastapi.testclient import TestClient

from studio.app import app

ME, OTHER = {"X-Workspace-Key": "a" * 40}, {"X-Workspace-Key": "b" * 40}
DESIGN = {"modules": [
    {"id": "a", "template_id": "TR01", "params": {"length": 150, "width": 60}},
    {"id": "b", "template_id": "TR05", "params": {}, "pose": {"x": 150, "y": 0, "rotation": 0}},
]}  # fmt: skip


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


def finish(client, job):
    for _ in range(200):
        job = client.get(f"/api/exports/{job['id']}", headers=ME).json()
        if job["status"] in ("completed", "failed"):
            return job
        time.sleep(0.05)
    raise AssertionError("export did not finish")


def test_catalogue(client):
    assert len(client.get("/api/templates").json()) >= 20
    assert client.get("/api/templates/TR01").json()["name"] == "Straight Track"
    assert client.get("/api/templates/NOPE").status_code == 404
    assert {p["brand"] for p in client.get("/api/printers").json()} == {"Bambu Lab", "Creality", "Prusa", "Anycubic", "Elegoo"}
    assert client.get("/api/fit-test").content[:2] == b"PK"


def test_build_and_friendly_errors(client):
    ok = client.post("/api/modules/build", json={"template_id": "TR04"}).json()
    assert ok["params"]["radius"] == 160 and len(ok["ports"]) == 2 and max(ok["indices"]) < len(ok["positions"]) / 3
    bad = client.post("/api/modules/build", json={"template_id": "TR04", "params": {"radius": 9999}})
    assert bad.status_code == 422 and bad.json()["field"] == "radius"


def test_returned_settings_can_be_sent_back(client):
    # The studio stores what this endpoint returns, so it must be accepted again.
    for t in client.get("/api/templates").json():
        first = client.post("/api/modules/build", json={"template_id": t["model_id"]}).json()
        again = client.post("/api/modules/build", json={"template_id": t["model_id"], "params": first["params"]})
        assert again.status_code == 200, (t["model_id"], again.text)
        assert again.json()["params"] == first["params"]


def test_project_lifecycle_and_export(client):
    p = client.post("/api/projects", json={"name": "Yarış pisti ğüş", "design": DESIGN}, headers=ME).json()
    url = f"/api/projects/{p['id']}"
    assert client.get(url, headers=ME).json()["design"]["modules"][1]["pose"]["x"] == 150
    assert len(client.post(f"{url}/preview", headers=ME).json()) == 2
    assert client.post(f"{url}/validate", headers=ME).json()["ok"]

    job = finish(client, client.post(f"{url}/export", headers=ME).json())
    assert job["status"] == "completed", job
    got = client.get(f"/api/exports/{job['id']}/download", headers=ME)
    names = zipfile.ZipFile(io.BytesIO(got.content)).namelist()
    assert {n.split("/", 1)[1] for n in names} == {
        "STL/track_01_straight_track.stl", "STL/track_02_sharp_curve.stl", "STL/connector_key_x2.stl",
        "3MF/project.3mf", "Documentation/assembly-guide.pdf", "project-config.json",
    }  # fmt: skip
    config = json.loads(zipfile.ZipFile(io.BytesIO(got.content)).read(next(n for n in names if n.endswith(".json"))))
    assert client.post("/api/projects", json=config, headers=ME).status_code == 201  # reproducible

    # Nobody else can see, change or download it.
    for method, path in [("get", url), ("delete", url), ("post", f"{url}/export"), ("get", f"/api/exports/{job['id']}/download")]:
        assert getattr(client, method)(path, headers=OTHER).status_code == 404
    assert client.get("/api/projects", headers=OTHER).json() == []
    assert client.get("/api/projects").status_code == 422

    copy = client.post(f"{url}/duplicate", headers=ME).json()
    client.put(url, json={"name": "New name", "design": DESIGN}, headers=ME)
    assert {x["name"] for x in client.get("/api/projects", headers=ME).json()} >= {"New name", copy["name"]}
    assert client.delete(url, headers=ME).status_code == 204
    assert client.get(url, headers=ME).status_code == 404


def test_invalid_design_is_never_downloadable(client):
    design = {"modules": [DESIGN["modules"][0], {**DESIGN["modules"][0], "id": "b", "pose": {"x": 40, "y": 10, "rotation": 30}}]}
    p = client.post("/api/projects", json={"name": "Crash", "design": design}, headers=ME).json()
    job = finish(client, client.post(f"/api/projects/{p['id']}/export", headers=ME).json())
    assert job["status"] == "failed" and "run into each other" in job["error"]
    assert client.get(f"/api/exports/{job['id']}/download", headers=ME).status_code == 409


def test_empty_design_cannot_be_exported(client):
    p = client.post("/api/projects", json={"name": "Empty", "design": {}}, headers=ME).json()
    assert finish(client, client.post(f"/api/projects/{p['id']}/export", headers=ME).json())["status"] == "failed"
