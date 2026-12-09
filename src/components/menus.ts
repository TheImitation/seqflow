import {
  contractByName,
  CRUD_OPS,
  KIND_GROUPS,
  type Block,
  type CrudOp,
  type Message,
  type MessageStyle,
  type ParticipantKind,
  type SequenceDoc,
} from '../dsl/ast'
import {
  addBranch,
  changeBlockType,
  duplicateMessage,
  insertMessage,
  insertNote,
  moveParticipant,
  moveStep,
  removeBlock,
  removeMessage,
  removeNote,
  removeParticipant,
  reverseMessage,
  wrapInBlock,
  type WrapResult,
} from '../dsl/edit'
import { trailingAnnotations } from '../dsl/crud'
import { messageLine, noteLine } from '../dsl/serializer'
import { shortStep, stateAfter, stateChangeTo, stateTargets, trailingStates } from '../dsl/states'
import { buildTree, siblingRun, type SiblingRun } from '../dsl/tree'
import { draftContract } from '../contracts/contractStore'
import { KIND_LABEL } from '../render/aws-icons/labels'
import type { ViewKind } from '../state/docId'
import type { Selection } from '../state/store'
import type { MenuSection } from './useContextMenu'

/**
 * Everything a menu needs from the app. Menus are pure builders — they read the
 * doc and return the items; only `onSelect` touches state.
 */
export interface MenuDeps {
  doc: SequenceDoc
  mutate: (fn: (draft: SequenceDoc) => void, after?: (doc: SequenceDoc) => void) => void
  select: (selection: Selection | null) => void
  toast: (message: string) => void
  /** Opens the "Suggest unhappy paths" dialog for a message. */
  suggestFor: (messageId: string) => void
  playFrom: (messageId: string) => void
  setBranchChoice: (blockId: string, branchIndex: number) => void
  /** The shift-click range, when one is active and legal. */
  range: (SiblingRun & { anchorId: string }) | null
  copy: (text: string, what: string) => void
  /**
   * Bring a view of the open project forward if it has a tab, and say whether
   * it did. Never opens or closes one — views open from the explorer only.
   */
  revealView: (view: ViewKind) => boolean
  /**
   * Select something and bring the inspector forward to show it — opening the
   * inspector if it is closed. Unlike a view, a tool may be opened from here:
   * it is not a file, so the explorer cannot be its way in.
   */
  inspect: (selection: Selection) => void
}

/** The first row of every entity menu: look at this in the inspector. */
function inspectItem(deps: MenuDeps, selection: Selection) {
  return { id: 'inspect', label: 'Inspect', onSelect: () => deps.inspect(selection) }
}

const STYLES: { value: MessageStyle; label: string; arrow: string }[] = [
  { value: 'sync', label: 'Sync call', arrow: '->>' },
  { value: 'async', label: 'Async / reply', arrow: '-->>' },
  { value: 'fireAndForget', label: 'Fire and forget', arrow: '-x' },
]

const BLOCK_TYPES: { value: Block['type']; label: string }[] = [
  { value: 'loop', label: 'loop' },
  { value: 'alt', label: 'alt' },
  { value: 'opt', label: 'opt' },
]

/* ------------------------------------------------------------------ arrow */

