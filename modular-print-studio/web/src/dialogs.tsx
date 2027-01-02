import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from './api'
import { FitTestButton, Issues } from './panels'
import { BUILDERS, SETS, STARTERS, useStudio } from './store'
import type { Design, ExportJob, ProjectInfo } from './types'

export function Dialog({ title, onClose, children, wide }: { title: string; onClose?: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    if (!d.open) d.showModal()
    d.focus() // rather than its close button
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={wide ? 'wide' : ''}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        onClose?.()
      }}
    >
      <header>
        <h2>{title}</h2>
        {onClose && (
          <button className="icon" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        )}
      </header>
      {children}
    </dialog>
  )
}

export function PrinterPicker() {
  const printers = useStudio((s) => s.printers)
  const printer = useStudio((s) => s.design.printer)
  const settings = useStudio((s) => s.settings)
  const set = (change: Partial<Design['printer']>) => settings({ printer: { ...printer, ...change } })
  const brands = [...new Set(printers.map((p) => p.brand))]
  const custom = printer.custom ?? { x: 220, y: 220, z: 250 }
  const number = (label: string, value: number, min: number, max: number, step: number, apply: (v: number) => void) => (
    <label>
      {label}
      <input
        type="number"
        key={`${label}${value}`}
        defaultValue={value}
        min={min}
        max={max}
        step={step}
        onBlur={(e) => {
          const v = Number(e.target.value)
          // Bring out-of-range entries back to the nearest allowed value.
          const ok = e.target.value !== '' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : value
          e.target.value = String(ok)
          if (ok !== value) apply(ok)
        }}
      />
    </label>
  )
  return (
    <div className="printer">
      <label>
        Your printer
        <select
          value={printer.profile_id}
          onChange={(e) => set({ profile_id: e.target.value, custom: e.target.value === 'custom' ? custom : null })}
        >
          {brands.map((b) => (
            <optgroup key={b} label={b}>
              {printers
                .filter((p) => p.brand === b)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.model} ({p.x} × {p.y} × {p.z} mm)
                  </option>
                ))}
            </optgroup>
          ))}
          <option value="custom">Other / custom size</option>
        </select>
      </label>
      {printer.profile_id === 'custom' && (
        <div className="row">
          {number('Width (mm)', custom.x, 80, 1000, 1, (x) => set({ custom: { ...custom, x } }))}
          {number('Depth (mm)', custom.y, 80, 1000, 1, (y) => set({ custom: { ...custom, y } }))}
          {number('Height (mm)', custom.z, 40, 1000, 1, (z) => set({ custom: { ...custom, z } }))}
        </div>
      )}
      <details>
        <summary>Advanced settings</summary>
        <div className="row">
          {number('Nozzle (mm)', printer.nozzle, 0.2, 1.2, 0.1, (nozzle) => set({ nozzle }))}
          {number('Keep clear of bed edge (mm)', printer.bed_clearance, 0, 30, 1, (bed_clearance) => set({ bed_clearance }))}
        </div>
      </details>
    </div>
  )
}

/** What can be started from a number of cars. */
const BUILDINGS: Record<string, { most: number; cars: string; options: [id: string, name: string, text: string, most?: number][] }> = {
  garage: {
    most: 200,
    cars: '20',
    options: [
      ['SG01', 'Open garage', 'Stands on a table, open front'],
      ['SG03', 'Window garage', 'With a lift-off front'],
      ['SG04', 'Wall organizer', 'Screws to the wall, cars nose in'],
      ['SG05', 'Wall display', 'Screws to the wall, cars side on'],
    ],
  },
  tower: { most: 60, cars: '15', options: [['PT01', 'Parking tower', 'Open levels that stack on pegs'], ['PT03', 'Road tower', 'Cars drive in, climb and park. Up to 20 cars', 20]] },
}

