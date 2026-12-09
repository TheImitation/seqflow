import { describe, expect, it, vi } from 'vitest'
import {
  explorerMenu,
  fileMenu,
  projectRowMenu,
  stripMenu,
  tabMenu,
  type ExplorerActions,
  type TabFacts,
  type WorkspaceActions,
} from './workspaceMenus'
import type { MenuItem, MenuSection } from './useContextMenu'

const flatten = (sections: MenuSection[]): MenuItem[] => sections.flatMap((s) => s.items)
const find = (sections: MenuSection[], label: string): MenuItem => {
  const item = flatten(sections).find((i) => i.label === label)
  if (!item) throw new Error(`No "${label}"`)
  return item
}

function workspace(): WorkspaceActions {
  return {
    close: vi.fn(),
    split: vi.fn(),
    reach: vi.fn(),
    revealInExplorer: vi.fn(),
    copy: vi.fn(),
    resetLayout: vi.fn(),
  }
}

const tab = (over: Partial<TabFacts> = {}): TabFacts => ({
  pane: 'p_a#schema',
  label: 'demo.schema',
  slot: ['p_a#schema', 'p_a#states', 'p_a#data'],
  onlyPane: false,
  tools: { inspector: 'showing' },
  ...over,
})

describe('tab menu', () => {
  it('closes the other tabs in the slot, or those to the right', () => {
    const actions = workspace()
    find(tabMenu(actions, tab({ pane: 'p_a#states' })), 'Close others').onSelect!()
    expect(vi.mocked(actions.close).mock.calls.map(([id]) => id)).toEqual(['p_a#schema', 'p_a#data'])

    const right = workspace()
    find(tabMenu(right, tab({ pane: 'p_a#states' })), 'Close to the right').onSelect!()
    expect(vi.mocked(right.close).mock.calls.map(([id]) => id)).toEqual(['p_a#data'])
  })

  it('cannot split a tab that is alone in its slot', () => {
    const menu = tabMenu(workspace(), tab({ slot: ['p_a#schema'] }))
    expect(find(menu, 'Split right').disabled).toBe(true)
    expect(find(menu, 'Close others').disabled).toBe(true)
  })

  it('splits a tabbed document off to the side', () => {
    const actions = workspace()
    find(tabMenu(actions, tab()), 'Split down').onSelect!()
    expect(actions.split).toHaveBeenCalledWith('p_a#schema', 'bottom')
  })

  it('never closes the last pane', () => {
    expect(find(tabMenu(workspace(), tab({ onlyPane: true })), 'Close').disabled).toBe(true)
  })

  it('offers the inspector by what it would do, from any tab but its own', () => {
    expect(find(tabMenu(workspace(), tab({ tools: { inspector: 'closed' } })), 'Open Inspector')).toBeTruthy()
    expect(
      find(tabMenu(workspace(), tab({ tools: { inspector: 'behind' } })), 'Bring Inspector forward'),
    ).toBeTruthy()
    const own = tabMenu(workspace(), tab({ pane: 'inspector', label: 'Inspector' }))
    expect(flatten(own).some((i) => i.label.includes('Inspector'))).toBe(false)
    // A tool is not a file: no explorer row to reveal, no file name to copy.
    expect(flatten(own).some((i) => i.label === 'Reveal in explorer')).toBe(false)
  })

  it('reaches the inspector from an empty strip', () => {
    const actions = workspace()
    find(stripMenu(actions, { inspector: 'closed' }), 'Open Inspector').onSelect!()
    expect(actions.reach).toHaveBeenCalledWith('inspector')
  })
})

function explorer(): ExplorerActions {
  return {
    open: vi.fn(),
    close: vi.fn(),
    split: vi.fn(),
    copy: vi.fn(),
    toggleProject: vi.fn(),
    setAllExpanded: vi.fn(),
    switchTo: vi.fn(),
    rename: vi.fn(),
    duplicate: vi.fn(),
    remove: vi.fn(),
    closeExplorer: vi.fn(),
  }
}

describe('explorer menus', () => {
  it('opens a file to the side by opening it, then splitting it off', async () => {
    const actions = explorer()
    const menu = fileMenu(actions, {
      docId: 'p_b#arch',
      projectId: 'p_b',
      label: 'other.arch',
      open: false,
      onlyPane: false,
    })
    expect(find(menu, 'Close tab').disabled).toBe(true)
    await find(menu, 'Open to the side').onSelect!()
    expect(actions.open).toHaveBeenCalledWith('p_b#arch', 'p_b')
    expect(actions.split).toHaveBeenCalledWith('p_b#arch', 'right')
  })

  it('closes only the open project’s tabs, and switches to any other', () => {
    const facts = {
      projectId: 'p_a',
      name: 'Demo',
      expanded: true,
      docIds: ['p_a#dsl', 'p_a#arch'],
      onlyPanes: false,
    }
    const current = explorer()
    find(projectRowMenu(current, { ...facts, current: true, openIds: ['p_a#dsl'] }), 'Close its tabs').onSelect!()
    expect(current.close).toHaveBeenCalledWith('p_a#dsl')

    const other = projectRowMenu(explorer(), { ...facts, current: false, openIds: [] })
    expect(find(other, 'Close its tabs').disabled).toBe(true)
    expect(find(other, 'Switch to this project')).toBeTruthy()
  })

  it('opens every file of a project, in order', async () => {
    const actions = explorer()
    await find(
      projectRowMenu(actions, {
        projectId: 'p_b',
        name: 'Other',
        expanded: false,
        current: false,
        docIds: ['p_b#dsl', 'p_b#arch'],
        openIds: [],
        onlyPanes: false,
      }),
      'Open every file',
    ).onSelect!()
    expect(vi.mocked(actions.open).mock.calls).toEqual([
      ['p_b#dsl', 'p_b'],
      ['p_b#arch', 'p_b'],
    ])
  })

  it('renames, duplicates and deletes any project, open or not', () => {
    for (const current of [true, false]) {
      const actions = explorer()
      const menu = projectRowMenu(actions, {
        projectId: 'p_b',
        name: 'Other',
        expanded: false,
        current,
        docIds: ['p_b#dsl'],
        openIds: [],
        onlyPanes: false,
      })
      for (const label of ['Rename…', 'Duplicate', 'Delete…']) {
        expect(find(menu, label).disabled).toBeFalsy()
        find(menu, label).onSelect!()
      }
      expect(actions.rename).toHaveBeenCalledWith('p_b', 'Other')
      expect(actions.duplicate).toHaveBeenCalledWith('p_b')
      expect(actions.remove).toHaveBeenCalledWith('p_b', 'Other')
    }
  })

  it('marks delete as dangerous and leaves it to a confirmation', () => {
    const menu = projectRowMenu(explorer(), {
      projectId: 'p_a',
      name: 'Demo',
      expanded: true,
      current: true,
      docIds: ['p_a#dsl'],
      openIds: ['p_a#dsl'],
      onlyPanes: true,
    })
    const remove = find(menu, 'Delete…')
    expect(remove.danger).toBe(true)
    // Destructive actions sit apart from the rest.
    const section = menu.find((s) => s.items.includes(remove))!
    expect(section.items.map((i) => i.id)).toEqual(['rename', 'duplicate', 'delete'])
  })

  it('expands and collapses everything from empty space', () => {
    const actions = explorer()
    find(explorerMenu(actions), 'Collapse all').onSelect!()
    expect(actions.setAllExpanded).toHaveBeenCalledWith(false)
  })
})
