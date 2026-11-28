import type { Atom } from "effect/unstable/reactivity"
import { createContext, useCallback, useContext, useSyncExternalStore } from "react"
import { registry } from "./state"

export const ArchiveRegistryContext = createContext(registry)

export function useAtomValue<A>(atom: Atom.Atom<A>): A {
  const target = useContext(ArchiveRegistryContext)
  const subscribe = useCallback(
    (listener: () => void) => target.subscribe(atom, listener, { immediate: false }),
    [atom, target],
  )
  const getSnapshot = useCallback(() => target.get(atom), [atom, target])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