export function StartDialog({ onClose, canCancel }: { onClose: () => void; canCancel: boolean }) {
  const { start, startBuilding } = useStudio.getState()
  const [kind, setKind] = useState(useStudio.getState().builder)
  const building = BUILDINGS[kind]
  const [cars, setCars] = useState(building?.cars ?? '20')
  const n = Number(cars)
  const valid = !building || (Number.isInteger(n) && n >= 1 && n <= building.most)
  const options: [string, string, string, () => Promise<void>, number?][] = building
    ? building.options.map(([id, name, text, most]) => [id, name, text, () => startBuilding(id, n), most])
    : STARTERS.map((s) => [s.id, s.name, s.text, () => start(s.id)])
  return (
    <Dialog title="What do you want to build?" onClose={canCancel ? onClose : undefined} wide>
      <div className="starters builders" role="group" aria-label="Builder">
        {Object.entries(BUILDERS).map(([id, b]) => (
          <button
            key={id}
            aria-pressed={id === kind}
            onClick={() => {
              setKind(id)
              setCars(BUILDINGS[id]?.cars ?? '20')
            }}
          >
            <b>{b.name}</b>
            <span>{b.text}</span>
          </button>
        ))}
      </div>
      <PrinterPicker />
      {building && (
        <label className="count">
          How many cars?
          <input type="number" inputMode="numeric" min={1} max={building.most} value={cars} aria-invalid={!valid} onChange={(e) => setCars(e.target.value)} />
          {!valid && <span className="error">1 to {building.most}</span>}
        </label>
      )}
      {!building && (
        <>
          <h3>Ready-made tracks</h3>
          <div className="starters sets">
            {SETS.map((s) => (
              <button key={s.id} onClick={() => { onClose(); void start(s.id) }}>
                <svg viewBox="0 0 72 44" aria-hidden>
                  <path d={s.roads} />
                  <path className="blocks" d={s.blocks} />
                </svg>
                <b>{s.name}</b>
                <span>{s.text}</span>
                <span>{s.pieces} pieces, about {s.grams} g of filament</span>
              </button>
            ))}
          </div>
        </>
      )}
      <h3>{building ? 'Choose a starting point' : 'Or build your own'}</h3>
      <div className="starters">
        {options.map(([id, name, text, go, most = Infinity]) => (
          <button key={id} disabled={!valid || (!!building && n > most)} onClick={() => { onClose(); void go() }}>
            <b>{name}</b>
            <span>{text}</span>
          </button>
        ))}
      </div>
    </Dialog>
  )
}

