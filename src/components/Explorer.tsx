import { useMemo, useState } from 'react'
import { buildExplorerTree, type ExplorerRow } from '../state/explorerTree'
import { docIdsOf } from '../state/docId'
import { findPane, paneIds, usePanels } from '../state/panels'
import { deleteProjectById, duplicateProject, renameProjectById } from '../state/projectActions'
import { switchToProject } from '../state/switchProject'
import { useStore } from '../state/store'
import { ContextMenu } from './ContextMenu'
import { ConfirmDelete, RenameDialog } from './ProjectDialogs'
import { useContextMenu } from './useContextMenu'
import {
  explorerMenu,
  fileMenu,
  projectRowMenu,
  type ExplorerActions,
} from './workspaceMenus'

/**
 * The file explorer: every project, and the four views each one has.
 *
 * The rows come from `explorerTree.buildExplorerTree`, which is pure and
 * node-testable; this component does nothing but draw them and turn a click
 * into a store call. That division is the same one `dockTree`/`DockView` make,
 * and for the same reason — ordering, dirty marks and open state are exactly
 * the sort of thing that is quietly wrong and cannot be tested through JSX.
 *
 * A file is listed whether or not it has a tab: **closing a tab closes the
 * view, not the file**. That is the whole point of having an explorer at all,
 * and it is why the dock only ever holds one project's documents — anything
 * else is one click away here, so nothing is lost by not keeping a tab for it.
 */
export function Explorer({ onToast }: { onToast: (message: string) => void }) {
  const projects = useStore((s) => s.projects)
  const projectId = useStore((s) => s.projectId)
  const text = useStore((s) => s.text)
  const savedText = useStore((s) => s.savedText)

  const root = usePanels((s) => s.root)
  const activeId = usePanels((s) => s.activeId)
  const expanded = usePanels((s) => s.expanded)
  const toggleProject = usePanels((s) => s.toggleProject)
  const toggleExplorer = usePanels((s) => s.toggleExplorer)

  const rows = useMemo(
    () =>
      buildExplorerTree({
        projects,
        openIds: new Set(paneIds(root)),
        activeId,
        expanded: new Set(expanded),
        // Only the open project can differ from storage; the others are
        // whatever was last written, by definition.
        dirtyProjects: new Set(
          projectId && savedText !== null && text !== savedText ? [projectId] : [],
        ),
      }),
    [projects, root, activeId, expanded, projectId, text, savedText],
  )

  const ctx = useContextMenu()
  /** The project a dialog is open for — renaming or confirming its deletion. */
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null)

  /** Open a file, switching project first when it belongs to another one. */
  const openDocIn = async (docId: string, inProject: string) => {
    // Read live rather than from this render: "Open every file" opens several
    // in a row, and the first may have switched project under the rest.
    if (inProject !== useStore.getState().projectId) {
      const opened = await switchToProject(inProject)
      if (!opened) {
        onToast('That project could not be read.')
        return
      }
      onToast(`Opened “${opened.name}”`)
    }
    usePanels.getState().reveal(docId)
  }

  const openFile = async (row: ExplorerRow) => {
    if (row.docId) await openDocIn(row.docId, row.projectId)
  }

  const actions: ExplorerActions = {
    open: openDocIn,
    close: (id) => usePanels.getState().hide(id),
    split: (id, zone) => {
      const panels = usePanels.getState()
      const home = findPane(panels.root, id)
      if (home) panels.dockPane(id, home.path, zone)
    },
    copy: (value, what) =>
      void navigator.clipboard
        .writeText(value)
        .then(() => onToast(`Copied ${what}`))
        .catch(() => onToast('The browser blocked clipboard access.')),
    toggleProject,
    setAllExpanded: (all) =>
      usePanels.getState().setExpanded(all ? projects.map((p) => p.id) : []),
    switchTo: async (id) => {
      const opened = await switchToProject(id)
      onToast(opened ? `Opened “${opened.name}”` : 'That project could not be read.')
    },
    rename: (id, name) => setRenaming({ id, name }),
    duplicate: async (id) => {
      const copy = await duplicateProject(id)
      onToast(copy ? `Created “${copy.name}”` : 'That project could not be read.')
    },
    remove: (id, name) => setDeleting({ id, name }),
    closeExplorer: toggleExplorer,
  }

  const openIds = paneIds(root)
  const onlyPane = openIds.length === 1

  const rowMenu = (e: React.MouseEvent, row: ExplorerRow) => {
    e.stopPropagation()
    if (row.kind === 'project') {
      const docIds = docIdsOf(row.projectId)
      ctx.open(
        e,
        projectRowMenu(actions, {
          projectId: row.projectId,
          name: row.projectName,
          expanded: row.expanded,
          current: row.projectId === projectId,
          docIds,
          openIds: docIds.filter((id) => openIds.includes(id)),
          onlyPanes: onlyPane,
        }),
      )
    } else if (row.docId) {
      ctx.open(
        e,
        fileMenu(actions, {
          docId: row.docId,
          projectId: row.projectId,
          label: row.label,
          open: row.open,
          onlyPane,
        }),
      )
    }
  }

  return (
    <section className="pane explorer">
      <div className="pane-head">
        <span className="pane-title">Explorer</span>
        <span className="spacer" />
        <span className="explorer-count">
          {projects.length} {projects.length === 1 ? 'project' : 'projects'}
        </span>
        {/* Closing it leaves a rail on the left edge to bring it back — the
            explorer used to be closable only from the View menu, and reopenable
            only from there too. */}
        <button
          className="btn ghost icon pane-close"
          onClick={toggleExplorer}
          title="Close the explorer"
          aria-label="Close the explorer"
        >
          ×
        </button>
      </div>

      <div className="pane-body" onContextMenu={(e) => ctx.open(e, explorerMenu(actions))}>
        {rows.length === 0 ? (
          <p className="explorer-empty">No projects yet.</p>
        ) : (
          <div className="explorer-rows" role="tree" aria-label="Projects and files">
            {rows.map((row) =>
              row.kind === 'project' ? (
                <button
                  key={row.key}
                  className={`explorer-row project${row.openCount ? ' has-open' : ''}`}
                  role="treeitem"
                  aria-expanded={row.expanded}
                  aria-level={1}
                  onClick={() => toggleProject(row.projectId)}
                  onContextMenu={(e) => rowMenu(e, row)}
                  title={row.projectName}
                >
                  <span className="twisty">{row.expanded ? '▾' : '▸'}</span>
                  <span className="explorer-label">{row.label}</span>
                  {/* Collapsed, the folder carries the dot — otherwise an
                      unsaved change hides behind the twisty. */}
                  {row.dirty && <span className="dot" title="Unsaved changes" />}
                  {!row.expanded && row.openCount > 0 && (
                    <span className="open-count" title={`${row.openCount} open`}>
                      {row.openCount}
                    </span>
                  )}
                </button>
              ) : (
                <FileRow
                  key={row.key}
                  row={row}
                  onOpen={() => void openFile(row)}
                  onMenu={(e) => rowMenu(e, row)}
                />
              ),
            )}
          </div>
        )}
      </div>
      {ctx.menu && <ContextMenu menu={ctx.menu} onClose={ctx.close} />}

      {renaming && (
        <RenameDialog
          current={renaming.name}
          onClose={() => setRenaming(null)}
          onSave={async (name) => {
            setRenaming(null)
            const ok = await renameProjectById(renaming.id, name)
            onToast(ok ? `Renamed to “${name}”` : 'That project could not be read.')
          }}
        />
      )}

      {deleting && (
        <ConfirmDelete
          project={deleting}
          isCurrent={deleting.id === projectId}
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            setDeleting(null)
            await deleteProjectById(deleting.id)
            onToast(`Deleted “${deleting.name}”`)
          }}
        />
      )}
    </section>
  )
}