export function arrowMenu(deps: MenuDeps, message: Message): MenuSection[] {
  const { doc, mutate, select, toast } = deps
  const contract = contractByName(doc, message.contractRef)

  return [
    {
      items: [
        inspectItem(deps, { type: 'message', id: message.id }),
        {
          id: 'suggest',
          label: 'Suggest unhappy paths…',
          hint: contract ? `@${contract.name}` : undefined,
          onSelect: () => deps.suggestFor(message.id),
        },
      ],
    },
    {
      label: 'Structure',
      items: [
        wrapItem(deps, message),
        {
          id: 'reply',
          label: 'Add reply',
          disabled: message.from === message.to,
          onSelect: () =>
            mutate((d) => {
              insertMessage(d, message.order + 1, {
                from: message.to,
                to: message.from,
                label: 'response',
                style: 'async',
                parentBlock: message.parentBlock,
              })
            }),
        },
        {
          id: 'duplicate',
          label: 'Duplicate',
          onSelect: () => mutate((d) => void duplicateMessage(d, message.id)),
        },
        {
          id: 'reverse',
          label: 'Reverse direction',
          hint: `${message.to} → ${message.from}`,
          disabled: message.from === message.to,
          onSelect: () => mutate((d) => void reverseMessage(d, message.id)),
        },
        {
          id: 'move-up',
          label: 'Move earlier',
          onSelect: () => mutate((d) => void moveStep(d, message.id, -1)),
        },
        {
          id: 'move-down',
          label: 'Move later',
          onSelect: () => mutate((d) => void moveStep(d, message.id, 1)),
        },
      ],
    },
    {
      items: [recordStateItem(deps, message), recordDataItem(deps, message)],
    },
    {
      label: 'Style',
      items: [
        {
          id: 'style',
          label: 'Arrow style',
          hint: STYLES.find((s) => s.value === message.style)?.arrow,
          items: STYLES.map((s) => ({
            id: `style-${s.value}`,
            label: s.label,
            hint: s.arrow,
            checked: message.style === s.value,
            onSelect: () =>
              mutate((d) => {
                const m = d.messages.find((x) => x.id === message.id)
                if (m) m.style = s.value
              }),
          })),
        },
        {
          id: 'contract',
          label: 'Contract',
          hint: contract?.name ?? 'none',
          items: [
            {
              id: 'contract-none',
              label: 'Detach',
              checked: !message.contractRef,
              disabled: !message.contractRef,
              onSelect: () =>
                mutate((d) => {
                  const m = d.messages.find((x) => x.id === message.id)
                  if (m) m.contractRef = undefined
                }),
            },
            ...doc.contracts.map((c) => ({
              id: `contract-${c.name}`,
              label: c.name,
              hint: c.transport === 'http' ? (c.method ?? 'HTTP') : c.transport,
              checked: message.contractRef === c.name,
              onSelect: () =>
                mutate((d) => {
                  const m = d.messages.find((x) => x.id === message.id)
                  if (m) m.contractRef = c.name
                }),
            })),
            {
              id: 'contract-new',
              label: 'New contract from this interaction…',
              onSelect: () => {
                mutate((d) => {
                  const created = draftContract(d, message)
                  d.contracts.push(created)
                  const m = d.messages.find((x) => x.id === message.id)
                  if (m) m.contractRef = created.name
                })
                select({ type: 'message', id: message.id })
              },
            },
          ],
        },
      ],
    },
    {
      label: 'Playback',
      items: [
        {
          id: 'play-from',
          label: 'Play from here',
          onSelect: () => deps.playFrom(message.id),
        },
      ],
    },
    {
      items: [
        {
          id: 'copy',
          label: 'Copy DSL line',
          hint: message.sourceLine ? `L${message.sourceLine}` : undefined,
          onSelect: () => deps.copy(messageLine(message), 'DSL line'),
        },
        {
          id: 'delete',
          label: 'Delete interaction',
          danger: true,
          onSelect: () => {
            mutate((d) => removeMessage(d, message.id))
            select(null)
            toast(`Deleted "${message.label}"`)
          },
        },
      ],
    },
  ]
}

/**
 * Pin an entity to a value straight after this step. Which of the three line
 * forms gets written follows from what the walk reaching this arrow already
 * has: nothing yet is a creation, the same value is a precondition, anything
 * else is a move from it — so the menu never asks for the form.
 */
function recordStateItem(deps: MenuDeps, message: Message) {
  const { doc, mutate, select } = deps
  const targets = stateTargets(doc).filter((t) => t.values.length)
  // Below any lines the step already has, so theirs still apply first.
  const at = message.order + 1 + trailingStates(doc, message).length

  return {
    id: 'record-state',
    label: 'Record a state after',
    hint: targets.length ? undefined : 'no status columns',
    disabled: !targets.length,
    items: targets.map((target) => {
      const held = stateAfter(doc, message, target.key)
      return {
        id: `state-${target.key}`,
        label: target.name,
        hint: held ? `is ${held}` : undefined,
        items: target.values.map((value) => ({
          id: `state-${target.key}-${value}`,
          label: value,
          checked: value === held,
          hint: held === undefined ? 'created' : value === held ? 'requires' : `from ${held}`,
          onSelect: () =>
            mutate(
              (d) =>
                void insertNote(d, at, {
                  over: [],
                  text: '',
                  placement: 'over',
                  parentBlock: message.parentBlock,
                  state: stateChangeTo(target.name, held, value),
                }),
              (fresh) => {
                const created = fresh.notes.find((n) => n.order === at)
                if (created) select({ type: 'note', id: created.id })
              },
            ),
        })),
      }
    }),
  }
}

