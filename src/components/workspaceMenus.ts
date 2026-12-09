import { TOOL_IDS, isToolId, shortLabelOf, shortcutOf, type SlotId } from '../state/docId'
import type { MenuItem, MenuSection } from './useContextMenu'

/**
 * Right-click menus for the workspace chrome — tabs and the explorer — as pure
 * builders, the way `menus.ts` builds the canvas ones. They take what they need
 * as plain values plus a bag of actions, so they test without a store and the
 * components that call them only gather facts and wire the actions up.
 */
export interface WorkspaceActions {
  close: (id: SlotId) => void
  /** Pull a tab out of its slot into a new split beside or below it. */
  split: (id: SlotId, zone: 'right' | 'bottom') => void
  /** A tool's three-state toggle — the same as ⌘B and the View menu. */
  reach: (id: SlotId) => void
  /** Make the explorer show this document's row, opening the explorer if needed. */
  revealInExplorer: (id: SlotId) => void
  copy: (text: string, what: string) => void
  resetLayout: () => void
}

/** Whether a tool is closed, on screen, or open behind another tab. */
export type ToolState = 'closed' | 'showing' | 'behind'

/* --------------------------------------------------------------- dock tab */

export interface TabFacts {
  pane: SlotId
  /** What the tab says — a file name for a document. */
  label: string
  /** Every tab in the same slot, this one included, in strip order. */
  slot: SlotId[]
  /** The workspace never closes its last pane. */
  onlyPane: boolean
  tools: Record<string, ToolState>
}

export function tabMenu(actions: WorkspaceActions, facts: TabFacts): MenuSection[] {
  const { pane, label, slot, onlyPane } = facts
  const others = slot.filter((p) => p !== pane)
  const right = slot.slice(slot.indexOf(pane) + 1)
  const alone = !others.length
  const isDoc = !isToolId(pane)

  return [
    {
      items: [
        {
          id: 'close',
          label: 'Close',
          hint: onlyPane ? 'last pane' : undefined,
          disabled: onlyPane,
          onSelect: () => actions.close(pane),
        },
        {
          id: 'close-others',
          label: 'Close others',
          hint: others.length ? `${others.length}` : undefined,
          disabled: alone,
          onSelect: () => others.forEach((id) => actions.close(id)),
        },
        {
          id: 'close-right',
          label: 'Close to the right',
          disabled: !right.length,
          onSelect: () => right.forEach((id) => actions.close(id)),
        },
      ],
    },
    {
      label: 'Arrange',
      items: [
        {
          id: 'split-right',
          label: 'Split right',
          hint: alone ? 'alone in its slot' : undefined,
          disabled: alone,
          onSelect: () => actions.split(pane, 'right'),
        },
        {
          id: 'split-down',
          label: 'Split down',
          disabled: alone,
          onSelect: () => actions.split(pane, 'bottom'),
        },
      ],
    },
    ...(isDoc
      ? [
          {
            items: [
              {
                id: 'reveal',
                label: 'Reveal in explorer',
                onSelect: () => actions.revealInExplorer(pane),
              },
              {
                id: 'copy-name',
                label: 'Copy file name',
                onSelect: () => actions.copy(label, 'file name'),
              },
            ],
          },
        ]
      : []),
    toolsSection(actions, facts.tools, pane),
  ]
}

/** Right-click on a strip's empty space: the tools and the layout. */
export function stripMenu(actions: WorkspaceActions, tools: Record<string, ToolState>): MenuSection[] {
  return [toolsSection(actions, tools)]
}

function toolsSection(
  actions: WorkspaceActions,
  tools: Record<string, ToolState>,
  except?: SlotId,
): MenuSection {
  const rows: MenuItem[] = TOOL_IDS.filter((id) => id !== except).map((id) => {
    const state = tools[id] ?? 'closed'
    return {
      id: `tool-${id}`,
      label:
        state === 'closed'
          ? `Open ${shortLabelOf(id)}`
          : state === 'behind'
            ? `Bring ${shortLabelOf(id)} forward`
            : `Close ${shortLabelOf(id)}`,
      hint: shortcutOf(id),
      onSelect: () => actions.reach(id),
    }
  })
  return {
    label: 'Workspace',
    items: [...rows, { id: 'reset', label: 'Reset layout', onSelect: actions.resetLayout }],
  }
}

/* ---------------------------------------------------------------- explorer */

