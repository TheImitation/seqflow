import type {
  Block,
  DataModelField,
  DatabaseTable,
  Message,
  Note,
  SequenceDoc,
  StateChange,
} from './ast'
import { messageIsOnUnhappyPath } from './architecture'
import { buildTree, walkPath, type BlockPath, type SeqNode } from './tree'

/**
 * What the data is doing while the sequence runs.
 *
 * A `State` line pins one entity to a value at one point in the sequence. Two
 * projections are derived from those lines, and they answer different
 * questions, so they are built differently:
 *
 * - A **lifecycle** per entity — every state it can be in and every way
 *   between them. Built from the lines themselves, never from a walk: an edge
 *   exists because a line says `a -> b`, not because `b` happens to be written
 *   below `a` in the file. Document order joins separate journeys (an `opt`
 *   for exporting sits after the poller loop), and an edge inferred across
 *   that join would be invented.
 * - A **timeline** for one walk — what every entity holds at each step of the
 *   path playback is on. This one *is* order-dependent, by definition, and is
 *   where a line whose precondition the walk does not meet is shown.
 *
 * Pure, like `outcomes.ts`: the canvas memoises these on the doc.
 */

/* ------------------------------------------------------------------ syntax */

const VALUE = /^[\w-]+$/

/**
 * The part of a `State` line after its colon: `a -> b`, `-> b` or `b`. Returns
 * undefined for anything else, so the parser can say which line it could not
 * read rather than store something half-understood.
 */
export function parseStateBody(entity: string, body: string): StateChange | undefined {
  const text = body.trim()
  const arrow = text.indexOf('->')
  if (arrow < 0) return VALUE.test(text) ? { entity, kind: 'holds', to: text } : undefined

  const from = text.slice(0, arrow).trim()
  const to = text.slice(arrow + 2).trim()
  if (!VALUE.test(to)) return undefined
  if (!from) return { entity, kind: 'creates', to }
  if (!VALUE.test(from)) return undefined
  return { entity, kind: 'moves', from, to }
}

/** The DSL spelling of the part after the colon — what `parseStateBody` reads. */
export function stateBody(state: StateChange): string {
  if (state.kind === 'moves') return `${state.from} -> ${state.to}`
  if (state.kind === 'creates') return `-> ${state.to}`
  return state.to
}

/** How a state line reads on the canvas, in the report, and as a note's text. */
export function formatState(state: StateChange): string {
  if (state.kind === 'moves') return `${state.entity}: ${state.from} → ${state.to}`
  if (state.kind === 'creates') return `${state.entity}: → ${state.to}`
  return `${state.entity}: ${state.to}`
}

/**
 * A state line as plain words, for a tool with no notion of one — Mermaid and
 * PlantUML get it as a note. No colon, which both read as a separator.
 */
export function stateProse(state: StateChange): string {
  if (state.kind === 'moves') return `${state.entity} ${state.from} → ${state.to}`
  if (state.kind === 'creates') return `${state.entity} created as ${state.to}`
  return `${state.entity} must be ${state.to}`
}

/* ---------------------------------------------------------------- entities */

export interface StateEntity {
  /**
   * What the timeline and the lifecycle key on. `applicants` and
   * `applicants.status` are the same thing once the column is found, so a
   * resolved entity is always keyed `table.column`.
   */
  key: string
  table?: DatabaseTable
  /** The column whose values these are. */
  column?: DataModelField
  /** Declared values in declaration order — only when the column is an enum. */
  domain?: string[]
  /** The lane its state is drawn on: the participant that owns the table. */
  participantId?: string
}

/**
 * A bare name means that table's `status` column, because that is the column
 * every lifecycle in practice lives in; any other column is named outright.
 * Nothing is guessed beyond that — a table without a `status` column is a free
 * entity on that table's lane, not a match on its first enum.
 */
export function resolveEntity(doc: SequenceDoc, name: string): StateEntity {
  const dot = name.indexOf('.')
  const tableName = dot >= 0 ? name.slice(0, dot) : name
  const columnName = dot >= 0 ? name.slice(dot + 1) : 'status'

  const table = doc.tables.find((t) => t.name === tableName)
  if (!table) return { key: name }

  const column = table.columns.find((c) => c.name === columnName)
  const participantId =
    table.participantId && doc.participants.some((p) => p.id === table.participantId)
      ? table.participantId
      : undefined
  return {
    key: column ? `${table.name}.${column.name}` : name,
    table,
    column,
    domain: column?.type === 'enum' ? column.enumValues : undefined,
    participantId,
  }
}

