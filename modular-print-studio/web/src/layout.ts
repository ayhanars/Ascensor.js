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
}
export type Link = [PortRef, PortRef]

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
    elevation: port.elevation,
  }
}

/** The pose that puts `port` face to face with `target`. */
export function poseAgainst(port: Port, target: Pick<WorldPort, 'x' | 'y' | 'rotation'>): Pose {
  const rotation = normalise(target.rotation + 180 - port.rotation)
  const c = Math.cos(rotation * RAD)
  const s = Math.sin(rotation * RAD)
  return { x: round(target.x - (port.x * c - port.y * s)), y: round(target.y - (port.x * s + port.y * c)), rotation }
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
      if (a.piece === b.piece || used.has(j)) continue
      if (Math.hypot(a.x - b.x, a.y - b.y) > SAME_PLACE || facing(a.rotation, b.rotation) > SAME_ANGLE) continue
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
      const gap = Math.hypot(w.x - target.x, w.y - target.y)
      if (gap > reach) continue
      // Prefer ends that already match in height and direction.
      const score = gap + facing(w.rotation, target.rotation) * 0.2 + Math.abs(port.elevation - target.elevation)
      if (!best || score < best.score) best = { pose: poseAgainst(port, target), score }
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
