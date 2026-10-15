import { useEffect, useMemo, useRef, useState } from 'react'
import type { Message } from '../dsl/ast'
import {
  blockTrail,
  deriveLifecycles,
  rowAtStep,
  shortStep,
  stateTimeline,
  stepNumber,
  walkedDetours,
  type Lifecycle,
  type LifecycleEdge,
  type LifecycleLine,
  type LifecycleState,
  type StateEntity,
  type StateStep,
  type Timeline,
  type TimelineRow,
} from '../dsl/states'
import { ContextMenu } from '../components/ContextMenu'
import { useContextMenu, type MenuSection } from '../components/useContextMenu'
import { noteMenu, type MenuDeps } from '../components/menus'
import { useStore } from '../state/store'
import { layoutLifecycle, STATE } from './stateLayout'

/**
 * Derived from `State` lines and nothing else — the same rule as the schema
 * view. Two readings of the same lines:
 *
 * - **Lifecycles**: per entity, every state and every way between them.
 *   Independent of playback; it is a property of the design.
 * - **Timeline**: what every entity holds at each step of the path playback
 *   is walking, so it follows the Outcomes picker and the lit-up arrow.
 *
 * Clicking anything selects the `State` line behind it, which moves the
 * editor to that line and opens it in the inspector — this view never edits
 * by click. Right-clicking anything that names a line opens that line's menu
 * (inspect it, select its step, move or delete it); elsewhere, the mode. Every
 * pickable element carries its line in `data-note`, read by one handler.
 */

type Mode = 'lifecycles' | 'timeline'

const MODE_KEY = 'seqflow.states.mode'

function readMode(): Mode {
  try {
    return localStorage.getItem(MODE_KEY) === 'timeline' ? 'timeline' : 'lifecycles'
  } catch {
    return 'lifecycles'
  }
}

function writeMode(mode: Mode): void {
  try {
    localStorage.setItem(MODE_KEY, mode)
  } catch {
    /* private mode — the choice just won't survive a reload */
  }
}

/** How a state reads at a glance, from where it sits in its own lifecycle. */
type Tone = 'failure' | 'final' | 'live' | 'unmet'

function toneOf(state: LifecycleState | undefined): Tone {
  if (!state || !state.entered) return state ? 'unmet' : 'live'
  if (state.failure) return 'failure'
  if (state.final) return 'final'
  return 'live'
}

type ToneMap = Map<string, Map<string, Tone>>

