import { useEffect, useId, useRef, useState } from 'react'
import { api } from './api'
import { GROUP_COLORS } from './Scene'
import { BUILDERS, holds, isBuilding, isRoadTower, layoutFor, roomIn, shapeOf, useStudio } from './store'
import type { Design, FitPreset, NumberSpec, ParamSpec, Piece, Template, TextSpec, Value } from './types'
import { HALL_ONLY, isGiant, isRoadhouse, looks } from './variants'

const capital = (s: string) => s[0].toUpperCase() + s.slice(1)
export function Library({ onAdded }: { onAdded?: () => void }) {
  const templates = useStudio((s) => s.templates)
  const add = useStudio((s) => s.add)
  const builder = useStudio((s) => s.builder)
  // Each builder has its own pieces. Older projects may already mix them.
  // A road tower needs roads, so it brings the track pieces along.
  const used = useStudio((s) => [...new Set(s.design.modules.flatMap((m) => {
    const t = s.templates.find((x) => x.model_id === m.template_id)
    return isRoadTower(t) ? ['track'] : [t?.category]
  }))].sort().join())
  const categories = Object.keys(BUILDERS).filter((c) => c === builder || used.split(',').includes(c))
  const [chosen, choose] = useState<string | null>(null)
  const category = chosen && categories.includes(chosen) ? chosen : builder
  const shown = templates.filter((t) => !t.hidden && (t.category === category || (category === 'track' && isRoadTower(t))))
  const groups = [...new Set(shown.map((t) => t.group))]
  const order = Object.keys(GROUP_COLORS)
  groups.sort((a, b) => order.indexOf(a) - order.indexOf(b))
  return (
    <nav className="library" aria-label="Pieces">
      {categories.length > 1 && (
        <div className="segments" role="group" aria-label="Builder">
          {categories.map((c) => (
            <button key={c} aria-pressed={c === category} onClick={() => choose(c)}>
              {BUILDERS[c].name}
            </button>
          ))}
        </div>
      )}
      {groups.map((g) => (
        <section key={g}>
          {groups.length > 1 && <h2>{g}</h2>}
          <ul>
            {shown
              .filter((t) => t.group === g)
              .map((t) => (
                <li key={t.model_id}>
                  <button className="tile" title={t.description} onClick={() => void add(t.model_id).then(onAdded)}>
                    <svg viewBox="0 0 40 40" aria-hidden style={{ color: GROUP_COLORS[g] }}>
                      <path className={t.icon.filled ? 'side' : t.category !== 'track' || isRoadhouse(t) || isGiant(t) ? 'thin' : undefined} d={t.icon.path} />
                    </svg>
                    <span>{t.name}</span>
                    {t.tier === 'premium' && <small>Premium</small>}
                  </button>
                </li>
              ))}
          </ul>
        </section>
      ))}
    </nav>
  )
}

const UNIT = { mm: 'mm', deg: '°', count: '' }