/**
 * Say what this step does to a table. A table the step already has a line for
 * is edited in place — the operation toggles on that line, and the last one
 * off removes it — so a step never collects two lines about one table.
 */
function recordDataItem(deps: MenuDeps, message: Message) {
  const { doc, mutate, select } = deps
  const trailing = trailingAnnotations(doc, message)
  // Below any lines the step already has, as a state line goes.
  const at = message.order + 1 + trailing.length

  return {
    id: 'record-data',
    label: 'Record data access',
    hint: doc.tables.length ? undefined : 'no tables',
    disabled: !doc.tables.length,
    items: doc.tables.map((table) => {
      const existing = trailing.find((n) => n.data?.table === table.name)
      const has = new Set(existing?.data?.ops ?? [])
      return {
        id: `data-${table.name}`,
        label: table.name,
        hint: has.size ? [...has].join(', ') : undefined,
        items: CRUD_OPS.map((op) => ({
          id: `data-${table.name}-${op}`,
          label: op,
          checked: has.has(op),
          onSelect: () => {
            if (existing) {
              const next = new Set(has)
              if (next.has(op)) next.delete(op)
              else next.add(op)
              mutate(
                (d) => {
                  const n = d.notes.find((x) => x.id === existing.id)
                  if (!n?.data) return
                  if (!next.size) removeNote(d, n.id)
                  else {
                    const ops = CRUD_OPS.filter((x) => next.has(x))
                    const columns = Object.fromEntries(
                      Object.entries(n.data.columns ?? {}).filter(([x]) => next.has(x as typeof op)),
                    )
                    n.data = Object.keys(columns).length
                      ? { table: n.data.table, ops, columns }
                      : { table: n.data.table, ops }
                  }
                },
                () => select(next.size ? { type: 'note', id: existing.id } : null),
              )
              return
            }
            mutate(
              (d) =>
                void insertNote(d, at, {
                  over: [],
                  text: '',
                  placement: 'over',
                  parentBlock: message.parentBlock,
                  data: { table: table.name, ops: [op] },
                }),
              (fresh) => {
                const created = fresh.notes.find((n) => n.order === at)
                if (created) select({ type: 'note', id: created.id })
              },
            )
          },
        })),
      }
    }),
  }
}

/**
 * Turn one operation on or off on an existing `Data` line, from the line's own
 * menu. The same rules as the toggle in `recordDataItem`: the last one off
 * removes the line, and column lists for an operation that is gone go with it.
 */
function toggleDataOp(deps: MenuDeps, noteId: string, op: CrudOp): void {
  const note = deps.doc.notes.find((n) => n.id === noteId)
  if (!note?.data) return
  const next = new Set(note.data.ops)
  if (next.has(op)) next.delete(op)
  else next.add(op)
  deps.mutate(
    (d) => {
      const n = d.notes.find((x) => x.id === noteId)
      if (!n?.data) return
      if (!next.size) removeNote(d, n.id)
      else {
        const ops = CRUD_OPS.filter((x) => next.has(x))
        const columns = Object.fromEntries(
          Object.entries(n.data.columns ?? {}).filter(([x]) => next.has(x as CrudOp)),
        )
        n.data = Object.keys(columns).length
          ? { table: n.data.table, ops, columns }
          : { table: n.data.table, ops }
      }
    },
    () => deps.select(next.size ? { type: 'note', id: noteId } : null),
  )
}

/**
 * "Wrap in" applies to the shift-click range when there is one, and to the
 * clicked step otherwise. A range that straddles an `else` never reaches here —
 * `siblingRun` refuses to produce one.
 */
