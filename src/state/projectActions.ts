import {
  deleteProject,
  listProjects,
  loadProject,
  makeProject,
  saveProject,
  setCurrentProjectId,
  uniqueProjectName,
} from '../persist/db'
import { defaultDsl } from '../templates/patterns'
import { usePanels } from './panels'
import { saveCurrent, writeProject } from './saveCurrent'
import { useStore } from './store'

/**
 * Creating, duplicating, renaming and deleting projects, everywhere it can
 * happen.
 *
 * The toolbar's project menu and the explorer's right-click menu both do these,
 * so — as with `switchToProject` — the sequences live here rather than in
 * either component. Each one ends by re-reading the project list, because the
 * explorer and the menu both draw from it and neither would notice otherwise.
 *
 * They act on any project, not only the open one. The store only holds the open
 * project, so anything else goes straight to storage.
 */

const refresh = async () => useStore.getState().setProjects(await listProjects())

/** A new project from `dsl`, opened in place of the current one. */
export async function createProject(dsl: string, baseName: string): Promise<{ name: string }> {
  await saveCurrent()
  const all = await listProjects()
  const project = makeProject(uniqueProjectName(all, baseName), dsl)
  await saveProject(project)
  await setCurrentProjectId(project.id)
  useStore.getState().openProject(project)
  usePanels.getState().rebaseTo(project.id)
  await refresh()
  return { name: project.name }
}

/**
 * A copy of any project, opened. The open one is copied from the editor, so
 * edits the autosave has not written yet come along.
 */
export async function duplicateProject(id: string): Promise<{ name: string } | null> {
  const { projectId, projectName, text } = useStore.getState()
  if (id === projectId) return createProject(text, `${projectName} copy`)
  const source = await loadProject(id)
  if (!source) return null
  return createProject(source.dsl, `${source.name} copy`)
}

/** Resolves `false` when the project is not in storage to rename. */
export async function renameProjectById(id: string, name: string): Promise<boolean> {
  const { projectId, text, renameProject } = useStore.getState()
  if (id === projectId) {
    renameProject(name)
    await writeProject(id, name, text)
  } else {
    const stored = await loadProject(id)
    if (!stored) {
      await refresh()
      return false
    }
    await writeProject(id, name, stored.dsl)
  }
  await refresh()
  return true
}

/** Delete any project. Deleting the open one opens another, or a fresh one. */
export async function deleteProjectById(id: string): Promise<void> {
  await deleteProject(id)
  const all = await listProjects()
  useStore.getState().setProjects(all)
  if (id !== useStore.getState().projectId) return

  // Deleting the open one has to leave something open.
  const next = all[0] ? await loadProject(all[0].id) : null
  if (next) {
    useStore.getState().openProject(next)
    usePanels.getState().rebaseTo(next.id)
    await setCurrentProjectId(next.id)
  } else {
    const fresh = makeProject('Untitled', defaultDsl())
    await saveProject(fresh)
    await setCurrentProjectId(fresh.id)
    useStore.getState().openProject(fresh)
    usePanels.getState().rebaseTo(fresh.id)
    await refresh()
  }
}
