# Modular Print Studio

Design a modular 1:64 car track in the browser and download print-ready files, with
no CAD knowledge needed. A standalone app; it shares no code with the rest of this
repository.

## Run it

Needs Python 3.11+ and Node 22+.

```bash
cd backend
python -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
uvicorn studio.app:app --port 8000

# in a second terminal
cd web
npm install
npm run dev          # http://localhost:5173
```

Tests: `python -m pytest -n auto` in `backend`, `npm test` in `web`.

### Hosted page, no server

`npm run build:page` in `web` writes `dist-page/`: static files in which the geometry
engine runs in the browser (Manifold's WebAssembly build). It is made to be published as
a Claude artifact, which gives it private saved projects and downloads through the `db`,
`user` and `downloads` capabilities. On an ordinary website projects are kept in
the browser and downloads work as usual. Its assembly guide is a web page, not a PDF.

The two engines must agree. Both read the same templates, and `shared/parity.json` holds
the Python engine's results, which the web tests compare against. After changing geometry,
change both `backend/studio` and `web/src/engine`, then run `python -m tests.parity`.

Data for the server edition is kept in SQLite (`backend/data/`). Set `DATABASE_URL` to use another database;
PostgreSQL also needs a driver such as `psycopg` and has not been tried yet.

### On GitHub

`.github/workflows/test-modular-print-studio.yml` runs all tests on every push, and a
full design-to-download run in a real browser (`npm run test:page`). Merging to `master`
also puts the page at https://ayhanars.github.io/Ascensor.js/studio/, next to the SVG
designer.

## Status against the PRD

| Area | State |
| --- | --- |
| Proof of concept (section 25) | Software done. **Physical printing and assembly not done.** |
| Track Builder | 20 modules: TR01-TR15, TR17-TR20 and Crossroad (TR21). |
| TR16 Loop | Not built. It can't print flat without supports, so it needs its own multi-part design. |
| Splitting for the print bed | Done for everything except Splitter, Merge and Crossroad, which must fit whole. |
| Export | STL, 3MF, PDF guide and JSON in one ZIP, each STL re-read and checked before download. |
| Projects | Save, open, rename, duplicate, delete. No version history. |
| Accounts, plans and payments, analytics | Not started. Projects belong to a random key in the browser. |
| Smart Garage | Not started. |

### Before trusting a big print

The connector gaps (0.10 / 0.18 / 0.28 mm) are starting guesses. Print the **fit test**
(Settings > Connector fit), try the key in each pocket, then adjust `FIT_PRESETS` in
`backend/studio/mcs.py`. Do this before adding more modules or the garage: changing the
connector later would break tracks people have already printed.

Nothing here has been assessed for child safety. The connector keys are small parts.

## How it works

```
template JSON + settings -> generator -> path + section -> sweep -> solid
    -> split to fit the bed -> cut connector pockets -> check -> STL / 3MF / PDF
```

- `backend/studio/mcs.py`: the connection standard, MCS-1. Every joint is two flat faces
  held by two loose I-shaped keys pressed in from below. All ends are identical, so a
  left curve is a right curve turned around. Released versions must never change.
- `backend/studio/templates/`: one JSON file per module, checked against `_schema.json`.
- `backend/studio/generators.py`: the geometry rules. Most modules are only a path and a
  height profile. Raised modules are solid to the ground, so all print without supports.
- `backend/studio/design.py`: splitting, connections, overlaps, car and printer checks.
  Oversized modules are rebuilt as shorter pieces with real connectors, not sliced.
- `backend/studio/export.py`, `guide.py`, `jobs.py`: files, assembly guide, export jobs.
- `web/src/layout.ts`: snapping. Only positions are saved; connections are derived from
  them, by the studio and again, independently, by the server.

To add a module, add a template file; if no existing generator fits, add one to
`GENERATORS`. The test suite then covers it at its minimum, default and maximum settings.

### Differences from the PRD's suggested stack

- **Manifold instead of CadQuery.** On the same connector-ready straight, Manifold took
  about 1 ms and CadQuery about 118 ms (`backend/benchmarks/engine_benchmark.py`), and its
  results are closed solids by construction. The cost is no STEP export.
- **An in-process worker instead of Redis and Celery.** `jobs.run(job_id)` needs only the
  database, so it can move to Celery when there is load to justify it.

Printer sizes in `printers.json` come from OrcaSlicer's machine profiles.
Filament and time figures are rough estimates.