function wrapItem(deps: MenuDeps, message: Message) {
  const { range, mutate, select, toast } = deps
  const covers = range && range.lo <= message.order && message.order < range.hi
  const lo = covers ? range.lo : message.order
  const hi = covers ? range.hi : message.order + 1
  const count = covers ? range.count : 1

  const wrap = (type: Block['type'], label: string) => {
    let wrapped = false
    mutate(
      (d) => {
        const result: WrapResult = wrapInBlock(d, lo, hi, type, label)
        wrapped = result.ok
        if (!result.ok) toast(result.reason ?? 'Could not wrap that selection.')
      },
      // Look the new block up by the range it owns; its id is not the one
      // `wrapInBlock` handed back once the doc has been reparsed.
      (fresh) => {
        if (!wrapped) return
        const created = fresh.blocks.find(
          (b) => b.type === type && b.startOrder === lo && b.endOrder === hi,
        )
        if (created) select({ type: 'block', id: created.id })
      },
    )
  }

  return {
    id: 'wrap',
    label: count > 1 ? `Wrap ${count} steps in` : 'Wrap in',
    items: [
      { id: 'wrap-loop', label: 'loop', onSelect: () => wrap('loop', 'retry') },
      { id: 'wrap-alt', label: 'alt', onSelect: () => wrap('alt', 'success') },
      { id: 'wrap-opt', label: 'opt', onSelect: () => wrap('opt', 'optional') },
    ],
  }
}

/* ------------------------------------------------------------ participant */

export function participantMenu(
  deps: MenuDeps,
  id: string,
  options: { reveal?: boolean } = {},
): MenuSection[] {
  const { doc, mutate, select, toast } = deps
  const participant = doc.participants.find((p) => p.id === id)
  if (!participant) return []

  const index = doc.participants.findIndex((p) => p.id === id)
  const touching = doc.messages.filter((m) => m.from === id || m.to === id)
  const others = doc.participants.filter((p) => p.id !== id)
  const lastOrder = doc.messages.reduce((n, m) => Math.max(n, m.order + 1), 0)

  const kindItem = (kind: ParticipantKind) => ({
    id: `kind-${kind}`,
    label: KIND_LABEL[kind],
    checked: participant.kind === kind,
    onSelect: () =>
      mutate((d) => {
        const p = d.participants.find((x) => x.id === id)
        if (p) p.kind = kind
      }),
  })

  // Two levels: group, then kind. A flat list of every kind is unusable.
  const kindGroups = KIND_GROUPS.map((group) => ({
    id: `kind-group-${group.label}`,
    label: group.label,
    hint: group.kinds.includes(participant.kind) ? '✓' : undefined,
    items: group.kinds.map(kindItem),
  }))

  return [
    {
      items: [
        inspectItem(deps, { type: 'participant', id }),
        {
          id: 'kind',
          label: 'Change kind',
          hint: KIND_LABEL[participant.kind],
          items: kindGroups,
        },
        {
          id: 'send',
          label: 'Add message to',
          disabled: !others.length,
          items: others.map((p) => ({
            id: `send-${p.id}`,
            label: p.label,
            onSelect: () =>
              mutate(
                (d) => {
                  insertMessage(d, lastOrder, {
                    from: id,
                    to: p.id,
                    label: 'call',
                    style: 'sync',
                  })
                },
                (fresh) => {
                  const created = fresh.messages.find((m) => m.order === lastOrder)
                  if (created) select({ type: 'message', id: created.id })
                },
              ),
          })),
        },
      ],
    },
    {
      label: 'Order',
      items: [
        {
          id: 'left',
          label: 'Move left',
          disabled: index <= 0,
          onSelect: () => mutate((d) => moveParticipant(d, id, -1)),
        },
        {
          id: 'right',
          label: 'Move right',
          disabled: index >= doc.participants.length - 1,
          onSelect: () => mutate((d) => moveParticipant(d, id, 1)),
        },
      ],
    },
    {
      items: [
        ...(options.reveal && touching.length
          ? [
              {
                id: 'reveal',
                label: 'Reveal in sequence',
                hint: `${touching.length} interaction${touching.length === 1 ? '' : 's'}`,
                onSelect: () => {
                  deps.revealView('sequence')
                  select({ type: 'message', id: touching[0].id })
                },
              },
            ]
          : []),
        {
          id: 'delete',
          label: 'Delete participant',
          hint: touching.length ? `+${touching.length} messages` : undefined,
          danger: true,
          onSelect: () => {
            mutate((d) => removeParticipant(d, id))
            select(null)
            toast(
              touching.length
                ? `Deleted ${participant.label} and ${touching.length} interaction${touching.length === 1 ? '' : 's'}`
                : `Deleted ${participant.label}`,
            )
          },
        },
      ],
    },
  ]
}

