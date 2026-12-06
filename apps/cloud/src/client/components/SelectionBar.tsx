import { Button } from "@cloudsync/ui/components/button"
import { Download, Move, RotateCcw, Trash2, X } from "lucide-react"

interface SelectionBarProps {
  readonly view: "files" | "recycle"
  readonly selectedCount: number
  readonly selectingAll: boolean
  readonly bulkBusy: boolean
  readonly searchLoading: boolean
  readonly onSelectAll: () => void
  readonly onClear: () => void
  readonly onDownloadZip: () => void
  readonly onMove: () => void
  readonly onTrash: () => void
  readonly onRestore: () => void
  readonly onDeletePermanently: () => void
}

export function SelectionBar({
  view,
  selectedCount,
  selectingAll,
  bulkBusy,
  searchLoading,
  onSelectAll,
  onClear,
  onDownloadZip,
  onMove,
  onTrash,
  onRestore,
  onDeletePermanently,
}: SelectionBarProps) {
  if (selectedCount === 0 && !selectingAll) return null

  return (
    <section
      className="mb-5 flex flex-wrap items-center gap-2 rounded-xl border border-ring/35 bg-card/95 px-3 py-2 shadow-sm backdrop-blur-sm"
      aria-label="Selection actions"
    >
      <span className="mr-auto text-sm font-medium text-foreground" aria-live="polite">
        {selectingAll ? "Selecting…" : `${selectedCount} selected`}
      </span>
      <Button
        variant="ghost"
        size="sm"
        disabled={selectingAll || bulkBusy || searchLoading}
        onClick={onSelectAll}
      >
        Select all
      </Button>
      {selectedCount > 0 ? (
        <>
          {view === "files" ? (
            <>
              <Button size="sm" onClick={onDownloadZip}>
                <Download size={15} /> Download ZIP
              </Button>
              <Button variant="outline" size="sm" disabled={bulkBusy} onClick={onMove}>
                <Move size={15} /> Move
              </Button>
              <Button variant="ghost" size="sm" disabled={bulkBusy} onClick={onTrash}>
                <Trash2 size={15} /> Move to trash
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" size="sm" disabled={bulkBusy} onClick={onRestore}>
                <RotateCcw size={15} /> Restore
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={bulkBusy}
                onClick={onDeletePermanently}
              >
                <Trash2 size={15} /> Delete permanently
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={bulkBusy}
            aria-label="Clear selection"
            title="Clear selection (Esc)"
            onClick={onClear}
          >
            <X size={15} />
          </Button>
        </>
      ) : null}
    </section>
  )
}