export interface ExplorerActions {
  /** Open a file, switching project first if it belongs to another one. */
  open: (docId: SlotId, projectId: string) => Promise<void> | void
  close: (id: SlotId) => void
  split: (id: SlotId, zone: 'right' | 'bottom') => void
  copy: (text: string, what: string) => void
  toggleProject: (projectId: string) => void
  setAllExpanded: (expanded: boolean) => void
  switchTo: (projectId: string) => Promise<void> | void
  /** Ask for a new name. Any project, open or not. */
  rename: (projectId: string, name: string) => void
  /** Copy a project and open the copy, as the Project menu's "Duplicate" does. */
  duplicate: (projectId: string) => Promise<void> | void
  /** Ask before deleting — the action itself is behind a confirmation. */
  remove: (projectId: string, name: string) => void
  closeExplorer: () => void
}

export interface FileFacts {
  docId: SlotId
  projectId: string
  label: string
  open: boolean
  onlyPane: boolean
}

export function fileMenu(actions: ExplorerActions, facts: FileFacts): MenuSection[] {
  const { docId, projectId, label, open, onlyPane } = facts
  return [
    {
      items: [
        {
          id: 'open',
          label: open ? 'Go to tab' : 'Open',
          onSelect: () => void actions.open(docId, projectId),
        },
        {
          id: 'open-side',
          label: 'Open to the side',
          onSelect: async () => {
            await actions.open(docId, projectId)
            actions.split(docId, 'right')
          },
        },
        {
          id: 'close',
          label: 'Close tab',
          disabled: !open || onlyPane,
          hint: !open ? 'not open' : onlyPane ? 'last pane' : undefined,
          onSelect: () => actions.close(docId),
        },
      ],
    },
    {
      items: [
        {
          id: 'copy-name',
          label: 'Copy file name',
          onSelect: () => actions.copy(label, 'file name'),
        },
      ],
    },
  ]
}

export interface ProjectFacts {
  projectId: string
  name: string
  expanded: boolean
  /** Whether this is the project whose documents the dock holds. */
  current: boolean
  /** Every document id this project has, in explorer order. */
  docIds: SlotId[]
  /** How many of them have a tab. Only ever non-zero for the current project. */
  openIds: SlotId[]
  onlyPanes: boolean
}

export function projectRowMenu(actions: ExplorerActions, facts: ProjectFacts): MenuSection[] {
  const { projectId, name, expanded, current, docIds, openIds } = facts
  const closable = openIds.length
  return [
    {
      items: [
        {
          id: 'toggle',
          label: expanded ? 'Collapse' : 'Expand',
          onSelect: () => actions.toggleProject(projectId),
        },
        ...(current
          ? []
          : [
              {
                id: 'switch',
                label: 'Switch to this project',
                hint: 'keeps the layout',
                onSelect: () => void actions.switchTo(projectId),
              },
            ]),
        {
          id: 'open-all',
          label: 'Open every file',
          hint: `${docIds.length}`,
          disabled: current && openIds.length === docIds.length,
          onSelect: async () => {
            // Opening the first switches project if needed; the rest follow.
            for (const id of docIds) await actions.open(id, projectId)
          },
        },
        {
          id: 'close-all',
          label: 'Close its tabs',
          hint: closable ? `${closable}` : undefined,
          disabled: !current || !closable,
          // The dock keeps its last pane, so one may survive — that is the rule.
          onSelect: () => openIds.forEach((id) => actions.close(id)),
        },
      ],
    },
    {
      items: [
        {
          id: 'copy-name',
          label: 'Copy project name',
          onSelect: () => actions.copy(name, 'project name'),
        },
      ],
    },
    {
      items: [
        { id: 'rename', label: 'Rename…', onSelect: () => actions.rename(projectId, name) },
        {
          id: 'duplicate',
          label: 'Duplicate',
          hint: 'opens the copy',
          onSelect: () => void actions.duplicate(projectId),
        },
        {
          id: 'delete',
          label: 'Delete…',
          danger: true,
          onSelect: () => actions.remove(projectId, name),
        },
      ],
    },
  ]
}

/** Right-click on the explorer's empty space. */
export function explorerMenu(actions: ExplorerActions): MenuSection[] {
  return [
    {
      items: [
        { id: 'expand-all', label: 'Expand all', onSelect: () => actions.setAllExpanded(true) },
        { id: 'collapse-all', label: 'Collapse all', onSelect: () => actions.setAllExpanded(false) },
      ],
    },
    {
      items: [{ id: 'close', label: 'Close explorer', onSelect: actions.closeExplorer }],
    },
  ]
}
