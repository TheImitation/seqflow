import { useState } from 'react'
import { useDismiss } from './useDismiss'

/**
 * The confirm-and-name dialogs for project actions. The toolbar's project menu
 * and the explorer's right-click menu both open them; the work they confirm is
 * in `state/projectActions.ts`.
 */

export function RenameDialog({
  current,
  onClose,
  onSave,
}: {
  current: string
  onClose: () => void
  onSave: (name: string) => void
}) {
  useDismiss(onClose)
  const [name, setName] = useState(current)
  const trimmed = name.trim()

  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: 420 }} role="dialog" aria-label="Rename project">
        <header>
          <h2>Rename project</h2>
        </header>
        <div className="body">
          <label className="field">
            <span>NAME</span>
            {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
            <input
              autoFocus
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && trimmed) onSave(trimmed)
              }}
            />
          </label>
        </div>
        <footer>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!trimmed} onClick={() => onSave(trimmed)}>
            Rename
          </button>
        </footer>
      </div>
    </div>
  )
}

export function ConfirmDelete({
  project,
  isCurrent,
  onCancel,
  onConfirm,
}: {
  project: { name: string }
  isCurrent: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  useDismiss(onCancel)

  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal" style={{ maxWidth: 440 }} role="alertdialog" aria-label="Delete project">
        <header>
          <h2>Delete “{project.name}”?</h2>
        </header>
        <div className="body">
          <p className="hint">
            This removes it from browser storage and cannot be undone. Export it first if
            you want a copy.
            {isCurrent && (
              <>
                <br />
                <br />
                It is the project you have open, so another one will be opened in its
                place.
              </>
            )}
          </p>
        </div>
        <footer>
          <span className="spacer" />
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn danger-solid" onClick={onConfirm}>
            Delete
          </button>
        </footer>
      </div>
    </div>
  )
}