/* ------------------------------------------------------------------ block */

export function blockMenu(deps: MenuDeps, block: Block): MenuSection[] {
  const { mutate, select, toast, setBranchChoice } = deps
  const branches = block.branches ?? []
  const canRetype = branches.length <= 1

  return [
    {
      items: [
        inspectItem(deps, { type: 'block', id: block.id }),
        {
          id: 'add-branch',
          label: 'Add else branch',
          disabled: block.type !== 'alt',
          hint: block.type !== 'alt' ? 'alt only' : undefined,
          onSelect: () =>
            mutate((d) => {
              addBranch(d, block.id, 'error', true)
            }),
        },
        {
          id: 'type',
          label: 'Change type',
          hint: canRetype ? block.type : `${branches.length} branches`,
          disabled: !canRetype,
          items: BLOCK_TYPES.map((t) => ({
            id: `type-${t.value}`,
            label: t.label,
            checked: block.type === t.value,
            onSelect: () => mutate((d) => void changeBlockType(d, block.id, t.value)),
          })),
        },
        {
          id: 'unhappy',
          label: 'Mark as (unhappy)',
          checked: !!block.isUnhappy,
          onSelect: () =>
            mutate((d) => {
              const b = d.blocks.find((x) => x.id === block.id)
              if (b) b.isUnhappy = b.isUnhappy ? undefined : true
            }),
        },
      ],
    },
    ...(branches.length > 1
      ? [
          {
            label: 'Playback',
            items: branches.map((b, i) => ({
              id: `branch-${i}`,
              label: `Walk "${b.label || `branch ${i + 1}`}"`,
              hint: b.isUnhappy ? '⚠' : undefined,
              onSelect: () => {
                setBranchChoice(block.id, i)
                toast(`Playback now walks "${b.label}"`)
              },
            })),
          },
        ]
      : []),
    {
      label: 'Order',
      items: [
        {
          id: 'up',
          label: 'Move earlier',
          onSelect: () => mutate((d) => void moveStep(d, block.id, -1)),
        },
        {
          id: 'down',
          label: 'Move later',
          onSelect: () => mutate((d) => void moveStep(d, block.id, 1)),
        },
      ],
    },
    {
      items: [
        {
          id: 'unwrap',
          label: 'Unwrap',
          hint: 'keep contents',
          onSelect: () => {
            mutate((d) => removeBlock(d, block.id, true))
            select(null)
          },
        },
        {
          id: 'delete',
          label: 'Delete with contents',
          danger: true,
          onSelect: () => {
            mutate((d) => removeBlock(d, block.id, false))
            select(null)
            toast(`Deleted ${block.type} "${block.label}"`)
          },
        },
      ],
    },
  ]
}

/* ------------------------------------------------------------------- note */

/**
 * Move a note and keep it selected. Note ids are positional — `n0, n1…` in
 * source order — so after swapping two notes the old id names the *other*
 * one, and the selection would silently jump to it. Re-found by the order it
 * moved to, the way `mutate`'s `after` is meant to be used.
 */
export function moveNote(
  mutate: MenuDeps['mutate'],
  select: MenuDeps['select'],
  id: string,
  dir: -1 | 1,
): void {
  let at: number | undefined
  mutate(
    (d) => {
      if (moveStep(d, id, dir)) at = d.notes.find((n) => n.id === id)?.order
    },
    (fresh) => {
      const moved = at === undefined ? undefined : fresh.notes.find((n) => n.order === at)
      if (moved) select({ type: 'note', id: moved.id })
    },
  )
}

/**
 * A note, a state line or a data line — wherever it was right-clicked: the
 * sequence canvas, the States view or the Data view. `here` names the view the
 * menu opened in, so it does not offer to show the line where it already is.
 */
