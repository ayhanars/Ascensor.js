"""Export jobs: pending -> processing -> validating -> completed | failed.

Runs in a small in-process pool. `run(job_id)` needs only the database, so it
can become a Celery task unchanged when exports have to scale out.
"""

import logging
from concurrent.futures import ThreadPoolExecutor

from sqlalchemy import update

from .db import ExportJob, Session
from .design import Design
from .errors import ParameterError
from .export import ExportError, package

log = logging.getLogger("studio.jobs")
pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="export")


def _set(job_id: str, **values) -> None:
    with Session.begin() as db:
        db.execute(update(ExportJob).where(ExportJob.id == job_id).values(**values))


def run(job_id: str) -> None:
    try:
        with Session() as db:
            job = db.get(ExportJob, job_id)
        data, _ = package(job.name, Design.model_validate(job.design), lambda s: _set(job_id, status=s))
        _set(job_id, status="completed", file=data)
    except (ExportError, ParameterError) as e:
        _set(job_id, status="failed", error=str(e))
    except Exception:
        log.exception("Export %s failed", job_id)
        _set(job_id, status="failed", error="Something went wrong while making your files. Please try again.")


def submit(job_id: str) -> None:
    pool.submit(run, job_id)


def fail_interrupted() -> None:
    """Jobs left unfinished by a restart will never complete; say so."""
    with Session.begin() as db:
        db.execute(
            update(ExportJob)
            .where(ExportJob.status.in_(["pending", "processing", "validating"]))
            .values(status="failed", error="The export was interrupted. Please try again.")
        )
