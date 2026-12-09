import {
  CRUD_OPS,
  contractByName,
  modelByName,
  type Contract,
  type CrudOp,
  type DataAccess,
  type DataModelField,
  type DatabaseTable,
  type Message,
  type Note,
  type SequenceDoc,
} from './ast'
import { messageIsOnUnhappyPath } from './architecture'
import { causeOf, choiceReaching } from './states'
import { buildTree, walkPath, type SeqNode } from './tree'

/**
 * What each operation does to the database.
 *
 * A `Data` line names one table and what the step it follows does to it:
 * `Data matches: create`, `Data applicants: read, update`. They are written,
 * never inferred — a step's effect on a table is not visible in its label or
 * its contract, and a `State` line only covers the writes that move a status.
 *
 * One projection is derived: a matrix of operations against tables. An
 * operation is the contracted step a line belongs to, found the way a `State`
 * line finds its cause — a reply is traced back to the request it answers —
 * so the lines under `RDS-->>Poller: Matches written` are credited to
 * `@SaveMatches`, and every table that one step touches lands on one row.
 *
 * Pure, like `states.ts`: the view memoises it on the doc.
 */

/* ------------------------------------------------------------------ syntax */

/** Accepted words, mapped to what they mean. `upsert` is both of its halves. */
const OP_WORDS: Record<string, CrudOp[]> = {
  create: ['create'],
  insert: ['create'],
  read: ['read'],
  select: ['read'],
  update: ['update'],
  delete: ['delete'],
  upsert: ['create', 'update'],
  c: ['create'],
  r: ['read'],
  u: ['update'],
  d: ['delete'],
}

/** A column name, dotted to reach into an object column: `lexical_parameters.ngram_min`. */
const COLUMN = /^[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*$/
/** One operation, optionally with the columns it names: `update (status, claimed_at)`. */
const GROUP = /([A-Za-z]+)\s*(?:\(([^()]*)\))?/y

/**
 * The part of a `Data` line after its colon — operations separated by commas
 * or spaces, in any order, each optionally followed by the columns it
 * touches in brackets. Undefined when anything is not an operation or a
 * column name, so the parser can name the line rather than keep half of it.
 */
export function parseDataBody(table: string, body: string): DataAccess | undefined {
  const named = new Map<CrudOp, Set<string>>()
  const whole = new Set<CrudOp>()
  let at = 0
  const skip = () => {
    while (at < body.length && /[\s,]/.test(body[at])) at++
  }
  skip()
  if (at >= body.length) return undefined
  while (at < body.length) {
    GROUP.lastIndex = at
    const m = GROUP.exec(body)
    if (!m) return undefined
    at = GROUP.lastIndex
    const meant = OP_WORDS[m[1].toLowerCase()]
    if (!meant) return undefined
    const columns = m[2] === undefined ? undefined : m[2].split(/[\s,]+/).filter(Boolean)
    if (columns && (!columns.length || !columns.every((c) => COLUMN.test(c)))) return undefined
    for (const op of meant) {
      if (!columns) {
        whole.add(op)
        continue
      }
      const set = named.get(op) ?? new Set<string>()
      for (const c of columns) set.add(c)
      named.set(op, set)
    }
    skip()
  }

  const ops = CRUD_OPS.filter((op) => whole.has(op) || named.has(op))
  // Saying an operation once without columns means the whole row, and that
  // wins over any list given for it elsewhere on the line.
  const columns: Partial<Record<CrudOp, string[]>> = {}
  for (const op of ops) {
    if (!whole.has(op)) columns[op] = [...named.get(op)!]
  }
  return Object.keys(columns).length ? { table, ops, columns } : { table, ops }
}

/** One operation as the DSL spells it: `update (status, claimed_at)`. */
function opBody(access: DataAccess, op: CrudOp): string {
  const columns = access.columns?.[op]
  return columns?.length ? `${op} (${columns.join(', ')})` : op
}

/** The DSL spelling after the colon — what `parseDataBody` reads back. */
export function dataBody(access: DataAccess): string {
  return access.ops.map((op) => opBody(access, op)).join(', ')
}

/** How a data line reads as a note's text and in the inspector. */
export function formatData(access: DataAccess): string {
  return `${access.table}: ${dataBody(access)}`
}

/** The single letters a matrix cell shows: `CRU`. */
export function opLetters(ops: Iterable<CrudOp>): string {
  const set = new Set(ops)
  return CRUD_OPS.filter((op) => set.has(op))
    .map((op) => op[0].toUpperCase())
    .join('')
}

const PAST: Record<CrudOp, string> = {
  create: 'created',
  read: 'read',
  update: 'updated',
  delete: 'deleted',
}

/**
 * A data line as plain words, for Mermaid and PlantUML, which get it as a
 * note. No colon, which both read as a separator.
 */
export function dataProse(access: DataAccess): string {
  const words = access.ops.map((op) => {
    const columns = access.columns?.[op]
    return columns?.length ? `${PAST[op]} (${columns.join(', ')})` : PAST[op]
  })
  const said = words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0]
  return `${access.table} ${said}`
}