export function noteMenu(
  deps: MenuDeps,
  noteId: string,
  options: { here?: ViewKind } = {},
): MenuSection[] {
  const { doc, mutate, select } = deps
  const note = doc.notes.find((n) => n.id === noteId)
  if (!note) return []
  const derived = note.state ? 'states' : note.data ? 'data' : undefined
  // The step a state or data line follows — what it is *about*.
  const step = doc.messages
    .filter((m) => m.order < note.order)
    .reduce<Message | undefined>((best, m) => (!best || m.order > best.order ? m : best), undefined)

  const show = [
    ...(derived && options.here !== derived
      ? [
          {
            id: `show-${derived}`,
            label: derived === 'states' ? 'Show in States' : 'Show in Data',
            onSelect: () => {
              if (deps.revealView(derived)) select({ type: 'note', id: noteId })
            },
          },
        ]
      : []),
    ...(step && derived
      ? [
          {
            id: 'step',
            label: 'Select its step',
            hint: shortStep(step.label),
            onSelect: () => {
              if (options.here !== 'sequence') deps.revealView('sequence')
              select({ type: 'message', id: step.id })
            },
          },
        ]
      : []),
  ]

  const data = note.data
  return [
    { items: [inspectItem(deps, { type: 'note', id: noteId }), ...show] },
    ...(data
      ? [
          {
            label: `Operations on ${data.table}`,
            items: CRUD_OPS.map((op) => ({
              id: `op-${op}`,
              label: op,
              checked: data.ops.includes(op),
              hint: data.ops.length === 1 && data.ops.includes(op) ? 'removes the line' : undefined,
              onSelect: () => toggleDataOp(deps, noteId, op),
            })),
          },
        ]
      : []),
    {
      label: 'Order',
      items: [
        {
          id: 'up',
          label: 'Move earlier',
          onSelect: () => moveNote(mutate, select, noteId, -1),
        },
        {
          id: 'down',
          label: 'Move later',
          onSelect: () => moveNote(mutate, select, noteId, 1),
        },
      ],
    },
    {
      items: [
        {
          id: 'copy',
          label: 'Copy DSL line',
          hint: note.sourceLine ? `L${note.sourceLine}` : undefined,
          onSelect: () => deps.copy(noteLine(note), 'DSL line'),
        },
        {
          id: 'delete',
          label: note.state ? 'Delete state line' : note.data ? 'Delete data line' : 'Delete note',
          danger: true,
          onSelect: () => {
            mutate((d) => removeNote(d, noteId))
            select(null)
          },
        },
      ],
    },
  ]
}

/* -------------------------------------------------------- architecture edge */

export function archEdgeMenu(
  deps: MenuDeps,
  from: string,
  to: string,
  edgeId?: string,
): MenuSection[] {
  const { doc, select } = deps
  const messages = doc.messages.filter((m) => m.from === from && m.to === to)
  if (!messages.length) return []

  const label = (id: string) => doc.participants.find((p) => p.id === id)?.label ?? id
  const short = (m: Message) => m.label || '(no label)'

  return [
    ...(edgeId ? [{ items: [inspectItem(deps, { type: 'edge', id: edgeId })] }] : []),
    {
      label: `${label(from)} → ${label(to)}`,
      items: messages.slice(0, 10).map((m) => ({
        id: `sel-${m.id}`,
        label: short(m),
        hint: m.contractRef ? `@${m.contractRef}` : undefined,
        onSelect: () => select({ type: 'message', id: m.id }),
      })),
    },
    {
      items: [
        {
          id: 'suggest',
          label: 'Suggest unhappy paths on',
          items: messages.slice(0, 10).map((m) => ({
            id: `sug-${m.id}`,
            label: short(m),
            onSelect: () => deps.suggestFor(m.id),
          })),
        },
        {
          id: 'reveal',
          label: 'Reveal in sequence',
          hint: `${messages.length} interaction${messages.length === 1 ? '' : 's'}`,
          onSelect: () => {
            deps.revealView('sequence')
            select({ type: 'message', id: messages[0].id })
          },
        },
      ],
    },
  ]
}

/* ------------------------------------------------------------------ table */

/**
 * A database table, from the Schema canvas or a Data view column header. The
 * hints count what the Data lines say about it, so "is anything using this?"
 * is answered before anything is opened.
 */
