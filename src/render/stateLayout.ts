import dagre from '@dagrejs/dagre'
import type { Lifecycle, LifecycleEdge, LifecycleState } from '../dsl/states'
import { round, toPath, type Point } from './edgeRouting'

/**
 * Geometry for one entity's lifecycle — a small state diagram per card.
 *
 * Ranked top to bottom because the States view usually shares a narrow slot
 * with the schema, and a lifecycle is mostly a chain. Pure, so it is tested
 * without a browser; `StatesView` only draws what this returns.
 */

export const STATE = {
  nodeH: 26,
  padX: 12,
  charW: 6.6,
  /** The filled dot a creation starts from. */
  initialR: 6,
  nodeSep: 22,
  rankSep: 36,
  margin: 14,
  labelH: 14,
  labelCharW: 5.6,
} as const

/** Not a valid state value (`[\w-]+`), so it can never collide with one. */
export const INITIAL_ID = '[*]'

export interface StateNodeLayout {
  id: string
  state: LifecycleState
  x: number
  y: number
  w: number
  h: number
}

export interface StateEdgeLayout {
  id: string
  edge: LifecycleEdge
  path: string
  headX: number
  headY: number
  headAngle: number
  labelX: number
  labelY: number
  labelW: number
}

export interface LifecycleLayout {
  width: number
  height: number
  initial?: { x: number; y: number; r: number }
  nodes: StateNodeLayout[]
  edges: StateEdgeLayout[]
}

/**
 * Only states an edge touches are drawn. A declared value nothing enters, and
 * a guard nothing produces, have no arrows to sit between — they are listed
 * under the diagram instead, where an isolated box would only look like a
 * layout bug.
 */
export function drawnStates(lifecycle: Lifecycle): LifecycleState[] {
  const touched = new Set<string>()
  for (const e of lifecycle.edges) {
    if (e.from) touched.add(e.from)
    touched.add(e.to)
  }
  return lifecycle.states.filter((s) => touched.has(s.name))
}

export function nodeWidth(name: string): number {
  return Math.round(name.length * STATE.charW + STATE.padX * 2)
}

export function labelWidth(label: string): number {
  return label ? Math.round(label.length * STATE.labelCharW + 8) : 0
}

export function layoutLifecycle(lifecycle: Lifecycle): LifecycleLayout {
  const states = drawnStates(lifecycle)
  const hasInitial = lifecycle.edges.some((e) => e.from === null)

  const g = new dagre.graphlib.Graph({ multigraph: false, compound: false })
  g.setGraph({
    rankdir: 'TB',
    nodesep: STATE.nodeSep,
    ranksep: STATE.rankSep,
    edgesep: 12,
    marginx: STATE.margin,
    marginy: STATE.margin,
  })
  g.setDefaultEdgeLabel(() => ({}))

  const d = STATE.initialR * 2
  if (hasInitial) g.setNode(INITIAL_ID, { width: d, height: d })
  for (const s of states) g.setNode(s.name, { width: nodeWidth(s.name), height: STATE.nodeH })
  for (const e of lifecycle.edges) {
    // dagre places the label itself, as a node of its own on the edge, which
    // is what keeps labels off each other without a second pass.
    g.setEdge(e.from ?? INITIAL_ID, e.to, {
      width: labelWidth(e.label),
      height: e.label ? STATE.labelH : 0,
      labelpos: 'c',
    })
  }

  dagre.layout(g)

  const nodes: StateNodeLayout[] = states.map((state) => {
    const laid = g.node(state.name) as { x: number; y: number; width: number; height: number }
    return {
      id: state.name,
      state,
      x: round(laid.x - laid.width / 2),
      y: round(laid.y - laid.height / 2),
      w: laid.width,
      h: laid.height,
    }
  })

  let initial: LifecycleLayout['initial']
  if (hasInitial) {
    const laid = g.node(INITIAL_ID) as { x: number; y: number }
    initial = { x: round(laid.x), y: round(laid.y), r: STATE.initialR }
  }

  const edges: StateEdgeLayout[] = lifecycle.edges.map((edge) => {
    const laid = g.edge(edge.from ?? INITIAL_ID, edge.to) as {
      points: Point[]
      x?: number
      y?: number
    }
    const points = laid.points
    const head = points[points.length - 1]
    const prev = points[points.length - 2] ?? points[0]
    return {
      id: edge.id,
      edge,
      path: toPath(points),
      headX: round(head.x),
      headY: round(head.y),
      headAngle: (Math.atan2(head.y - prev.y, head.x - prev.x) * 180) / Math.PI,
      labelX: round(laid.x ?? (points[0].x + head.x) / 2),
      labelY: round(laid.y ?? (points[0].y + head.y) / 2),
      labelW: labelWidth(edge.label),
    }
  })

  const info = g.graph() as { width?: number; height?: number }
  return {
    width: Math.ceil(info.width ?? 0),
    height: Math.ceil(info.height ?? 0),
    initial,
    nodes,
    edges,
  }
}