/* ------------------------------------------------------------------ issues */

export function dataNotes(doc: SequenceDoc): (Note & { data: DataAccess })[] {
  return doc.notes
    .filter((n): n is Note & { data: DataAccess } => !!n.data)
    .sort((a, z) => a.order - z.order)
}

/**
 * Lines naming a table the document does not declare, a column that table
 * does not have, or columns for a delete — which removes the row, so a
 * column list on one says something that cannot happen.
 */
export function dataIssues(doc: SequenceDoc): { line: number; message: string }[] {
  const issues: { line: number; message: string }[] = []
  for (const n of dataNotes(doc)) {
    const line = n.sourceLine ?? 0
    const table = doc.tables.find((t) => t.name === n.data.table)
    if (!table) {
      issues.push({
        line,
        message: `Data line names "${n.data.table}", but there is no table "${n.data.table}".`,
      })
      continue
    }
    if (n.data.columns?.delete?.length) {
      issues.push({
        line,
        message: `Data line for "${table.name}" lists columns for delete, which removes the whole row.`,
      })
    }
    const unknown = new Set<string>()
    for (const op of n.data.ops) {
      for (const c of n.data.columns?.[op] ?? []) if (!columnOf(table, c)) unknown.add(c)
    }
    for (const c of unknown) {
      issues.push({ line, message: `Data line names "${table.name}.${c}", but "${table.name}" has no column "${c}".` })
    }
  }
  return issues
}

/** The column a possibly dotted name reaches, through object columns' children. */
export function columnOf(table: DatabaseTable, name: string): DataModelField | undefined {
  let fields: DataModelField[] | undefined = table.columns
  let found: DataModelField | undefined
  for (const part of name.split('.')) {
    found = fields?.find((f) => f.name === part)
    if (!found) return undefined
    fields = found.children
  }
  return found
}

/** The lane a data line is drawn on: the participant that owns its table. */
export function laneOfTable(doc: SequenceDoc, table: string): string | undefined {
  const owner = doc.tables.find((t) => t.name === table)?.participantId
  return owner && doc.participants.some((p) => p.id === owner) ? owner : undefined
}

/**
 * The data lines already attached to a step — the run straight after it, at
 * the same level, state lines included, since both annotate the step. A new
 * line for the step goes below them.
 */
export function trailingAnnotations(doc: SequenceDoc, message: Message): Note[] {
  const out: Note[] = []
  for (let at = message.order + 1; ; at++) {
    const next = doc.notes.find(
      (n) => n.order === at && n.parentBlock === message.parentBlock && (n.data || n.state),
    )
    if (!next) return out
    out.push(next)
  }
}

/* --------------------------------------------------------------- published */

/** One model as it travels: its name and its top-level field names. */
export interface Payload {
  model: string
  fields: string[]
}

export interface PublishedResponse {
  code: string
  label: string
  isHappyPath: boolean
  payload?: Payload
}

/** What an operation sends and what it can return, from its contract. */
export interface Published {
  contract: Contract
  request?: Payload
  responses: PublishedResponse[]
}

