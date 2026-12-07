import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { PageSize } from '../types/annotation';

export const MAX_CANVAS_DIM = 3600;

interface UsePdfPageRendererOptions {
  pdfDoc: PDFDocumentProxy | null;
  pageNumber: number;
  numPages: number;
  containerSize: PageSize;
  settledScale: number;
  pdfCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  onFitPage: (pageW: number, pageH: number, contW: number, contH: number) => void;
  onContainerResizeWithPage: (
    prevBase: PageSize,
    nextBase: PageSize,
    prevCont: PageSize,
    nextCont: PageSize
  ) => void;
}

/**
 * Loads the active PDF page, renders it via an offscreen double-buffer canvas
 * to eliminate white flash on zoom/page-switch, preserves zoom on toolbar toggle,
 * and prefetches adjacent pages for snappy navigation.
 */
export function usePdfPageRenderer({
  pdfDoc,
  pageNumber,
  numPages,
  containerSize,
  settledScale,
  pdfCanvasRef,
  onFitPage,
  onContainerResizeWithPage,
}: UsePdfPageRendererOptions): PageSize {
  const [basePageSize, setBasePageSize] = useState<PageSize>({ width: 612, height: 792 });

  const lastDocRef = useRef<PDFDocumentProxy | null>(null);
  const lastPageRef = useRef<number>(-1);
  const prevBaseRef = useRef<PageSize>({ width: 612, height: 792 });
  const prevContainerRef = useRef<PageSize>(containerSize);

  const onFitPageRef = useRef(onFitPage);
  onFitPageRef.current = onFitPage;
  const onResizeRef = useRef(onContainerResizeWithPage);
  onResizeRef.current = onContainerResizeWithPage;

  useEffect(() => {
    if (!pdfDoc) return;
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

    const isNewDocOrPage =
      lastDocRef.current !== pdfDoc || lastPageRef.current !== pageNumber;

    (async () => {
      const page = await pdfDoc.getPage(pageNumber);
      if (cancelled) return;

      const rawViewport = page.getViewport({ scale: 1 });
      const padX = 32;
      const padY = 48;
      const availW = Math.max(260, containerSize.width - padX);
      const availH = Math.max(320, containerSize.height - padY);
      const fitScale = Math.min(availW / rawViewport.width, availH / rawViewport.height);

      const nextBaseW = Math.round(rawViewport.width * fitScale);
      const nextBaseH = Math.round(rawViewport.height * fitScale);
      const nextBase: PageSize = { width: nextBaseW, height: nextBaseH };

      const prevBase = prevBaseRef.current;
      const prevCont = prevContainerRef.current;
      const baseChanged =
        Math.abs(prevBase.width - nextBaseW) > 1 ||
        Math.abs(prevBase.height - nextBaseH) > 1;
      const containerChanged =
        Math.abs(prevCont.width - containerSize.width) > 1 ||
        Math.abs(prevCont.height - containerSize.height) > 1;

      if (isNewDocOrPage) {
        lastDocRef.current = pdfDoc;
        lastPageRef.current = pageNumber;
        prevBaseRef.current = nextBase;
        prevContainerRef.current = containerSize;
        setBasePageSize(nextBase);
        onFitPageRef.current(nextBaseW, nextBaseH, containerSize.width, containerSize.height);
      } else if (baseChanged || containerChanged) {
        prevBaseRef.current = nextBase;
        prevContainerRef.current = containerSize;
        if (baseChanged) {
          setBasePageSize(nextBase);
        }
        onResizeRef.current(prevBase, nextBase, prevCont, containerSize);
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const qualityMult = Math.min(2.5, Math.max(1, settledScale));
      let renderPixelW = Math.round(nextBaseW * qualityMult * dpr);
      let renderPixelH = Math.round(nextBaseH * qualityMult * dpr);

      if (renderPixelW > MAX_CANVAS_DIM || renderPixelH > MAX_CANVAS_DIM) {
        const down = MAX_CANVAS_DIM / Math.max(renderPixelW, renderPixelH);
        renderPixelW = Math.round(renderPixelW * down);
        renderPixelH = Math.round(renderPixelH * down);
      }

      // Render into an offscreen buffer first so the visible canvas never flashes blank
      const offscreen = document.createElement('canvas');
      offscreen.width = renderPixelW;
      offscreen.height = renderPixelH;
      const offCtx = offscreen.getContext('2d');
      if (!offCtx) return;

      const scaleForCanvas = renderPixelW / rawViewport.width;
      const renderViewport = page.getViewport({ scale: scaleForCanvas });
      renderTask = page.render({ canvasContext: offCtx, viewport: renderViewport });

      try {
        await renderTask.promise;
      } catch {
        // Cancelled on rapid page switch or zoom
        return;
      }

      if (cancelled) return;
      const visibleCanvas = pdfCanvasRef.current;
      if (!visibleCanvas) return;

      visibleCanvas.width = renderPixelW;
      visibleCanvas.height = renderPixelH;
      const visibleCtx = visibleCanvas.getContext('2d');
      if (visibleCtx) {
        visibleCtx.drawImage(offscreen, 0, 0);
      }

      // Warm up adjacent pages in pdf.js internal cache for instant page turns
      if (pageNumber < numPages) {
        void pdfDoc.getPage(pageNumber + 1).catch(() => {});
      }
      if (pageNumber > 1) {
        void pdfDoc.getPage(pageNumber - 1).catch(() => {});
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, pageNumber, numPages, containerSize, settledScale, pdfCanvasRef]);

  return basePageSize;
}