function stateNotes(doc: SequenceDoc): (Note & { state: StateChange })[] {
  return doc.notes
    .filter((n): n is Note & { state: StateChange } => !!n.state)
    .sort((a, z) => a.order - z.order)
}

/** Every entity a state line names, in the order the sequence first mentions it. */
export function stateEntities(doc: SequenceDoc): StateEntity[] {
  const seen = new Map<string, StateEntity>()
  for (const note of stateNotes(doc)) {
    const entity = resolveEntity(doc, note.state.entity)
    if (!seen.has(entity.key)) seen.set(entity.key, entity)
  }
  return [...seen.values()]
}

/**
 * What the parser reports about state lines. Only claims the document itself
 * contradicts — a column that is not there, a value the enum does not declare.
 * A name that matches no table at all is a free entity and is fine.
 */
export function stateIssues(doc: SequenceDoc): { line: number; message: string }[] {
  const issues: { line: number; message: string }[] = []
  for (const note of stateNotes(doc)) {
    const { state } = note
    const line = note.sourceLine ?? 0
    const entity = resolveEntity(doc, state.entity)
    const dot = state.entity.indexOf('.')

    if (dot >= 0 && !entity.table) {
      issues.push({
        line,
        message: `State line names "${state.entity}", but there is no table "${state.entity.slice(0, dot)}".`,
      })
      continue
    }
    if (dot >= 0 && !entity.column) {
      issues.push({
        line,
        message: `State line names "${state.entity}", but table "${entity.table!.name}" has no column "${state.entity.slice(dot + 1)}".`,
      })
      continue
    }
    if (!entity.domain) continue

    for (const value of [state.from, state.to]) {
      if (value === undefined || entity.domain.includes(value)) continue
      issues.push({
        line,
        message: `"${value}" is not a value of ${entity.key} — it declares ${entity.domain.join(', ')}.`,
      })
    }
  }
  return issues
}

/** An entity a state can be recorded for, with the values offered for it. */
export interface StateTarget {
  /** What a new line writes: the table name for its `status` column. */
  name: string
  key: string
  values: string[]
}

/**
 * Every table with an enum `status` column, then any other entity a line
 * already names — what the "Record a state" menu and the inspector offer.
 * Values come from the enum where there is one, plus whatever lines use.
 */
export function stateTargets(doc: SequenceDoc): StateTarget[] {
  const out = new Map<string, StateTarget>()
  for (const t of doc.tables) {
    const status = t.columns.find((c) => c.name === 'status' && c.type === 'enum')
    if (status) {
      out.set(`${t.name}.status`, {
        name: t.name,
        key: `${t.name}.status`,
        values: [...(status.enumValues ?? [])],
      })
    }
  }
  for (const note of stateNotes(doc)) {
    const entity = resolveEntity(doc, note.state.entity)
    const target = out.get(entity.key) ?? {
      name: note.state.entity,
      key: entity.key,
      values: [...(entity.domain ?? [])],
    }
    for (const value of [note.state.from, note.state.to]) {
      if (value && !target.values.includes(value)) target.values.push(value)
    }
    out.set(entity.key, target)
  }
  return [...out.values()]
}

/**
 * The state lines already attached to a step: the run straight after it, at
 * the same level. A new line for that step goes below them, so the lines a
 * step already has keep their meaning.
 */
export function trailingStates(doc: SequenceDoc, message: Message): Note[] {
  const out: Note[] = []
  for (let at = message.order + 1; ; at++) {
    const next = doc.notes.find(
      (n) => n.order === at && n.parentBlock === message.parentBlock && n.state,
    )
    if (!next) return out
    out.push(next)
  }
}

/**
 * What an entity holds once the walk reaching `message` has passed it and the
 * state lines already under it — the value a line recorded for that step
 * would be moving *from*.
 */
export function stateAfter(
  doc: SequenceDoc,
  message: Message,
  key: string,
): string | undefined {
  let held: string | undefined
  for (const item of walkPath(buildTree(doc), choiceReaching(doc, message))) {
    if (item.kind === 'message' && item.message.id === message.id) break
    if (item.kind === 'note' && item.note.state) {
      if (resolveEntity(doc, item.note.state.entity).key === key) held = item.note.state.to
    }
  }
  for (const note of trailingStates(doc, message)) {
    if (resolveEntity(doc, note.state!.entity).key === key) held = note.state!.to
  }
  return held
}

/** The line to write for "now it is `to`", given what it held before. */
export function stateChangeTo(entity: string, held: string | undefined, to: string): StateChange {
  if (held === undefined) return { entity, kind: 'creates', to }
  if (held === to) return { entity, kind: 'holds', to }
  return { entity, kind: 'moves', from: held, to }
}

