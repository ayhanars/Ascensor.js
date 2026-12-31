import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { api } from './api'
import { GROUP_COLORS } from './Scene'
import { shapeOf, useStudio } from './store'
import type { FitPreset, NumberSpec, ParamSpec, Template, Value } from './types'

// Small drawings: from above for flat pieces, from the side for hills.
const GLYPHS: Record<string, ReactNode> = {
  TR01: <path d="M6 20h28" />,
  TR02: <path d="M2 20h36" />,
  TR03: <path d="M13 20h14" />,
  TR04: <path d="M5 27Q22 27 34 14" />,
  TR05: <path d="M7 31h8a15 15 0 0 0 15-15V8" />,
  TR06: <path d="M7 31h8a15 15 0 0 0 15-15V8M14 36h4a18 18 0 0 0 18-18v-4" />,
  TR07: <path d="M4 29c16 0 16-18 32-18" />,
  TR08: <path className="side" d="M4 30C18 30 22 20 36 20V30Z" />,
  TR09: <path className="side" d="M4 32C18 32 22 8 36 8V32Z" />,
  TR10: <path className="side" d="M4 30C16 30 24 24 34 14V30Z" />,
  TR11: <path className="side" d="M6 14C16 24 24 30 36 30H6Z" />,
  TR12: <path className="side" d="M3 30C13 30 13 14 20 14S27 30 37 30Z" />,
  TR13: <path className="side" d="M3 12C13 12 13 25 20 25S27 12 37 12V31H3Z" />,
  TR14: <path className="side" d="M7 31V19L15 10H25L33 19V31H27V21L23 16H17L13 21V31Z" />,
  TR15: <path className="side" d="M3 11H37V31H31V24L26 17H14L9 24V31H3Z" />,
  TR17: <path d="M4 20h9C22 20 26 10 35 9M13 20c9 0 13 10 22 11" />,
  TR18: <path d="M36 20h-9C18 20 14 10 5 9M27 20c-9 0-13 10-22 11" />,
  TR19: <path d="M3 20c7 0 7-9 17-9s10 9 17 9" />,
  TR20: <path d="M5 20h30M18 13v14M22 13v14" />,
  TR21: <path d="M5 20h30M20 5v30" />,
}

export function Library({ onAdded }: { onAdded?: () => void }) {
  const templates = useStudio((s) => s.templates)
  const add = useStudio((s) => s.add)
  const groups = [...new Set(templates.map((t) => t.group))]
  const order = Object.keys(GROUP_COLORS)
  groups.sort((a, b) => order.indexOf(a) - order.indexOf(b))
  return (
    <nav className="library" aria-label="Track pieces">
      {groups.map((g) => (
        <section key={g}>
          <h2>{g}</h2>
          <ul>
            {templates
              .filter((t) => t.group === g)
              .map((t) => (
                <li key={t.model_id}>
                  <button className="tile" title={t.description} onClick={() => void add(t.model_id).then(onAdded)}>
                    <svg viewBox="0 0 40 40" aria-hidden style={{ color: GROUP_COLORS[g] }}>
                      {GLYPHS[t.model_id]}
                    </svg>
                    <span>{t.name}</span>
                  </button>
                </li>
              ))}
          </ul>
        </section>
      ))}
    </nav>
  )
}

const UNIT = { mm: 'mm', deg: '°' }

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
    if (n < spec.min || n > spec.max) return setError(`Choose between ${spec.min} and ${spec.max} ${UNIT[spec.unit]}.`)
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
      <div className="segments">
        {options.map(([v, text]) => (
          <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>
            {text}
          </button>
        ))}
      </div>
    </fieldset>
  )
}

const capital = (s: string) => s[0].toUpperCase() + s.slice(1)

function ParamControl({ spec, value, onChange }: { spec: ParamSpec; value: Value; onChange: (v: Value) => Promise<string | null> }) {
  if (spec.type === 'choice') return <Choice label={spec.label} value={String(value)} options={spec.options.map((o) => [o, capital(o)])} onChange={(v) => void onChange(v)} />
  return <NumberControl spec={spec} value={Number(value)} onChange={onChange} />
}

function PieceSettings({ id }: { id: string }) {
  const piece = useStudio((s) => s.design.modules.find((m) => m.id === id))
  const template = useStudio((s) => s.templates.find((t) => t.model_id === piece?.template_id))
  const { setParam, turnAround, duplicate, remove, rotate, select } = useStudio.getState()
  if (!piece || !template) return null
  const own = Object.entries(template.parameters).filter(([, s]) => !('shared' in s && s.shared))
  const control = ([name, spec]: [string, ParamSpec]) => (
    <ParamControl key={`${id}.${name}`} spec={spec} value={piece.params[name]} onChange={(v) => setParam(id, name, v)} />
  )
  return (
    <>
      <button className="link" onClick={() => select(null)}>
        ← Whole track
      </button>
      <h2 className="title">{template.name}</h2>
      <p className="muted">{template.description}</p>
      <div className="actions">
        <button onClick={() => void turnAround(id)} title="Attach by the next end. Turns a left curve into a right one, or a climb into a descent.">
          Turn around
        </button>
        <button onClick={() => rotate(id, 15)} title="Rotate 15 degrees. Also disconnects the piece.">
          Rotate 15°
        </button>
        <button onClick={() => void duplicate(id)}>Duplicate</button>
        <button className="danger" onClick={() => remove(id)}>
          Remove
        </button>
      </div>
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

const dimension = (label: string, min: number, max: number, step = 1): NumberSpec => ({ type: 'number', label, default: min, min, max, step, unit: 'mm' })

function TrackSettings({ any }: { any: Template }) {
  const design = useStudio((s) => s.design)
  const templates = useStudio((s) => s.templates)
  const fitPresets = useStudio((s) => s.fitPresets)
  const { setShared, settings, select } = useStudio.getState()
  const first = design.modules[0]
  const shared = Object.entries(any.parameters).filter(([, s]) => 'shared' in s && s.shared)
  const sharedControl = ([name, spec]: [string, ParamSpec]) => (
    <ParamControl key={name} spec={spec} value={first.params[name]} onChange={(v) => setShared(name, Number(v))} />
  )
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
      <h2 className="title">Your track</h2>
      {first ? (
        <>
          {shared.filter(([, s]) => !s.advanced).map(sharedControl)}
          <details>
            <summary>Advanced settings</summary>
            {shared.filter(([, s]) => s.advanced).map(sharedControl)}
          </details>
          <h3>Pieces</h3>
          <ol className="pieces">
            {design.modules.map((m) => (
              <li key={m.id}>
                <button onClick={() => select(m.id)}>{templates.find((t) => t.model_id === m.template_id)?.name}</button>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p className="muted">Pick a piece from the library to begin.</p>
      )}
      <details>
        <summary>Your cars</summary>
        <p className="muted">We'll warn you when a piece is too narrow, tight or low for them.</p>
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
  const templates = useStudio((s) => s.templates)
  const known = useStudio((s) => s.design.modules.some((m) => m.id === selected && shapeOf(m)))
  return <div className="settings">{selected && known ? <PieceSettings id={selected} /> : <TrackSettings any={templates[0]} />}</div>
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