export function ProjectsDialog({ onClose, onNew }: { onClose: () => void; onNew: () => void }) {
  const [list, setList] = useState<ProjectInfo[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const current = useStudio((s) => s.projectId)
  const refresh = useCallback(() => api.projects().then(setList, (e: Error) => setError(e.message)), [])
  useEffect(() => void refresh(), [refresh])
  const attempt = (job: () => Promise<unknown>) => () => void job().then(() => setError(null), (e: Error) => setError(e.message))
  return (
    <Dialog title="Your projects" onClose={onClose} wide>
      {error && <p className="error" role="alert">{error}</p>}
      {list?.length === 0 && <p className="muted">Nothing saved yet. Projects you save will appear here.</p>}
      <ul className="projects">
        {list?.map((p) => (
          <li key={p.id}>
            <div>
              <b>{p.name}</b>
              <span className="muted">
                {p.category && `${BUILDERS[p.category]?.name ?? p.category}, `}{p.module_count} {p.module_count === 1 ? 'piece' : 'pieces'}, saved {new Date(p.updated_at).toLocaleDateString()}
              </span>
            </div>
            {removing === p.id ? (
              <>
                <span>Delete for good?</span>
                <button
                  className="danger"
                  onClick={attempt(async () => {
                    await api.remove(p.id)
                    if (p.id === current) useStudio.setState({ projectId: null, savedDesign: null })
                    await refresh()
                  })}
                >
                  Delete
                </button>
                <button onClick={() => setRemoving(null)}>Keep</button>
              </>
            ) : (
              <>
                <button onClick={attempt(() => useStudio.getState().open(p.id).then(onClose))}>Open</button>
                <button onClick={attempt(() => api.duplicate(p.id).then(refresh))}>Duplicate</button>
                <button className="danger" onClick={() => setRemoving(p.id)}>
                  Delete
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      <button className="primary" onClick={onNew}>
        New project
      </button>
    </Dialog>
  )
}

const STATUS: Record<ExportJob['status'], string> = {
  pending: 'Waiting to start…',
  processing: 'Building your parts…',
  validating: 'Checking every part…',
  completed: 'Done. Your download has started.',
  failed: '',
}

export function ExportDialog({ onClose }: { onClose: () => void }) {
  const summary = useStudio((s) => s.summary)
  const checking = useStudio((s) => s.checking)
  const name = useStudio((s) => s.name)
  const [job, setJob] = useState<ExportJob | null>(null)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => void (alive.current = false)
  }, [])
  const busy = job !== null && job.status !== 'completed' && job.status !== 'failed'

  async function make() {
    setError(null)
    setJob({ id: '', status: 'pending', error: null })
    try {
      let current = await api.startExport(await useStudio.getState().save())
      while (alive.current && current.status !== 'completed' && current.status !== 'failed') {
        setJob(current)
        await new Promise((r) => setTimeout(r, 400))
        current = await api.exportStatus(current.id)
      }
      if (!alive.current) return
      if (current.status === 'failed') setError(current.error)
      else await api.download(`/exports/${current.id}/download`, `${name.trim() || 'project'}.zip`)
      setJob(current)
    } catch (e) {
      setJob(null)
      setError((e as Error).message)
    }
  }

  const minutes = summary?.estimate.minutes ?? 0
  return (
    <Dialog title="Download print files" onClose={onClose} wide>
      {!summary || checking ? (
        <p className="muted">Checking your project…</p>
      ) : (
        <>
          <dl className="facts">
            <div>
              <dt>Parts to print</dt>
              <dd>{summary.part_count}</dd>
            </div>
            <div>
              <dt>Assembled size</dt>
              <dd>
                {(summary.size[0] / 10).toFixed(0)} × {(summary.size[1] / 10).toFixed(0)} × {(summary.size[2] / 10).toFixed(0)} cm
              </dd>
            </div>
            <div>
              <dt>Filament, about</dt>
              <dd>{summary.estimate.grams} g</dd>
            </div>
            <div>
              <dt>Print time, about</dt>
              <dd>{minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} h`}</dd>
            </div>
          </dl>
          <p className="muted">Filament and time are rough. Your slicer will give exact numbers.</p>
          <Issues />
          <table>
            <thead>
              <tr>
                <th>Part</th>
                <th>Copies</th>
                <th>Size (mm)</th>
              </tr>
            </thead>
            <tbody>
              {summary.parts.map((p) => (
                <tr key={p.name}>
                  <td>{p.label}</td>
                  <td>{p.count}</td>
                  <td>{p.size.map((v) => v.toFixed(0)).join(' × ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted">
            The download has STL and 3MF files and an assembly guide. First time? Print the fit test before anything big.
          </p>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="actions" aria-live="polite">
            <button className="primary" disabled={!summary.ok || busy} onClick={() => void make()}>
              {busy ? STATUS[job.status] : 'Save and download'}
            </button>
            <FitTestButton />
            {job?.status === 'completed' && <span>{STATUS.completed}</span>}
            {!summary.ok && (summary.part_count ? <span className="error">Fix the problems above first.</span> : <span>Everything here is already printed.</span>)}
          </div>
          {job?.status === 'completed' && summary.part_count > 0 && (
            <div className="after">
              <p>Once these are printed, mark them. Your next download then has only what you add later.</p>
              <button onClick={() => { const s = useStudio.getState(); s.setPrinted(s.design.modules.map((m) => m.id), true); onClose() }}>Mark all as printed</button>
            </div>
          )}
        </>
      )}
    </Dialog>
  )
}
