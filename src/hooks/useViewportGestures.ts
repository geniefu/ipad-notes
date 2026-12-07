import { useCallback, useEffect, useRef } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { ViewportTransform } from '../types/annotation';
import { zoomAroundFocalPoint } from '../utils/geometry';

interface UseViewportGesturesOptions {
  pdfDoc: PDFDocumentProxy | null;
  viewport: ViewportTransform;
  containerRef: React.RefObject<HTMLDivElement | null>;
  pageWrapperRef: React.RefObject<HTMLDivElement | null>;
  onViewportChange: (next: ViewportTransform) => void;
  onFrameTransform?: (next: ViewportTransform) => void;
}

/**
 * Applies pan/pinch/wheel transforms directly to the DOM via requestAnimationFrame
 * so React does not re-render App & Toolbar on every pointermove/wheel tick.
 * Periodically syncs zoom scale and commits the final transform when gestures settle.
 */
export function useViewportGestures({
  pdfDoc,
  viewport,
  containerRef,
  pageWrapperRef,
  onViewportChange,
  onFrameTransform,
}: UseViewportGesturesOptions) {
  const viewportRef = useRef<ViewportTransform>(viewport);
  const onFrameTransformRef = useRef(onFrameTransform);
  onFrameTransformRef.current = onFrameTransform;
  const rafIdRef = useRef<number | null>(null);
  const syncTimerRef = useRef<number | null>(null);
  const lastSyncTimeRef = useRef<number>(0);

  // Sync ref when parent updates viewport (e.g. zoom buttons, reset, page switch)
  viewportRef.current = viewport;

  const flushDomTransform = useCallback(() => {
    rafIdRef.current = null;
    const el = pageWrapperRef.current;
    const vp = viewportRef.current;
    if (el) {
      el.style.transform = `translate3d(${vp.offsetX}px, ${vp.offsetY}px, 0) scale(${vp.scale})`;
    }
    onFrameTransformRef.current?.(vp);
  }, [pageWrapperRef]);

  const commitViewportNow = useCallback(() => {
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    lastSyncTimeRef.current = performance.now();
    onViewportChange({ ...viewportRef.current });
  }, [onViewportChange]);

  const applyViewportDirect = useCallback(
    (next: ViewportTransform, commitNow = false) => {
      viewportRef.current = next;
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(flushDomTransform);
      }

      if (commitNow) {
        commitViewportNow();
        return;
      }

      const now = performance.now();
      if (now - lastSyncTimeRef.current >= 100) {
        lastSyncTimeRef.current = now;
        onViewportChange({ ...next });
      } else if (syncTimerRef.current === null) {
        syncTimerRef.current = window.setTimeout(() => {
          syncTimerRef.current = null;
          lastSyncTimeRef.current = performance.now();
          onViewportChange({ ...viewportRef.current });
        }, 100);
      }
    },
    [flushDomTransform, commitViewportNow, onViewportChange]
  );

  // Wheel / trackpad zoom & pan
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      if (!pdfDoc) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cur = viewportRef.current;

      if (e.ctrlKey || e.metaKey) {
        const zoomFactor = Math.exp(-e.deltaY * 0.004);
        const focalX = e.clientX - rect.left;
        const focalY = e.clientY - rect.top;
        applyViewportDirect(zoomAroundFocalPoint(cur, cur.scale * zoomFactor, focalX, focalY));
      } else {
        applyViewportDirect({
          ...cur,
          offsetX: cur.offsetX - e.deltaX,
          offsetY: cur.offsetY - e.deltaY,
        });
      }
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [pdfDoc, containerRef, applyViewportDirect]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current);
      if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
    };
  }, []);

  return {
    viewportRef,
    applyViewportDirect,
    commitViewportNow,
  };
}
