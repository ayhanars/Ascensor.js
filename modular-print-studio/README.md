# Modular Print Studio

Design modular 1:64 car tracks, garages, wall organizers and parking towers in the browser and download
print-ready files, with no CAD knowledge needed. A standalone app; it shares no code with the rest of this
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
| Track Builder | 26 modules: TR01-TR15, TR17-TR20, Crossroad (TR21), two joint helpers (TR22, TR23), Climbing Curve, Wall Curve, Roundabout and Turnaround (TR25-TR28), Jump Over (TR29), Overpass (TR36) and six giant drive-through buildings (TR37-TR42). Side walls end in a round rail. |
| TR16 Loop | Not built. It can't print flat without supports, so it needs its own multi-part design. |
| Splitting for the print bed | Done for everything except Splitter, Merge and Crossroad, which must fit whole. |
| Export | STL, 3MF, PDF guide and JSON in one ZIP, each STL re-read and checked before download. |
| Projects | Save, open, rename, duplicate, delete. No version history. |
| Accounts, plans and payments, analytics | Not started. Projects belong to a random key in the browser. |
| Smart Garage | First version: 6 templates, sized from the number of cars and their size, open / window / closed lift-off fronts, table or wall, Expand Garage, printed parts left out of later downloads. |
| Towers | First version: Parking Tower and Slim Tower: open levels that stack on pegs. Road Tower (PT03): cars drive in from the track, climb past parking bays and leave at the top. No lift. |
| Builders | Track, Garage and Tower are separate builders: each project belongs to one and shows only its pieces. Older mixed projects still open. |
| Joints | Show joints makes the pieces see-through and draws every hook and key in place. Track joints are part of the pieces: no keys, no glue. Width Change joins tracks of different widths. Adjustable Straight slides 15 mm either way, and sets its own length when added to a gap that is straight ahead. |
| Giant buildings | Burger Diner, Engine Garage, Hydrant Station, Wave Car Wash, Giant Pump Station and Traffic Light Toll (`giants.py`): each is one giant thing to drive through, 120 mm long, with one or two lanes and a name. They print as single-colour parts that push together without glue; only the white letters and a few caps need a change of filament. Not test-printed yet. |
| Older buildings | Hidden for now: older projects that use TR30-TR35 still open. Gas Station, Car Wash, Drive-Through Diner, Repair Shop, Fire Station and Toll Gate are starting points of one generator (`roadhouse.py`): hall or canopy, one or two lanes, side roads, equipment, roof, windows, floors, a figure on top, relief decoration, sizes and a name. Every lane and side road is a normal track end. Base, walls and roof or canopy print apart and drop together. |
| Ready-made tracks | Twelve finished tracks, from a small oval to a city loop and a jump over the road. `backend/tests/sets.py` lays them out and writes `shared/sets.json`; a test checks that each closes, suits a normal car and prints on a small printer. |
| Road styles | Hidden for now: the styles and the Big Gate (TR24) are not offered, but older projects that use them still open and can be changed back. City, Race and Dragon, for one piece or the whole track. Every track piece has them: lines and shapes 0.4 mm deep in the road, and trim on and outside the walls. The Big Gate adds a dragon's mouth, a start arch or a skyline to drive through; its face prints lying down and drops into the base. Colours are only on screen: each part is one body, so paint it or change filament. |
| Joints, still missing | Garages with different compartment sizes, tracks to garages or stacked towers, and an adapter to other brands' track. |
| Scale car | A blueprint of the user's car, at the size under "Your cars". Drawn only, never exported. |
| Smart Garage, still missing | Sliding and hinged doors, drawers, printed text labels. |
| Parking, Display, Storage, Accessories, City, Custom builder | Not started (V2 / V3 in the PRD extension). Wall Display covers a small part of Display. |
| Free / premium templates | Every template has a `tier`, shown in the library. All are free; nothing is charged or enforced. |

### Before trusting a big print

