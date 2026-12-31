import { expect, test } from 'vitest'
import { findLinks, poseAgainst, snap, toWorld, walk, type Placed } from './layout'
import type { Port } from './types'

const straight: Port[] = [
  { id: 'a', x: 0, y: 0, rotation: 180, elevation: 0 },
  { id: 'b', x: 150, y: 0, rotation: 0, elevation: 0 },
]
const curve: Port[] = [
  { id: 'a', x: 0, y: 0, rotation: 180, elevation: 0 },
  { id: 'b', x: 80, y: 80, rotation: 90, elevation: 0 },
]
const at = (id: string, ports: Port[], x = 0, y = 0, rotation = 0): Placed => ({ id, ports, pose: { x, y, rotation } })

function chain(kinds: Port[][]): Placed[] {
  const out: Placed[] = []
  for (const [i, ports] of kinds.entries()) {
    const prev = out.at(-1)
    out.push({ id: `${i}`, ports, pose: prev ? poseAgainst(ports[0], toWorld(prev, prev.ports[1])) : { x: 0, y: 0, rotation: 0 } })
  }
  return out
}

test('a piece attaches end to end', () => {
  expect(poseAgainst(straight[0], toWorld(at('s', straight), straight[1]))).toEqual({ x: 150, y: 0, rotation: 0 })
})

test('attaching a curve by its other end makes it turn the other way', () => {
  const pose = poseAgainst(curve[1], toWorld(at('s', straight), straight[1]))
  const far = toWorld({ id: 'c', ports: curve, pose }, curve[0])
  expect([far.x, far.y].map(Math.round)).toEqual([230, -80])
})

test('an oval closes on itself', () => {
  const { links, open } = findLinks(chain([straight, curve, curve, straight, curve, curve]))
  expect(links).toHaveLength(6)
  expect(open).toHaveLength(0)
})

test('snap reaches nearby open ends only', () => {
  const base = [at('s', straight)]
  expect(snap(at('n', straight, 165, 8), base, 30)).toEqual({ x: 150, y: 0, rotation: 0 })
  expect(snap(at('n', straight, 300, 0), base, 30)).toBeNull()
})

test('walk visits every connected piece once, even around a loop', () => {
  const pieces = [...chain([straight, curve, curve, straight, curve, curve]), at('far', straight, 5000)]
  const steps = walk('2', findLinks(pieces).links)
  expect(steps.map((s) => s.to.piece).sort()).toEqual(['0', '1', '3', '4', '5'])
})