function payloadOf(doc: SequenceDoc, name: string | undefined): Payload | undefined {
  if (!name) return undefined
  const model = modelByName(doc, name)
  return { model: name, fields: model ? model.fields.map((f) => f.name) : [] }
}

export function publishedBy(doc: SequenceDoc, contract: Contract): Published {
  return {
    contract,
    request: payloadOf(doc, contract.modelName),
    responses: contract.responses.map((r) => ({
      code: r.code,
      label: r.label,
      isHappyPath: r.isHappyPath,
      payload: payloadOf(doc, r.modelName),
    })),
  }
}

/** `CampaignCreate {title, reference, closesAt}` — a payload on one line. */
export function payloadText(payload: Payload): string {
  return payload.fields.length ? `${payload.model} {${payload.fields.join(', ')}}` : payload.model
}

/* ------------------------------------------------------------------ matrix */

export interface AccessLine {
  note: Note
  access: DataAccess
  /** The message just before the line on the path that reaches it. */
  trigger?: Message
  /** The contracted step the line belongs to — see `causeOf` in `states.ts`. */
  cause?: Message
  isUnhappy: boolean
}

export interface Operation {
  /** The step's message id; `''` for lines that follow no step at all. */
  id: string
  /** The cause when there is one, else the trigger. */
  message?: Message
  published?: Published
  lines: AccessLine[]
  /** Table name → what this operation does to it. */
  tables: Map<string, CrudOp[]>
  /** Table name → the columns each of those operations touches. */
  columns: Map<string, TableTouch>
  /** Every line of it sits on a failure branch. */
  isUnhappy: boolean
}

/** The columns an operation names for one table, or `'row'` for the whole row. */
export type ColumnSpec = string[] | 'row'
export type TableTouch = Partial<Record<CrudOp, ColumnSpec>>

/** One declared column, and which operations do each thing to it. */
export interface ColumnUse {
  column: DataModelField
  by: Record<CrudOp, Operation[]>
}

export type AccessGapKind = 'untouched' | 'never-created' | 'never-read'

export interface TableAccess {
  table: string
  /** Declared with a `table` block, not just named by a line. */
  declared: boolean
  participantId?: string
  /** Which operations do each thing to it, in sequence order. */
  by: Record<CrudOp, Operation[]>
  /**
   * Its declared columns, each with the operations that touch it — the
   * makeshift schema of what is published to the table. A whole-row
   * operation touches every column; a dotted name counts toward the object
   * column it reaches into.
   */
  columns: ColumnUse[]
  gaps: AccessGapKind[]
}

export interface AccessMatrix {
  operations: Operation[]
  /** Declared tables in declaration order, then any a line names that is not declared. */
  tables: TableAccess[]
  lineCount: number
}

/** The trigger and cause of a line, on the one path that reaches it. */
function locate(
  doc: SequenceDoc,
  tree: SeqNode[],
  note: Note,
  walks: Map<string, Map<string, { trigger?: Message; cause?: Message }>>,
): { trigger?: Message; cause?: Message } {
  const choice = choiceReaching(doc, note)
  const key = JSON.stringify(Object.entries(choice).sort())
  let found = walks.get(key)
  if (!found) {
    found = new Map()
    const walked: Message[] = []
    for (const item of walkPath(tree, choice)) {
      if (item.kind === 'message') walked.push(item.message)
      else if (item.note.data) {
        found.set(item.note.id, { trigger: walked.at(-1), cause: causeOf(walked) })
      }
    }
    walks.set(key, found)
  }
  return found.get(note.id) ?? {}
}