export function StatesView({
  style,
  menuDeps,
}: {
  style?: React.CSSProperties
  menuDeps: MenuDeps
}) {
  const doc = useStore((s) => s.doc)
  const branchChoice = useStore((s) => s.playback.branchChoice)
  const playbackIndex = useStore((s) => s.playback.index)
  const selection = useStore((s) => s.selection)
  const select = useStore((s) => s.select)
  const [mode, setModeState] = useState<Mode>(readMode)
  const ctx = useContextMenu()

  const setMode = (next: Mode) => {
    setModeState(next)
    writeMode(next)
  }

  const lifecycles = useMemo(() => deriveLifecycles(doc), [doc])
  const timeline = useMemo(() => stateTimeline(doc, branchChoice), [doc, branchChoice])
  const detours = useMemo(() => walkedDetours(doc, branchChoice), [doc, branchChoice])
  const tones = useMemo<ToneMap>(
    () =>
      new Map(
        lifecycles.map((l) => [l.entity.key, new Map(l.states.map((s) => [s.name, toneOf(s)]))]),
      ),
    [lifecycles],
  )

  const selectedNote = selection?.type === 'note' ? selection.id : undefined
  const selectNote = (id: string) => select({ type: 'note', id })
  const gaps = lifecycles.reduce((n, l) => n + l.unreached.length + l.unmet.length, 0)

  const modeSection: MenuSection = {
    label: 'Show',
    items: [
      { id: 'lifecycles', label: 'Lifecycles', checked: mode === 'lifecycles', onSelect: () => setMode('lifecycles') },
      { id: 'timeline', label: 'Timeline', checked: mode === 'timeline', onSelect: () => setMode('timeline') },
    ],
  }

  const onMenu = (e: React.MouseEvent) => {
    const note = (e.target as Element).closest<HTMLElement | SVGElement>('[data-note]')?.dataset.note
    if (note) {
      select({ type: 'note', id: note })
      ctx.open(e, noteMenu(menuDeps, note, { here: 'states' }))
    } else {
      ctx.open(e, [modeSection])
    }
  }

  const head = (
    <div className="pane-head" data-head="states">
      <span className="pane-title">States</span>
      <div className="pane-tools seg" role="group" aria-label="States view">
        <button
          className={`btn ghost sm${mode === 'lifecycles' ? ' active' : ''}`}
          onClick={() => setMode('lifecycles')}
          title="Every state each entity can be in, and how it moves between them"
        >
          Lifecycles
        </button>
        <button
          className={`btn ghost sm${mode === 'timeline' ? ' active' : ''}`}
          onClick={() => setMode('timeline')}
          title="What each entity holds at every step of the path playback is walking"
        >
          Timeline
        </button>
      </div>
      <span className="spacer" />
      {lifecycles.length > 0 && (
        <span
          className="pane-sub"
          title={
            gaps
              ? 'States declared but never reached, plus states a step needs that nothing produces'
              : undefined
          }
        >
          {lifecycles.length} {lifecycles.length === 1 ? 'entity' : 'entities'}
          {gaps ? ` · ${gaps} ${gaps === 1 ? 'gap' : 'gaps'}` : ''}
        </span>
      )}
    </div>
  )

  if (!lifecycles.length) {
    return (
      <section className="pane" style={style}>
        {head}
        <div className="pane-body">
          <div className="empty-state">
            <strong>No state lines yet</strong>
            Write <code>State applicants: processing -&gt; ready_for_analysis</code> after a
            step, or right-click an arrow and choose <em>Record a state after</em>. Each
            entity's lifecycle, and its state at every step, appear here.
          </div>
        </div>
      </section>
    )
  }

  return (
    <section className="pane" style={style}>
      {head}
      <div className={`pane-body states-body ${mode}`} onContextMenu={onMenu}>
        {mode === 'lifecycles' ? (
          <div className="lifecycle-grid">
            {lifecycles.map((l) => (
              <LifecycleCard
                key={l.entity.key}
                lifecycle={l}
                selectedNote={selectedNote}
                onSelect={selectNote}
              />
            ))}
          </div>
        ) : (
          <TimelineTable
            timeline={timeline}
            tones={tones}
            detours={detours}
            current={rowAtStep(timeline, playbackIndex)}
            selectedNote={selectedNote}
            onSelect={selectNote}
          />
        )}
      </div>
      {ctx.menu && <ContextMenu menu={ctx.menu} onClose={ctx.close} />}
    </section>
  )
}

/* -------------------------------------------------------------- lifecycle */

