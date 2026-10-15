import { usePanels } from '../state/panels'

/**
 * The explorer's way back once it is closed.
 *
 * The explorer is a fixed column rather than a dock pane, and it is the only
 * place a view is opened from — so closing it must leave something on screen to
 * reopen it with, or every closed view would be out of reach. It leaves this
 * strip on its own edge.
 */
export function ExplorerRail() {
  const toggleExplorer = usePanels((s) => s.toggleExplorer)
  return (
    <button
      className="pane-rail explorer-rail"
      onClick={toggleExplorer}
      title="Open the explorer"
      aria-label="Open the explorer"
    >
      <span className="chev">›</span>
      <span className="rail-label">Explorer</span>
    </button>
  )
}
