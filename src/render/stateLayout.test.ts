import { describe, expect, it } from 'vitest'
import { parse } from '../dsl/parser'
import { deriveLifecycles } from '../dsl/states'
import { drawnStates, layoutLifecycle } from './stateLayout'

const SRC = `sequenceDiagram
  participant Poller
  participant RDS : aws:rds
  Poller->>RDS: Claim @Claim
  State applicants: -> ready
  State applicants: ready -> analysing
  Poller->>RDS: Retry @Retry
  State applicants: analysing -> ready
  State applicants: complete

table applicants @RDS {
  status: enum[ready,analysing,complete,archived] required
}

contract Claim {
  transport: generic-async
}

contract Retry {
  transport: generic-async
}
`

const [lifecycle] = deriveLifecycles(parse(SRC).doc)

describe('lifecycle layout', () => {
  it('draws only the states an arrow touches', () => {
    // `complete` is only required and `archived` only declared — both are
    // listed under the diagram, not drawn as islands in it.
    expect(drawnStates(lifecycle).map((s) => s.name)).toEqual(['ready', 'analysing'])
  })

  it('places every node, the initial dot and every edge, including a cycle', () => {
    const layout = layoutLifecycle(lifecycle)
    expect(layout.nodes.map((n) => n.id)).toEqual(['ready', 'analysing'])
    expect(layout.initial).toBeDefined()
    expect(layout.edges.map((e) => e.id)).toEqual(['*>ready', 'ready>analysing', 'analysing>ready'])
    for (const e of layout.edges) {
      expect(e.path).toMatch(/^M [\d.]+ [\d.]+/)
      expect(Number.isFinite(e.labelX) && Number.isFinite(e.labelY)).toBe(true)
    }
    expect(layout.width).toBeGreaterThan(0)
    expect(layout.height).toBeGreaterThan(0)
  })

  it('keeps nodes inside the reported bounds', () => {
    const layout = layoutLifecycle(lifecycle)
    for (const n of layout.nodes) {
      expect(n.x).toBeGreaterThanOrEqual(0)
      expect(n.y).toBeGreaterThanOrEqual(0)
      expect(n.x + n.w).toBeLessThanOrEqual(layout.width)
      expect(n.y + n.h).toBeLessThanOrEqual(layout.height)
    }
  })
})
