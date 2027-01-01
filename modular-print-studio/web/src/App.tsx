import { createElement, useEffect, useState } from 'react'
import { Dialog, ExportDialog, PrinterPicker, ProjectsDialog, StartDialog } from './dialogs'
import { Issues, Library, Settings } from './panels'
import { Scene } from './Scene'
import { storage } from './storage'
import { isDirty, useStudio } from './store'

type Open = 'start' | 'projects' | 'export' | 'printer' | null

// The hosted page edition (see vite.config.ts) sits inside a viewer that owns
// the theme and provides the share and comment controls.
const HOSTED = import.meta.env.MODE === 'page'
const systemDark = matchMedia('(prefers-color-scheme: dark)')
function hostTheme(): boolean {
  const set = document.documentElement.dataset.theme
  return set ? set === 'dark' : systemDark.matches
}

function useTheme(): [boolean, () => void] {
  const [dark, setDark] = useState(() => {
    const saved = HOSTED ? null : storage.get('mps.theme')
    return saved ? saved === 'dark' : hostTheme()
  })
  useEffect(() => {
    document.documentElement.dataset.look = dark ? 'dark' : 'light'
  }, [dark])
  useEffect(() => {
    if (!HOSTED) return
    const follow = () => setDark(hostTheme())
    const watcher = new MutationObserver(follow)
    watcher.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    systemDark.addEventListener('change', follow)
    return () => {
      watcher.disconnect()
      systemDark.removeEventListener('change', follow)
    }
  }, [])
  return [
    dark,
    () => {
      storage.set('mps.theme', dark ? 'light' : 'dark')
      setDark(!dark)
    },
  ]
}

function useShortcuts(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return
    function key(e: KeyboardEvent) {
      if ((e.target as Element).closest('input, select, textarea, dialog')) return
      const { selected, undo, redo, remove, duplicate, select } = useStudio.getState()
      const mod = e.ctrlKey || e.metaKey
      const k = e.key.toLowerCase()
      if (mod && k === 'z') (e.shiftKey ? redo : undo)()
      else if (mod && k === 'y') redo()
      else if (mod && k === 'd' && selected) void duplicate(selected)
      else if ((k === 'delete' || k === 'backspace') && selected) remove(selected)
      else if (k === 'escape') select(null)
      else return
      e.preventDefault()
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [enabled])
}

function Status() {
  const summary = useStudio((s) => s.summary)
  const checking = useStudio((s) => s.checking)
  const [open, setOpen] = useState(false)
  if (!summary) return checking ? <div className="status">Checking…</div> : null
  const errors = summary.issues.filter((i) => i.severity === 'error').length
  const notes = summary.issues.length - errors
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  const text = !summary.part_count && !errors ? 'Everything is printed' : errors ? `${plural(errors, 'problem')} to fix` : notes ? `Ready to print, ${plural(notes, 'note')}` : 'Ready to print'
  return (
    <div className={`status ${errors ? 'bad' : 'good'}`}>
      <button aria-expanded={open} disabled={!summary.issues.length} onClick={() => setOpen(!open)}>
        <i aria-hidden /> <span role="status">{text}</span>
      </button>
      {open && <Issues />}
    </div>
  )
}

function Notice() {
  const notice = useStudio((s) => s.notice)
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => useStudio.setState({ notice: null }), 6000)
    return () => clearTimeout(t)
  }, [notice])
  return (
    <div className="notice-area" role="status">
      {notice && <p className={`notice ${notice.tone}`}>{notice.text}</p>}
    </div>
  )
}

/** Says what the joint view shows. */
function JointNote() {
  const builder = useStudio((s) => s.builder)
  const keys = useStudio((s) => s.summary?.keys.length ?? 0)
  const joints = useStudio((s) => (s.summary?.hooks.length ?? 0) / 2)
  const ready = useStudio((s) => s.summary !== null && !s.checking)
  if (!ready) return null
  const where = builder === 'garage' ? 'behind' : 'below'
  const text = [
    joints && `${joints} ${joints === 1 ? 'joint is' : 'joints are'} built into the pieces, in orange. Lower each piece onto the last one until it drops in. No keys, no glue.`,
    keys && `${keys} orange keys hold ${joints ? 'the rest' : 'this'} together. You press them in from ${where}, without glue.`,
  ].filter(Boolean).join(' ') || (builder === 'tower' ? 'Levels sit on pegs at the top of each post, without keys or glue.' : builder === 'garage' ? 'No keys yet. Join two garages to see where they go.' : 'No joints yet. Join two pieces to see how they hook together.')
  return <p className="joint-note" role="note">{text}</p>
}

