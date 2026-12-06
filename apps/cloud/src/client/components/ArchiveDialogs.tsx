import type { BulkResult, Entry } from "@cloudsync/domain"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@cloudsync/ui/components/alert-dialog"
import { Button } from "@cloudsync/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@cloudsync/ui/components/dialog"
import { Input } from "@cloudsync/ui/components/input"
import { Exit } from "effect"
import { AsyncResult } from "effect/reactivity"
import { ChevronRight, Folder } from "lucide-react"
import {
  bulkAtom,
  createFolderAtom,
  deletePermanentlyAtom,
  moveAtom,
  moveFolderAtom,
  moveFolderIdAtom,
  moveSourceAtom,
  mutate,
  newFolderNameAtom,
  newFolderOpenAtom,
  pendingDeleteAtom,
  registry,
  renameAtom,
  renameEntryAtom,
  renameValueAtom,
  trashAtom,
} from "../state"
import { useAtomValue } from "../use-atom"

export function NewFolderDialog({
  open,
  name,
  parentId,
}: {
  readonly open: boolean
  readonly name: string
  readonly parentId: string | null
}) {
  const busy = useAtomValue(createFolderAtom).waiting
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        registry.set(newFolderOpenAtom, next)
        if (!next) registry.set(newFolderNameAtom, "")
      }}
    >
      <DialogContent>
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            if (!name.trim()) return
            void mutate(createFolderAtom, { parentId, name: name.trim() }).then((exit) => {
              if (Exit.isFailure(exit)) return
              registry.set(newFolderOpenAtom, false)
              registry.set(newFolderNameAtom, "")
            })
          }}
        >
          <DialogHeader>
            <DialogTitle>New folder</DialogTitle>
            <DialogDescription>Created in the folder you are viewing.</DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            value={name}
            onChange={(event) => registry.set(newFolderNameAtom, event.target.value)}
            placeholder="Folder name"
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => registry.set(newFolderOpenAtom, false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!name.trim() || busy}>
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function RenameDialog({
  entry,
  value,
  onRenamed,
}: {
  readonly entry: Entry | null
  readonly value: string
  readonly onRenamed?: (entry: Entry, renamed: Entry) => void
}) {
  const busy = useAtomValue(renameAtom).waiting
  return (
    <Dialog
      open={entry !== null}
      onOpenChange={(open) => {
        if (!open) registry.set(renameEntryAtom, null)
      }}
    >
      <DialogContent>
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            if (!entry || !value.trim() || value.trim() === entry.name) {
              registry.set(renameEntryAtom, null)
              return
            }
            void mutate(renameAtom, { entry, name: value.trim() }).then((exit) => {
              if (Exit.isSuccess(exit)) {
                registry.set(renameEntryAtom, null)
                onRenamed?.(entry, exit.value)
              }
            })
          }}
        >
          <DialogHeader>
            <DialogTitle>Rename</DialogTitle>
            <DialogDescription>Choose a new name for “{entry?.name}”.</DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            value={value}
            ref={(input) => {
              if (!input || input.dataset.selectedFor === entry?.id) return
              input.dataset.selectedFor = entry?.id ?? ""
              const dot = input.value.lastIndexOf(".")
              if (entry?.kind === "file" && dot > 0) input.setSelectionRange(0, dot)
              else input.select()
            }}
            onChange={(event) => registry.set(renameValueAtom, event.target.value)}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => registry.set(renameEntryAtom, null)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!value.trim() || busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function DeleteDialog({
  pending,
  onDeleted,
}: {
  readonly pending: { readonly entry: Entry; readonly permanent: boolean } | null
  readonly onDeleted?: (entry: Entry) => void
}) {
  return (
    <AlertDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) registry.set(pendingDeleteAtom, null)
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {pending?.permanent ? "Delete permanently?" : "Move to Recycle Bin?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {pending?.permanent
              ? `“${pending.entry.name}” and its contents cannot be recovered after this.`
              : `“${pending?.entry.name}” stays recoverable from the Recycle Bin for 30 days.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              if (!pending) return
              const atom = pending.permanent ? deletePermanentlyAtom : trashAtom
              const target = pending.entry
              void mutate(atom, target).then((exit) => {
                if (Exit.isFailure(exit)) return
                registry.set(pendingDeleteAtom, null)
                onDeleted?.(target)
              })
            }}
          >
            {pending?.permanent ? "Delete permanently" : "Move to Recycle Bin"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function MoveDialog({ source }: { readonly source: Entry | null }) {
  const close = () => registry.set(moveSourceAtom, null)
  return (
    <Dialog
      open={source !== null}
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent className="gap-3">
        {source ? <MovePicker source={source} close={close} /> : null}
      </DialogContent>
    </Dialog>
  )
}

export function BulkMoveDialog({
  ids,
  from,
  onBulkResult,
  onClose,
}: {
  readonly ids: ReadonlyArray<string> | null
  readonly from: string | null | undefined
  readonly onBulkResult: (result: BulkResult) => void
  readonly onClose: () => void
}) {
  return (
    <Dialog
      open={ids !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="gap-3">
        {ids ? (
          <MovePicker
            source={null}
            ids={ids}
            from={from}
            onBulkResult={onBulkResult}
            close={onClose}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

export function BulkDeleteDialog({
  pending,
  onConfirm,
  onClose,
}: {
  readonly pending: {
    readonly ids: ReadonlyArray<string>
    readonly action: "trash" | "delete"
  } | null
  readonly onConfirm: (ids: ReadonlyArray<string>, action: "trash" | "delete") => void
  readonly onClose: () => void
}) {
  return (
    <AlertDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {pending?.action === "delete"
              ? "Delete selected items permanently?"
              : "Move selected items to trash?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {pending?.ids.length ?? 0} selected items and their contents{" "}
            {pending?.action === "delete"
              ? "cannot be recovered after this."
              : "stay recoverable for 30 days."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              if (pending) onConfirm(pending.ids, pending.action)
              onClose()
            }}
          >
            {pending?.action === "delete" ? "Delete permanently" : "Move to trash"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function MovePicker({
  source,
  close,
  ids,
  from,
  onBulkResult,
}: {
  readonly source: Entry | null
  readonly close: () => void
  readonly ids?: ReadonlyArray<string>
  readonly from?: string | null
  readonly onBulkResult?: (result: BulkResult) => void
}) {
  const folderId = useAtomValue(moveFolderIdAtom)
  const result = useAtomValue(moveFolderAtom(folderId))
  const singleBusy = useAtomValue(moveAtom).waiting
  const bulkBusy = useAtomValue(bulkAtom).waiting
  const busy = ids ? bulkBusy : singleBusy
  const listing = AsyncResult.getOrElse(result, () => null)
  const folders =
    listing?.entries.filter(
      (entry) => entry.kind === "directory" && entry.id !== source?.id && !ids?.includes(entry.id),
    ) ?? []
  const unchanged = source !== null && folderId === source.parentId
  const browse = (id: string | null) => registry.set(moveFolderIdAtom, id)

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {source ? `Move “${source.name}”` : `Move ${ids?.length ?? 0} selected items`}
        </DialogTitle>
        <DialogDescription>Open the destination folder, then choose Move here.</DialogDescription>
      </DialogHeader>
      <nav
        className="flex gap-1.5 overflow-x-auto border-b border-border px-0.5 py-2 text-sm whitespace-nowrap text-muted-foreground [&_button]:border-0 [&_button]:bg-transparent [&_button]:p-0 [&_button]:text-inherit [&>span:last-child_button]:font-semibold [&>span:last-child_button]:text-foreground"
        aria-label="Destination"
      >
        {(listing?.breadcrumbs ?? []).map((crumb, index) => (
          <span key={crumb.id ?? "root"} className="inline-flex min-w-0 items-center gap-2">
            {index > 0 ? <span aria-hidden="true">/</span> : null}
            <button type="button" onClick={() => browse(crumb.id)}>
              {crumb.name}
            </button>
          </span>
        ))}
      </nav>
      <div className="grid min-h-52 max-h-[46vh] content-start overflow-y-auto [&>button]:flex [&>button]:items-center [&>button]:gap-2.5 [&>button]:rounded-md [&>button]:border-0 [&>button]:bg-transparent [&>button]:p-2.5 [&>button]:text-left [&>button]:text-foreground [&>button:hover]:bg-card [&>button_span]:flex-1 [&>button_span]:overflow-hidden [&>button_span]:text-ellipsis [&>button_span]:whitespace-nowrap">
        {listing && folders.length === 0 ? (
          <p className="m-0 px-2.5 py-6 text-center text-sm text-muted-foreground">
            No folders here
          </p>
        ) : null}
        {folders.map((folder) => (
          <button key={folder.id} type="button" onClick={() => browse(folder.id)}>
            <Folder size={18} /> <span>{folder.name}</span>
            <ChevronRight size={16} className="text-muted-foreground" />
          </button>
        ))}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button
          disabled={busy || unchanged || !listing}
          onClick={() => {
            if (ids)
              void mutate(bulkAtom, { ids, action: "move", parentId: folderId, from }).then(
                (exit) => {
                  if (Exit.isSuccess(exit)) {
                    onBulkResult?.(exit.value)
                    close()
                  }
                },
              )
            else if (source)
              void mutate(moveAtom, { entry: source, parentId: folderId }).then((exit) => {
                if (Exit.isSuccess(exit)) close()
              })
          }}
        >
          Move to {listing?.directory?.name ?? "CloudSync"}
        </Button>
      </DialogFooter>
    </>
  )
}
