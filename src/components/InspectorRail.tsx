import { paneIds, usePanels } from '../state/panels'
import { shortcutOf } from '../state/docId'

/**
 * The inspector's way back once it is closed.
 *
 * When the rail strip of closed panes went — views open from the explorer now —
 * the inspector lost the only thing on screen that said it existed. It is a tool
 * rather than a file, so the explorer does not list it, and ⌘B and the View
 * menu are both invisible until you know to look. So it keeps one rail of its
 * own, on the right edge where it opens by default, mirroring the explorer's on
 * the left.
 */
export function InspectorRail() {
  const closed = usePanels((s) => !paneIds(s.root).includes('inspector'))
  const openDoc = usePanels((s) => s.openDoc)
  if (!closed) return null

  return (
    <button
      className="pane-rail inspector-rail"
      onClick={() => openDoc('inspector')}
      title={`Open the inspector (${shortcutOf('inspector')})`}
      aria-label="Open the inspector"
    >
      <span className="chev">‹</span>
      <span className="rail-label">Inspector</span>
    </button>
  )
}
