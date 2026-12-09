import { useMemo, useState } from 'react'
import type { CrudOp, DataAccess, DatabaseTable } from '../dsl/ast'
import { deriveAccess, touchText, touchesColumn, type Operation } from '../dsl/crud'
import { useStore } from '../state/store'
import { columnTypeLabel } from '../dsl/schema'

/**
 * The makeshift schema of what an operation publishes to the database: for
 * each table its `Data` lines name, the table's columns with a letter per
 * operation that touches each one. Built from the lines and the `table`
 * blocks — nothing here is stored, so it can never disagree with the DSL.
 */
export function OperationSchema({ messageId }: { messageId: string }) {
  const doc = useStore((s) => s.doc)
  const select = useStore((s) => s.select)
  const matrix = useMemo(() => deriveAccess(doc), [doc])
  const [everyColumn, setEveryColumn] = useState(false)

  // A reply carries the lines of its request, so selecting either finds them.
  const op: Operation | undefined =
    matrix.operations.find((o) => o.id === messageId) ??
    matrix.operations.find((o) => o.lines.some((l) => l.trigger?.id === messageId))
  if (!op) return null

  return (
    <section className="section">
      <header>
        Data access
        <span className="spacer" />
        <label className="check" title="Show the columns this operation does not touch too">
          <input
            type="checkbox"
            checked={everyColumn}
            onChange={(e) => setEveryColumn(e.target.checked)}
          />
          <span>every column</span>
        </label>
      </header>
      <div className="content">
        {[...op.columns].map(([name, touch]) => {
          const table = doc.tables.find((t) => t.name === name)
          const line = op.lines.find((l) => l.access.table === name)
          return (
            <div key={name} className="access-schema">
              <button
                className="access-schema-head"
                onClick={() => line && select({ type: 'note', id: line.note.id })}
                title="Select this Data line"
              >
                <code>{name}</code>
                <span className="touch">{touchText(touch)}</span>
              </button>
              {table ? (
                <table className="grid">
                  <tbody>
                    {table.columns
                      .map((column) => ({ column, ops: touchesColumn(touch, column.name) }))
                      .filter(({ ops }) => everyColumn || ops.length)
                      .map(({ column, ops }) => (
                        <tr key={column.name} className={ops.length ? undefined : 'untouched'}>
                          <td>
                            <code>{column.name}</code>
                            {table.primaryKey?.includes(column.name) && <span className="hint"> PK</span>}
                          </td>
                          <td>{columnTypeLabel(column)}</td>
                          <td className="ops">
                            {ops.map((x) => (
                              <span key={x} className={`crud ${x}`} title={x}>
                                {x[0].toUpperCase()}
                              </span>
                            ))}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              ) : (
                <p className="hint">Not a declared table, so it has no columns to show.</p>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

/**
 * Which columns one `Data` line touches, as ticks: a row per column of the
 * table, a column per operation the line names. Every box ticked is the
 * whole row and writes no list; untick one and the line names the rest. A
 * delete always removes the row, so it gets no column of ticks.
 */
export function LineColumns({
  access,
  table,
  onChange,
}: {
  access: DataAccess
  table: DatabaseTable
  onChange: (columns: DataAccess['columns']) => void
}) {
  const ops = access.ops.filter((x) => x !== 'delete')
  if (!ops.length || !table.columns.length) return null
  const all = table.columns.map((c) => c.name)

  const named = (op: CrudOp): string[] => access.columns?.[op] ?? all
  const has = (op: CrudOp, column: string) => named(op).some((c) => c.split('.')[0] === column)

  const toggle = (op: CrudOp, column: string, on: boolean) => {
    const current = named(op)
    const next = on
      ? [...current, column]
      : current.filter((c) => c.split('.')[0] !== column)
    if (!next.length) return
    const columns = { ...access.columns }
    // Every column ticked is the whole row, which the DSL writes as no list.
    if (all.every((c) => next.some((n) => n.split('.')[0] === c))) delete columns[op]
    else columns[op] = all.filter((c) => next.includes(c)).concat(next.filter((n) => !all.includes(n)))
    onChange(Object.keys(columns).length ? columns : undefined)
  }

  return (
    <table className="grid line-columns">
      <thead>
        <tr>
          <th>Column</th>
          <th>Type</th>
          {ops.map((x) => (
            <th key={x} className="req" title={access.columns?.[x] ? `${x}: named columns` : `${x}: the whole row`}>
              <span className={`crud ${x}`}>{x[0].toUpperCase()}</span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.columns.map((column) => (
          <tr key={column.name}>
            <td>
              <code>{column.name}</code>
            </td>
            <td>{columnTypeLabel(column)}</td>
            {ops.map((x) => {
              const on = has(x, column.name)
              const last = on && named(x).length === 1
              return (
                <td key={x} className="req">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={last}
                    title={last ? 'An operation has to touch at least one column' : undefined}
                    onChange={(e) => toggle(x, column.name, e.target.checked)}
                  />
                </td>
              )
            })}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