/* ------------------------------------------------------------------- walks */

/**
 * The branch choice that walks through an item: at every `alt` it sits in, the
 * branch it sits in. What a line *follows* is only defined on a path that
 * reaches it, and this is the one path that does without picking anything
 * the line does not depend on.
 */
export function choiceReaching(
  doc: SequenceDoc,
  item: { order: number; parentBlock?: string },
): Record<string, number> {
  const choice: Record<string, number> = {}
  let current = item.parentBlock
  let order = item.order
  const guard = new Set<string>()
  while (current && !guard.has(current)) {
    guard.add(current)
    const block = doc.blocks.find((b) => b.id === current)
    if (!block) break
    if (block.type === 'alt' && block.branches) {
      const index = block.branches.findIndex((b) => order >= b.startOrder && order < b.endOrder)
      if (index >= 0) choice[block.id] = index
    }
    order = block.startOrder
    current = block.parentBlock
  }
  return choice
}

/** One state line, as one walk reaches it. */
export interface StateStep {
  note: Note
  state: StateChange
  key: string
  /** What the walk held before this line; undefined if the entity had not appeared. */
  before?: string
  after: string
  /**
   * The walk does not meet the line's precondition: a `moves` from a state it
   * is not in, a `creates` of something that already exists, a `holds` of a
   * value it does not have. Carries what the walk had instead ('' for nothing).
   *
   * Reported, never "fixed": on a real journey it is a dependency gap, and on
   * a walk that crosses from one journey into another it is the walk's
   * fiction — and only the author can tell those apart.
   */
  drift?: string
  /** The message just before this line on the walk — the step it follows. */
  trigger?: Message
  /** The contracted step this line belongs to — see `causeOf`. */
  cause?: Message
  /** Index of `trigger` among the walk's messages, which is playback's index. -1 if none. */
  stepIndex: number
  blockPath: BlockPath
  isUnhappy: boolean
}

function walkStatesOf(
  doc: SequenceDoc,
  tree: SeqNode[],
  branchChoice: Record<string, number>,
): StateStep[] {
  const current = new Map<string, string>()
  const out: StateStep[] = []
  const walked: Message[] = []

  for (const item of walkPath(tree, branchChoice)) {
    if (item.kind === 'message') {
      walked.push(item.message)
      continue
    }
    const { note } = item
    if (!note.state) continue
    const { state } = note
    const key = resolveEntity(doc, state.entity).key
    const before = current.get(key)

    const expected =
      state.kind === 'moves' ? state.from : state.kind === 'creates' ? undefined : state.to
    const drift = before === expected ? undefined : (before ?? '')

    current.set(key, state.to)
    const trigger = walked.at(-1)
    out.push({
      note,
      state,
      key,
      before,
      after: state.to,
      drift,
      trigger,
      cause: causeOf(walked),
      stepIndex: walked.length - 1,
      blockPath: item.blockPath,
      isUnhappy: messageIsOnUnhappyPath(doc, note),
    })
  }
  return out
}

/**
 * The named step a line belongs to, given the messages walked before it.
 *
 * A line usually sits under the *reply* that confirms a write, and replies
 * rarely carry the contract — the request they answer does. So a reply is
 * traced back to that request, and only when it has no contract does this
 * fall back to the nearest contracted step. Without the trace-back, the line
 * under "Open the progress stream" (the upload's reply) would be credited to
 * the PII scan that happened to run just before it.
 */
export function causeOf(walked: Message[]): Message | undefined {
  const trigger = walked.at(-1)
  if (!trigger) return undefined
  if (trigger.contractRef) return trigger
  if (trigger.style === 'async') {
    for (let i = walked.length - 2; i >= 0; i--) {
      const m = walked[i]
      if (m.from !== trigger.to || m.to !== trigger.from) continue
      if (m.contractRef) return m
      break
    }
  }
  return walked.findLast((m) => m.contractRef)
}

/** Every state line on one walk, in walk order. */
export function walkStates(
  doc: SequenceDoc,
  branchChoice: Record<string, number> = {},
): StateStep[] {
  return walkStatesOf(doc, buildTree(doc), branchChoice)
}

/* ---------------------------------------------------------------- timeline */

export interface TimelineRow {
  /** Lines with no message between them belong to one step, so they share a row. */
  steps: StateStep[]
  trigger?: Message
  cause?: Message
  stepIndex: number
  blockPath: BlockPath
  /** Every entity's value once this row has happened, by entity key. */
  after: Record<string, string | undefined>
}