export function App() {
  const ready = useStudio((s) => s.ready)
  const loadError = useStudio((s) => s.loadError)
  const name = useStudio((s) => s.name)
  const dirty = useStudio(isDirty)
  const empty = useStudio((s) => s.design.modules.length === 0)
  const canUndo = useStudio((s) => s.past.length > 0)
  const canRedo = useStudio((s) => s.future.length > 0)
  const printer = useStudio((s) => {
    const id = s.design.printer.profile_id
    const p = s.printers.find((x) => x.id === id)
    return p ? `${p.brand} ${p.model}` : 'Custom printer'
  })
  const [dialog, setDialog] = useState<Open>(null)
  const [tab, setTab] = useState<'view' | 'library' | 'settings'>('view')
  const [joints, setJoints] = useState(false)
  const [car, setCar] = useState(storage.get('mps.car') !== 'off')
  const [saving, setSaving] = useState(false)
  const [leaving, setLeaving] = useState<Open>(null)
  const [dark, toggleTheme] = useTheme()
  const [welcomed, setWelcomed] = useState(false)
  useShortcuts(dialog === null && leaving === null)

  useEffect(() => void useStudio.getState().load(), [])
  useEffect(() => {
    if (ready && !welcomed) {
      setWelcomed(true)
      if (empty) setDialog('start')
    }
  }, [ready, welcomed, empty])

  if (!ready)
    return (
      <main className="loading">
        {loadError ? (
          <>
            <p role="alert">{loadError}</p>
            <button className="primary" onClick={() => void useStudio.getState().load()}>
              Try again
            </button>
          </>
        ) : (
          <p>Loading the studio…</p>
        )}
      </main>
    )

  const { undo, redo, rename, save, notify } = useStudio.getState()
  async function onSave() {
    setSaving(true)
    try {
      await save()
      notify('Saved')
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setSaving(false)
    }
  }
  const leave = (next: Open) => {
    // Starting or opening another project replaces this one.
    if (dirty) setLeaving(next)
    else setDialog(next)
  }

  return (
    <div className="app" data-tab={tab}>
      <header className="bar">
        <h1>
          Modular <b>Print Studio</b>
        </h1>
        <input className="name" aria-label="Project name" value={name} maxLength={120} onChange={(e) => rename(e.target.value)} />
        <span className="saved">{empty ? '' : dirty ? 'Not saved' : 'Saved'}</span>
        <div className="group">
          <button onClick={undo} disabled={!canUndo}>Undo</button>
          <button onClick={redo} disabled={!canRedo}>Redo</button>
        </div>
        <div className="group">
          <button onClick={() => leave('projects')}>Projects</button>
          <button onClick={() => setDialog('printer')} title="Change printer">{printer}</button>
          {!HOSTED && <button onClick={toggleTheme}>{dark ? 'Light' : 'Dark'}</button>}
        </div>
        <div className="group end">
          <button onClick={() => void onSave()} disabled={saving || empty || !dirty}>Save</button>
          <button className="primary" disabled={empty} onClick={() => setDialog('export')}>Download</button>
        </div>
        {HOSTED && <div className="host">{['claude-people', 'claude-comment', 'claude-share'].map((tag) => createElement(tag, { key: tag }))}</div>}
      </header>

      <aside className="left"><Library onAdded={() => setTab('view')} /></aside>
      <main className="stage">
        <Scene dark={dark} car={car} joints={joints && !empty} />
        <Status />
        <div className="stage-tools">
          {!empty && <button aria-pressed={joints} onClick={() => setJoints(!joints)}>{joints ? 'Hide joints' : 'Show joints'}</button>}
          {!empty && !joints && <button aria-pressed={car} onClick={() => { storage.set('mps.car', car ? 'off' : 'on'); setCar(!car) }}>{car ? 'Hide car' : 'Show car'}</button>}
          <button onClick={() => useStudio.setState((s) => ({ fitView: s.fitView + 1 }))}>Fit view</button>
        </div>
        {joints && !empty && <JointNote />}
        {!empty && !joints && <p className="hint">New pieces attach at the white dot you click. Drag a piece to move it.</p>}
      </main>
      <aside className="right" aria-label="Settings"><Settings /></aside>

      <nav className="tabs" aria-label="Sections">
        {([['library', 'Pieces'], ['view', '3D view'], ['settings', 'Settings']] as const).map(([id, text]) => (
          <button key={id} aria-current={tab === id} onClick={() => setTab(id)}>{text}</button>
        ))}
      </nav>

      <Notice />
      {leaving && (
        <Dialog title="Unsaved changes" onClose={() => setLeaving(null)}>
          <p>If you open or start another project, your latest changes to this one will be lost.</p>
          <div className="actions">
            <button className="primary" onClick={() => setLeaving(null)}>Keep editing</button>
            <button onClick={() => { setDialog(leaving); setLeaving(null) }}>Continue without saving</button>
          </div>
        </Dialog>
      )}
      {dialog === 'start' && <StartDialog canCancel onClose={() => setDialog(null)} />}
      {dialog === 'projects' && <ProjectsDialog onClose={() => setDialog(null)} onNew={() => setDialog('start')} />}
      {dialog === 'export' && <ExportDialog onClose={() => setDialog(null)} />}
      {dialog === 'printer' && (
        <Dialog title="Your printer" onClose={() => setDialog(null)}>
          <p className="muted">Pieces that don't fit your print bed are split into parts that connect.</p>
          <PrinterPicker />
          <button className="primary" onClick={() => setDialog(null)}>Done</button>
        </Dialog>
      )}
    </div>
  )
}
