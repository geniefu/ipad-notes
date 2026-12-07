import React, { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { ChevronLeft, ChevronRight, FilePlus2, X } from 'lucide-react';
import type { AnnotationItem, DocumentAnnotations } from '../types/annotation';
import { drawAllAnnotations } from '../utils/canvasRenderer';
import { clamp } from '../utils/geometry';

interface PageThumbnailsModalProps {
  pdfDoc: PDFDocumentProxy;
  numPages: number;
  currentPage: number;
  allAnnotations: DocumentAnnotations;
  onSelectPage: (page: number) => void;
  onInsertBlankPage: () => void;
  onMovePage: (fromPage: number, toPage: number) => Promise<void>;
  onClose: () => void;
}

interface ThumbnailCardProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  numPages: number;
  isActive: boolean;
  isDragTarget: boolean;
  isBusy: boolean;
  annotations: AnnotationItem[];
  onSelect: () => void;
  onMoveLeft: () => void;
  onMoveRight: () => void;
  onDragStart: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: () => void;
  onDragEnd: () => void;
}

const THUMB_TARGET_WIDTH = 220;

const ThumbnailCard: React.FC<ThumbnailCardProps> = ({
  pdfDoc,
  pageNumber,
  numPages,
  isActive,
  isDragTarget,
  isBusy,
  annotations,
  onSelect,
  onMoveLeft,
  onMoveRight,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isVisible, setIsVisible] = useState<boolean>(false);
  const [rendered, setRendered] = useState<boolean>(false);

  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    if (isActive) {
      el.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setIsVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: '240px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [isActive]);

  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;
    setRendered(false);

    (async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const rawVp = page.getViewport({ scale: 1 });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const scale = (THUMB_TARGET_WIDTH * dpr) / Math.max(1, rawVp.width);
        const vp = page.getViewport({ scale });

        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        renderTask = page.render({ canvasContext: ctx, viewport: vp });
        await renderTask.promise;
        if (cancelled) return;

        if (annotations.length > 0) {
          const overlay = document.createElement('canvas');
          overlay.width = canvas.width;
          overlay.height = canvas.height;
          const octx = overlay.getContext('2d');
          if (octx) {
            drawAllAnnotations(octx, annotations, overlay.width, overlay.height);
            ctx.drawImage(overlay, 0, 0);
          }
        }
        setRendered(true);
      } catch {
        // Cancelled on modal close or page reorder
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [isVisible, pdfDoc, pageNumber, annotations]);

  return (
    <div
      ref={cardRef}
      className={`thumb-card ${isActive ? 'active' : ''} ${isDragTarget ? 'drag-target' : ''}`}
      draggable={numPages > 1 && !isBusy}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
    >
      <button
        type="button"
        className="thumb-preview-btn"
        onClick={onSelect}
        aria-current={isActive ? 'page' : undefined}
        title={`跳至第 ${pageNumber} 頁`}
      >
        <div className="thumb-preview-box">
          <canvas ref={canvasRef} className={`thumb-canvas ${rendered ? 'loaded' : ''}`} />
          {!rendered && <span className="thumb-placeholder">{pageNumber}</span>}
          {annotations.length > 0 && <span className="thumb-note-dot" title="此頁有筆記" />}
        </div>
      </button>

      <div className="thumb-footer">
        {numPages > 1 && (
          <button
            type="button"
            className="thumb-move-btn"
            disabled={isBusy || pageNumber <= 1}
            onClick={onMoveLeft}
            title="往前移一頁"
            aria-label={`將第 ${pageNumber} 頁往前移`}
          >
            <ChevronLeft size={14} />
          </button>
        )}
        <span className="thumb-label">第 {pageNumber} 頁</span>
        {numPages > 1 && (
          <button
            type="button"
            className="thumb-move-btn"
            disabled={isBusy || pageNumber >= numPages}
            onClick={onMoveRight}
            title="往後移一頁"
            aria-label={`將第 ${pageNumber} 頁往後移`}
          >
            <ChevronRight size={14} />
          </button>
        )}
      </div>
    </div>
  );
};

export const PageThumbnailsModal: React.FC<PageThumbnailsModalProps> = ({
  pdfDoc,
  numPages,
  currentPage,
  allAnnotations,
  onSelectPage,
  onInsertBlankPage,
  onMovePage,
  onClose,
}) => {
  const [jumpInput, setJumpInput] = useState<string>(String(currentPage));
  const [dragFromPage, setDragFromPage] = useState<number | null>(null);
  const [dragOverPage, setDragOverPage] = useState<number | null>(null);
  const [isBusy, setIsBusy] = useState<boolean>(false);

  useEffect(() => {
    setJumpInput(String(currentPage));
  }, [currentPage]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleJumpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseInt(jumpInput, 10);
    if (!Number.isNaN(parsed)) {
      onSelectPage(clamp(parsed, 1, numPages));
      onClose();
    }
  };

  const triggerMove = async (fromPage: number, toPage: number) => {
    if (isBusy || fromPage === toPage) return;
    setIsBusy(true);
    try {
      await onMovePage(fromPage, toPage);
    } finally {
      setIsBusy(false);
    }
  };

  const pages = Array.from({ length: numPages }, (_, i) => i + 1);

  return (
    <div
      className="thumbs-backdrop"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="頁面縮圖總覽"
    >
      <div className="thumbs-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="thumbs-header">
          <div className="thumbs-title-group">
            <h2>頁面總覽</h2>
            <span className="thumbs-count">共 {numPages} 頁（可點 ← / → 或拖曳調序）</span>
          </div>

          <form className="thumbs-jump-form" onSubmit={handleJumpSubmit}>
            <label htmlFor="thumb-jump-input">跳至</label>
            <input
              id="thumb-jump-input"
              type="number"
              inputMode="numeric"
              min={1}
              max={numPages}
              value={jumpInput}
              onChange={(e) => setJumpInput(e.target.value)}
            />
            <button type="submit" className="thumbs-go-btn">
              前往
            </button>
          </form>

          <button
            type="button"
            className="thumbs-add-btn"
            onClick={() => {
              onInsertBlankPage();
              onClose();
            }}
            title="在目前頁後方插入空白頁"
          >
            <FilePlus2 size={15} />
            <span>插入空白頁</span>
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="關閉頁面總覽"
          >
            <X size={18} />
          </button>
        </div>

        <div className="thumbs-grid">
          {pages.map((p) => (
            <ThumbnailCard
              key={p}
              pdfDoc={pdfDoc}
              pageNumber={p}
              numPages={numPages}
              isActive={p === currentPage}
              isDragTarget={dragOverPage === p && dragFromPage !== p}
              isBusy={isBusy}
              annotations={allAnnotations[p] ?? []}
              onSelect={() => {
                onSelectPage(p);
                onClose();
              }}
              onMoveLeft={() => void triggerMove(p, p - 1)}
              onMoveRight={() => void triggerMove(p, p + 1)}
              onDragStart={() => setDragFromPage(p)}
              onDragOver={(e) => {
                e.preventDefault();
                if (dragOverPage !== p) setDragOverPage(p);
              }}
              onDrop={() => {
                const from = dragFromPage;
                setDragFromPage(null);
                setDragOverPage(null);
                if (from !== null && from !== p) {
                  void triggerMove(from, p);
                }
              }}
              onDragEnd={() => {
                setDragFromPage(null);
                setDragOverPage(null);
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );
};