export interface Timeline {
  /**
   * Columns, in first-mention order over the whole document rather than this
   * walk — so switching path never reorders them under the reader.
   */
  entities: StateEntity[]
  rows: TimelineRow[]
  /** Lines on this walk whose precondition the walk does not meet. */
  drift: number
}

export function stateTimeline(
  doc: SequenceDoc,
  branchChoice: Record<string, number> = {},
): Timeline {
  const entities = stateEntities(doc)
  const steps = walkStates(doc, branchChoice)
  const rows: TimelineRow[] = []
  const held: Record<string, string | undefined> = {}

  for (const step of steps) {
    const last = rows.at(-1)
    held[step.key] = step.after
    // Same step *and* same place: a branch that opens with a state line is a
    // row of its own, under its own branch label, not part of the row above.
    if (last && last.trigger === step.trigger && samePlace(last.blockPath, step.blockPath)) {
      last.steps.push(step)
      last.after = { ...held }
      continue
    }
    rows.push({
      steps: [step],
      trigger: step.trigger,
      cause: step.cause,
      stepIndex: step.stepIndex,
      blockPath: step.blockPath,
      after: { ...held },
    })
  }

  return { entities, rows, drift: steps.filter((s) => s.drift !== undefined).length }
}

function samePlace(a: BlockPath, z: BlockPath): boolean {
  return (
    a.length === z.length &&
    a.every((p, i) => p.block.id === z[i].block.id && p.branch.index === z[i].branch.index)
  )
}

/**
 * The row playback is at: the last one whose step has been reached. -1 before
 * the walk reaches any, or when playback is not running.
 */
export function rowAtStep(timeline: Timeline, playbackIndex: number): number {
  if (playbackIndex < 0) return -1
  let at = -1
  timeline.rows.forEach((row, i) => {
    if (row.stepIndex <= playbackIndex) at = i
  })
  return at
}

/* --------------------------------------------------------------- lifecycle */

export interface LifecycleLine {
  note: Note
  trigger?: Message
  cause?: Message
  isUnhappy: boolean
}

export interface LifecycleEdge {
  /** `from>to`, with `*` for a creation. Stable across reparses. */
  id: string
  /** Null for a creation — the edge out of the initial pseudo-state. */
  from: string | null
  to: string
  lines: LifecycleLine[]
  /** Every line drawing it is on a failure branch. */
  isUnhappy: boolean
  /** Short enough for an edge: the contract names it follows, else the step. */
  label: string
}

export interface LifecycleState {
  name: string
  /** In the column's enum. */
  declared: boolean
  /** Some line creates it or moves into it. */
  entered: boolean
  /** Some line creates it. */
  initial: boolean
  /** Entered, and no line moves out of it. */
  final: boolean
  /** Entered only ever on failure branches. */
  failure: boolean
  /**
   * Some line needs the entity to be here first — the `from` of a move, or a
   * `holds`. These are the dependencies: a step that cannot run until the data
   * is in this state.
   */
  requiredBy: LifecycleLine[]
}

export interface Lifecycle {
  entity: StateEntity
  /** Declared values first, in declaration order, then anything else a line names. */
  states: LifecycleState[]
  edges: LifecycleEdge[]
  /** Declared, and nothing ever enters them. */
  unreached: string[]
  /** Required by some line, and nothing ever enters them — a dependency nothing satisfies. */
  unmet: string[]
}

