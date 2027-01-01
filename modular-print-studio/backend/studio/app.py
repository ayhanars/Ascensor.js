import hashlib
from contextlib import asynccontextmanager
from typing import Annotated, Literal

import numpy as np
from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, select

from . import jobs, mcs, templates
from .db import Base, ExportJob, Project, Session, engine
from .design import Design, build, compile_design, shown, summary
from .errors import ParameterError
from .export import fit_test, folder_name
from .printers import PROFILES


@asynccontextmanager
async def lifespan(_: FastAPI):
    Base.metadata.create_all(engine)
    jobs.fail_interrupted()
    yield


app = FastAPI(title="Modular Print Studio", lifespan=lifespan)
api = APIRouter(prefix="/api")


@app.exception_handler(ParameterError)
async def parameter_error(_: Request, e: ParameterError):
    return JSONResponse({"detail": e.message, "field": e.field}, status_code=422)


def workspace(x_workspace_key: Annotated[str, Header(min_length=32, max_length=128)]) -> str:
    """Projects belong to a random key kept by the browser, until there are
    accounts. Only its hash is stored."""
    return hashlib.sha256(x_workspace_key.encode()).hexdigest()


Owner = Annotated[str, Depends(workspace)]


def zip_response(data: bytes, name: str) -> Response:
    ascii_name = name.encode("ascii", "ignore").decode().strip("-_") or "track-project"
    return Response(data, media_type="application/zip", headers={"Content-Disposition": f'attachment; filename="{ascii_name}.zip"'})


# ----------------------------------------------------------------- catalogue


@api.get("/templates")
def list_templates():
    return templates.latest()


@api.get("/templates/{model_id}")
def get_template(model_id: str, version: str | None = None):
    found = templates.get(model_id, version)
    if not found:
        raise HTTPException(404, "Template not found")
    return found


@api.get("/printers")
def list_printers():
    return list(PROFILES.values())


@api.get("/fit-presets")
def fit_presets():
    return mcs.FIT_PRESETS


@api.get("/fit-test")
def download_fit_test():
    return zip_response(fit_test(), "fit-test")


# ------------------------------------------------------------------ geometry


class BuildRequest(BaseModel):
    template_id: str = Field(max_length=16)
    template_version: str = Field("1.0", max_length=16)
    params: dict[str, float | str] = {}
    mcs_version: Literal["MCS-1", "MCS-2", "MCS-3"] = "MCS-3"


def built(req: BuildRequest) -> dict:
    module, solid = build(req.template_id, req.template_version, req.params)
    settings = templates.get(req.template_id, req.template_version)["parameters"]
    bodies = shown(module, solid, req.mcs_version)
    positions, indices, tones, start = [], [], [], 0
    for tone, body in bodies:
        mesh = body.to_mesh()
        points, triangles = np.asarray(mesh.vert_properties)[:, :3], np.asarray(mesh.tri_verts)
        positions.append(points.round(3).ravel())
        indices.append(triangles.ravel().astype(int) + start)
        tones.append([tone, len(points)])
        start += len(points)
    return {
        "params": {k: module.params[k] for k in settings},
        "ports": [vars(p) for p in module.ports],
        "positions": np.concatenate(positions).tolist(),
        "indices": np.concatenate(indices).tolist(),
        "tones": tones,  # [name, number of points] for each body, in order
    }


@api.post("/modules/build")
def build_module(req: BuildRequest):
    """Preview mesh and connection points of one module."""
    return built(req)


@api.post("/designs/validate")
def validate_design(design: Design):
    """Check an unsaved design; also returns the parts list and estimates."""
    return summary(compile_design(design))


# ------------------------------------------------------------------ projects


class ProjectIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    design: Design


def project_out(p: Project, full: bool = True) -> dict:
    first = p.design["modules"][:1]
    t = first and templates.get(first[0]["template_id"])
    out = {"category": t["category"] if t else None, "id": p.id, "name": p.name, "created_at": p.created_at, "updated_at": p.updated_at, "module_count": len(p.design["modules"])}
    return {**out, "design": p.design} if full else out


def owned(db, model, id: str, owner: str):
    row = db.get(model, id)
    if row is None or row.owner != owner:
        raise HTTPException(404, "Not found")
    return row


@api.post("/projects", status_code=201)
def create_project(body: ProjectIn, owner: Owner):
    with Session.begin() as db:
        p = Project(owner=owner, name=body.name, design=body.design.model_dump())
        db.add(p)
        db.flush()
        return project_out(p)


@api.get("/projects")
def list_projects(owner: Owner):
    with Session() as db:
        rows = db.scalars(select(Project).where(Project.owner == owner).order_by(Project.updated_at.desc()))
        return [project_out(p, full=False) for p in rows]


@api.get("/projects/{id}")
def get_project(id: str, owner: Owner):
    with Session() as db:
        return project_out(owned(db, Project, id, owner))


@api.put("/projects/{id}")
def update_project(id: str, body: ProjectIn, owner: Owner):
    with Session.begin() as db:
        p = owned(db, Project, id, owner)
        p.name, p.design = body.name, body.design.model_dump()
        db.flush()
        return project_out(p)


@api.post("/projects/{id}/duplicate", status_code=201)
def duplicate_project(id: str, owner: Owner):
    with Session.begin() as db:
        p = owned(db, Project, id, owner)
        copy = Project(owner=owner, name=f"{p.name[:113]} (copy)", design=p.design)
        db.add(copy)
        db.flush()
        return project_out(copy)


@api.delete("/projects/{id}", status_code=204)
def delete_project(id: str, owner: Owner):
    with Session.begin() as db:
        p = owned(db, Project, id, owner)
        db.execute(delete(ExportJob).where(ExportJob.project_id == id))
        db.delete(p)


def stored_design(id: str, owner: str) -> Design:
    with Session() as db:
        return Design.model_validate(owned(db, Project, id, owner).design)


@api.post("/projects/{id}/preview")
def preview_project(id: str, owner: Owner):
    return [
        {"id": m.id, "pose": m.pose, **built(BuildRequest(**m.model_dump(include={"template_id", "template_version", "params"})))}
        for m in stored_design(id, owner).modules
    ]


@api.post("/projects/{id}/validate")
def validate_project(id: str, owner: Owner):
    return summary(compile_design(stored_design(id, owner)))


# ------------------------------------------------------------------- exports


def job_out(j: ExportJob) -> dict:
    return {"id": j.id, "project_id": j.project_id, "status": j.status, "error": j.error, "created_at": j.created_at}


@api.post("/projects/{id}/export", status_code=202)
def start_export(id: str, owner: Owner):
    with Session.begin() as db:
        p = owned(db, Project, id, owner)
        # Files can be regenerated at any time, so keep only the newest one.
        db.execute(delete(ExportJob).where(ExportJob.project_id == id, ExportJob.status.in_(["completed", "failed"])))
        job = ExportJob(owner=owner, project_id=id, name=p.name, design=p.design)
        db.add(job)
        db.flush()
        out = job_out(job)
    jobs.submit(out["id"])
    return out


@api.get("/exports/{id}")
def get_export(id: str, owner: Owner):
    with Session() as db:
        return job_out(owned(db, ExportJob, id, owner))


@api.get("/exports/{id}/download")
def download_export(id: str, owner: Owner):
    with Session() as db:
        job = owned(db, ExportJob, id, owner)
        if job.status != "completed":
            raise HTTPException(409, "These files are not ready.")
        return zip_response(job.file, folder_name(job.name))


app.include_router(api)