The connector gaps (0.10 / 0.18 / 0.28 mm) are starting guesses. Print the **fit test**
(Settings > Connector fit), try the hook in each slot, then adjust `FIT_PRESETS` in
`backend/studio/mcs.py`. Do this before printing anything big: changing the connector later
would break what people have already printed.

Nothing here has been assessed for child safety. The connector keys of garages and the legs of the road tower are small parts.

## How it works

```
template JSON + settings -> generator -> path + section -> sweep -> solid
    -> split to fit the bed -> add hooks and cut slots -> check -> STL / 3MF / PDF
```

- `backend/studio/mcs.py`: the connection standard. In MCS-3 every end has one hook and one
  slot, 10 mm either side of the centre line, running straight up and down. Two ends that
  face each other always match, whatever their width, and a piece drops in from above,
  even the last one of a loop. Slopes keep 11 mm level at their ends for this. MCS-1 and
  MCS-2 used two loose keys per joint. A project with tracks already marked as printed
  keeps its standard, so new pieces still fit; others move to MCS-3 when opened. Garages
  still use loose keys, pressed in without glue. Each design records its version. Never
  edit a released version.
- `backend/studio/templates/`: one JSON file per module, checked against `_schema.json`.
- `backend/studio/generators.py`: the geometry rules. Most modules are only a path and a
  height profile; the Roundabout and Turnaround are drawn from above, and cut into halves or
  quarters with joints if the bed is small. Raised modules are solid to the ground, so all print
  without supports.
- `backend/studio/garage.py`: compartments. Each takes exactly one pitch, however a garage
  is split, and has a key pocket in the middle of every outer edge of its back. That is
  why parts printed later fit those printed before. On a wall, the screws carry the
  weight and the wall holds the keys in.
- `backend/studio/tower.py`: levels with a post on every bay line. Pegs drop into sockets
  under the next level, and the posts carry the weight.
- `backend/studio/road_tower.py`: an oval spiral of level decks and climbing quarter turns.
  Each part stands on pegs of the same part one turn lower, so taller means more copies.
- `backend/studio/roadhouse.py`: the drive-through buildings. Their lettering, figures and
  decorations are drawn in `art.json`, which both engines read.
- `backend/studio/giants.py`: the giant buildings. Each part knows how it lies on the print bed
  and from where it goes in. Letters are outlines of Lilita One (`letters.json`, licence in
  `LILITA-OFL.txt`).
- `backend/studio/themes.py`: the road styles, added to any finished track piece. They are
  placed by distance along the road, so the parts of a split piece match up.
- `backend/studio/gate.py`: the Big Gate, a layered relief on a straight piece of road.
- `web/src/Car.tsx`: the blueprint car and where it stands.
- `backend/studio/design.py`: splitting, connections, overlaps, car and printer checks.
  Oversized modules are rebuilt as shorter pieces with real connectors, not sliced.
- `backend/studio/export.py`, `guide.py`, `jobs.py`: files, assembly guide, export jobs.
- `web/src/layout.ts`: snapping. Only positions are saved; connections are derived from
  them, by the studio and again, independently, by the server.

To add a module, add a template file; if no existing generator fits, add one to
`GENERATORS` in `templates/__init__.py` and `web/src/engine/design.ts`. The server edition
shows new templates without a new front end; the hosted page has to be rebuilt.
A new kind of connection also needs an entry in both `MATES` tables. The test suite then covers it at its minimum, default and maximum settings.

### Differences from the PRD's suggested stack

- **Manifold instead of CadQuery.** On the same connector-ready straight, Manifold took
  about 1 ms and CadQuery about 118 ms (`backend/benchmarks/engine_benchmark.py`), and its
  results are closed solids by construction. The cost is no STEP export.
- **An in-process worker instead of Redis and Celery.** `jobs.run(job_id)` needs only the
  database, so it can move to Celery when there is load to justify it.

Printer sizes in `printers.json` come from OrcaSlicer's machine profiles.
Filament and time figures are rough estimates.