export function deriveLifecycles(doc: SequenceDoc): Lifecycle[] {
  const tree = buildTree(doc)
  const notes = stateNotes(doc)

  // One walk per distinct reaching choice; most lines share one.
  const walks = new Map<string, StateStep[]>()
  const reach = (note: Note): StateStep | undefined => {
    const choice = choiceReaching(doc, note)
    const key = JSON.stringify(Object.entries(choice).sort())
    let steps = walks.get(key)
    if (!steps) {
      steps = walkStatesOf(doc, tree, choice)
      walks.set(key, steps)
    }
    return steps.find((s) => s.note.id === note.id)
  }

  const byKey = new Map<string, { entity: StateEntity; lines: { note: Note; state: StateChange; line: LifecycleLine }[] }>()
  for (const note of notes) {
    const entity = resolveEntity(doc, note.state.entity)
    const step = reach(note)
    const line: LifecycleLine = {
      note,
      trigger: step?.trigger,
      cause: step?.cause,
      isUnhappy: messageIsOnUnhappyPath(doc, note),
    }
    const group = byKey.get(entity.key)
    if (group) group.lines.push({ note, state: note.state, line })
    else byKey.set(entity.key, { entity, lines: [{ note, state: note.state, line }] })
  }

  return [...byKey.values()].map(({ entity, lines }) => {
    const edges = new Map<string, LifecycleEdge>()
    const required = new Map<string, LifecycleLine[]>()
    const mentioned: string[] = []
    const mention = (value: string) => {
      if (!mentioned.includes(value)) mentioned.push(value)
    }

    for (const { state, line } of lines) {
      mention(state.to)
      if (state.kind === 'holds') {
        required.set(state.to, [...(required.get(state.to) ?? []), line])
        continue
      }
      const from = state.kind === 'moves' ? state.from! : null
      if (from !== null) {
        mention(from)
        required.set(from, [...(required.get(from) ?? []), line])
      }
      // A move to where it already is changes nothing worth an arrow.
      if (from === state.to) continue
      const id = `${from ?? '*'}>${state.to}`
      const edge = edges.get(id)
      if (edge) edge.lines.push(line)
      else edges.set(id, { id, from, to: state.to, lines: [line], isUnhappy: false, label: '' })
    }

    for (const edge of edges.values()) {
      edge.isUnhappy = edge.lines.every((l) => l.isUnhappy)
      edge.label = edgeLabel(edge.lines)
    }

    const domain = entity.domain ?? []
    const names = [...domain, ...mentioned.filter((v) => !domain.includes(v))]
    const edgeList = [...edges.values()]
    const states: LifecycleState[] = names.map((name) => {
      const into = edgeList.filter((e) => e.to === name)
      const out = edgeList.filter((e) => e.from === name)
      const entered = into.length > 0
      return {
        name,
        declared: domain.includes(name),
        entered,
        initial: into.some((e) => e.from === null),
        final: entered && out.length === 0,
        failure: entered && into.every((e) => e.isUnhappy),
        requiredBy: required.get(name) ?? [],
      }
    })

    return {
      entity,
      states,
      edges: edgeList,
      unreached: states.filter((s) => s.declared && !s.entered).map((s) => s.name),
      unmet: states.filter((s) => s.requiredBy.length && !s.entered).map((s) => s.name),
    }
  })
}

function edgeLabel(lines: LifecycleLine[]): string {
  const names: string[] = []
  for (const line of lines) {
    const name = line.cause?.contractRef ?? shortStep(line.trigger?.label)
    if (name && !names.includes(name)) names.push(name)
  }
  return names.join(' · ')
}

/** A step label cut down to something an edge can carry. */
export function shortStep(label: string | undefined, max = 26): string {
  if (!label) return ''
  const bare = label.replace(/^\(\d+\)\s*/, '')
  return bare.length <= max ? bare : `${bare.slice(0, max - 1)}…`
}

/** "(9) Flag the whole…" → "9", for a compact step reference. */
export function stepNumber(message: Message | undefined): string | undefined {
  return message ? /^\((\d+)\)/.exec(message.label)?.[1] : undefined
}

/**
 * Where a step sits: each enclosing block, outermost first — the branch taken
 * for an `alt`, the block's own label for a `loop` or `opt`. An `opt` has to be
 * named, because playback walks every one of them, failure journeys included,
 * and a row inside one must not read as the main flow.
 */
export function blockTrail(path: BlockPath): { label: string; isUnhappy: boolean }[] {
  return path
    .map(({ block, branch }: { block: Block; branch: BlockPath[number]['branch'] }) => ({
      label: block.type === 'alt' ? branch.label : branch.label || block.label,
      isUnhappy: !!(branch.isUnhappy || block.isUnhappy),
    }))
    .filter((step) => step.label)
}

/**
 * The branches a walk takes away from the default, in walk order — what the
 * timeline names its path by. Empty means the happy path: every `alt` on its
 * first branch.
 */
export function walkedDetours(
  doc: SequenceDoc,
  branchChoice: Record<string, number>,
): { label: string; isUnhappy: boolean }[] {
  // Read off the tree rather than the walk, because a chosen branch with
  // nothing in it is still a choice — the walk simply has no item to show it.
  const out: { label: string; isUnhappy: boolean }[] = []
  const visit = (nodes: SeqNode[]) => {
    for (const node of nodes) {
      if (node.kind !== 'block') continue
      if (node.block.type !== 'alt') {
        for (const branch of node.branches) visit(branch.children)
        continue
      }
      const pick = Math.min(Math.max(branchChoice[node.block.id] ?? 0, 0), node.branches.length - 1)
      const branch = node.branches[pick]
      if (!branch) continue
      if (pick > 0) {
        out.push({ label: branch.label || `branch ${pick + 1}`, isUnhappy: !!branch.isUnhappy })
      }
      visit(branch.children)
    }
  }
  visit(buildTree(doc))
  return out
}
