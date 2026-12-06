import { createFileRoute } from "@tanstack/react-router"
import { CheckingScreen } from "../client/components"
import { TrashShell } from "../client/components/FileBrowser"
import { registry, searchQueryAtom, visitTrash } from "../client/state"

export const Route = createFileRoute("/trash/")({
  ssr: false,
  loader: async ({ preload }) => {
    if (!preload) registry.set(searchQueryAtom, "")
    await visitTrash(null)
  },
  pendingComponent: CheckingScreen,
  component: TrashRootRoute,
})

function TrashRootRoute() {
  return <TrashShell folderId={null} />
}
