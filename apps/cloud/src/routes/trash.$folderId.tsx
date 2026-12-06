import { createFileRoute } from "@tanstack/react-router"
import { CheckingScreen } from "../client/components"
import { TrashShell } from "../client/components/FileBrowser"
import { registry, searchQueryAtom, visitTrash } from "../client/state"

export const Route = createFileRoute("/trash/$folderId")({
  ssr: false,
  loader: async ({ params, preload }) => {
    if (!preload) registry.set(searchQueryAtom, "")
    await visitTrash(params.folderId)
  },
  pendingComponent: CheckingScreen,
  component: TrashFolderRoute,
})

function TrashFolderRoute() {
  const { folderId } = Route.useParams()
  return <TrashShell folderId={folderId} />
}
