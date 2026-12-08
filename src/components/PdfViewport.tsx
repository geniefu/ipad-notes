import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { ChevronLeft, ChevronRight, FilePlus2, LayoutGrid, RotateCcw, Upload } from 'lucide-react';
import type {
  AnnotationItem,
  DocumentAnnotations,
  LaserPoint,
  LineAnnotation,
  NormalizedPoint,
  PageSize,
  RectAnnotation,
  RectFillMode,
  StrokeAnnotation,
  ToolType,
  ViewportTransform,
} from '../types/annotation';
import { PageThumbnailsModal } from './PageThumbnailsModal';
import {
  LASER_TTL_MS,
  drawAnnotation,
  drawEraserCursor,
  drawLaserTrail,
  drawLongPressProgress,
  drawSelectionOverlay,
  drawStrokeSegment,
} from '../utils/canvasRenderer';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  type SelectionHandleKind,
  clamp,
  constrainToSquare,
  getSelectionBoxMetrics,
  hitTestAnnotation,
  hitTestSelectionHandle,
  resizeAnnotationByCorner,
  rotateAnnotation,
  screenToInfiniteNormalized,
  translateAnnotation,
  zoomAroundFocalPoint,
} from '../utils/geometry';
import { usePdfPageRenderer } from '../hooks/usePdfPageRenderer';
import { useViewportGestures } from '../hooks/useViewportGestures';

interface PdfViewportProps {
  pdfDoc: PDFDocumentProxy | null;
  pageNumber: number;
  numPages: number;
  annotations: AnnotationItem[];
  allAnnotations: DocumentAnnotations;
  tool: ToolType;
  color: string;
  strokeWidth: number;
  rectFillMode: RectFillMode;
  lockSquare: boolean;
  pencilOnly: boolean;
  viewport: ViewportTransform;
  onViewportChange: (next: ViewportTransform) => void;
  selectedId: string | null;
  onSelectAnnotation: (id: string | null) => void;
  onUpdateAnnotation: (item: AnnotationItem) => void;
  onBasePageSizeChange?: (size: PageSize) => void;
  onAddAnnotation: (item: AnnotationItem) => void;
  onSnipCapture: (payload: {
    dataUrl: string;
    widthNorm: number;
    heightNorm: number;
    aspectRatio: number;
  }) => void;
  onEraseAnnotations: (ids: string[]) => void;
  onPageChange: (nextPage: number) => void;
  onInsertBlankPage: () => void;
  onMovePage: (fromPage: number, toPage: number) => Promise<void>;
  onCreateBlankNotebook: () => void;
  onOpenFileClick: () => void;
  onResetZoomRequestRef: React.MutableRefObject<(() => void) | null>;
}

function makeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const LONG_PRESS_DURATION_MS = 1000;
const LONG_PRESS_SHOW_RING_MS = 160;
const LONG_PRESS_MOVE_TOLERANCE_PX = 10;
const SELECT_DRAG_THRESHOLD_PX = 3;

function getViewportDpr(): number {
  return Math.min(window.devicePixelRatio || 1, 2.2);
}

/**
 * Configure a viewport-sized canvas context so drawing in page pixel space
 * (0..basePageSize.width, 0..basePageSize.height) maps directly onto the infinite screen
 * at the exact current viewport pan & zoom with retina sharpness.
 */
function applyViewportCanvasTransform(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  dpr: number
): void {
  ctx.setTransform(dpr * vp.scale, 0, 0, dpr * vp.scale, vp.offsetX * dpr, vp.offsetY * dpr);
}

