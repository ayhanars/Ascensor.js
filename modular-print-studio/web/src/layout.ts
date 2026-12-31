// Placement rules: how pieces line up at their connection points.
// Poses are the only thing stored; connections are always worked out from them.

import type { Port, Pose } from './types'

export interface Placed {
  id: string
  pose: Pose
  ports: Port[]
}
export interface PortRef {
  piece: string
  port: string
}
export interface WorldPort extends PortRef {
  x: number
  y: number
  rotation: number
  elevation: number
  type: string
}
export type Link = [PortRef, PortRef]

/** Which connection types join. Each compartment side only takes its opposite. */
export const MATES: Record<string, string> = {
  track: 'track',
  grid_left: 'grid_right',
  grid_right: 'grid_left',
  grid_top: 'grid_bottom',
  grid_bottom: 'grid_top',
  tower_top: 'tower_bottom',
  tower_bottom: 'tower_top',
}

const RAD = Math.PI / 180
const SAME_PLACE = 0.5 // mm, same as the server
const SAME_ANGLE = 1

const round = (v: number) => Math.round(v * 1e4) / 1e4
export const normalise = (deg: number) => round(((deg % 360) + 360) % 360)

export function toWorld(piece: Placed, port: Port): WorldPort {
  const c = Math.cos(piece.pose.rotation * RAD)
  const s = Math.sin(piece.pose.rotation * RAD)
  return {
    piece: piece.id,
    port: port.id,
    x: piece.pose.x + port.x * c - port.y * s,
    y: piece.pose.y + port.x * s + port.y * c,
    rotation: normalise(port.rotation + piece.pose.rotation),
    elevation: port.elevation + piece.pose.z,
    type: port.type,
  }
}

/** The pose that puts `port` face to face with `target`. Tracks stay on the ground. */
export function poseAgainst(port: Port, target: Pick<WorldPort, 'x' | 'y' | 'rotation' | 'elevation'>): Pose {
  const rotation = normalise(target.rotation + 180 - port.rotation)
  const c = Math.cos(rotation * RAD)
  const s = Math.sin(rotation * RAD)
  const z = port.type === 'track' ? 0 : round(target.elevation - port.elevation)
  return { x: round(target.x - (port.x * c - port.y * s)), y: round(target.y - (port.x * s + port.y * c)), z, rotation }
}

const facing = (a: number, b: number) => Math.abs(normalise(a - b) - 180)

export function findLinks(pieces: Placed[]): { links: Link[]; open: WorldPort[] } {
  const ports = pieces.flatMap((p) => p.ports.map((port) => toWorld(p, port)))
  const used = new Set<number>()
  const links: Link[] = []
  for (let i = 0; i < ports.length; i++) {
    for (let j = i + 1; j < ports.length && !used.has(i); j++) {
      const a = ports[i]
      const b = ports[j]
      if (a.piece === b.piece || used.has(j) || MATES[a.type] !== b.type) continue
      if (Math.hypot(a.x - b.x, a.y - b.y) > SAME_PLACE || facing(a.rotation, b.rotation) > SAME_ANGLE) continue
      // Track ends that meet at different heights are joined, and reported.
      if (a.type !== 'track' && Math.abs(a.elevation - b.elevation) > SAME_PLACE) continue
      used.add(i).add(j)
      links.push([
        { piece: a.piece, port: a.port },
        { piece: b.piece, port: b.port },
      ])
    }
  }
  return { links, open: ports.filter((_, i) => !used.has(i)) }
}

/** Best snap for a piece being dragged: its nearest port to any open end. */
export function snap(piece: Placed, others: Placed[], reach: number): Pose | null {
  const { open } = findLinks(others)
  let best: { pose: Pose; score: number } | null = null
  for (const port of piece.ports) {
    const w = toWorld(piece, port)
    for (const target of open) {
      if (MATES[port.type] !== target.type) continue
      const gap = Math.hypot(w.x - target.x, w.y - target.y)
      if (gap > reach) continue
      const pose = poseAgainst(port, target)
      if (pose.z < 0) continue
      // Prefer ends that already match in height and direction.
      const score = gap + facing(w.rotation, target.rotation) * 0.2 + (port.type === 'track' ? Math.abs(port.elevation - target.elevation) : 0)
      if (!best || score < best.score) best = { pose, score }
    }
  }
  return best?.pose ?? null
}

/** Pieces linked to `start`, nearest first, each with the link that reached it. */
export function walk(start: string, links: Link[]): { from: PortRef; to: PortRef }[] {
  const seen = new Set([start])
  const steps: { from: PortRef; to: PortRef }[] = []
  const queue = [start]
  while (queue.length) {
    const id = queue.shift()!
    for (const [a, b] of links) {
      const [from, to] = a.piece === id ? [a, b] : [b, a]
      if (from.piece !== id || seen.has(to.piece)) continue
      seen.add(to.piece)
      queue.push(to.piece)
      steps.push({ from, to })
    }
  }
  return steps
}

/** Columns and rows for a number of cars: little waste, and close to square. */
export function gridFor(cars: number, pitch: [number, number]): { columns: number; rows: number } {
  let best = { columns: 1, rows: 1, score: Infinity }
  for (let columns = 1; columns <= 20; columns++) {
    const rows = Math.max(1, Math.ceil(cars / columns))
    if (rows > 20) continue
    const score = (columns * rows - cars) * 20 + Math.abs(columns * pitch[0] - rows * pitch[1])
    if (score < best.score) best = { columns, rows, score }
  }
  return { columns: best.columns, rows: best.rows }
}

/** Bays and levels for a number of cars: wide enough to stand well, and to print. */
export function towerFor(cars: number): { bays: number; levels: number } {
  const bays = [1, 2, 3].find((n) => Math.ceil(cars / n) <= 5) ?? [3, 4, 5].find((n) => Math.ceil(cars / n) <= 12) ?? 5
  return { bays, levels: Math.min(12, Math.max(1, Math.ceil(cars / bays))) }
}

/** Distance to an open end straight ahead that faces this one, if a straight piece can reach it. */
export function straightGap(from: WorldPort, open: WorldPort[], min: number, max: number): number | null {
  const c = Math.cos(from.rotation * RAD)
  const s = Math.sin(from.rotation * RAD)
  const gaps = open.flatMap((o) => {
    const [dx, dy] = [o.x - from.x, o.y - from.y]
    const ahead = dx * c + dy * s
    const inLine = Math.abs(dy * c - dx * s) <= SAME_PLACE / 2 && facing(o.rotation, from.rotation) <= SAME_ANGLE && Math.abs(o.elevation - from.elevation) < 0.05
    return o.type === from.type && inLine && ahead >= min && ahead <= max ? [ahead] : []
  })
  return gaps.length ? Math.round(Math.min(...gaps) * 100) / 100 : null
}
