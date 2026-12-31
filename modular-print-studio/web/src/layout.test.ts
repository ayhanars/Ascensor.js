import { expect, test } from 'vitest'
import { findLinks, gridFor, straightGap, towerFor, poseAgainst, snap, toWorld, walk, type Placed } from './layout'
import type { Port } from './types'

const straight: Port[] = [
  { id: 'a', x: 0, y: 0, rotation: 180, elevation: 0, type: 'track' },
  { id: 'b', x: 150, y: 0, rotation: 0, elevation: 0, type: 'track' },
]
const curve: Port[] = [
  { id: 'a', x: 0, y: 0, rotation: 180, elevation: 0, type: 'track' },
  { id: 'b', x: 80, y: 80, rotation: 90, elevation: 0, type: 'track' },
]
const at = (id: string, ports: Port[], x = 0, y = 0, rotation = 0): Placed => ({ id, ports, pose: { x, y, z: 0, rotation } })

function chain(kinds: Port[][]): Placed[] {
  const out: Placed[] = []
  for (const [i, ports] of kinds.entries()) {
    const prev = out.at(-1)
    out.push({ id: `${i}`, ports, pose: prev ? poseAgainst(ports[0], toWorld(prev, prev.ports[1])) : { x: 0, y: 0, z: 0, rotation: 0 } })
  }
  return out
}

test('a piece attaches end to end', () => {
  expect(poseAgainst(straight[0], toWorld(at('s', straight), straight[1]))).toEqual({ x: 150, y: 0, z: 0, rotation: 0 })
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
  expect(snap(at('n', straight, 165, 8), base, 30)).toEqual({ x: 150, y: 0, z: 0, rotation: 0 })
  expect(snap(at('n', straight, 300, 0), base, 30)).toBeNull()
})

test('walk visits every connected piece once, even around a loop', () => {
  const pieces = [...chain([straight, curve, curve, straight, curve, curve]), at('far', straight, 5000)]
  const steps = walk('2', findLinks(pieces).links)
  expect(steps.map((s) => s.to.piece).sort()).toEqual(['0', '1', '3', '4', '5'])
})

const garage = (w: number, h: number): Port[] => [
  { id: 'bottom', x: 0, y: 0, rotation: 270, elevation: 0, type: 'grid_bottom' },
  { id: 'left', x: 0, y: 0, rotation: 180, elevation: 0, type: 'grid_left' },
  { id: 'top', x: 0, y: 0, rotation: 90, elevation: h, type: 'grid_top' },
  { id: 'right', x: w, y: 0, rotation: 0, elevation: 0, type: 'grid_right' },
]

test('garages go side by side and on top of each other', () => {
  const a = at('a', garage(170, 160), 10, 20, 90)
  const beside = poseAgainst(garage(80, 160)[1], toWorld(a, a.ports[3]))
  const above = poseAgainst(garage(170, 80)[0], toWorld(a, a.ports[2]))
  expect(beside).toEqual({ x: 10, y: 190, z: 0, rotation: 90 })
  expect(above).toEqual({ x: 10, y: 20, z: 160, rotation: 90 })
  const { links } = findLinks([a, { id: 'b', ports: garage(80, 160), pose: beside }, { id: 'c', ports: garage(170, 80), pose: above }])
  expect(links).toHaveLength(2)
})

test('a garage never snaps to a track, or below the ground', () => {
  expect(snap(at('g', garage(170, 160), 152, 0), [at('t', straight)], 30)).toBeNull()
  const pose = snap(at('g', garage(170, 160), 2, 0), [at('h', garage(170, 160))], 30)
  expect(pose?.z).toBe(160)
})

test('the grid suits the number of cars', () => {
  expect(gridFor(20, [43.2, 34.2])).toEqual({ columns: 4, rows: 5 })
  expect(gridFor(1, [43.2, 34.2])).toEqual({ columns: 1, rows: 1 })
  for (let n = 1; n <= 200; n++) {
    const g = gridFor(n, [86.2, 34.2])
    expect(g.columns * g.rows).toBeGreaterThanOrEqual(n)
  }
})

test('a tower holds the cars asked for, up to 60', () => {
  expect(towerFor(4)).toEqual({ bays: 1, levels: 4 })
  expect(towerFor(15)).toEqual({ bays: 3, levels: 5 })
  for (let n = 1; n <= 60; n++) {
    const t = towerFor(n)
    expect(t.bays * t.levels).toBeGreaterThanOrEqual(n)
  }
})

test('a gap is only offered to a straight piece when the ends face each other in line', () => {
  const from = toWorld(at('a', straight), straight[1])
  const gap = (x: number, y = 0, turn = 0) => straightGap(from, [toWorld(at('b', straight, x, y, turn), straight[0])], 90, 300)
  expect(gap(283.4)).toBe(133.4)
  expect([gap(200), gap(600), gap(283, 5), gap(283, 0, 10)]).toEqual([null, null, null, null])
})