export function deriveAccess(doc: SequenceDoc): AccessMatrix {
  const tree = buildTree(doc)
  const walks = new Map<string, Map<string, { trigger?: Message; cause?: Message }>>()
  const notes = dataNotes(doc)

  const byId = new Map<string, Operation>()
  for (const note of notes) {
    const { trigger, cause } = locate(doc, tree, note, walks)
    const message = cause ?? trigger
    const line: AccessLine = {
      note,
      access: note.data,
      trigger,
      cause,
      isUnhappy: messageIsOnUnhappyPath(doc, note),
    }
    const id = message?.id ?? ''
    let op = byId.get(id)
    if (!op) {
      const contract = contractByName(doc, message?.contractRef)
      op = {
        id,
        message,
        published: contract ? publishedBy(doc, contract) : undefined,
        lines: [],
        tables: new Map(),
        columns: new Map(),
        isUnhappy: true,
      }
      byId.set(id, op)
    }
    op.lines.push(line)
    op.isUnhappy &&= line.isUnhappy
    const had = new Set(op.tables.get(note.data.table) ?? [])
    for (const x of note.data.ops) had.add(x)
    op.tables.set(
      note.data.table,
      CRUD_OPS.filter((x) => had.has(x)),
    )
    const touch = op.columns.get(note.data.table) ?? {}
    for (const x of note.data.ops) touch[x] = mergeSpec(touch[x], note.data.columns?.[x] ?? 'row')
    op.columns.set(note.data.table, touch)
  }

  // Sequence order: the step's own position, and lines that follow no step first.
  const operations = [...byId.values()].sort(
    (a, z) => (a.message?.order ?? -1) - (z.message?.order ?? -1),
  )

  const names = [
    ...doc.tables.map((t) => t.name),
    ...notes.map((n) => n.data.table).filter((t) => !doc.tables.some((d) => d.name === t)),
  ].filter((name, i, all) => all.indexOf(name) === i)

  const tables = names.map((table): TableAccess => {
    const by: Record<CrudOp, Operation[]> = { create: [], read: [], update: [], delete: [] }
    for (const op of operations) {
      for (const x of op.tables.get(table) ?? []) by[x].push(op)
    }
    const touched = CRUD_OPS.some((x) => by[x].length)
    const gaps: AccessGapKind[] = []
    if (notes.length && !touched) gaps.push('untouched')
    if (touched && !by.create.length) gaps.push('never-created')
    if ((by.create.length || by.update.length) && !by.read.length) gaps.push('never-read')
    const declared = doc.tables.find((t) => t.name === table)
    return {
      table,
      declared: !!declared,
      participantId: laneOfTable(doc, table),
      by,
      columns: declared ? columnUses(declared, operations) : [],
      gaps,
    }
  })

  return { operations, tables, lineCount: notes.length }
}

/** A list wins nothing over a whole row; two lists are their union, in order. */
function mergeSpec(a: ColumnSpec | undefined, b: ColumnSpec): ColumnSpec {
  if (!a) return b === 'row' ? 'row' : [...b]
  if (a === 'row' || b === 'row') return 'row'
  return [...a, ...b.filter((c) => !a.includes(c))]
}

function columnUses(table: DatabaseTable, operations: Operation[]): ColumnUse[] {
  return table.columns.map((column) => {
    const by: Record<CrudOp, Operation[]> = { create: [], read: [], update: [], delete: [] }
    for (const op of operations) {
      const touch = op.columns.get(table.name)
      if (!touch) continue
      for (const x of CRUD_OPS) {
        const spec = touch[x]
        if (!spec) continue
        if (spec === 'row' || spec.some((c) => c.split('.')[0] === column.name)) by[x].push(op)
      }
    }
    return { column, by }
  })
}

/** `create, update (status, attempts)` — one table's touch on one line. */
export function touchText(touch: TableTouch): string {
  return CRUD_OPS.filter((x) => touch[x])
    .map((x) => {
      const spec = touch[x]!
      return spec === 'row' ? x : `${x} (${spec.join(', ')})`
    })
    .join(', ')
}

/** Whether an operation's touch on a table reaches one column, and how. */
export function touchesColumn(touch: TableTouch | undefined, column: string): CrudOp[] {
  if (!touch) return []
  return CRUD_OPS.filter((x) => {
    const spec = touch[x]
    return spec === 'row' || !!spec?.some((c) => c.split('.')[0] === column)
  })
}

export const GAP_TEXT: Record<AccessGapKind, string> = {
  untouched: 'no operation touches it',
  'never-created': 'nothing creates it — seeded outside the flow, or a line is missing',
  'never-read': 'written but never read',
}