export function tableMenu(
  deps: MenuDeps,
  name: string,
  options: { here?: ViewKind } = {},
): MenuSection[] {
  const { doc, select } = deps
  const table = doc.tables.find((t) => t.name === name)
  const lines = doc.notes.filter((n) => n.data?.table === name)
  const selectTable = () => select(table ? { type: 'table', name } : null)

  return [
    {
      items: [
        ...(table ? [inspectItem(deps, { type: 'table', name })] : []),
        ...(options.here !== 'schema' && table
          ? [
              {
                id: 'show-schema',
                label: 'Show in Schema',
                onSelect: () => {
                  if (deps.revealView('schema')) selectTable()
                },
              },
            ]
          : []),
        ...(options.here !== 'data'
          ? [
              {
                id: 'show-data',
                label: 'Show access in Data',
                hint: lines.length ? `${lines.length} line${lines.length === 1 ? '' : 's'}` : 'none yet',
                disabled: !lines.length,
                onSelect: () => {
                  if (deps.revealView('data')) selectTable()
                },
              },
            ]
          : []),
        {
          id: 'first-use',
          label: 'Select first data line',
          disabled: !lines.length,
          onSelect: () => select({ type: 'note', id: lines[0].id }),
        },
      ],
    },
    {
      items: [
        {
          id: 'copy-name',
          label: 'Copy table name',
          onSelect: () => deps.copy(name, 'table name'),
        },
      ],
    },
  ]
}

/* ---------------------------------------------------------- empty canvas */

export function canvasMenu(
  deps: MenuDeps,
  extras: MenuSection[] = [],
): MenuSection[] {
  const { doc, mutate, select } = deps
  const stepCount = doc.messages.length

  return [
    {
      items: [
        {
          id: 'add-participant',
          label: 'Add participant',
          items: KIND_GROUPS.map((group) => ({
            id: `add-group-${group.label}`,
            label: group.label,
            items: group.kinds.map((kind) => ({
              id: `add-${kind}`,
              label: KIND_LABEL[kind],
              onSelect: () =>
                mutate((d) => {
                  const created = addParticipantOfKind(d, kind)
                  select({ type: 'participant', id: created })
                }),
            })),
          })),
        },
        {
          id: 'select-all-hint',
          label: 'Shift-click two arrows to wrap a run',
          disabled: true,
          hint: stepCount ? `${stepCount} steps` : undefined,
        },
      ],
    },
    ...extras,
  ]
}

function addParticipantOfKind(doc: SequenceDoc, kind: ParticipantKind): string {
  const base = KIND_LABEL[kind].replace(/[^A-Za-z0-9]/g, '') || 'Service'
  let id = base
  let n = 2
  while (doc.participants.some((p) => p.id === id)) id = `${base}${n++}`
  doc.participants.push({ id, label: id, kind })
  return id
}

/** Shared by both canvases: the zoom items on an empty-space right-click. */
export function viewSection(
  zoom: {
    isFit: boolean
    setFit: () => void
    reset: () => void
    zoomIn: () => void
    zoomOut: () => void
  },
  /** Sequence-only: the notes-visibility toggle. */
  notes?: { shown: boolean; toggle: () => void },
): MenuSection {
  return {
    label: 'View',
    items: [
      { id: 'fit', label: 'Fit to pane', checked: zoom.isFit, onSelect: zoom.setFit },
      { id: 'actual', label: 'Actual size', onSelect: zoom.reset },
      { id: 'in', label: 'Zoom in', onSelect: zoom.zoomIn },
      { id: 'out', label: 'Zoom out', onSelect: zoom.zoomOut },
      ...(notes
        ? [{ id: 'notes', label: 'Show notes', checked: notes.shown, onSelect: notes.toggle }]
        : []),
    ],
  }
}

/** The run the shift-click selection currently covers, if it is a legal one. */
export function activeRange(
  doc: SequenceDoc,
  anchorId: string | null,
  focusId: string | null,
): (SiblingRun & { anchorId: string }) | null {
  if (!anchorId || !focusId || anchorId === focusId) return null
  const run = siblingRun(buildTree(doc), anchorId, focusId)
  return run ? { ...run, anchorId } : null
}
