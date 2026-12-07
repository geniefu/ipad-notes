import React, { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { FilePlus2, X } from 'lucide-react';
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
  onClose: () => void;
}

interface ThumbnailCardProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  isActive: boolean;
  annotations: AnnotationItem[];
  onSelect: () => void;
}

const THUMB_TARGET_WIDTH = 220;

const ThumbnailCard: React.FC<ThumbnailCardProps> = ({
  pdfDoc,
  pageNumber,
  isActive,
  annotations,
  onSelect,
}) => {
  const cardRef = useRef<HTMLButtonElement | null>(null);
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
          // Overlay page annotations onto thumbnail for easy recognition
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
        // Cancelled on modal close
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [isVisible, pdfDoc, pageNumber, annotations]);

  return (
    <button
      ref={cardRef}
      type="button"
      className={`thumb-card ${isActive ? 'active' : ''}`}
      onClick={onSelect}
      aria-current={isActive ? 'page' : undefined}
    >
      <div className="thumb-preview-box">
        <canvas ref={canvasRef} className={`thumb-canvas ${rendered ? 'loaded' : ''}`} />
        {!rendered && <span className="thumb-placeholder">{pageNumber}</span>}
        {annotations.length > 0 && <span className="thumb-note-dot" title="此頁有筆記" />}
      </div>
      <span className="thumb-label">第 {pageNumber} 頁</span>
    </button>
  );
};

export const PageThumbnailsModal: React.FC<PageThumbnailsModalProps> = ({
  pdfDoc,
  numPages,
  currentPage,
  allAnnotations,
  onSelectPage,
  onInsertBlankPage,
  onClose,
}) => {
  const [jumpInput, setJumpInput] = useState<string>(String(currentPage));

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
            <span className="thumbs-count">共 {numPages} 頁</span>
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
              isActive={p === currentPage}
              annotations={allAnnotations[p] ?? []}
              onSelect={() => {
                onSelectPage(p);
                onClose();
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );
};