function FileRow({
  row,
  onOpen,
  onMenu,
}: {
  row: ExplorerRow
  onOpen: () => void
  onMenu: (e: React.MouseEvent) => void
}) {
  const hide = usePanels((s) => s.hide)
  const onlyPane = usePanels((s) => paneIds(s.root).length === 1)

  const title = row.readOnly
    ? `${row.label} — derived from the DSL, read-only`
    : row.derived
      ? `${row.label} — derived from the DSL, editable through its right-click menus`
      : row.label

  return (
    <div
      className={[
        'explorer-row file',
        row.open ? 'open' : '',
        row.active ? 'active' : '',
        row.derived ? 'derived' : '',
      ]
        .join(' ')
        .trim()}
      role="treeitem"
      aria-level={2}
      aria-selected={row.active}
      onContextMenu={onMenu}
    >
      <button className="explorer-open" onClick={onOpen} title={title}>
        <span className="explorer-label">{row.label}</span>
        {row.dirty && <span className="dot" title="Unsaved changes" />}
        {row.readOnly && <span className="ro" title="Read-only">RO</span>}
      </button>

      {row.open && row.docId && (
        <button
          className="explorer-close"
          onClick={() => hide(row.docId!)}
          disabled={onlyPane}
          title={onlyPane ? 'This is the only pane left open' : 'Close this tab'}
          aria-label={`Close ${row.label}`}
        >
          ×
        </button>
      )}
    </div>
  )
}