function LifecycleCard({
  lifecycle,
  selectedNote,
  onSelect,
}: {
  lifecycle: Lifecycle
  selectedNote?: string
  onSelect: (noteId: string) => void
}) {
  const layout = useMemo(() => layoutLifecycle(lifecycle), [lifecycle])
  const { entity } = lifecycle

  const selectedEdge = lifecycle.edges.find((e) => e.lines.some((l) => l.note.id === selectedNote))
  const guards = lifecycle.states.flatMap((state) =>
    state.requiredBy
      .filter((line) => line.note.state?.kind === 'holds')
      .map((line) => ({ state, line })),
  )
  const unmet = lifecycle.states.filter((s) => lifecycle.unmet.includes(s.name))
  // A declared value a step also needs is already listed as unmet, which says more.
  const unreached = lifecycle.unreached.filter((name) => !lifecycle.unmet.includes(name))

  /** The line a click on a state means: the first way in, else the first that needs it. */
  const lineFor = (name: string): string | undefined =>
    lifecycle.edges.find((e) => e.to === name)?.lines[0]?.note.id ??
    lifecycle.states.find((s) => s.name === name)?.requiredBy[0]?.note.id

  return (
    <article className="lifecycle">
      <header>
        <span className="entity" title={entity.column ? `${entity.key} column` : 'Not a table column'}>
          {entity.key}
        </span>
        {entity.participantId && <span className="owner">@{entity.participantId}</span>}
        <span className="spacer" />
        <span className="counts">
          {layout.nodes.length} {layout.nodes.length === 1 ? 'state' : 'states'} ·{' '}
          {lifecycle.edges.length} {lifecycle.edges.length === 1 ? 'move' : 'moves'}
        </span>
      </header>

      {layout.nodes.length > 0 ? (
        <svg
          className="lifecycle-svg"
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          role="img"
          aria-label={`${entity.key} lifecycle`}
        >
          {layout.edges.map((e) => (
            <g
              key={e.id}
              className={`state-edge${e.edge.isUnhappy ? ' unhappy' : ''}${
                selectedEdge?.id === e.id ? ' selected' : ''
              }`}
              onClick={() => onSelect(e.edge.lines[0].note.id)}
              data-note={e.edge.lines[0].note.id}
            >
              <path className="line" d={e.path} />
              <polygon
                className="head"
                points="0,0 -7,-3.5 -7,3.5"
                transform={`translate(${e.headX} ${e.headY}) rotate(${e.headAngle})`}
              />
              <path className="hit" d={e.path}>
                <title>{edgeTitle(e.edge)}</title>
              </path>
              {e.edge.label && (
                <g className="label">
                  <rect
                    x={e.labelX - e.labelW / 2}
                    y={e.labelY - STATE.labelH / 2}
                    width={e.labelW}
                    height={STATE.labelH}
                    rx={3}
                  />
                  <text x={e.labelX} y={e.labelY + 3.5} textAnchor="middle">
                    {e.edge.label}
                  </text>
                  <title>{edgeTitle(e.edge)}</title>
                </g>
              )}
            </g>
          ))}

          {layout.initial && (
            <circle
              className="state-initial"
              cx={layout.initial.x}
              cy={layout.initial.y}
              r={layout.initial.r}
            >
              <title>Created</title>
            </circle>
          )}

          {layout.nodes.map((n) => {
            const tone = toneOf(n.state)
            const target = lineFor(n.id)
            const selected = !!selectedEdge && selectedEdge.to === n.id
            return (
              <g
                key={n.id}
                className={`state-node ${tone}${n.state.declared ? '' : ' undeclared'}${
                  selected ? ' selected' : ''
                }`}
                onClick={() => target && onSelect(target)}
                data-note={target}
              >
                <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={n.h / 2} />
                {n.state.final && (
                  <rect
                    className="ring"
                    x={n.x + 2.5}
                    y={n.y + 2.5}
                    width={n.w - 5}
                    height={n.h - 5}
                    rx={(n.h - 5) / 2}
                  />
                )}
                <text x={n.x + n.w / 2} y={n.y + n.h / 2 + 4} textAnchor="middle">
                  {n.id}
                </text>
                <title>{stateTitle(n.state, entity)}</title>
              </g>
            )
          })}
        </svg>
      ) : (
        <p className="lifecycle-none">No line moves this entity — only what it must be.</p>
      )}

      {(guards.length > 0 || unmet.length > 0 || unreached.length > 0) && (
        <dl className="lifecycle-notes">
          {guards.length > 0 && (
            <>
              <dt title="A step that relies on the entity being in this state">Required by</dt>
              <dd>
                {guards.map(({ state, line }) => (
                  <button
                    key={line.note.id}
                    className={`need${line.note.id === selectedNote ? ' selected' : ''}`}
                    onClick={() => onSelect(line.note.id)}
                    data-note={line.note.id}
                    title={line.trigger?.label}
                  >
                    <span className={`state-chip ${toneOf(state)}`}>{state.name}</span>
                    <span className="by">{stepRef(line)}</span>
                  </button>
                ))}
              </dd>
            </>
          )}
          {unmet.length > 0 && (
            <>
              <dt
                className="gap"
                title="A step needs the entity in this state, and no line ever moves it there"
              >
                Needed, never produced
              </dt>
              <dd>
                {unmet.map((state) => (
                  <button
                    key={state.name}
                    className="need"
                    onClick={() => onSelect(state.requiredBy[0].note.id)}
                    data-note={state.requiredBy[0].note.id}
                  >
                    <span className="state-chip unmet">{state.name}</span>
                    <span className="by">{[...new Set(state.requiredBy.map(stepRef))].join(', ')}</span>
                  </button>
                ))}
              </dd>
            </>
          )}
          {unreached.length > 0 && (
            <>
              <dt className="gap" title="In the column's enum, and no line ever moves the entity there">
                Declared, never reached
              </dt>
              <dd>
                {unreached.map((name) => (
                  <span key={name} className="state-chip unmet">
                    {name}
                  </span>
                ))}
              </dd>
            </>
          )}
        </dl>
      )}
    </article>
  )
}