export const PdfViewport: React.FC<PdfViewportProps> = ({
  pdfDoc,
  pageNumber,
  numPages,
  annotations,
  allAnnotations,
  tool,
  color,
  strokeWidth,
  rectFillMode,
  lockSquare,
  pencilOnly,
  viewport,
  onViewportChange,
  selectedId,
  onSelectAnnotation,
  onUpdateAnnotation,
  onBasePageSizeChange,
  onAddAnnotation,
  onSnipCapture,
  onEraseAnnotations,
  onPageChange,
  onInsertBlankPage,
  onMovePage,
  onCreateBlankNotebook,
  onOpenFileClick,
  onResetZoomRequestRef,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pageWrapperRef = useRef<HTMLDivElement | null>(null);
  const pdfCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const annoCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const liveCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [containerSize, setContainerSize] = useState<PageSize>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 900,
    height: typeof window !== 'undefined' ? Math.max(400, window.innerHeight - 100) : 700,
  }));
  const [settledScale, setSettledScale] = useState<number>(1);
  const [hiddenErasedIds, setHiddenErasedIds] = useState<Set<string>>(() => new Set());
  const [draggingItemId, setDraggingItemId] = useState<string | null>(null);
  const [showThumbnails, setShowThumbnails] = useState<boolean>(false);
  const [imageLoadTick, setImageLoadTick] = useState<number>(0);

  const redrawViewportCanvasesRef = useRef<((vp: ViewportTransform) => void) | null>(null);

  const { viewportRef, applyViewportDirect, commitViewportNow } = useViewportGestures({
    pdfDoc,
    viewport,
    containerRef,
    pageWrapperRef,
    onViewportChange,
    onFrameTransform: (vp) => redrawViewportCanvasesRef.current?.(vp),
  });

  const activeTouchesRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStateRef = useRef<{
    initialDist: number;
    initialMidX: number;
    initialMidY: number;
    initialViewport: ViewportTransform;
  } | null>(null);

  const panStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startOffsetX: number;
    startOffsetY: number;
  } | null>(null);

  const drawStateRef = useRef<{
    pointerId: number;
    pointerType: string;
    mode: 'stroke' | 'shape' | 'eraser' | 'laser' | 'snip';
    draftItem: AnnotationItem | null;
    renderedPointCount: number;
    snipStart: NormalizedPoint | null;
    snipEnd: NormalizedPoint | null;
    eraserPos: NormalizedPoint | null;
    erasedIds: Set<string>;
  } | null>(null);

  const transformStateRef = useRef<{
    pointerId: number;
    itemId: string;
    handle: SelectionHandleKind;
    originalItem: AnnotationItem;
    previewItem: AnnotationItem;
    startPoint: NormalizedPoint;
    startClientX: number;
    startClientY: number;
    centerPx: { x: number; y: number };
    startAngle: number;
    hasChanged: boolean;
  } | null>(null);

  const longPressRef = useRef<{
    pointerId: number;
    targetId: string;
    startClientX: number;
    startClientY: number;
    nx: number;
    ny: number;
    startedAt: number;
    rafId: number | null;
  } | null>(null);

  const laserPointsRef = useRef<LaserPoint[]>([]);
  const laserRafRef = useRef<number | null>(null);
  const liveOverlayRafRef = useRef<number | null>(null);
  const prevAnnoRenderRef = useRef<{
    items: AnnotationItem[];
    width: number;
    height: number;
    vp: ViewportTransform;
    hadHidden: boolean;
    imageLoadTick: number;
  } | null>(null);

  // Measure container size responsively whenever the viewport mounts (once pdfDoc is loaded)
  const hasDocument = Boolean(pdfDoc);
  useLayoutEffect(() => {
    if (!hasDocument) return;
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        setContainerSize((prev) =>
          prev.width === el.clientWidth && prev.height === el.clientHeight
            ? prev
            : { width: el.clientWidth, height: el.clientHeight }
        );
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasDocument]);

  // Center page inside container at scale 1
  const fitPageToContainer = useCallback(
    (pageW: number, pageH: number, contW: number, contH: number) => {
      const offsetX = Math.round((contW - pageW) / 2);
      const offsetY = Math.round(Math.max(16, (contH - pageH) / 2));
      applyViewportDirect({ scale: 1, offsetX, offsetY }, true);
      setSettledScale(1);
    },
    [applyViewportDirect]
  );

  // Preserve user's zoomed focal region when collapsing toolbar or resizing viewport
  const preserveViewportOnResize = useCallback(
    (prevBase: PageSize, nextBase: PageSize, prevCont: PageSize, nextCont: PageSize) => {
      const cur = viewportRef.current;
      // If user is at default unzoomed fit, keep page cleanly centered
      if (Math.abs(cur.scale - 1) < 0.02) {
        fitPageToContainer(nextBase.width, nextBase.height, nextCont.width, nextCont.height);
        return;
      }

      const prevVisualW = prevBase.width * cur.scale;
      const prevVisualH = prevBase.height * cur.scale;
      const centerNormX = (prevCont.width / 2 - cur.offsetX) / Math.max(1, prevVisualW);
      const centerNormY = (prevCont.height / 2 - cur.offsetY) / Math.max(1, prevVisualH);

      const nextScale = clamp(prevVisualW / Math.max(1, nextBase.width), MIN_ZOOM, MAX_ZOOM);
      const nextOffsetX = nextCont.width / 2 - centerNormX * nextBase.width * nextScale;
      const nextOffsetY = nextCont.height / 2 - centerNormY * nextBase.height * nextScale;

      applyViewportDirect({ scale: nextScale, offsetX: nextOffsetX, offsetY: nextOffsetY }, true);
    },
    [viewportRef, fitPageToContainer, applyViewportDirect]
  );

  const basePageSize = usePdfPageRenderer({
    pdfDoc,
    pageNumber,
    numPages,
    containerSize,
    settledScale,
    pdfCanvasRef,
    onFitPage: fitPageToContainer,
    onContainerResizeWithPage: preserveViewportOnResize,
  });

  useEffect(() => {
    onBasePageSizeChange?.(basePageSize);
  }, [basePageSize, onBasePageSizeChange]);

  useEffect(() => {
    onResetZoomRequestRef.current = () => {
      fitPageToContainer(
        basePageSize.width,
        basePageSize.height,
        containerSize.width,
        containerSize.height
      );
    };
  }, [basePageSize, containerSize, fitPageToContainer, onResetZoomRequestRef]);

  // Debounce high-res re-render after zooming stops
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSettledScale(viewport.scale);
    }, 160);
    return () => window.clearTimeout(timer);
  }, [viewport.scale]);

  // Close thumbnails modal only when switching to a brand-new document (cleared to null)
  useEffect(() => {
    if (!pdfDoc) {
      setShowThumbnails(false);
    }
  }, [pdfDoc]);

  // Block iPadOS Safari Scribble / text-selection / rubber-band gestures on the drawing stage
  // so the OS never fires unexpected `pointercancel` mid-stroke.
  useEffect(() => {
    if (!hasDocument) return;
    const el = containerRef.current;
    if (!el) return;
    const preventNativeTouch = (e: TouchEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest('button, input, form, .page-nav-pill, .zoom-reset-fab, .thumbs-backdrop')) {
        return;
      }
      if (e.cancelable) {
        e.preventDefault();
      }
    };
    el.addEventListener('touchstart', preventNativeTouch, { passive: false });
    el.addEventListener('touchmove', preventNativeTouch, { passive: false });
    return () => {
      el.removeEventListener('touchstart', preventNativeTouch);
      el.removeEventListener('touchmove', preventNativeTouch);
    };
  }, [hasDocument]);

  // Render committed annotations onto the infinite viewport-sized canvas
  const renderAnnotationsLayer = useCallback(
    (vp: ViewportTransform, allowAppendOnly = false) => {
      const canvas = annoCanvasRef.current;
      if (!canvas) return;
      const dpr = getViewportDpr();
      const targetW = Math.max(1, Math.round(containerSize.width * dpr));
      const targetH = Math.max(1, Math.round(containerSize.height * dpr));
      const hasHidden = hiddenErasedIds.size > 0 || draggingItemId !== null;
      const prev = prevAnnoRenderRef.current;

      const canAppendOnly =
        allowAppendOnly &&
        !hasHidden &&
        prev !== null &&
        !prev.hadHidden &&
        prev.width === targetW &&
        prev.height === targetH &&
        prev.vp.scale === vp.scale &&
        prev.vp.offsetX === vp.offsetX &&
        prev.vp.offsetY === vp.offsetY &&
        prev.imageLoadTick === imageLoadTick &&
        canvas.width === targetW &&
        canvas.height === targetH &&
        annotations.length === prev.items.length + 1 &&
        prev.items.every((item, idx) => item === annotations[idx]);

      if (canAppendOnly) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          applyViewportCanvasTransform(ctx, vp, dpr);
          const newest = annotations[annotations.length - 1];
          drawAnnotation(ctx, newest, basePageSize.width, basePageSize.height, () => {
            setImageLoadTick((n) => n + 1);
          });
          prevAnnoRenderRef.current = {
            items: annotations,
            width: targetW,
            height: targetH,
            vp: { ...vp },
            hadHidden: false,
            imageLoadTick,
          };
          return;
        }
      }

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, targetW, targetH);
      applyViewportCanvasTransform(ctx, vp, dpr);

      const visibleItems = hasHidden
        ? annotations.filter(
            (item) => !hiddenErasedIds.has(item.id) && item.id !== draggingItemId
          )
        : annotations;
      for (const item of visibleItems) {
        drawAnnotation(ctx, item, basePageSize.width, basePageSize.height, () => {
          setImageLoadTick((n) => n + 1);
        });
      }
      prevAnnoRenderRef.current = {
        items: annotations,
        width: targetW,
        height: targetH,
        vp: { ...vp },
        hadHidden: hasHidden,
        imageLoadTick,
      };
    },
    [
      containerSize.width,
      containerSize.height,
      basePageSize.width,
      basePageSize.height,
      annotations,
      hiddenErasedIds,
      draggingItemId,
      imageLoadTick,
    ]
  );

  useEffect(() => {
    if (!hasDocument) return;
    renderAnnotationsLayer(viewportRef.current, true);
  }, [hasDocument, viewport, renderAnnotationsLayer, viewportRef]);

  // Ensure live overlay canvas matches viewport pixel size
  const ensureLiveCanvasSize = useCallback(() => {
    const canvas = liveCanvasRef.current;
    if (!canvas) return null;
    const dpr = getViewportDpr();
    const targetW = Math.max(1, Math.round(containerSize.width * dpr));
    const targetH = Math.max(1, Math.round(containerSize.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    return canvas;
  }, [containerSize.width, containerSize.height]);

  const clearLiveCanvas = useCallback(() => {
    const canvas = ensureLiveCanvasSize();
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }, [ensureLiveCanvasSize]);

  const renderLiveOverlay = useCallback(
    (vpOverride?: ViewportTransform) => {
      const canvas = ensureLiveCanvasSize();
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const vp = vpOverride ?? viewportRef.current;
      const dpr = getViewportDpr();

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      applyViewportCanvasTransform(ctx, vp, dpr);

      const pageW = basePageSize.width;
      const pageH = basePageSize.height;

      const ds = drawStateRef.current;
      if (ds?.draftItem) {
        drawAnnotation(ctx, ds.draftItem, pageW, pageH);
      }

      const ts = transformStateRef.current;
      if (ts) {
        drawAnnotation(ctx, ts.previewItem, pageW, pageH);
        drawSelectionOverlay(ctx, ts.previewItem, basePageSize, vp.scale, pageW, pageH);
      } else if (tool === 'select' && selectedId) {
        const selectedItem = annotations.find((a) => a.id === selectedId);
        if (selectedItem) {
          drawSelectionOverlay(ctx, selectedItem, basePageSize, vp.scale, pageW, pageH);
        }
      }

      if (ds?.mode === 'eraser' && ds.eraserPos) {
        const eraserRadiusPagePx = 16 / Math.max(0.5, vp.scale);
        drawEraserCursor(ctx, ds.eraserPos.x, ds.eraserPos.y, eraserRadiusPagePx, pageW, pageH);
      }

      if (ds?.mode === 'snip' && ds.snipStart && ds.snipEnd) {
        const x = Math.min(ds.snipStart.x, ds.snipEnd.x) * pageW;
        const y = Math.min(ds.snipStart.y, ds.snipEnd.y) * pageH;
        const w = Math.abs(ds.snipEnd.x - ds.snipStart.x) * pageW;
        const h = Math.abs(ds.snipEnd.y - ds.snipStart.y) * pageH;
        ctx.save();
        ctx.fillStyle = 'rgba(22, 163, 74, 0.14)';
        ctx.strokeStyle = '#16a34a';
        ctx.lineWidth = 2 / Math.max(0.5, vp.scale);
        ctx.setLineDash([8 / Math.max(0.5, vp.scale), 5 / Math.max(0.5, vp.scale)]);
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
        ctx.restore();
      }

      if (laserPointsRef.current.length > 0) {
        const now = performance.now();
        const alive = drawLaserTrail(ctx, laserPointsRef.current, pageW, pageH, now);
        if (alive) {
          laserPointsRef.current = laserPointsRef.current.filter((p) => now - p.timestamp < LASER_TTL_MS);
        } else {
          laserPointsRef.current = [];
        }
      }

      const lp = longPressRef.current;
      if (lp) {
        const elapsed = performance.now() - lp.startedAt;
        if (elapsed >= LONG_PRESS_SHOW_RING_MS) {
          const progress =
            (elapsed - LONG_PRESS_SHOW_RING_MS) /
            (LONG_PRESS_DURATION_MS - LONG_PRESS_SHOW_RING_MS);
          drawLongPressProgress(ctx, lp.nx, lp.ny, progress, basePageSize, vp.scale, pageW, pageH);
        }
      }
    },
    [ensureLiveCanvasSize, basePageSize, viewportRef, tool, selectedId, annotations]
  );

  // Sync both viewport canvases on every gesture animation frame so PDF & infinite notes stay locked together
  redrawViewportCanvasesRef.current = (vp: ViewportTransform) => {
    renderAnnotationsLayer(vp, false);
    if (
      (tool === 'select' && selectedId) ||
      transformStateRef.current ||
      drawStateRef.current ||
      laserPointsRef.current.length > 0 ||
      longPressRef.current
    ) {
      renderLiveOverlay(vp);
    }
  };

  // Keep selection handles rendered and crisp whenever selection, zoom, or annotations change
  useEffect(() => {
    if (!pdfDoc) return;
    if (transformStateRef.current || drawStateRef.current) return;
    if (tool === 'select' && selectedId) {
      renderLiveOverlay();
    } else if (laserPointsRef.current.length === 0) {
      clearLiveCanvas();
    }
  }, [pdfDoc, tool, selectedId, annotations, basePageSize, viewport.scale, settledScale, renderLiveOverlay, clearLiveCanvas]);

  const scheduleLiveOverlayRender = useCallback(() => {
    if (liveOverlayRafRef.current !== null) return;
    liveOverlayRafRef.current = requestAnimationFrame(() => {
      liveOverlayRafRef.current = null;
      renderLiveOverlay();
    });
  }, [renderLiveOverlay]);

  const startLaserLoop = useCallback(() => {
    if (laserRafRef.current !== null) return;
    const tick = () => {
      renderLiveOverlay();
      if (laserPointsRef.current.length > 0) {
        laserRafRef.current = requestAnimationFrame(tick);
      } else {
        laserRafRef.current = null;
      }
    };
    laserRafRef.current = requestAnimationFrame(tick);
  }, [renderLiveOverlay]);

  const cancelLongPress = useCallback(
    (redraw = false) => {
      const lp = longPressRef.current;
      if (!lp) return;
      if (lp.rafId !== null) {
        cancelAnimationFrame(lp.rafId);
      }
      longPressRef.current = null;
      if (redraw) {
        renderLiveOverlay();
      }
    },
    [renderLiveOverlay]
  );

  const startSolidRectLongPress = useCallback(
    (pointerId: number, clientX: number, clientY: number, pt: NormalizedPoint) => {
      // Find topmost solid-filled rectangle under the pointer
      const hitTol = 6 / Math.max(0.5, viewportRef.current.scale);
      let solidRect: RectAnnotation | null = null;
      for (let i = annotations.length - 1; i >= 0; i--) {
        const item = annotations[i];
        if (
          item.kind === 'rect' &&
          item.fillMode === 'solid' &&
          hitTestAnnotation(item, pt, basePageSize, hitTol)
        ) {
          solidRect = item;
          break;
        }
      }
      if (!solidRect) return;

      cancelLongPress(false);
      const targetId = solidRect.id;
      const startedAt = performance.now();
      const state = {
        pointerId,
        targetId,
        startClientX: clientX,
        startClientY: clientY,
        nx: pt.x,
        ny: pt.y,
        startedAt,
        rafId: null as number | null,
      };
      longPressRef.current = state;

      const tick = () => {
        const cur = longPressRef.current;
        if (!cur || cur.pointerId !== pointerId || cur.targetId !== targetId) return;
        const elapsed = performance.now() - cur.startedAt;
        if (elapsed >= LONG_PRESS_DURATION_MS) {
          longPressRef.current = null;
          // Cancel any pending pan / transform / draft stroke before deleting cover
          panStateRef.current = null;
          transformStateRef.current = null;
          drawStateRef.current = null;
          setDraggingItemId(null);
          if (selectedId === targetId) {
            onSelectAnnotation(null);
          }
          onEraseAnnotations([targetId]);
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate(25);
          }
          clearLiveCanvas();
          return;
        }
        if (elapsed >= LONG_PRESS_SHOW_RING_MS) {
          renderLiveOverlay();
        }
        cur.rafId = requestAnimationFrame(tick);
      };

      state.rafId = requestAnimationFrame(tick);
    },
    [
      annotations,
      basePageSize,
      viewportRef,
      cancelLongPress,
      selectedId,
      onSelectAnnotation,
      onEraseAnnotations,
      clearLiveCanvas,
      renderLiveOverlay,
    ]
  );

  useEffect(() => {
    return () => {
      if (laserRafRef.current !== null) cancelAnimationFrame(laserRafRef.current);
      if (liveOverlayRafRef.current !== null) cancelAnimationFrame(liveOverlayRafRef.current);
      if (longPressRef.current?.rafId != null) cancelAnimationFrame(longPressRef.current.rafId);
    };
  }, []);

  const getPageRect = () => pageWrapperRef.current?.getBoundingClientRect() ?? null;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pdfDoc) return;
    const container = containerRef.current;
    if (!container) return;

    e.preventDefault();
    try {
      (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
    } catch {
      // iPadOS Safari may reject pointer capture on transient palm/system touches
    }

    // Apple Pencil always has highest priority: flush any dangling stroke & clear stale palm touches
    if (e.pointerType === 'pen') {
      activeTouchesRef.current.clear();
      pinchStateRef.current = null;
      panStateRef.current = null;
      if (drawStateRef.current?.draftItem && drawStateRef.current.pointerId !== e.pointerId) {
        onAddAnnotation(drawStateRef.current.draftItem);
        drawStateRef.current = null;
      }
    }

    // While actively writing with Apple Pencil, completely ignore resting palm touches
    if (
      e.pointerType === 'touch' &&
      (drawStateRef.current?.pointerType === 'pen' ||
        transformStateRef.current !== null)
    ) {
      return;
    }

    // Track touch pointers for pinch-to-zoom
    if (e.pointerType === 'touch') {
      activeTouchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activeTouchesRef.current.size === 2) {
        // Cancel any ongoing single-finger draw/pan/transform/long-press and start pinch zoom
        cancelLongPress(false);
        drawStateRef.current = null;
        transformStateRef.current = null;
        panStateRef.current = null;
        if (draggingItemId !== null) setDraggingItemId(null);
        if (hiddenErasedIds.size > 0) setHiddenErasedIds(new Set());
        clearLiveCanvas();

        const pts = Array.from(activeTouchesRef.current.values());
        const rect = container.getBoundingClientRect();
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const midX = (pts[0].x + pts[1].x) / 2 - rect.left;
        const midY = (pts[0].y + pts[1].y) / 2 - rect.top;

        pinchStateRef.current = {
          initialDist: Math.max(1, dist),
          initialMidX: midX,
          initialMidY: midY,
          initialViewport: { ...viewportRef.current },
        };
        return;
      }
    }

    const pageRect = getPageRect();

    // Check if pointer pressed on a solid cover rectangle (anywhere on the infinite canvas)
    if (pageRect && tool !== 'eraser' && tool !== 'snip') {
      const lpPt = screenToInfiniteNormalized(e.clientX, e.clientY, pageRect, e.pressure);
      startSolidRectLongPress(e.pointerId, e.clientX, e.clientY, lpPt);
    }

    // Palm rejection: if Pencil-only mode is ON, fingers pan instead of drawing
    const isFingerPan = pencilOnly && e.pointerType === 'touch';
    if (tool === 'pan' || isFingerPan || e.button === 1) {
      panStateRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startOffsetX: viewportRef.current.offsetX,
        startOffsetY: viewportRef.current.offsetY,
      };
      return;
    }

    if (!pageRect) return;

    // Infinite canvas: allow writing and drawing anywhere on screen, inside or outside the PDF page
    const pt = screenToInfiniteNormalized(e.clientX, e.clientY, pageRect, e.pressure);

    if (tool === 'select') {
      const currentSelected = selectedId
        ? annotations.find((a) => a.id === selectedId) ?? null
        : null;

      let targetItem: AnnotationItem | null = null;
      let handle: SelectionHandleKind | null = null;

      if (currentSelected) {
        handle = hitTestSelectionHandle(
          currentSelected,
          pt,
          basePageSize,
          viewportRef.current.scale
        );
        if (handle) {
          targetItem = currentSelected;
        }
      }

      if (!targetItem) {
        const hitTol = 14 / Math.max(0.5, viewportRef.current.scale);
        for (let i = annotations.length - 1; i >= 0; i--) {
          if (hitTestAnnotation(annotations[i], pt, basePageSize, hitTol)) {
            targetItem = annotations[i];
            handle = 'move';
            break;
          }
        }
      }

      if (!targetItem || !handle) {
        if (selectedId !== null) onSelectAnnotation(null);
        clearLiveCanvas();
        return;
      }

      if (targetItem.id !== selectedId) {
        onSelectAnnotation(targetItem.id);
      }

      const box = getSelectionBoxMetrics(targetItem, basePageSize);
      const startAngle = Math.atan2(
        pt.y * basePageSize.height - box.cy,
        pt.x * basePageSize.width - box.cx
      );

      transformStateRef.current = {
        pointerId: e.pointerId,
        itemId: targetItem.id,
        handle,
        originalItem: targetItem,
        previewItem: targetItem,
        startPoint: pt,
        startClientX: e.clientX,
        startClientY: e.clientY,
        centerPx: { x: box.cx, y: box.cy },
        startAngle,
        hasChanged: false,
      };
      renderLiveOverlay();
      return;
    }

    if (tool === 'snip') {
      drawStateRef.current = {
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        mode: 'snip',
        draftItem: null,
        renderedPointCount: 0,
        snipStart: pt,
        snipEnd: pt,
        eraserPos: null,
        erasedIds: new Set(),
      };
      renderLiveOverlay();
      return;
    }

    if (tool === 'laser') {
      drawStateRef.current = {
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        mode: 'laser',
        draftItem: null,
        renderedPointCount: 0,
        snipStart: null,
        snipEnd: null,
        eraserPos: null,
        erasedIds: new Set(),
      };
      laserPointsRef.current.push({ x: pt.x, y: pt.y, timestamp: performance.now() });
      startLaserLoop();
      return;
    }

    if (tool === 'eraser') {
      const hitIds = annotations
        .filter((item) => hitTestAnnotation(item, pt, basePageSize, 16 / viewportRef.current.scale))
        .map((i) => i.id);
      const erasedSet = new Set(hitIds);
      drawStateRef.current = {
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        mode: 'eraser',
        draftItem: null,
        renderedPointCount: 0,
        snipStart: null,
        snipEnd: null,
        eraserPos: pt,
        erasedIds: erasedSet,
      };
      if (erasedSet.size > 0) {
        setHiddenErasedIds(new Set(erasedSet));
      }
      renderLiveOverlay();
      return;
    }

    if (tool === 'pen' || tool === 'highlighter') {
      const isHighlighter = tool === 'highlighter';
      const draft: StrokeAnnotation = {
        id: makeId(),
        kind: tool,
        color,
        width: isHighlighter ? strokeWidth * 3.6 : strokeWidth,
        opacity: isHighlighter ? 0.38 : 1,
        points: [pt],
      };
      drawStateRef.current = {
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        mode: 'stroke',
        draftItem: draft,
        renderedPointCount: 0,
        snipStart: null,
        snipEnd: null,
        eraserPos: null,
        erasedIds: new Set(),
      };

      if (tool === 'pen') {
        const canvas = ensureLiveCanvasSize();
        const ctx = canvas?.getContext('2d');
        if (canvas && ctx) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          applyViewportCanvasTransform(ctx, viewportRef.current, getViewportDpr());
          drawStrokeSegment(ctx, draft, 0, basePageSize.width, basePageSize.height);
          drawStateRef.current.renderedPointCount = 1;
        }
      } else {
        renderLiveOverlay();
      }
      return;
    }

    if (tool === 'line' || tool === 'dashed-line' || tool === 'arrow') {
      const draft: LineAnnotation = {
        id: makeId(),
        kind: tool === 'arrow' ? 'arrow' : 'line',
        color,
        width: strokeWidth,
        opacity: 1,
        ...(tool === 'dashed-line' ? { dashed: true } : {}),
        start: pt,
        end: pt,
      };
      drawStateRef.current = {
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        mode: 'shape',
        draftItem: draft,
        renderedPointCount: 0,
        snipStart: null,
        snipEnd: null,
        eraserPos: null,
        erasedIds: new Set(),
      };
      renderLiveOverlay();
      return;
    }

    if (tool === 'rect') {
      const draft: RectAnnotation = {
        id: makeId(),
        kind: 'rect',
        color,
        width: strokeWidth,
        fillMode: rectFillMode,
        start: pt,
        end: pt,
      };
      drawStateRef.current = {
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        mode: 'shape',
        draftItem: draft,
        renderedPointCount: 0,
        snipStart: null,
        snipEnd: null,
        eraserPos: null,
        erasedIds: new Set(),
      };
      renderLiveOverlay();
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pdfDoc) return;
    const container = containerRef.current;

    // Cancel 2s solid-rect long-press if pointer moves beyond tolerance
    const lp = longPressRef.current;
    if (lp && lp.pointerId === e.pointerId) {
      const moved = Math.hypot(e.clientX - lp.startClientX, e.clientY - lp.startClientY);
      if (moved > LONG_PRESS_MOVE_TOLERANCE_PX) {
        cancelLongPress(true);
      }
    }

    // Update pinch-to-zoom directly on DOM via RAF
    if (e.pointerType === 'touch' && activeTouchesRef.current.has(e.pointerId)) {
      activeTouchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pinchStateRef.current && activeTouchesRef.current.size === 2 && container) {
        const pts = Array.from(activeTouchesRef.current.values());
        const rect = container.getBoundingClientRect();
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const midX = (pts[0].x + pts[1].x) / 2 - rect.left;
        const midY = (pts[0].y + pts[1].y) / 2 - rect.top;

        const { initialDist, initialMidX, initialMidY, initialViewport } = pinchStateRef.current;
        const nextScale = clamp(initialViewport.scale * (dist / initialDist), MIN_ZOOM, MAX_ZOOM);
        const zoomed = zoomAroundFocalPoint(initialViewport, nextScale, initialMidX, initialMidY);
        applyViewportDirect({
          scale: zoomed.scale,
          offsetX: zoomed.offsetX + (midX - initialMidX),
          offsetY: zoomed.offsetY + (midY - initialMidY),
        });
        return;
      }
    }

    // Pan directly on DOM via RAF
    if (panStateRef.current && panStateRef.current.pointerId === e.pointerId) {
      const dx = e.clientX - panStateRef.current.startX;
      const dy = e.clientY - panStateRef.current.startY;
      applyViewportDirect({
        ...viewportRef.current,
        offsetX: panStateRef.current.startOffsetX + dx,
        offsetY: panStateRef.current.startOffsetY + dy,
      });
      return;
    }

    // Active selection transform (move / resize / rotate / line-arrow endpoints)
    const ts = transformStateRef.current;
    if (ts && ts.pointerId === e.pointerId) {
      if (
        !ts.hasChanged &&
        ts.handle === 'move' &&
        Math.hypot(e.clientX - ts.startClientX, e.clientY - ts.startClientY) < SELECT_DRAG_THRESHOLD_PX
      ) {
        return;
      }

      const pageRect = getPageRect();
      if (!pageRect) return;
      const pt = screenToInfiniteNormalized(e.clientX, e.clientY, pageRect);

      if (ts.handle === 'move') {
        ts.previewItem = translateAnnotation(
          ts.originalItem,
          pt.x - ts.startPoint.x,
          pt.y - ts.startPoint.y
        );
      } else if (
        (ts.handle === 'start' || ts.handle === 'end') &&
        (ts.originalItem.kind === 'line' || ts.originalItem.kind === 'arrow')
      ) {
        ts.previewItem = {
          ...ts.originalItem,
          [ts.handle]: { x: pt.x, y: pt.y },
        };
      } else if (ts.handle === 'rotate') {
        const currAngle = Math.atan2(
          pt.y * basePageSize.height - ts.centerPx.y,
          pt.x * basePageSize.width - ts.centerPx.x
        );
        let delta = currAngle - ts.startAngle;
        if (e.shiftKey) {
          const snap = Math.PI / 12; // 15-degree increments
          delta = Math.round(delta / snap) * snap;
        }
        ts.previewItem = rotateAnnotation(ts.originalItem, delta, basePageSize);
      } else if (
        ts.handle === 'nw' ||
        ts.handle === 'ne' ||
        ts.handle === 'se' ||
        ts.handle === 'sw'
      ) {
        ts.previewItem = resizeAnnotationByCorner(
          ts.originalItem,
          ts.handle,
          pt,
          basePageSize,
          e.shiftKey
        );
      }

      if (!ts.hasChanged) {
        setDraggingItemId(ts.itemId);
      }
      ts.hasChanged = true;
      renderLiveOverlay();
      return;
    }

    const ds = drawStateRef.current;
    if (!ds || ds.pointerId !== e.pointerId) return;

    const pageRect = getPageRect();
    if (!pageRect) return;

    // Use coalesced events when available, filtering out occasional Safari (0, 0) glitches
    const nativeEv = e.nativeEvent as PointerEvent;
    const rawCoalesced =
      typeof nativeEv.getCoalescedEvents === 'function' ? nativeEv.getCoalescedEvents() : [];
    const validCoalesced = rawCoalesced.filter(
      (ev) => !(ev.clientX === 0 && ev.clientY === 0 && (nativeEv.clientX !== 0 || nativeEv.clientY !== 0))
    );
    const events: PointerEvent[] = validCoalesced.length > 0 ? validCoalesced : [nativeEv];

    if (ds.mode === 'snip') {
      ds.snipEnd = screenToInfiniteNormalized(e.clientX, e.clientY, pageRect);
      renderLiveOverlay();
      return;
    }

    if (ds.mode === 'laser') {
      const now = performance.now();
      for (const ev of events) {
        const pt = screenToInfiniteNormalized(ev.clientX, ev.clientY, pageRect);
        laserPointsRef.current.push({ x: pt.x, y: pt.y, timestamp: now });
      }
      startLaserLoop();
      return;
    }

    if (ds.mode === 'eraser') {
      const pt = screenToInfiniteNormalized(e.clientX, e.clientY, pageRect);
      ds.eraserPos = pt;
      const hitIds = annotations
        .filter(
          (item) =>
            !ds.erasedIds.has(item.id) &&
            hitTestAnnotation(item, pt, basePageSize, 16 / viewportRef.current.scale)
        )
        .map((i) => i.id);
      if (hitIds.length > 0) {
        hitIds.forEach((id) => ds.erasedIds.add(id));
        setHiddenErasedIds(new Set(ds.erasedIds));
      }
      scheduleLiveOverlayRender();
      return;
    }

    if (ds.mode === 'stroke' && ds.draftItem && (ds.draftItem.kind === 'pen' || ds.draftItem.kind === 'highlighter')) {
      const prevLen = ds.draftItem.points.length;
      const minStep = 0.0004 / Math.max(1, viewportRef.current.scale);
      for (const ev of events) {
        const pt = screenToInfiniteNormalized(ev.clientX, ev.clientY, pageRect, ev.pressure);
        const last = ds.draftItem.points[ds.draftItem.points.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) > minStep) {
          ds.draftItem.points.push(pt);
        }
      }

      if (ds.draftItem.points.length > prevLen) {
        if (ds.draftItem.kind === 'pen') {
          // O(1) incremental live stroke segment drawing in viewport space
          const canvas = ensureLiveCanvasSize();
          const ctx = canvas?.getContext('2d');
          if (canvas && ctx) {
            applyViewportCanvasTransform(ctx, viewportRef.current, getViewportDpr());
            drawStrokeSegment(
              ctx,
              ds.draftItem,
              ds.renderedPointCount,
              basePageSize.width,
              basePageSize.height
            );
            ds.renderedPointCount = ds.draftItem.points.length;
          }
        } else {
          scheduleLiveOverlayRender();
        }
      }
      return;
    }

    if (ds.mode === 'shape' && ds.draftItem) {
      let endPt = screenToInfiniteNormalized(e.clientX, e.clientY, pageRect);
      if (ds.draftItem.kind === 'rect') {
        if (lockSquare || e.shiftKey) {
          endPt = constrainToSquare(ds.draftItem.start, endPt, basePageSize);
        }
        ds.draftItem.end = endPt;
      } else if (ds.draftItem.kind === 'line' || ds.draftItem.kind === 'arrow') {
        ds.draftItem.end = endPt;
      }
      scheduleLiveOverlayRender();
    }
  };

  const finishPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    let gestureEnded = false;

    if (longPressRef.current?.pointerId === e.pointerId) {
      cancelLongPress(true);
    }

    if (e.pointerType === 'touch') {
      activeTouchesRef.current.delete(e.pointerId);
      if (activeTouchesRef.current.size < 2 && pinchStateRef.current) {
        pinchStateRef.current = null;
        gestureEnded = true;
      }
    }

    if (panStateRef.current?.pointerId === e.pointerId) {
      panStateRef.current = null;
      gestureEnded = true;
    }

    if (gestureEnded) {
      commitViewportNow();
    }

    const ts = transformStateRef.current;
    if (ts && ts.pointerId === e.pointerId) {
      const committed = ts.hasChanged ? ts.previewItem : null;
      transformStateRef.current = null;
      setDraggingItemId(null);
      if (committed) {
        // Keep the live overlay showing the committed position immediately until React re-renders
        const canvas = ensureLiveCanvasSize();
        const ctx = canvas?.getContext('2d');
        if (canvas && ctx) {
          const vp = viewportRef.current;
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          applyViewportCanvasTransform(ctx, vp, getViewportDpr());
          drawAnnotation(ctx, committed, basePageSize.width, basePageSize.height);
          drawSelectionOverlay(
            ctx,
            committed,
            basePageSize,
            vp.scale,
            basePageSize.width,
            basePageSize.height
          );
        }
        onUpdateAnnotation(committed);
      } else {
        renderLiveOverlay();
      }
      return;
    }

    const ds = drawStateRef.current;
    if (!ds || ds.pointerId !== e.pointerId) return;

    if (ds.mode === 'snip' && ds.snipStart && ds.snipEnd) {
      const minX = Math.min(ds.snipStart.x, ds.snipEnd.x);
      const maxX = Math.max(ds.snipStart.x, ds.snipEnd.x);
      const minY = Math.min(ds.snipStart.y, ds.snipEnd.y);
      const maxY = Math.max(ds.snipStart.y, ds.snipEnd.y);
      const widthNorm = maxX - minX;
      const heightNorm = maxY - minY;
      const dxPx = widthNorm * basePageSize.width;
      const dyPx = heightNorm * basePageSize.height;

      if (dxPx > 12 && dyPx > 12) {
        const pdfCanvas = pdfCanvasRef.current;
        const maxCropDim = 1600;
        const dpr = getViewportDpr();
        let outW = Math.max(1, Math.round(dxPx * Math.max(1.5, dpr)));
        let outH = Math.max(1, Math.round(dyPx * Math.max(1.5, dpr)));
        if (outW > maxCropDim || outH > maxCropDim) {
          const down = maxCropDim / Math.max(outW, outH);
          outW = Math.max(1, Math.round(outW * down));
          outH = Math.max(1, Math.round(outH * down));
        }

        const crop = document.createElement('canvas');
        crop.width = outW;
        crop.height = outH;
        const cctx = crop.getContext('2d');
        if (cctx) {
          cctx.fillStyle = '#ffffff';
          cctx.fillRect(0, 0, outW, outH);

          // Map infinite page coordinates so (minX, minY) -> (0, 0) and (maxX, maxY) -> (outW, outH)
          const scaleX = outW / (widthNorm * basePageSize.width);
          const scaleY = outH / (heightNorm * basePageSize.height);
          cctx.save();
          cctx.scale(scaleX, scaleY);
          cctx.translate(-minX * basePageSize.width, -minY * basePageSize.height);

          if (pdfCanvas && pdfCanvas.width > 0 && pdfCanvas.height > 0) {
            cctx.drawImage(pdfCanvas, 0, 0, basePageSize.width, basePageSize.height);
          }
          for (const item of annotations) {
            drawAnnotation(cctx, item, basePageSize.width, basePageSize.height);
          }
          cctx.restore();

          const useJpeg = outW * outH > 900_000;
          const dataUrl = useJpeg
            ? crop.toDataURL('image/jpeg', 0.92)
            : crop.toDataURL('image/png');
          onSnipCapture({
            dataUrl,
            widthNorm,
            heightNorm,
            aspectRatio: dxPx / Math.max(1, dyPx),
          });
        }
      }
    } else if (ds.mode === 'eraser') {
      if (ds.erasedIds.size > 0) {
        onEraseAnnotations(Array.from(ds.erasedIds));
      }
      setHiddenErasedIds(new Set());
    } else if (ds.draftItem) {
      if (ds.draftItem.kind === 'line' || ds.draftItem.kind === 'arrow' || ds.draftItem.kind === 'rect') {
        const dx = Math.abs(ds.draftItem.end.x - ds.draftItem.start.x) * basePageSize.width;
        const dy = Math.abs(ds.draftItem.end.y - ds.draftItem.start.y) * basePageSize.height;
        if (Math.hypot(dx, dy) > 4) {
          onAddAnnotation(ds.draftItem);
        }
      } else {
        onAddAnnotation(ds.draftItem);
      }
    }

    drawStateRef.current = null;
    if (laserPointsRef.current.length === 0) {
      clearLiveCanvas();
    } else {
      renderLiveOverlay();
    }
  };

  if (!pdfDoc) {
    return (
      <div className="empty-stage">
        <div className="empty-card">
          <div className="empty-icon">
            <Upload size={34} strokeWidth={1.8} />
          </div>
          <div className="empty-title-row">
            <h1>極簡 PDF 筆記</h1>
            <span className="app-version-tag">1.0.2</span>
          </div>
          <p>專為 iPad 與 Apple Pencil 設計。開啟本機 PDF 或單張／多張圖片即可畫記、局部放大並合併存成 PDF，檔案全程不離機。</p>
          <div className="empty-actions">
            <button type="button" className="primary-cta" onClick={onOpenFileClick}>
              <Upload size={18} />
              開啟 PDF 或圖片
            </button>
            <button type="button" className="secondary-cta" onClick={onCreateBlankNotebook}>
              <FilePlus2 size={18} />
              新建空白筆記
            </button>
          </div>
          <div className="empty-hints">
            <span>Apple Pencil 防誤觸</span>
            <span>雙指縮放・一鍵還原</span>
            <span>直線・箭頭・方框・鐳射筆</span>
          </div>
        </div>
      </div>
    );
  }

  const cursorClass =
    tool === 'select'
      ? 'cursor-default'
      : tool === 'pan'
        ? 'cursor-grab'
        : tool === 'eraser'
          ? 'cursor-eraser'
          : 'cursor-crosshair';

  return (
    <div
      ref={containerRef}
      className={`viewport-stage ${cursorClass}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishPointer}
      onPointerCancel={finishPointer}
    >
      <div
        ref={pageWrapperRef}
        className="pdf-page-wrapper"
        style={{
          width: `${basePageSize.width}px`,
          height: `${basePageSize.height}px`,
          transform: `translate3d(${viewport.offsetX}px, ${viewport.offsetY}px, 0) scale(${viewport.scale})`,
        }}
      >
        <canvas ref={pdfCanvasRef} className="page-canvas pdf-layer" />
      </div>

      {/* Infinite-space viewport-sized annotation & live interaction canvases */}
      <canvas ref={annoCanvasRef} className="viewport-canvas annotation-layer" />
      <canvas ref={liveCanvasRef} className="viewport-canvas live-layer" />

      {Math.abs(viewport.scale - 1) > 0.02 && (
        <button
          type="button"
          className="zoom-reset-fab"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() =>
            fitPageToContainer(
              basePageSize.width,
              basePageSize.height,
              containerSize.width,
              containerSize.height
            )
          }
          title="一鍵還原 100% 原始比例"
          aria-label="一鍵還原 100%"
        >
          <RotateCcw size={15} />
          <span>{Math.round(viewport.scale * 100)}% 還原</span>
        </button>
      )}

      {numPages >= 1 && (
        <div className="page-nav-pill" onPointerDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="nav-btn"
            disabled={pageNumber <= 1}
            onClick={() => onPageChange(pageNumber - 1)}
            aria-label="上一頁"
          >
            <ChevronLeft size={18} />
          </button>

          <button
            type="button"
            className="page-indicator-btn"
            onClick={() => setShowThumbnails(true)}
            title="檢視所有頁面縮圖並快速跳頁"
            aria-label="開啟頁面縮圖總覽"
          >
            <LayoutGrid size={14} />
            <span>
              {pageNumber} / {numPages}
            </span>
          </button>

          <button
            type="button"
            className="nav-btn"
            disabled={pageNumber >= numPages}
            onClick={() => onPageChange(pageNumber + 1)}
            aria-label="下一頁"
          >
            <ChevronRight size={18} />
          </button>

          <span className="nav-divider" />

          <button
            type="button"
            className="nav-btn"
            onClick={onInsertBlankPage}
            title="在目前頁後方插入空白頁"
            aria-label="插入空白頁"
          >
            <FilePlus2 size={16} />
          </button>
        </div>
      )}

      {showThumbnails && (
        <PageThumbnailsModal
          pdfDoc={pdfDoc}
          numPages={numPages}
          currentPage={pageNumber}
          allAnnotations={allAnnotations}
          onSelectPage={onPageChange}
          onInsertBlankPage={onInsertBlankPage}
          onMovePage={onMovePage}
          onClose={() => setShowThumbnails(false)}
        />
      )}
    </div>
  );
};
