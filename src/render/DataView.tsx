import { useMemo } from 'react'
import { CRUD_OPS, type CrudOp } from '../dsl/ast'
import {
  deriveAccess,
  GAP_TEXT,
  opLetters,
  payloadText,
  type Operation,
  type Published,
  type TableAccess,
  touchText,
} from '../dsl/crud'
import { shortStep, stepNumber } from '../dsl/states'
import { ContextMenu } from '../components/ContextMenu'
import { useContextMenu } from '../components/useContextMenu'
import { arrowMenu, noteMenu, tableMenu, type MenuDeps } from '../components/menus'
import { useStore } from '../state/store'

/**
 * Derived from `Data` lines and nothing else, like the States view. One
 * reading: a matrix of operations (rows, in sequence order) against tables
 * (columns, in declaration order), each cell what that operation does to that
 * table. Beside each operation, what it publishes — the payload its contract
 * sends and the ones it can return.
 *
 * Clicking a cell selects the `Data` line behind it, which moves the editor to
 * that line and opens it in the inspector — this view never edits by click.
 * Right-click is where it does: a cell gets the line's own menu (its operations
 * toggle there), an operation the full arrow menu, a column the table's. One
 * delegated handler reads which from `data-*` marks, so the rows stay dumb.
 */
export function DataView({
  style,
  menuDeps,
}: {
  style?: React.CSSProperties
  menuDeps: MenuDeps
}) {
  const doc = useStore((s) => s.doc)
  const selection = useStore((s) => s.selection)
  const select = useStore((s) => s.select)
  const ctx = useContextMenu()

  const onMenu = (e: React.MouseEvent) => {
    const hit = (e.target as HTMLElement).closest<HTMLElement>('[data-note], [data-step], [data-table]')
    if (!hit) return
    const { note, step, table } = hit.dataset
    if (note) {
      select({ type: 'note', id: note })
      ctx.open(e, noteMenu(menuDeps, note, { here: 'data' }))
    } else if (step) {
      const message = doc.messages.find((m) => m.id === step)
      if (!message) return
      select({ type: 'message', id: step })
      ctx.open(e, arrowMenu(menuDeps, message))
    } else if (table) {
      ctx.open(e, tableMenu(menuDeps, table, { here: 'data' }))
    }
  }

  const matrix = useMemo(() => deriveAccess(doc), [doc])
  const selectedNote = selection?.type === 'note' ? selection.id : undefined
  const gaps = matrix.tables.reduce((n, t) => n + t.gaps.length, 0)

  const head = (
    <div className="pane-head" data-head="data">
      <span className="pane-title">Data</span>
      <span className="spacer" />
      {matrix.lineCount > 0 && (
        <span
          className="pane-sub"
          title={gaps ? 'Tables nothing touches, creates or reads — listed under the matrix' : undefined}
        >
          {matrix.operations.length} {matrix.operations.length === 1 ? 'operation' : 'operations'} ·{' '}
          {matrix.tables.length} {matrix.tables.length === 1 ? 'table' : 'tables'}
          {gaps ? ` · ${gaps} ${gaps === 1 ? 'gap' : 'gaps'}` : ''}
        </span>
      )}
    </div>
  )

  if (!matrix.lineCount) {
    return (
      <section className="pane" style={style}>
        {head}
        <div className="pane-body">
          <div className="empty-state">
            <strong>No data lines yet</strong>
            Write <code>Data matches: create</code> or <code>Data applicants: read, update</code>{' '}
            after a step, or right-click an arrow and choose <em>Record data access</em>. Every
            operation, what it publishes, and the tables it touches appear here.
          </div>
        </div>
      </section>
    )
  }

  return (
    <section className="pane" style={style}>
      {head}
      <div className="pane-body data-body" onContextMenu={onMenu}>
        <div className="access-scroll">
          <table className="access-matrix">
            <thead>
              <tr>
                <th className="op">Operation</th>
                <th className="published">Publishes</th>
                {matrix.tables.map((t) => (
                  <th
                    key={t.table}
                    className={`table${t.gaps.includes('untouched') ? ' untouched' : ''}${t.declared ? '' : ' undeclared'}`}
                    title={tableTitle(t)}
                    data-table={t.table}
                  >
                    <span>{t.table}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {matrix.operations.map((op) => (
                <OperationRow
                  key={op.id || 'none'}
                  op={op}
                  tables={matrix.tables}
                  selectedNote={selectedNote}
                  selectedMessage={selection?.type === 'message' ? selection.id : undefined}
                  onSelect={(id) => select({ type: 'note', id })}
                  onSelectStep={(id) => select({ type: 'message', id })}
                />
              ))}
            </tbody>
          </table>
        </div>

        <dl className="access-legend">
          {CRUD_OPS.map((op) => (
            <div key={op}>
              <dt className={`crud ${op}`}>{op[0].toUpperCase()}</dt>
              <dd>{op}</dd>
            </div>
          ))}
        </dl>

        {gaps > 0 && (
          <div className="access-gaps">
            <h4>Gaps</h4>
            <ul>
              {matrix.tables.flatMap((t) =>
                t.gaps.map((gap) => (
                  <li key={`${t.table}-${gap}`}>
                    <code>{t.table}</code> — {GAP_TEXT[gap]}
                  </li>
                )),
              )}
            </ul>
          </div>
        )}
      </div>
      {ctx.menu && <ContextMenu menu={ctx.menu} onClose={ctx.close} />}
    </section>
  )
}

function OperationRow({
  op,
  tables,
  selectedNote,
  selectedMessage,
  onSelect,
  onSelectStep,
}: {
  op: Operation
  tables: TableAccess[]
  selectedNote?: string
  selectedMessage?: string
  onSelect: (noteId: string) => void
  onSelectStep: (messageId: string) => void
}) {
  const selected =
    op.lines.some((l) => l.note.id === selectedNote) || (!!op.id && op.id === selectedMessage)
  const num = stepNumber(op.message)
  const name = op.message?.contractRef
  return (
    <tr className={`${op.isUnhappy ? 'unhappy' : ''}${selected ? ' selected' : ''}`}>
      <th
        className={`op${op.message ? ' pickable' : ''}`}
        title={op.message ? `${op.message.label}\nClick to inspect the columns it touches` : undefined}
        onClick={() => op.message && onSelectStep(op.message.id)}
        data-step={op.message?.id}
      >
        {num && <span className="num">{num}</span>}
        <span className="what">
          {name ? <b>{name}</b> : null}
          <span className="label">{op.message ? shortStep(op.message.label, 48) : 'Before any step'}</span>
        </span>
      </th>
      <td className="published">
        <PublishedCell published={op.published} />
      </td>
      {tables.map((t) => {
        const ops = op.tables.get(t.table)
        if (!ops) return <td key={t.table} className="cell" />
        const touch = op.columns.get(t.table) ?? {}
        const named = ops.some((x) => Array.isArray(touch[x]))
        const line = op.lines.find((l) => l.access.table === t.table)
        const lineSelected = op.lines.some(
          (l) => l.access.table === t.table && l.note.id === selectedNote,
        )
        return (
          <td key={t.table} className={`cell hit${lineSelected ? ' selected' : ''}`}>
            <button
              onClick={() => line && onSelect(line.note.id)}
              data-note={line?.note.id}
              title={`${name || shortStep(op.message?.label) || 'This step'}: ${t.table} — ${touchText(touch)}`}
            >
              {ops.map((x: CrudOp) => (
                <span key={x} className={`crud ${x}`}>
                  {opLetters([x])}
                </span>
              ))}
              {named && <span className="named" aria-hidden />}
            </button>
          </td>
        )
      })}
    </tr>
  )
}

function PublishedCell({ published }: { published?: Published }) {
  if (!published) return <span className="none">—</span>
  const happy = published.responses.filter((r) => r.isHappyPath && r.payload)
  const failures = published.responses.filter((r) => !r.isHappyPath).length
  return (
    <span className="payloads">
      {published.request && (
        <span className="payload sends" title={payloadText(published.request)}>
          → {published.request.model}
        </span>
      )}
      {happy.map((r) => (
        <span key={`${r.code}-${r.label}`} className="payload returns" title={payloadText(r.payload!)}>
          ← {r.code} {r.payload!.model}
        </span>
      ))}
      {!published.request && !happy.length && <span className="none">no body</span>}
      {failures > 0 && (
        <span className="failures" title="Failure responses the contract declares">
          {failures} {failures === 1 ? 'failure' : 'failures'}
        </span>
      )}
    </span>
  )
}

function tableTitle(t: TableAccess): string {
  const parts = CRUD_OPS.filter((x) => t.by[x].length).map(
    (x) => `${x}: ${t.by[x].map((o) => o.message?.contractRef ?? shortStep(o.message?.label)).join(', ')}`,
  )
  if (!t.declared) parts.unshift('not declared as a table')
  for (const gap of t.gaps) parts.push(GAP_TEXT[gap])
  return [t.table, ...parts].join('\n')
}