/** Slider plus number box. Reports changes shortly after the last movement. */
function NumberControl({ spec, value, onChange }: { spec: NumberSpec; value: number; onChange: (v: number) => Promise<string | null> }) {
  const id = useId()
  const [draft, setDraft] = useState(String(value))
  const [error, setError] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const latest = useRef(0)
  useEffect(() => {
    setDraft(String(value))
    setError(null)
  }, [value])

  function change(text: string) {
    setDraft(text)
    clearTimeout(timer.current)
    const n = Number(text)
    if (text.trim() === '' || !Number.isFinite(n)) return setError('Enter a number.')
    if (n < spec.min || n > spec.max) return setError(`Choose between ${spec.min} and ${spec.max}${spec.unit === 'count' ? '' : ` ${UNIT[spec.unit]}`}.`)
    if (spec.unit === 'count' && !Number.isInteger(n)) return setError('Enter a whole number.')
    const mine = ++latest.current
    timer.current = setTimeout(async () => {
      const problem = await onChange(n)
      if (mine === latest.current) setError(problem)
    }, 120)
  }
  return (
    <div className="field">
      <label htmlFor={id}>{spec.label}</label>
      <div className="number">
        <input type="range" aria-label={`${spec.label} slider`} min={spec.min} max={spec.max} step={spec.step} value={Number(draft) || spec.min} onChange={(e) => change(e.target.value)} />
        <input id={id} type="number" inputMode="decimal" min={spec.min} max={spec.max} step={spec.step} value={draft} aria-invalid={!!error} aria-describedby={error ? `${id}-e` : undefined} onChange={(e) => change(e.target.value)} />
        <span aria-hidden>{UNIT[spec.unit]}</span>
      </div>
      {error && (
        <p className="error" id={`${id}-e`} role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <fieldset className="field">
      <legend>{label}</legend>
      <div className={options.length > 4 ? 'segments many' : 'segments'}>
        {options.map(([v, text]) => (
          <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>
            {text}
          </button>
        ))}
      </div>
    </fieldset>
  )
}

function TextControl({ spec, value, onChange }: { spec: TextSpec; value: string; onChange: (v: string) => Promise<string | null> }) {
  const id = useId()
  const [draft, setDraft] = useState(value)
  const [error, setError] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const latest = useRef(0)
  useEffect(() => {
    setDraft(value)
    setError(null)
  }, [value])
  function change(text: string) {
    setDraft(text)
    clearTimeout(timer.current)
    const mine = ++latest.current
    timer.current = setTimeout(async () => {
      const problem = await onChange(text)
      if (mine === latest.current) setError(problem)
    }, 300)
  }
  return (
    <div className="field">
      <label htmlFor={id}>{spec.label}</label>
      <input id={id} className="text" type="text" autoComplete="off" maxLength={spec.max_length} value={draft} aria-invalid={!!error} aria-describedby={error ? `${id}-e` : undefined} onChange={(e) => change(e.target.value)} />
      {error && (
        <p className="error" id={`${id}-e`} role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

function ParamControl({ spec, value, onChange }: { spec: ParamSpec; value: Value; onChange: (v: Value) => Promise<string | null> }) {
  if (spec.type === 'choice') return <Choice label={spec.label} value={String(value)} options={spec.options.map((o) => [o, capital(o)])} onChange={(v) => void onChange(v)} />
  if (spec.type === 'text') return <TextControl spec={spec} value={String(value)} onChange={onChange} />
  return <NumberControl spec={spec} value={Number(value)} onChange={onChange} />
}

const cars = (spec: Partial<NumberSpec> = {}): NumberSpec => ({ type: 'number', label: 'Cars it holds', default: 20, min: 1, max: 200, step: 1, unit: 'count', ...spec })

function BuildingTools({ piece, template }: { piece: Piece; template: Template }) {
  const { setMany, expand } = useStudio.getState()
  const vehicle = useStudio((s) => s.design.vehicle)
  const [extra, setExtra] = useState(template.category === 'tower' ? '3' : '20')
  const tower = template.category === 'tower'
  const most = tower ? 60 : 200
  const room = roomIn(template, vehicle, piece.params)
  const fits = Object.entries(room).every(([k, v]) => piece.params[k] === v)
  const n = Number(extra)
  const valid = Number.isInteger(n) && n >= 1 && n <= (tower ? 12 * Number(piece.params.bays) : 200)
  return (
    <>
      <NumberControl spec={cars({ max: most })} value={holds(piece.params)} onChange={(v) => setMany(piece.id, layoutFor(template, v, piece.params))} />
      <section className="expand" aria-label={`Expand ${template.category}`}>
        <h3>Expand {template.category}</h3>
        <p className="muted">{tower ? 'Adds matching levels on top.' : 'Adds a matching garage.'} What you printed before stays as it is.</p>
        <label>
          More cars
          <input type="number" inputMode="numeric" min={1} max={200} value={extra} aria-invalid={!valid} onChange={(e) => setExtra(e.target.value)} />
        </label>
        <div className="actions">
          {!tower && <button className="primary" disabled={!valid} onClick={() => void expand(piece.id, n, 'right')}>Add beside</button>}
          <button className={tower ? 'primary' : undefined} disabled={!valid} onClick={() => void expand(piece.id, n, 'top')}>Add on top</button>
        </div>
      </section>
      {!fits && !piece.printed && (
        <button onClick={() => void setMany(piece.id, room).then((e) => e && useStudio.getState().notify(e, 'error'))}>Size it to my cars</button>
      )}
    </>
  )
}

function PieceSettings({ id }: { id: string }) {
  const piece = useStudio((s) => s.design.modules.find((m) => m.id === id))
  const template = useStudio((s) => s.templates.find((t) => t.model_id === piece?.template_id))
  const { setParam, turnAround, duplicate, remove, rotate, select, setPrinted } = useStudio.getState()
  if (!piece || !template) return null
  const open = piece.params.building === 'canopy'
  // Road styles are hidden for now, except where a project already has one.
  const own = Object.entries(template.parameters).filter(([name, s]) => !(name === 'theme' && (piece.params.theme ?? 'plain') === 'plain') && !('shared' in s && s.shared) && !(open && HALL_ONLY.includes(name)) && !(name === 'side_roads' && 'shape' in piece.params && piece.params.shape !== 'burger'))
  const building = isBuilding(template)
  const control = ([name, spec]: [string, ParamSpec]) => (
    <ParamControl key={`${id}.${name}`} spec={spec} value={piece.params[name]} onChange={(v) => setParam(id, name, v)} />
  )
  return (
    <>
      <button className="link" onClick={() => select(null)}>
        ← Whole project
      </button>
      <h2 className="title">{template.name}</h2>
      <p className="muted">{template.description}</p>
      <div className="actions">
        {!building && !('end_width' in template.parameters) && <button onClick={() => void turnAround(id)} title="Attach by the next end. Turns a left curve into a right one, a climb into a descent, or a building the other way round.">
          Turn around
        </button>}
        <button onClick={() => rotate(id, building ? 90 : 15)} title={`Rotate ${building ? 90 : 15} degrees. Also disconnects the piece.`}>
          Rotate {building ? 90 : 15}°
        </button>
        <button onClick={() => void duplicate(id)}>Duplicate</button>
        <button className="danger" onClick={() => remove(id)}>
          Remove
        </button>
      </div>
      <label className="check">
        <input type="checkbox" checked={piece.printed} onChange={(e) => setPrinted([id], e.target.checked)} />
        Already printed
      </label>
      {building && <BuildingTools piece={piece} template={template} />}
      {isRoadhouse(template) && !piece.printed && (
        <section className="expand" aria-label="New look">
          <p className="muted">{looks(template).toLocaleString('en')} looks to choose from, each in any size and with any name. Roads you have joined stay joined.</p>
          <button className="primary" onClick={() => void useStudio.getState().surprise(id)}>Surprise me</button>
        </section>
      )}
      {isGiant(template) && !piece.printed && (
        <section className="expand" aria-label="New look">
          <p className="muted">Try another shape and other colours. The track around it stays as it is.</p>
          <button className="primary" onClick={() => void useStudio.getState().surprise(id)}>Surprise me</button>
        </section>
      )}
      {own.filter(([, s]) => !s.advanced).map(control)}
      {own.some(([, s]) => s.advanced) && (
        <details>
          <summary>Advanced settings</summary>
          {own.filter(([, s]) => s.advanced).map(control)}
        </details>
      )}
    </>
  )
}

// Rough sizes: 1:64 cars differ a lot, so measuring is better.
const CAR_SIZES: [string, Partial<Design['vehicle']>][] = [
  ['Regular car', { width: 32, length: 75, height: 25 }],
  ['Wide or long car', { width: 36, length: 85, height: 28 }],
  ['Truck or van', { width: 35, length: 85, height: 40 }],
]

const dimension = (label: string, min: number, max: number, step = 1): NumberSpec => ({ type: 'number', label, default: min, min, max, step, unit: 'mm' })

function ProjectSettings() {
  const design = useStudio((s) => s.design)
  const templates = useStudio((s) => s.templates)
  const fitPresets = useStudio((s) => s.fitPresets)
  const builder = useStudio((s) => s.builder)
  const capacity = useStudio((s) => s.summary?.capacity ?? 0)
  const { setShared, settings, select } = useStudio.getState()
  const of = (id: string) => templates.find((t) => t.model_id === id)
  const first = design.modules.find((m) => !isBuilding(of(m.template_id)))
  const shared = Object.entries((first && of(first.template_id))?.parameters ?? {}).filter(([, s]) => 'shared' in s && s.shared)
  const sharedControl = ([name, spec]: [string, ParamSpec]) => (
    <ParamControl key={name} spec={spec} value={first!.params[name]} onChange={(v) => setShared(name, Number(v))} />
  )
  const styled = design.modules.filter((m) => 'theme' in (of(m.template_id)?.parameters ?? {}))
  const styles = new Set(styled.map((m) => String(m.params.theme ?? 'plain')))
  const theme = [...styles].some((s) => s !== 'plain') ? of(styled[0].template_id)!.parameters.theme : null
  const vehicle = (name: keyof typeof design.vehicle, spec: NumberSpec) => (
    <NumberControl
      spec={spec}
      value={design.vehicle[name]}
      onChange={async (v) => {
        settings({ vehicle: { ...useStudio.getState().design.vehicle, [name]: v } })
        return null
      }}
    />
  )
  const fits: [FitPreset, string][] = [['tight', 'Tight'], ['standard', 'Standard'], ['loose', 'Loose'], ['custom', 'Custom']] // prettier-ignore
  return (
    <>
      <h2 className="title">Your {builder}</h2>
      {design.modules.length ? (
        <>
          {capacity > 0 && <p>Room for <b>{capacity} cars</b>.</p>}
          {theme?.type === 'choice' && (
            <>
              <Choice label="Style of all roads" value={styles.size === 1 ? [...styles][0] : ''} options={theme.options.map((o) => [o, capital(o)])} onChange={(v) => void useStudio.getState().setTheme(v).then((e) => e && useStudio.getState().notify(e, 'error'))} />
              <p className="muted">Click a piece to give it a style of its own.</p>
            </>
          )}
          {shared.filter(([, s]) => !s.advanced).map(sharedControl)}
          {first && (
            <details>
              <summary>Advanced track settings</summary>
              {shared.filter(([, s]) => s.advanced).map(sharedControl)}
            </details>
          )}
          <h3>Pieces</h3>
          <ol className="pieces">
            {design.modules.map((m) => (
              <li key={m.id}>
                <button onClick={() => select(m.id)}>{of(m.template_id)?.name}{m.printed && <span className="muted"> (printed)</span>}</button>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p className="muted">Pick a piece from the library to begin.</p>
      )}
      <details>
        <summary>Your cars</summary>
        <p className="muted">New garages and towers are sized for these, the blueprint car shows them, and we'll warn you when something is too small for them.</p>
        <div className="actions">
          {CAR_SIZES.map(([name, size]) => (
            <button key={name} onClick={() => settings({ vehicle: { ...useStudio.getState().design.vehicle, ...size } })}>{name}</button>
          ))}
        </div>
        {vehicle('width', dimension('Car width', 10, 100))}
        {vehicle('length', dimension('Car length', 20, 250))}
        {vehicle('height', dimension('Car height', 8, 120))}
        {vehicle('side_clearance', dimension('Room on each side', 0, 30))}
      </details>
      <details>
        <summary>Connector fit</summary>
        <p className="muted">Every printer is a little different. Print the small fit test to find your setting.</p>
        <Choice
          label="Fit"
          value={design.fit.preset}
          options={fits}
          onChange={(preset) => settings({ fit: { preset, custom: preset === 'custom' ? (design.fit.custom ?? fitPresets[design.fit.preset] ?? 0.18) : null } })}
        />
        {design.fit.preset === 'custom' && (
          <NumberControl
            spec={dimension('Gap on each side', 0, 0.6, 0.01)}
            value={design.fit.custom ?? 0.18}
            onChange={async (custom) => {
              settings({ fit: { preset: 'custom', custom } })
              return null
            }}
          />
        )}
        <FitTestButton />
      </details>
    </>
  )
}

export function FitTestButton() {
  return (
    <button
      onClick={() => void api.download('/fit-test', 'fit-test.zip').catch((e: Error) => useStudio.getState().notify(e.message, 'error'))}
    >
      Download fit test
    </button>
  )
}

export function Settings() {
  const selected = useStudio((s) => s.selected)
  const known = useStudio((s) => s.design.modules.some((m) => m.id === selected && shapeOf(m)))
  return <div className="settings">{selected && known ? <PieceSettings id={selected} /> : <ProjectSettings />}</div>
}

export function Issues() {
  const summary = useStudio((s) => s.summary)
  const select = useStudio((s) => s.select)
  if (!summary?.issues.length) return null
  return (
    <ul className="issues">
      {summary.issues.map((i, n) => (
        <li key={n} className={i.severity}>
          <button onClick={() => select(i.modules[0] ?? null)}>
            <b>{i.severity === 'error' ? 'Fix' : 'Note'}</b>
            {i.message}
          </button>
        </li>
      ))}
    </ul>
  )
}
