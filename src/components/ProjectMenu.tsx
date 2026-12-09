import { useEffect, useRef, useState } from 'react'
import { listProjects, type ProjectSummary } from '../persist/db'
import { createProject, deleteProjectById, renameProjectById } from '../state/projectActions'
import { switchToProject } from '../state/switchProject'
import { useStore } from '../state/store'
import { defaultDsl } from '../templates/patterns'
import { ConfirmDelete, RenameDialog } from './ProjectDialogs'

/**
 * Projects live in IndexedDB. The toolbar's way in to switching, creating,
 * renaming and deleting them; the sequences themselves are in
 * `state/projectActions.ts` and `state/switchProject.ts`, shared with the
 * explorer. Each flushes the open project first, because autosave is debounced
 * and the last few keystrokes may not have landed yet.
 */
export function ProjectMenu({ onToast }: { onToast: (m: string) => void }) {
  const projects = useStore((s) => s.projects)
  const projectId = useStore((s) => s.projectId)
  const projectName = useStore((s) => s.projectName)
  const text = useStore((s) => s.text)
  const setProjects = useStore((s) => s.setProjects)
  const renameProject = useStore((s) => s.renameProject)

  const [open, setOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<ProjectSummary | null>(null)
  const host = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => {
      if (!host.current?.contains(e.target as globalThis.Node)) setOpen(false)
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])

  const refresh = async () => setProjects(await listProjects())

  const switchTo = async (id: string) => {
    if (id === projectId) {
      setOpen(false)
      return
    }
    // Flush, load, and re-point the workspace at the new project's documents —
    // all three, in that order. `switchProject` owns the sequence because the
    // file explorer does the same thing.
    const opened = await switchToProject(id)
    if (!opened) {
      onToast('That project could not be read.')
      await refresh()
      return
    }
    await refresh()
    setOpen(false)
    onToast(`Opened “${opened.name}”`)
  }

  const create = async (dsl: string, baseName: string) => {
    const created = await createProject(dsl, baseName)
    setOpen(false)
    onToast(`Created “${created.name}”`)
  }

  const remove = async (target: ProjectSummary) => {
    setConfirmDelete(null)
    setOpen(false)
    await deleteProjectById(target.id)
    onToast(`Deleted “${target.name}”`)
  }

  return (
    <div className="dropdown" ref={host}>
      <button
        className={`btn project-btn${open ? ' active' : ''}`}
        onClick={() => setOpen((o) => !o)}
        title="Switch, create or delete a project"
      >
        <span className="project-name">{projectName}</span>
        <span style={{ color: 'var(--text-faint)' }}>▾</span>
      </button>

      {open && (
        <div className="menu" style={{ left: 0, right: 'auto', minWidth: 288 }} role="menu">
          <div className="group-label">
            Projects{projects.length ? ` (${projects.length})` : ''}
          </div>

          {!projects.length && (
            <div className="ctx-label" style={{ textTransform: 'none', letterSpacing: 0 }}>
              Nothing saved yet.
            </div>
          )}

          {projects.map((p) => (
            <div key={p.id} className="project-row">
              <button className="project-open" onClick={() => void switchTo(p.id)}>
                <span className="ctx-tick">{p.id === projectId ? '✓' : ''}</span>
                <span className="ctx-text">{p.name}</span>
                <small>{relative(p.savedAt)}</small>
              </button>
              <button
                className="btn ghost sm danger"
                title={`Delete “${p.name}”`}
                aria-label={`Delete ${p.name}`}
                onClick={() => setConfirmDelete(p)}
              >
                ✕
              </button>
            </div>
          ))}

          <div className="divider" />
          <button onClick={() => void create(defaultDsl(), 'Untitled')}>
            New project <small>from the starter</small>
          </button>
          <button onClick={() => void create('sequenceDiagram\n', 'Blank')}>
            New blank project
          </button>
          <button onClick={() => void create(text, `${projectName} copy`)}>
            Duplicate this one
          </button>
          <button
            onClick={() => {
              setRenaming(true)
              setOpen(false)
            }}
          >
            Rename…
          </button>
        </div>
      )}

      {renaming && (
        <RenameDialog
          current={projectName}
          onClose={() => setRenaming(false)}
          onSave={async (name) => {
            if (projectId) await renameProjectById(projectId, name)
            else renameProject(name)
            setRenaming(false)
            onToast(`Renamed to “${name}”`)
          }}
        />
      )}

      {confirmDelete && (
        <ConfirmDelete
          project={confirmDelete}
          isCurrent={confirmDelete.id === projectId}
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => void remove(confirmDelete)}
        />
      )}
    </div>
  )
}

function relative(iso: string): string {
  const then = new Date(iso).getTime()
  if (!Number.isFinite(then)) return ''
  const mins = Math.round((Date.now() - then) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}
