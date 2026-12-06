import type { Entry } from "@cloudsync/domain"
import { Button } from "@cloudsync/ui/components/button"
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileArchive,
  FileIcon,
  FileText,
  ImageIcon,
  Maximize2,
  RotateCcw,
  Video,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react"
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { imageSource } from "../components"
import { formatBytes } from "../paths"
import { downloadAtom, mutate, retryPreviewAtom } from "../state"

const MIN_SCALE = 1
const MAX_SCALE = 5
const DOUBLE_TAP_SCALE = 2.5
const SLIDE_GAP = 28

interface GalleryLightboxProps {
  readonly entry: Entry | null
  readonly entries: ReadonlyArray<Entry>
  readonly hasMore?: boolean
  readonly onLoadMore?: () => void
  readonly onSelect: (entry: Entry) => void
  readonly onClose: () => void
}

interface Transform {
  readonly scale: number
  readonly x: number
  readonly y: number
}

const IDENTITY: Transform = { scale: 1, x: 0, y: 0 }

export function GalleryLightbox({
  entry,
  entries,
  hasMore = false,
  onLoadMore,
  onSelect,
  onClose,
}: GalleryLightboxProps) {
  const files = useMemo(() => {
    const listed = entries.filter((item) => item.kind === "file")
    if (entry && !listed.some((item) => item.id === entry.id)) {
      return [entry, ...listed]
    }
    return listed
  }, [entries, entry])

  const index = entry ? files.findIndex((item) => item.id === entry.id) : -1
  const prevEntry = index > 0 ? (files[index - 1] ?? null) : null
  const nextEntry = index >= 0 && index < files.length - 1 ? (files[index + 1] ?? null) : null

  const [chromeVisible, setChromeVisible] = useState(true)
  const [transform, setTransform] = useState<Transform>(IDENTITY)
  const [animating, setAnimating] = useState(false)
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [slideSettling, setSlideSettling] = useState(false)
  const [loadedOriginalId, setLoadedOriginalId] = useState<string | null>(null)
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null)
  const [brokenThumbs, setBrokenThumbs] = useState<ReadonlySet<string>>(() => new Set())
  const markThumbBroken = useCallback((id: string) => {
    setBrokenThumbs((prev) => (prev.has(id) ? prev : new Set(prev).add(id)))
  }, [])

  const stageRef = useRef<HTMLDivElement>(null)
  const filmstripRef = useRef<HTMLDivElement>(null)
  const activeThumbRef = useRef<HTMLButtonElement>(null)
  const transformRef = useRef(transform)
  transformRef.current = transform
  const naturalRef = useRef(naturalSize)
  naturalRef.current = naturalSize

  // Pointer gesture tracking (supports single-pointer pan/swipe and two-pointer pinch).
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef<{
    mode: "none" | "pan" | "swipe-x" | "swipe-y" | "pinch"
    startX: number
    startY: number
    startTime: number
    lastX: number
    lastY: number
    originX: number
    originY: number
    pinchStartDist: number
    pinchStartScale: number
    pinchOriginX: number
    pinchOriginY: number
    pinchMidX: number
    pinchMidY: number
    moved: boolean
    startedOnMedia: boolean
  }>({
    mode: "none",
    startX: 0,
    startY: 0,
    startTime: 0,
    lastX: 0,
    lastY: 0,
    originX: 0,
    originY: 0,
    pinchStartDist: 0,
    pinchStartScale: 1,
    pinchOriginX: 0,
    pinchOriginY: 0,
    pinchMidX: 0,
    pinchMidY: 0,
    moved: false,
    startedOnMedia: false,
  })
  const lastTap = useRef<{ time: number; x: number; y: number } | null>(null)
  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const isImage = entry?.previewKind === "image" && Boolean(imageSource(entry))

  // Reset per-item state when switching slides.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset intentionally keyed on entry id
  useEffect(() => {
    setTransform(IDENTITY)
    setAnimating(false)
    setDragOffset({ x: 0, y: 0 })
    setSlideSettling(false)
    setNaturalSize(null)
    if (settleTimer.current) {
      clearTimeout(settleTimer.current)
      settleTimer.current = null
    }
  }, [entry?.id])

  // Lock body scroll while lightbox is mounted.
  useEffect(() => {
    if (!entry) return
    const previous = document.body.style.overflow
    document.body.style.overflow = "hidden"
    return () => {
      document.body.style.overflow = previous
    }
  }, [entry])

  // Clean up timers on unmount.
  useEffect(() => {
    return () => {
      if (tapTimer.current) clearTimeout(tapTimer.current)
      if (settleTimer.current) clearTimeout(settleTimer.current)
    }
  }, [])

  // Preload neighbouring previews and auto-paginate near the end of the folder.
  useEffect(() => {
    if (index < 0) return
    for (const offset of [1, -1, 2]) {
      const neighbour = files[index + offset]
      if (!neighbour || neighbour.previewKind !== "image") continue
      const src = imageSource(neighbour)
      if (src) {
        const img = new Image()
        img.src = src
      }
    }
    if (hasMore && onLoadMore && index >= files.length - 5) {
      onLoadMore()
    }
  }, [index, files, hasMore, onLoadMore])

  // Keep the active filmstrip thumbnail centered.
  useLayoutEffect(() => {
    if (!entry?.id || !chromeVisible) return
    activeThumbRef.current?.scrollIntoView({
      behavior: "smooth",
      inline: "center",
      block: "nearest",
    })
  }, [entry?.id, chromeVisible])

  // Upgrade to the full original image when zoomed in past 1.25x so details stay crisp.
  const previewSrc = entry ? imageSource(entry) : null
  const canUpgradeOriginal = Boolean(
    isImage && entry?.contentUrl && previewSrc && entry.contentUrl !== previewSrc,
  )
  const wantOriginal = canUpgradeOriginal && transform.scale > 1.25

  useEffect(() => {
    if (!wantOriginal || !entry?.contentUrl || loadedOriginalId === entry.id) return
    let cancelled = false
    const img = new Image()
    img.src = entry.contentUrl
    img.onload = () => {
      if (!cancelled) setLoadedOriginalId(entry.id)
    }
    return () => {
      cancelled = true
    }
  }, [wantOriginal, entry?.id, entry?.contentUrl, loadedOriginalId])

  const activeImageSrc =
    entry && loadedOriginalId === entry.id && entry.contentUrl ? entry.contentUrl : previewSrc

  const clampTransform = useCallback(
    (nextScale: number, nextX: number, nextY: number): Transform => {
      const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, nextScale))
      if (scale <= 1.001) return IDENTITY
      const stage = stageRef.current
      if (!stage) return { scale, x: 0, y: 0 }
      const rect = stage.getBoundingClientRect()
      const natural = naturalRef.current
      let fitW = rect.width
      let fitH = rect.height
      if (natural && natural.w > 0 && natural.h > 0) {
        const ratio = Math.min(rect.width / natural.w, rect.height / natural.h)
        fitW = natural.w * ratio
        fitH = natural.h * ratio
      }
      const maxX = Math.max(0, (fitW * scale - rect.width) / 2)
      const maxY = Math.max(0, (fitH * scale - rect.height) / 2)
      return {
        scale,
        x: Math.max(-maxX, Math.min(maxX, nextX)),
        y: Math.max(-maxY, Math.min(maxY, nextY)),
      }
    },
    [],
  )

  const zoomAt = useCallback(
    (targetScale: number, clientX: number, clientY: number, animate = false) => {
      const stage = stageRef.current
      const cur = transformRef.current
      const clampedScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, targetScale))
      if (!stage || clampedScale <= 1.001) {
        setAnimating(animate)
        setTransform(IDENTITY)
        return
      }
      const rect = stage.getBoundingClientRect()
      const cx = clientX - (rect.left + rect.width / 2)
      const cy = clientY - (rect.top + rect.height / 2)
      const ratio = clampedScale / cur.scale
      const nextX = cx - (cx - cur.x) * ratio
      const nextY = cy - (cy - cur.y) * ratio
      setAnimating(animate)
      setTransform(clampTransform(clampedScale, nextX, nextY))
    },
    [clampTransform],
  )

  const zoomByStep = useCallback(
    (factor: number) => {
      const stage = stageRef.current
      if (!stage) return
      const rect = stage.getBoundingClientRect()
      zoomAt(
        transformRef.current.scale * factor,
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
        true,
      )
    },
    [zoomAt],
  )

  const resetZoom = useCallback(() => {
    setAnimating(true)
    setTransform(IDENTITY)
  }, [])

  const stepTo = useCallback(
    (direction: -1 | 1) => {
      const target = direction < 0 ? prevEntry : nextEntry
      if (!target) return
      onSelect(target)
    },
    [prevEntry, nextEntry, onSelect],
  )

  // Keyboard shortcuts.
  useEffect(() => {
    if (!entry) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("input, textarea, [contenteditable]")
      ) {
        return
      }
      if (event.key === "Escape") {
        event.preventDefault()
        onClose()
      } else if (event.key === "ArrowLeft") {
        event.preventDefault()
        stepTo(-1)
      } else if (event.key === "ArrowRight") {
        event.preventDefault()
        stepTo(1)
      } else if (isImage && (event.key === "+" || event.key === "=")) {
        event.preventDefault()
        zoomByStep(1.4)
      } else if (isImage && (event.key === "-" || event.key === "_")) {
        event.preventDefault()
        zoomByStep(1 / 1.4)
      } else if (isImage && event.key === "0") {
        event.preventDefault()
        resetZoom()
      } else if (event.key.toLowerCase() === "h") {
        event.preventDefault()
        setChromeVisible((visible) => !visible)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [entry, isImage, onClose, stepTo, zoomByStep, resetZoom])

  // Non-passive wheel zoom for mouse wheel & trackpad pinch on images.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage || !entry || !isImage) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.012 : 0.0025))
      zoomAt(transformRef.current.scale * factor, event.clientX, event.clientY, false)
    }
    stage.addEventListener("wheel", onWheel, { passive: false })
    return () => stage.removeEventListener("wheel", onWheel)
  }, [entry, isImage, zoomAt])

  const isInteractiveTarget = (target: EventTarget | null) =>
    target instanceof HTMLElement &&
    Boolean(target.closest("button, a, video, iframe, input, [data-gallery-chrome='true']"))

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === "mouse") return
    if (isInteractiveTarget(event.target)) return
    if (slideSettling) return

    event.currentTarget.setPointerCapture(event.pointerId)
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    const g = gesture.current

    if (pointers.current.size === 2 && isImage) {
      const [p1, p2] = Array.from(pointers.current.values())
      if (p1 && p2) {
        const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y)
        g.mode = "pinch"
        g.moved = true
        g.pinchStartDist = Math.max(1, dist)
        g.pinchStartScale = transformRef.current.scale
        g.pinchOriginX = transformRef.current.x
        g.pinchOriginY = transformRef.current.y
        g.pinchMidX = (p1.x + p2.x) / 2
        g.pinchMidY = (p1.y + p2.y) / 2
        setAnimating(false)
      }
      return
    }

    if (pointers.current.size === 1) {
      const startedOnMedia =
        event.target instanceof HTMLElement &&
        Boolean(event.target.closest("[data-gallery-media='true']"))
      g.mode = transformRef.current.scale > 1.01 ? "pan" : "none"
      g.startX = event.clientX
      g.startY = event.clientY
      g.lastX = event.clientX
      g.lastY = event.clientY
      g.startTime = performance.now()
      g.originX = transformRef.current.x
      g.originY = transformRef.current.y
      g.moved = false
      g.startedOnMedia = startedOnMedia
      setAnimating(false)
    }
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    const g = gesture.current

    if (g.mode === "pinch" && pointers.current.size >= 2) {
      const [p1, p2] = Array.from(pointers.current.values())
      const stage = stageRef.current
      if (!p1 || !p2 || !stage) return
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y)
      const midX = (p1.x + p2.x) / 2
      const midY = (p1.y + p2.y) / 2
      const nextScale = Math.min(
        MAX_SCALE,
        Math.max(MIN_SCALE, g.pinchStartScale * (dist / g.pinchStartDist)),
      )
      const rect = stage.getBoundingClientRect()
      const cx = g.pinchMidX - (rect.left + rect.width / 2)
      const cy = g.pinchMidY - (rect.top + rect.height / 2)
      const ratio = nextScale / g.pinchStartScale
      const nextX = cx - (cx - g.pinchOriginX) * ratio + (midX - g.pinchMidX)
      const nextY = cy - (cy - g.pinchOriginY) * ratio + (midY - g.pinchMidY)
      setTransform(clampTransform(nextScale, nextX, nextY))
      return
    }

    const dx = event.clientX - g.startX
    const dy = event.clientY - g.startY
    g.lastX = event.clientX
    g.lastY = event.clientY

    if (!g.moved && Math.hypot(dx, dy) > 8) {
      g.moved = true
      if (g.mode === "none") {
        g.mode = Math.abs(dx) >= Math.abs(dy) ? "swipe-x" : "swipe-y"
      }
    }

    if (!g.moved) return

    if (g.mode === "pan") {
      setTransform(clampTransform(transformRef.current.scale, g.originX + dx, g.originY + dy))
    } else if (g.mode === "swipe-x") {
      // Soft resistance at the edges of the folder so it feels springy instead of dead.
      const atStart = dx > 0 && !prevEntry
      const atEnd = dx < 0 && !nextEntry
      setDragOffset({ x: atStart || atEnd ? dx * 0.25 : dx, y: 0 })
    } else if (g.mode === "swipe-y") {
      setDragOffset({ x: 0, y: dy })
    }
  }

  const finishPointer = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    if (!pointers.current.has(event.pointerId)) return
    pointers.current.delete(event.pointerId)
    const g = gesture.current

    // Transitioning from 2-finger pinch down to 1 finger: re-anchor cleanly.
    if (g.mode === "pinch") {
      if (pointers.current.size === 1) {
        const [remaining] = Array.from(pointers.current.values())
        if (remaining) {
          g.mode = transformRef.current.scale > 1.01 ? "pan" : "none"
          g.startX = remaining.x
          g.startY = remaining.y
          g.originX = transformRef.current.x
          g.originY = transformRef.current.y
        }
      } else if (pointers.current.size === 0) {
        g.mode = "none"
      }
      return
    }

    if (pointers.current.size > 0) return

    const dx = event.clientX - g.startX
    const dy = event.clientY - g.startY
    const elapsed = Math.max(1, performance.now() - g.startTime)
    const vx = Math.abs(dx) / elapsed
    const vy = Math.abs(dy) / elapsed
    const mode = g.mode
    const moved = g.moved
    const startedOnMedia = g.startedOnMedia
    g.mode = "none"

    if (cancelled) {
      setSlideSettling(true)
      setDragOffset({ x: 0, y: 0 })
      settleTimer.current = setTimeout(() => setSlideSettling(false), 220)
      return
    }

    // Clean click / tap without dragging.
    if (!moved) {
      if (!startedOnMedia) {
        // Clicking the dark backdrop outside the image closes the gallery.
        onClose()
        return
      }
      if (!isImage) return

      const now = performance.now()
      const previous = lastTap.current
      if (
        previous &&
        now - previous.time < 280 &&
        Math.hypot(event.clientX - previous.x, event.clientY - previous.y) < 36
      ) {
        // Double-click / double-tap toggles fit <-> 2.5x zoom at cursor.
        if (tapTimer.current) {
          clearTimeout(tapTimer.current)
          tapTimer.current = null
        }
        lastTap.current = null
        if (transformRef.current.scale > 1.05) {
          resetZoom()
        } else {
          zoomAt(DOUBLE_TAP_SCALE, event.clientX, event.clientY, true)
        }
      } else {
        lastTap.current = { time: now, x: event.clientX, y: event.clientY }
        tapTimer.current = setTimeout(() => {
          setChromeVisible((visible) => !visible)
          tapTimer.current = null
        }, 230)
      }
      return
    }

    if (mode === "swipe-x") {
      const stageWidth = stageRef.current?.clientWidth ?? window.innerWidth
      const threshold = Math.min(120, stageWidth * 0.2)
      const goPrev = (dx > threshold || (dx > 24 && vx > 0.45)) && prevEntry !== null
      const goNext = (dx < -threshold || (dx < -24 && vx > 0.45)) && nextEntry !== null

      if (goPrev || goNext) {
        const target = goPrev ? prevEntry : nextEntry
        setSlideSettling(true)
        setDragOffset({ x: goPrev ? stageWidth + SLIDE_GAP : -(stageWidth + SLIDE_GAP), y: 0 })
        settleTimer.current = setTimeout(() => {
          setSlideSettling(false)
          setDragOffset({ x: 0, y: 0 })
          if (target) onSelect(target)
        }, 210)
      } else {
        setSlideSettling(true)
        setDragOffset({ x: 0, y: 0 })
        settleTimer.current = setTimeout(() => setSlideSettling(false), 210)
      }
      return
    }

    if (mode === "swipe-y") {
      if (Math.abs(dy) > 110 || (Math.abs(dy) > 36 && vy > 0.55)) {
        onClose()
      } else {
        setSlideSettling(true)
        setDragOffset({ x: 0, y: 0 })
        settleTimer.current = setTimeout(() => setSlideSettling(false), 210)
      }
    }
  }

  if (!entry) return null

  const backdropAlpha = Math.max(0.25, 1 - Math.abs(dragOffset.y) / 360)
  const dismissScale = dragOffset.y !== 0 ? Math.max(0.86, 1 - Math.abs(dragOffset.y) / 1400) : 1
  const zoomed = transform.scale > 1.01
  const showingOriginal = loadedOriginalId === entry.id && canUpgradeOriginal

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={entry.name}
      className="fixed inset-0 z-50 flex flex-col overflow-hidden text-foreground select-none"
      style={{
        backgroundColor: `rgba(5, 5, 6, ${backdropAlpha.toFixed(3)})`,
        transition: slideSettling ? "background-color 210ms ease-out" : undefined,
      }}
    >
      {/* Top HUD header */}
      <header
        data-gallery-chrome="true"
        className={`absolute top-0 right-0 left-0 z-20 flex items-center gap-1.5 bg-gradient-to-b from-black/80 via-black/45 to-transparent px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-8 transition-opacity duration-200 sm:px-5 ${
          chromeVisible ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      >
        <div className="grid min-w-0 flex-1 gap-0.5">
          <h2 className="m-0 truncate text-sm font-medium text-foreground">{entry.name}</h2>
          <p className="m-0 font-mono text-xs text-muted-foreground">
            {formatBytes(entry.size)}
            {files.length > 1 && index >= 0 ? ` · ${index + 1} / ${files.length}` : ""}
            {showingOriginal ? " · Original" : ""}
            {entry.previewStatus === "failed" ? " · preview failed" : ""}
          </p>
        </div>

        {isImage ? (
          <div className="hidden items-center gap-0.5 rounded-lg bg-black/45 p-0.5 backdrop-blur-sm sm:flex">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Zoom out"
              title="Zoom out (-)"
              disabled={transform.scale <= MIN_SCALE + 0.01}
              onClick={() => zoomByStep(1 / 1.4)}
            >
              <ZoomOut size={16} />
            </Button>
            <button
              type="button"
              className="min-w-12 rounded-md border-0 bg-transparent px-1.5 py-1 font-mono text-xs text-foreground/90 hover:bg-white/10"
              title="Reset zoom (0)"
              onClick={resetZoom}
            >
              {zoomed ? `${Math.round(transform.scale * 100)}%` : "Fit"}
            </button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Zoom in"
              title="Zoom in (+)"
              disabled={transform.scale >= MAX_SCALE - 0.01}
              onClick={() => zoomByStep(1.4)}
            >
              <ZoomIn size={16} />
            </Button>
            {canUpgradeOriginal && !showingOriginal ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Load original resolution"
                title="Load original resolution"
                onClick={() => {
                  if (entry.contentUrl) {
                    const img = new Image()
                    img.src = entry.contentUrl
                    img.onload = () => setLoadedOriginalId(entry.id)
                  }
                }}
              >
                <Maximize2 size={14} />
              </Button>
            ) : null}
          </div>
        ) : null}

        {entry.previewStatus === "failed" ? (
          <Button variant="ghost" size="sm" onClick={() => void mutate(retryPreviewAtom, entry)}>
            <RotateCcw size={15} /> Retry preview
          </Button>
        ) : null}

        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Download"
          title="Download"
          onClick={() => void mutate(downloadAtom, entry.id)}
        >
          <Download size={18} />
        </Button>

        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Close"
          title="Close (Esc)"
          onClick={onClose}
        >
          <X size={20} />
        </Button>
      </header>

      {/* Main interactive stage */}
      <div
        ref={stageRef}
        className={`relative min-h-0 flex-1 overflow-hidden touch-none ${
          isImage ? (zoomed ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in") : ""
        }`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(event) => finishPointer(event, false)}
        onPointerCancel={(event) => finishPointer(event, true)}
      >
        {/* Slide track: prev / current / next positioned side-by-side for live swipe tracking */}
        <div
          className="relative size-full"
          style={{
            transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0) scale(${dismissScale})`,
            transition: slideSettling
              ? "transform 210ms cubic-bezier(0.22, 1, 0.36, 1)"
              : undefined,
            willChange: dragOffset.x !== 0 || dragOffset.y !== 0 ? "transform" : undefined,
          }}
        >
          {/* Previous slide (visible while swiping right) */}
          {prevEntry && dragOffset.x > 0 ? (
            <div
              className="pointer-events-none absolute inset-0 flex items-center justify-center p-4 sm:p-10"
              style={{ transform: `translate3d(calc(-100% - ${SLIDE_GAP}px), 0, 0)` }}
            >
              <AdjacentSlide entry={prevEntry} />
            </div>
          ) : null}

          {/* Active slide */}
          <div className="absolute inset-0 flex items-center justify-center">
            <ActiveSlide
              entry={entry}
              imageSrc={activeImageSrc}
              transform={transform}
              animating={animating}
              onNaturalSize={(w, h) => setNaturalSize({ w, h })}
            />
          </div>

          {/* Next slide (visible while swiping left) */}
          {nextEntry && dragOffset.x < 0 ? (
            <div
              className="pointer-events-none absolute inset-0 flex items-center justify-center p-4 sm:p-10"
              style={{ transform: `translate3d(calc(100% + ${SLIDE_GAP}px), 0, 0)` }}
            >
              <AdjacentSlide entry={nextEntry} />
            </div>
          ) : null}
        </div>

        {/* Desktop side arrows */}
        {files.length > 1 ? (
          <>
            {prevEntry ? (
              <button
                type="button"
                data-gallery-chrome="true"
                className={`absolute top-1/2 left-4 z-10 grid size-11 -translate-y-1/2 place-items-center rounded-full border border-white/10 bg-black/55 text-foreground backdrop-blur-sm transition-opacity duration-200 hover:bg-black/80 max-sm:hidden ${
                  chromeVisible ? "opacity-85 hover:opacity-100" : "pointer-events-none opacity-0"
                }`}
                aria-label="Previous"
                onClick={(event) => {
                  event.stopPropagation()
                  stepTo(-1)
                }}
              >
                <ChevronLeft size={24} />
              </button>
            ) : null}
            {nextEntry ? (
              <button
                type="button"
                data-gallery-chrome="true"
                className={`absolute top-1/2 right-4 z-10 grid size-11 -translate-y-1/2 place-items-center rounded-full border border-white/10 bg-black/55 text-foreground backdrop-blur-sm transition-opacity duration-200 hover:bg-black/80 max-sm:hidden ${
                  chromeVisible ? "opacity-85 hover:opacity-100" : "pointer-events-none opacity-0"
                }`}
                aria-label="Next"
                onClick={(event) => {
                  event.stopPropagation()
                  stepTo(1)
                }}
              >
                <ChevronRight size={24} />
              </button>
            ) : null}
          </>
        ) : null}
      </div>

      {/* Bottom gallery filmstrip */}
      {files.length > 1 ? (
        <div
          data-gallery-chrome="true"
          className={`absolute right-0 bottom-0 left-0 z-20 bg-gradient-to-t from-black/85 via-black/55 to-transparent pt-6 pb-[max(0.75rem,env(safe-area-inset-bottom))] transition-opacity duration-200 ${
            chromeVisible ? "opacity-100" : "pointer-events-none opacity-0"
          }`}
        >
          <div
            ref={filmstripRef}
            className="flex items-center gap-1.5 overflow-x-auto px-4 py-1 [scrollbar-width:none] sm:justify-center-safe sm:px-6 [&::-webkit-scrollbar]:hidden"
          >
            {files.map((item) => {
              const active = item.id === entry.id
              const showThumb = Boolean(item.thumbnailUrl) && !brokenThumbs.has(item.id)
              return (
                <button
                  key={item.id}
                  ref={active ? activeThumbRef : undefined}
                  type="button"
                  aria-label={item.name}
                  aria-current={active ? "true" : undefined}
                  title={item.name}
                  onClick={() => onSelect(item)}
                  className={`relative grid size-12 shrink-0 place-items-center overflow-hidden rounded-lg border bg-[#15171b] p-0 transition-all ${
                    active
                      ? "scale-105 border-white opacity-100 ring-2 ring-white/80"
                      : "border-white/10 opacity-50 hover:opacity-90"
                  }`}
                >
                  {showThumb ? (
                    <img
                      ref={(node) => {
                        if (node?.complete && node.naturalWidth === 0) markThumbBroken(item.id)
                      }}
                      src={item.thumbnailUrl ?? undefined}
                      alt=""
                      className="size-full object-cover"
                      loading="lazy"
                      decoding="async"
                      draggable={false}
                      onError={() => markThumbBroken(item.id)}
                    />
                  ) : item.previewKind === "video" ? (
                    <Video size={16} className="text-muted-foreground" />
                  ) : item.previewKind === "pdf" ? (
                    <FileText size={16} className="text-muted-foreground" />
                  ) : item.previewKind === "image" ? (
                    <ImageIcon size={16} className="text-muted-foreground" />
                  ) : item.mimeType?.includes("zip") ? (
                    <FileArchive size={16} className="text-muted-foreground" />
                  ) : (
                    <FileIcon size={16} className="text-muted-foreground" />
                  )}
                  {item.previewKind === "video" && item.thumbnailUrl ? (
                    <span className="absolute right-0.5 bottom-0.5 rounded bg-black/75 p-0.5 text-white">
                      <Video size={9} />
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function ActiveSlide({
  entry,
  imageSrc,
  transform,
  animating,
  onNaturalSize,
}: {
  readonly entry: Entry
  readonly imageSrc: string | null
  readonly transform: Transform
  readonly animating: boolean
  readonly onNaturalSize: (w: number, h: number) => void
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const imageFailed = imageSrc !== null && failedSrc === imageSrc

  if (entry.previewKind === "video" && entry.contentUrl) {
    return (
      <div className="flex size-full items-center justify-center px-4 pt-16 pb-20 max-sm:px-0">
        {/* biome-ignore lint/a11y/useMediaCaption: personal archive media has no caption tracks */}
        <video
          key={entry.id}
          data-gallery-media="true"
          className="max-h-full max-w-full rounded-sm object-contain"
          src={entry.contentUrl}
          poster={entry.previewUrl ?? undefined}
          controls
          playsInline
          autoPlay
        />
      </div>
    )
  }

  if (entry.previewKind === "pdf" && entry.contentUrl) {
    return (
      <div className="size-full px-4 pt-16 pb-20 max-sm:px-1">
        <iframe
          key={entry.id}
          data-gallery-media="true"
          className="size-full rounded-lg border-0 bg-foreground"
          src={entry.contentUrl}
          title={entry.name}
        />
      </div>
    )
  }

  if (entry.previewKind === "image" && imageSrc && !imageFailed) {
    return (
      <img
        key={entry.id}
        ref={(node) => {
          if (node?.complete && node.naturalWidth === 0) setFailedSrc(imageSrc)
        }}
        data-gallery-media="true"
        className="max-h-full max-w-full object-contain"
        style={{
          transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
          transition: animating ? "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)" : undefined,
          willChange: transform.scale !== 1 ? "transform" : undefined,
        }}
        src={imageSrc}
        alt={entry.name}
        draggable={false}
        onLoad={(event) => {
          const img = event.currentTarget
          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
            onNaturalSize(img.naturalWidth, img.naturalHeight)
          }
        }}
        onError={() => setFailedSrc(imageSrc)}
      />
    )
  }

  return (
    <div
      data-gallery-media="true"
      className="grid place-content-center justify-items-center gap-3.5 rounded-xl border border-white/10 bg-card/90 px-8 py-7 text-muted-foreground"
    >
      {entry.previewKind === "image" ? (
        <ImageIcon size={44} strokeWidth={1.2} />
      ) : (
        <FileIcon size={44} strokeWidth={1.2} />
      )}
      <span>
        {entry.previewKind === "image" ? "Could not load image preview" : "No preview for this file"}
      </span>
      <Button variant="outline" onClick={() => void mutate(downloadAtom, entry.id)}>
        <Download /> Download
      </Button>
    </div>
  )
}

function AdjacentSlide({ entry }: { readonly entry: Entry }) {
  const src =
    entry.previewKind === "image" ? imageSource(entry) : (entry.previewUrl ?? entry.thumbnailUrl)
  if (src) {
    return (
      <img
        className="max-h-full max-w-full object-contain opacity-90"
        src={src}
        alt=""
        draggable={false}
      />
    )
  }
  return (
    <div className="grid place-items-center gap-2 text-muted-foreground">
      <FileIcon size={40} strokeWidth={1.2} />
      <span className="max-w-[30ch] truncate text-sm">{entry.name}</span>
    </div>
  )
}