function stepRef(line: LifecycleLine): string {
  const name = line.cause?.contractRef ?? shortStep(line.trigger?.label)
  const num = stepNumber(line.cause)
  return num ? `${name} (${num})` : name || 'the start'
}

function edgeTitle(edge: LifecycleEdge): string {
  const head = `${edge.from ?? 'created'} → ${edge.to}${edge.isUnhappy ? ' — failure path' : ''}`
  const lines = edge.lines.map((l) => `after: ${l.trigger?.label ?? 'the start'}`)
  return [head, ...lines].join('\n')
}

function stateTitle(state: LifecycleState, entity: StateEntity): string {
  const parts = [state.name]
  if (!state.declared && entity.domain) parts.push(`not declared on ${entity.key}`)
  if (state.initial) parts.push('created here')
  if (state.failure) parts.push('reached only on failure paths')
  else if (state.final) parts.push('nothing moves it on')
  if (!state.entered) parts.push('nothing moves it here')
  if (state.requiredBy.length) {
    parts.push(`needed by ${[...new Set(state.requiredBy.map(stepRef))].join(', ')}`)
  }
  return parts.join(' — ')
}

/* --------------------------------------------------------------- timeline */

function TimelineTable({
  timeline,
  tones,
  detours,
  current,
  selectedNote,
  onSelect,
}: {
  timeline: Timeline
  tones: ToneMap
  detours: { label: string; isUnhappy: boolean }[]
  current: number
  selectedNote?: string
  onSelect: (noteId: string) => void
}) {
  const currentRef = useRef<HTMLTableRowElement | null>(null)
  useEffect(() => {
    currentRef.current?.scrollIntoView({ block: 'nearest' })
  }, [current])

  // The path bar sits outside the scroller, so it stays put while a wide
  // table scrolls sideways under it.
  return (
    <>
      <div className="timeline-path">
        <span className="lead">Path</span>
        {detours.length ? (
          detours.map((d, i) => (
            <span key={i} className={`detour${d.isUnhappy ? ' unhappy' : ''}`}>
              {d.label}
            </span>
          ))
        ) : (
          <span className="detour">happy path</span>
        )}
        <span className="hint">— pick another under Outcomes</span>
        <span className="spacer" />
        {timeline.drift > 0 && (
          <span
            className="drift-count"
            title="Lines whose starting state this path never produces. On a real journey that is a missing dependency; where the path runs from one journey into the next, it is the walk, not the design."
          >
            ≠ {timeline.drift} not met on this path
          </span>
        )}
      </div>

      {timeline.rows.length === 0 ? (
        <p className="lifecycle-none">This path passes no state lines.</p>
      ) : (
        <div className="state-timeline">
          <table>
            <thead>
              <tr>
                <th className="step">Step</th>
                {timeline.entities.map((e) => (
                  <th key={e.key} title={e.key}>
                    {shortKey(e)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {timeline.rows.map((row, i) => {
                const selected = row.steps.some((s) => s.note.id === selectedNote)
                return (
                  <tr
                    key={row.steps[0].note.id}
                    ref={i === current ? currentRef : undefined}
                    className={`${i === current ? 'current' : ''}${selected ? ' selected' : ''}${
                      row.steps.some((s) => s.isUnhappy) ? ' unhappy' : ''
                    }`}
                  >
                    <th
                      scope="row"
                      className="step"
                      onClick={() => onSelect(row.steps[0].note.id)}
                      data-note={row.steps[0].note.id}
                    >
                      <StepLabel row={row} />
                    </th>
                    {timeline.entities.map((e) => (
                      <td key={e.key}>
                        <Cell
                          row={row}
                          entityKey={e.key}
                          tone={tonesFor(tones, e.key, row.after[e.key])}
                          onSelect={onSelect}
                        />
                      </td>
                    ))}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

function StepLabel({ row }: { row: TimelineRow }) {
  const num = stepNumber(row.cause)
  const trail = blockTrail(row.blockPath)
  // The reply a line follows is often unnumbered; the contract it belongs to
  // names the step, so it is shown alongside whenever the two differ.
  const differs = row.cause && row.cause !== row.trigger
  return (
    <>
      <span className="what">
        {num && <span className="num">{num}</span>}
        {label(row.trigger)}
        {differs && row.cause?.contractRef && <span className="via">{row.cause.contractRef}</span>}
      </span>
      {trail.length > 0 && (
        <span className="trail" title={trail.map((t) => t.label).join(' › ')}>
          {trail.map((t, i) => (
            <span key={i} className={t.isUnhappy ? 'unhappy' : undefined}>
              {i > 0 && ' › '}
              {t.label}
            </span>
          ))}
        </span>
      )}
    </>
  )
}

function label(message: Message | undefined): string {
  return message ? message.label.replace(/^\(\d+\)\s*/, '') : 'Before any step'
}

function Cell({
  row,
  entityKey,
  tone,
  onSelect,
}: {
  row: TimelineRow
  entityKey: string
  tone: Tone
  onSelect: (noteId: string) => void
}) {
  // Two lines on one entity in one row is legal; the later one is what holds.
  const step = row.steps.filter((s) => s.key === entityKey).at(-1)
  const value = row.after[entityKey]
  if (step) {
    return (
      <button
        className={`state-chip ${tone} ${step.state.kind}${step.drift !== undefined ? ' drift' : ''}`}
        onClick={() => onSelect(step.note.id)}
        data-note={step.note.id}
        title={cellTitle(step)}
      >
        {step.state.kind === 'holds' && <span className="mark">needs</span>}
        {value}
        {step.drift !== undefined && <span className="mark">≠</span>}
      </button>
    )
  }
  if (value === undefined) return null
  return <span className={`state-carry ${tone}`} title={`${value} — unchanged`} />
}

function cellTitle(step: StateStep): string {
  const what =
    step.state.kind === 'holds'
      ? `needs ${step.state.to} here`
      : step.state.kind === 'creates'
        ? `created as ${step.state.to}`
        : `${step.state.from} → ${step.state.to}`
  if (step.drift === undefined) return what
  const had = step.drift ? `has ${step.drift}` : 'has nothing yet'
  return `${what}\nThis path ${had} at this point.`
}

function tonesFor(tones: ToneMap, key: string, value: string | undefined): Tone {
  return (value && tones.get(key)?.get(value)) || 'live'
}

/** `applicants` rather than `applicants.status` — the column every lifecycle defaults to. */
function shortKey(entity: StateEntity): string {
  return entity.table && entity.column?.name === 'status' ? entity.table.name : entity.key
}
