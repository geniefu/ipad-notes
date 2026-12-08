import React, { useCallback, useEffect, useRef, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { Toolbar } from './components/Toolbar';
import { PdfViewport } from './components/PdfViewport';
import {
  STROKE_WIDTH_PRESETS,
  type AnnotationItem,
  type DocumentAnnotations,
  type ImageAnnotation,
  type PageSize,
  type RectFillMode,
  type ToolType,
  type ViewportTransform,
} from './types/annotation';
import {
  buildDraftKey,
  deleteDraftAnnotations,
} from './utils/draftStorage';
import {
  createBlankPdfBytes,
  exportAnnotatedPdf,
  insertBlankPageIntoPdf,
  movePdfPage,
  remapPageNumberAfterMove,
  reorderAnnotationsForPageMove,
  shareOrDownloadPdfBytes,
  shiftAnnotationsForInsertedPage,
} from './utils/pdfExporter';
import { imagesToPdfBytes, isPdfFile, isSupportedImageFile } from './utils/imageToPdf';
import {
  decodeProjectFile,
  encodeProjectFile,
  isProjectFile,
  shareOrDownloadProjectBytes,
} from './utils/projectFile';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  clamp,
  rotateAnnotation,
  translateAnnotation,
} from './utils/geometry';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;

interface HistoryEntry {
  page: number;
  prevItems: AnnotationItem[];
  nextItems: AnnotationItem[];
}

type WidthBucket = 'pen' | 'highlighter' | 'shape';

interface UserPrefs {
  inkColor: string;
  highlighterColor: string;
  toolWidths: Record<WidthBucket, number>;
  rectFillMode: RectFillMode;
  lockSquare: boolean;
  pencilOnly: boolean;
}

type ClipboardPayload =
  | { kind: 'snip'; dataUrl: string; widthNorm: number; heightNorm: number; aspectRatio: number }
  | { kind: 'item'; item: AnnotationItem };

function makeAnnotationId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const PREFS_STORAGE_KEY = 'ipad-pdf-notes:prefs:v1';

function isPhoneDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPhone|iPod|Android.*Mobile/i.test(navigator.userAgent);
}

function getDefaultPrefs(): UserPrefs {
  return {
    inkColor: '#1e293b',
    highlighterColor: '#facc15',
    toolWidths: {
      pen: STROKE_WIDTH_PRESETS[1].value,
      highlighter: STROKE_WIDTH_PRESETS[2].value,
      shape: STROKE_WIDTH_PRESETS[1].value,
    },
    rectFillMode: 'outline',
    lockSquare: false,
    // Phones don't have Apple Pencil, so allow finger drawing by default
    pencilOnly: !isPhoneDevice(),
  };
}

const TOOL_SHORTCUT_ORDER: ToolType[] = [
  'select',
  'pen',
  'highlighter',
  'line',
  'arrow',
  'rect',
  'laser',
  'eraser',
  'pan',
];

function getWidthBucket(tool: ToolType): WidthBucket {
  if (tool === 'highlighter') return 'highlighter';
  if (tool === 'line' || tool === 'dashed-line' || tool === 'arrow' || tool === 'rect') return 'shape';
  return 'pen';
}

function loadUserPrefs(): UserPrefs {
  const defaults = getDefaultPrefs();
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<UserPrefs>;
    return {
      inkColor: typeof parsed.inkColor === 'string' ? parsed.inkColor : defaults.inkColor,
      highlighterColor:
        typeof parsed.highlighterColor === 'string'
          ? parsed.highlighterColor
          : defaults.highlighterColor,
      toolWidths: {
        pen: parsed.toolWidths?.pen ?? defaults.toolWidths.pen,
        highlighter: parsed.toolWidths?.highlighter ?? defaults.toolWidths.highlighter,
        shape: parsed.toolWidths?.shape ?? defaults.toolWidths.shape,
      },
      rectFillMode:
        parsed.rectFillMode === 'outline' ||
        parsed.rectFillMode === 'translucent' ||
        parsed.rectFillMode === 'solid'
          ? parsed.rectFillMode
          : defaults.rectFillMode,
      lockSquare: typeof parsed.lockSquare === 'boolean' ? parsed.lockSquare : defaults.lockSquare,
      pencilOnly: typeof parsed.pencilOnly === 'boolean' ? parsed.pencilOnly : defaults.pencilOnly,
    };
  } catch {
    return defaults;
  }
}

export default function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const resetZoomRef = useRef<(() => void) | null>(null);
  const basePageSizeRef = useRef<PageSize>({ width: 612, height: 792 });

  const [initialPrefs] = useState<UserPrefs>(() => loadUserPrefs());

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [originalBytes, setOriginalBytes] = useState<Uint8Array | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [draftKey, setDraftKey] = useState<string | null>(null);

  const [pageNumber, setPageNumber] = useState<number>(1);
  const [numPages, setNumPages] = useState<number>(0);

  const [tool, setTool] = useState<ToolType>('pen');
  const [inkColor, setInkColor] = useState<string>(initialPrefs.inkColor);
  const [highlighterColor, setHighlighterColor] = useState<string>(initialPrefs.highlighterColor);
  const [toolWidths, setToolWidths] = useState<Record<WidthBucket, number>>(initialPrefs.toolWidths);
  const [rectFillMode, setRectFillMode] = useState<RectFillMode>(initialPrefs.rectFillMode);
  const [lockSquare, setLockSquare] = useState<boolean>(initialPrefs.lockSquare);
  const [pencilOnly, setPencilOnly] = useState<boolean>(initialPrefs.pencilOnly);
  const [toolbarCollapsed, setToolbarCollapsed] = useState<boolean>(false);

  const [viewport, setViewport] = useState<ViewportTransform>({
    scale: 1,
    offsetX: 0,
    offsetY: 0,
  });

  const [annotations, setAnnotations] = useState<DocumentAnnotations>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [clipboard, setClipboard] = useState<ClipboardPayload | null>(null);
  const pasteOffsetCountRef = useRef<number>(0);
  const [undoStack, setUndoStack] = useState<HistoryEntry[]>([]);
  const [redoStack, setRedoStack] = useState<HistoryEntry[]>([]);

  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [toast, setToast] = useState<string | null>(null);

  // Persist user preferences to localStorage
  useEffect(() => {
    try {
      const prefs: UserPrefs = {
        inkColor,
        highlighterColor,
        toolWidths,
        rectFillMode,
        lockSquare,
        pencilOnly,
      };
      window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage quota / private mode errors
    }
  }, [inkColor, highlighterColor, toolWidths, rectFillMode, lockSquare, pencilOnly]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  // Register PWA Service Worker immediately and notify when offline cache is ready
  useEffect(() => {
    registerSW({
      immediate: true,
      onOfflineReady() {
        showToast('離線快取已就緒，現在斷網也能使用');
      },
    });
  }, [showToast]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(t);
  }, [toast]);

  const activeColor = tool === 'highlighter' ? highlighterColor : inkColor;
  const activeWidthBucket = getWidthBucket(tool);
  const activeStrokeWidth = toolWidths[activeWidthBucket];
  const currentPageAnnotations = annotations[pageNumber] ?? [];
  const selectedItem =
    tool === 'select' && selectedId
      ? currentPageAnnotations.find((item) => item.id === selectedId) ?? null
      : null;

  const commitPageChange = useCallback(
    (page: number, updater: (current: AnnotationItem[]) => AnnotationItem[]) => {
      setAnnotations((prev) => {
        const current = prev[page] ?? [];
        const next = updater(current);
        if (next === current) return prev;
        setUndoStack((u) => [...u.slice(-49), { page, prevItems: current, nextItems: next }]);
        setRedoStack([]);
        return { ...prev, [page]: next };
      });
    },
    []
  );

  const handleUpdateAnnotation = useCallback(
    (updated: AnnotationItem) => {
      commitPageChange(pageNumber, (cur) =>
        cur.map((item) => (item.id === updated.id ? updated : item))
      );
    },
    [commitPageChange, pageNumber]
  );

  const handleSelectColor = useCallback(
    (nextColor: string) => {
      if (selectedItem && selectedItem.kind !== 'image') {
        handleUpdateAnnotation({ ...selectedItem, color: nextColor });
        return;
      }
      if (tool === 'highlighter') {
        setHighlighterColor(nextColor);
      } else {
        setInkColor(nextColor);
      }
    },
    [tool, selectedItem, handleUpdateAnnotation]
  );

  const handleSelectWidth = useCallback(
    (nextWidth: number) => {
      if (selectedItem && selectedItem.kind !== 'image') {
        const appliedWidth =
          selectedItem.kind === 'highlighter' ? nextWidth * 3.6 : nextWidth;
        handleUpdateAnnotation({ ...selectedItem, width: appliedWidth });
        return;
      }
      const bucket = getWidthBucket(tool);
      setToolWidths((prev) => ({ ...prev, [bucket]: nextWidth }));
    },
    [tool, selectedItem, handleUpdateAnnotation]
  );

  const handleSelectRectFillMode = useCallback(
    (mode: RectFillMode) => {
      if (selectedItem && selectedItem.kind === 'rect') {
        handleUpdateAnnotation({ ...selectedItem, fillMode: mode });
        return;
      }
      setRectFillMode(mode);
    },
    [selectedItem, handleUpdateAnnotation]
  );

  const handleRotateSelected90 = useCallback(() => {
    if (!selectedItem) return;
    const rotated = rotateAnnotation(selectedItem, Math.PI / 2, basePageSizeRef.current);
    handleUpdateAnnotation(rotated);
  }, [selectedItem, handleUpdateAnnotation]);

  const handleFlipSelectedArrow = useCallback(() => {
    if (!selectedItem || selectedItem.kind !== 'arrow') return;
    handleUpdateAnnotation({
      ...selectedItem,
      start: selectedItem.end,
      end: selectedItem.start,
    });
  }, [selectedItem, handleUpdateAnnotation]);

  const handleDeleteSelected = useCallback(() => {
    if (!selectedId) return;
    commitPageChange(pageNumber, (cur) => cur.filter((item) => item.id !== selectedId));
    setSelectedId(null);
  }, [selectedId, pageNumber, commitPageChange]);

  const handleCopySelected = useCallback(() => {
    if (!selectedItem) return;
    setClipboard({ kind: 'item', item: selectedItem });
    pasteOffsetCountRef.current = 0;
    showToast('已複製物件，可切換到其他頁點「貼上」');
  }, [selectedItem, showToast]);

  const handleSnipCapture = useCallback(
    (payload: { dataUrl: string; widthNorm: number; heightNorm: number; aspectRatio: number }) => {
      setClipboard({ kind: 'snip', ...payload });
      pasteOffsetCountRef.current = 0;
      showToast('已截圖並複製！可在目前頁或其他頁點「貼上」');
    },
    [showToast]
  );

  const handlePasteClipboard = useCallback(() => {
    if (!clipboard || !pdfDoc) return;
    const step = (pasteOffsetCountRef.current % 5) * 0.025;
    pasteOffsetCountRef.current += 1;

    let pastedItem: AnnotationItem;
    if (clipboard.kind === 'snip') {
      const page = basePageSizeRef.current;
      const pageW = Math.max(1, page.width);
      const pageH = Math.max(1, page.height);
      // Preserve exact captured visual aspect ratio even when pasting onto a page with different orientation
      let wPx = clamp(clipboard.widthNorm, 0.12, 0.78) * pageW;
      let hPx = wPx / Math.max(0.1, clipboard.aspectRatio);
      if (hPx > pageH * 0.78) {
        hPx = pageH * 0.78;
        wPx = hPx * clipboard.aspectRatio;
      }
      const wNorm = clamp(wPx / pageW, 0.08, 0.9);
      const hNorm = clamp(hPx / pageH, 0.08, 0.9);
      // Paste at the center of the user's current visible viewport (works in infinite margin too!)
      const viewCenterNormX =
        (window.innerWidth / 2 - viewport.offsetX) / Math.max(1, pageW * viewport.scale);
      const viewCenterNormY =
        (window.innerHeight / 2 - viewport.offsetY) / Math.max(1, pageH * viewport.scale);
      const x1 = viewCenterNormX - wNorm / 2 + step;
      const y1 = viewCenterNormY - hNorm / 2 + step;

      const imgItem: ImageAnnotation = {
        id: makeAnnotationId(),
        kind: 'image',
        dataUrl: clipboard.dataUrl,
        start: { x: x1, y: y1 },
        end: { x: x1 + wNorm, y: y1 + hNorm },
      };
      pastedItem = imgItem;
    } else {
      const cloned: AnnotationItem = {
        ...clipboard.item,
        id: makeAnnotationId(),
      };
      pastedItem = translateAnnotation(cloned, 0.03 + step, 0.03 + step);
    }

    commitPageChange(pageNumber, (cur) => [...cur, pastedItem]);
    setTool('select');
    setSelectedId(pastedItem.id);
    showToast('已貼上，可拖曳調整位置、大小與旋轉');
  }, [clipboard, pdfDoc, pageNumber, viewport, commitPageChange, showToast]);

  const handleSelectTool = useCallback((nextTool: ToolType) => {
    setTool(nextTool);
    if (nextTool !== 'select') {
      setSelectedId(null);
    }
  }, []);

  // Clear selection when switching pages
  useEffect(() => {
    setSelectedId(null);
  }, [pageNumber]);

  // Load PDF bytes into memory (optionally restoring editable annotations from a .pdfnote project)
  const loadPdfBytes = useCallback(
    async (
      rawBytes: Uint8Array,
      displayName: string,
      fileSizeForDraft: number,
      initialAnnotations: DocumentAnnotations = {}
    ) => {
      // Pass a cloned slice to pdf.js because its worker detaches the buffer
      const loadingTask = pdfjsLib.getDocument({ data: rawBytes.slice() });
      const loadedDoc = await loadingTask.promise;

      setPdfDoc((prev) => {
        prev?.destroy();
        return loadedDoc;
      });
      setOriginalBytes(rawBytes);
      setFileName(displayName);
      setNumPages(loadedDoc.numPages);
      setPageNumber(1);
      setSelectedId(null);
      setUndoStack([]);
      setRedoStack([]);

      const key = buildDraftKey(displayName, fileSizeForDraft);
      setDraftKey(key);
      void deleteDraftAnnotations(key);
      setAnnotations(initialAnnotations);
    },
    []
  );

  // Safely trigger native file picker after resetting input value
  const openFilePicker = useCallback(() => {
    const input = fileInputRef.current;
    if (!input) return;
    input.value = '';
    input.click();
  }, []);

  // Load a .pdfnote project, a PDF file, or convert 1+ image files into a multi-page PDF
  const loadFiles = useCallback(
    async (fileList: File[]) => {
      if (fileList.length === 0) return;

      const firstProject = fileList.find((f) => isProjectFile(f));
      if (firstProject) {
        try {
          showToast('正在載入可編輯筆記…');
          const buffer = await firstProject.arrayBuffer();
          const decoded = decodeProjectFile(new Uint8Array(buffer));
          await loadPdfBytes(
            decoded.pdfBytes,
            decoded.fileName,
            firstProject.size,
            decoded.annotations
          );
          showToast('已載入可編輯筆記，所有物件皆可重新修改');
        } catch (err) {
          console.error(err);
          showToast('無法讀取此 .pdfnote 檔案，請確認檔案未損毀');
        }
        return;
      }

      const firstPdf = fileList.find((f) => isPdfFile(f));
      if (firstPdf) {
        try {
          showToast('正在載入 PDF…');
          const buffer = await firstPdf.arrayBuffer();
          await loadPdfBytes(new Uint8Array(buffer), firstPdf.name, firstPdf.size);
          setToast(null);
        } catch (err) {
          console.error(err);
          const msg = err instanceof Error ? err.message : '';
          showToast(msg ? `無法讀取此 PDF：${msg.slice(0, 48)}` : '無法讀取此 PDF 檔案，請確認檔案未損毀');
        }
        return;
      }

      const imageFiles = fileList.filter((f) => isSupportedImageFile(f));
      if (imageFiles.length > 0) {
        try {
          showToast(imageFiles.length > 1 ? `正在載入 ${imageFiles.length} 張圖片…` : '正在載入圖片…');
          const pdfBytes = await imagesToPdfBytes(imageFiles);
          const firstBase = imageFiles[0].name.replace(/\.[^.]+$/, '') || '圖片筆記';
          const displayName =
            imageFiles.length === 1
              ? `${firstBase}.pdf`
              : `${firstBase}_等${imageFiles.length}張.pdf`;
          await loadPdfBytes(pdfBytes, displayName, pdfBytes.byteLength);
          if (imageFiles.length > 1) {
            showToast(`已載入 ${imageFiles.length} 張圖片，可翻頁畫記並存成 PDF`);
          } else {
            setToast(null);
          }
        } catch (err) {
          console.error(err);
          showToast('無法讀取圖片檔案，請確認圖片格式是否受支援');
        }
        return;
      }

      // Fallback: inspect file header magic bytes (handles iOS/cloud files missing .pdf or .pdfnote extension)
      const firstFile = fileList[0];
      try {
        const buffer = await firstFile.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const header = new TextDecoder().decode(bytes.subarray(0, 8));
        if (header.startsWith('PDFNOTE1')) {
          const decoded = decodeProjectFile(bytes);
          await loadPdfBytes(decoded.pdfBytes, decoded.fileName, firstFile.size, decoded.annotations);
          showToast('已載入可編輯筆記，所有物件皆可重新修改');
          return;
        }
        if (header.startsWith('%PDF-')) {
          showToast('正在載入 PDF…');
          await loadPdfBytes(bytes, firstFile.name || 'document.pdf', firstFile.size);
          setToast(null);
          return;
        }
      } catch (err) {
        console.error(err);
      }

      showToast('請選擇 PDF、圖片或 .pdfnote 可編輯檔');
    },
    [loadPdfBytes, showToast]
  );

  const handleCreateBlankNotebook = useCallback(async () => {
    try {
      const blankBytes = await createBlankPdfBytes();
      await loadPdfBytes(blankBytes, '空白筆記.pdf', blankBytes.byteLength);
      showToast('已建立空白筆記');
    } catch (err) {
      console.error(err);
      showToast('建立空白筆記失敗');
    }
  }, [loadPdfBytes, showToast]);

  const handleInsertBlankPage = useCallback(async () => {
    if (!originalBytes) return;
    try {
      const targetNewPage = pageNumber + 1;
      const updatedBytes = await insertBlankPageIntoPdf(originalBytes, pageNumber);
      const loadingTask = pdfjsLib.getDocument({ data: updatedBytes.slice() });
      const reloadedDoc = await loadingTask.promise;

      setPdfDoc((prev) => {
        prev?.destroy();
        return reloadedDoc;
      });
      setOriginalBytes(updatedBytes);
      setNumPages(reloadedDoc.numPages);
      setAnnotations((prev) => shiftAnnotationsForInsertedPage(prev, targetNewPage));
      setUndoStack((stack) =>
        stack.map((entry) =>
          entry.page >= targetNewPage ? { ...entry, page: entry.page + 1 } : entry
        )
      );
      setRedoStack((stack) =>
        stack.map((entry) =>
          entry.page >= targetNewPage ? { ...entry, page: entry.page + 1 } : entry
        )
      );
      setSelectedId(null);
      setPageNumber(targetNewPage);
      showToast(`已在第 ${targetNewPage} 頁插入空白頁`);
    } catch (err) {
      console.error(err);
      showToast('插入空白頁失敗，請重試');
    }
  }, [originalBytes, pageNumber, showToast]);

  const handleMovePage = useCallback(
    async (fromPage: number, toPage: number) => {
      if (!originalBytes || fromPage === toPage) return;
      try {
        const updatedBytes = await movePdfPage(originalBytes, fromPage, toPage);
        const loadingTask = pdfjsLib.getDocument({ data: updatedBytes.slice() });
        const reloadedDoc = await loadingTask.promise;

        setPdfDoc((prev) => {
          prev?.destroy();
          return reloadedDoc;
        });
        setOriginalBytes(updatedBytes);
        setNumPages(reloadedDoc.numPages);
        setAnnotations((prev) => reorderAnnotationsForPageMove(prev, fromPage, toPage));
        setUndoStack((stack) =>
          stack.map((entry) => ({
            ...entry,
            page: remapPageNumberAfterMove(entry.page, fromPage, toPage),
          }))
        );
        setRedoStack((stack) =>
          stack.map((entry) => ({
            ...entry,
            page: remapPageNumberAfterMove(entry.page, fromPage, toPage),
          }))
        );
        setSelectedId(null);
        setPageNumber((cur) => remapPageNumberAfterMove(cur, fromPage, toPage));
        showToast(`已將第 ${fromPage} 頁移至第 ${toPage} 頁`);
      } catch (err) {
        console.error(err);
        showToast('調整頁面順序失敗，請重試');
      }
    },
    [originalBytes, showToast]
  );

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.target;
    const files = inputEl.files ? Array.from(inputEl.files) : [];
    if (files.length > 0) {
      void loadFiles(files).finally(() => {
        inputEl.value = '';
      });
    }
  };

  const handleAddAnnotation = useCallback(
    (item: AnnotationItem) => {
      commitPageChange(pageNumber, (cur) => [...cur, item]);
    },
    [commitPageChange, pageNumber]
  );

  const handleEraseAnnotations = useCallback(
    (ids: string[]) => {
      const idSet = new Set(ids);
      commitPageChange(pageNumber, (cur) => cur.filter((item) => !idSet.has(item.id)));
    },
    [commitPageChange, pageNumber]
  );

  const handleUndo = useCallback(() => {
    setUndoStack((stack) => {
      if (stack.length === 0) return stack;
      const last = stack[stack.length - 1];
      setAnnotations((prev) => ({ ...prev, [last.page]: last.prevItems }));
      setRedoStack((r) => [...r, last]);
      if (last.page !== pageNumber) setPageNumber(last.page);
      return stack.slice(0, -1);
    });
  }, [pageNumber]);

  const handleRedo = useCallback(() => {
    setRedoStack((stack) => {
      if (stack.length === 0) return stack;
      const last = stack[stack.length - 1];
      setAnnotations((prev) => ({ ...prev, [last.page]: last.nextItems }));
      setUndoStack((u) => [...u, last]);
      if (last.page !== pageNumber) setPageNumber(last.page);
      return stack.slice(0, -1);
    });
  }, [pageNumber]);

  const handleClearPage = useCallback(() => {
    const cur = annotations[pageNumber] ?? [];
    if (cur.length === 0) return;
    if (!window.confirm(`確定要清除第 ${pageNumber} 頁的所有筆記嗎？`)) return;
    commitPageChange(pageNumber, () => []);
  }, [annotations, pageNumber, commitPageChange]);

  const handleCloseFile = useCallback(() => {
    if (!pdfDoc) return;
    if (draftKey) {
      void deleteDraftAnnotations(draftKey);
    }
    setPdfDoc((prev) => {
      prev?.destroy();
      return null;
    });
    setOriginalBytes(null);
    setFileName('');
    setDraftKey(null);
    setPageNumber(1);
    setNumPages(0);
    setAnnotations({});
    setSelectedId(null);
    setUndoStack([]);
    setRedoStack([]);
    setToolbarCollapsed(false);
    setViewport({ scale: 1, offsetX: 0, offsetY: 0 });
    showToast('已關閉檔案');
  }, [pdfDoc, draftKey, showToast]);

  const getCleanBaseName = useCallback((name: string) => {
    const stripped = name
      .replace(/\.(pdf|pdfnote)$/i, '')
      .replace(/(_已編輯|_可編輯|_筆記)+$/, '');
    return stripped || 'document';
  }, []);

  const handleSavePdf = useCallback(async () => {
    if (!originalBytes) return;
    setIsSaving(true);
    try {
      const mergedBytes = await exportAnnotatedPdf(originalBytes, annotations);
      const baseName = getCleanBaseName(fileName);
      const outcome = await shareOrDownloadPdfBytes(mergedBytes, `${baseName}_已編輯.pdf`);
      if (outcome === 'shared') {
        showToast('已完成分享或儲存 PDF');
      } else if (outcome === 'downloaded') {
        showToast('已合併筆記並匯出 PDF');
      }
    } catch (err) {
      console.error(err);
      showToast('匯出 PDF 失敗，請重試');
    } finally {
      setIsSaving(false);
    }
  }, [originalBytes, annotations, fileName, getCleanBaseName, showToast]);

  const handleSaveProject = useCallback(async () => {
    if (!originalBytes) return;
    setIsSaving(true);
    try {
      const baseName = getCleanBaseName(fileName);
      const projectBytes = encodeProjectFile(originalBytes, annotations, `${baseName}.pdf`);
      const outcome = await shareOrDownloadProjectBytes(projectBytes, `${baseName}_可編輯.pdfnote`);
      if (outcome === 'shared') {
        showToast('已儲存可編輯筆記檔 (.pdfnote)');
      } else if (outcome === 'downloaded') {
        showToast('已匯出可編輯筆記檔 (.pdfnote)，日後匯入可繼續修改');
      }
    } catch (err) {
      console.error(err);
      showToast('儲存可編輯檔失敗，請重試');
    } finally {
      setIsSaving(false);
    }
  }, [originalBytes, annotations, fileName, getCleanBaseName, showToast]);

  const handleZoomStep = useCallback((factor: number) => {
    setViewport((cur) => {
      const nextScale = clamp(cur.scale * factor, MIN_ZOOM, MAX_ZOOM);
      const centerX = window.innerWidth / 2;
      const centerY = window.innerHeight / 2;
      const ratio = nextScale / cur.scale;
      return {
        scale: nextScale,
        offsetX: centerX - (centerX - cur.offsetX) * ratio,
        offsetY: centerY - (centerY - cur.offsetY) * ratio,
      };
    });
  }, []);

  // Keyboard shortcuts for desktop / iPad external keyboard
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }

      const key = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && key === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && key === 's') {
        if (originalBytes) {
          e.preventDefault();
          void handleSavePdf();
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && key === 'c' && selectedItem) {
        e.preventDefault();
        handleCopySelected();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && key === 'v' && clipboard && pdfDoc) {
        e.preventDefault();
        handlePasteClipboard();
        return;
      }

      if (!pdfDoc) return;

      if (e.key === 'Escape' && selectedId) {
        setSelectedId(null);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        e.preventDefault();
        handleDeleteSelected();
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey && key === 'v') {
        handleSelectTool('select');
      } else if (e.key === 'ArrowLeft' && pageNumber > 1) {
        setPageNumber((p) => Math.max(1, p - 1));
      } else if (e.key === 'ArrowRight' && pageNumber < numPages) {
        setPageNumber((p) => Math.min(numPages, p + 1));
      } else if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        handleZoomStep(1.25);
      } else if (e.key === '-') {
        e.preventDefault();
        handleZoomStep(0.8);
      } else if (e.key === '0') {
        e.preventDefault();
        resetZoomRef.current?.();
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key >= '1' && e.key <= '9') {
        const idx = Number(e.key) - 1;
        const nextTool = TOOL_SHORTCUT_ORDER[idx];
        if (nextTool) {
          handleSelectTool(nextTool);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    pdfDoc,
    originalBytes,
    handleUndo,
    handleRedo,
    handleSavePdf,
    handleZoomStep,
    handleSelectTool,
    handleDeleteSelected,
    handleCopySelected,
    handlePasteClipboard,
    selectedItem,
    clipboard,
    selectedId,
    pageNumber,
    numPages,
  ]);

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length > 0) {
      void loadFiles(files);
    }
  };

  return (
    <div
      className="app-root"
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleDrop}
    >
      {/* Omit `accept` so iPadOS Files picker does not grey out custom `.pdfnote` files */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden-file-input"
        onChange={handleFileInputChange}
      />

      <Toolbar
        hasDocument={Boolean(pdfDoc)}
        fileName={fileName}
        tool={tool}
        color={activeColor}
        strokeWidth={activeStrokeWidth}
        rectFillMode={rectFillMode}
        lockSquare={lockSquare}
        pencilOnly={pencilOnly}
        zoomScale={viewport.scale}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        isSaving={isSaving}
        collapsed={toolbarCollapsed}
        onToggleCollapsed={() => setToolbarCollapsed((c) => !c)}
        onSelectTool={handleSelectTool}
        onSelectColor={handleSelectColor}
        onSelectWidth={handleSelectWidth}
        onSelectRectFillMode={handleSelectRectFillMode}
        onToggleLockSquare={() => setLockSquare((v) => !v)}
        onTogglePencilOnly={() => setPencilOnly((v) => !v)}
        onZoomIn={() => handleZoomStep(1.25)}
        onZoomOut={() => handleZoomStep(0.8)}
        onZoomReset={() => resetZoomRef.current?.()}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onClearPage={handleClearPage}
        onOpenFile={openFilePicker}
        onSavePdf={() => void handleSavePdf()}
        onSaveProject={() => void handleSaveProject()}
        onCloseFile={handleCloseFile}
        selectedItem={selectedItem}
        hasClipboard={clipboard !== null}
        onCopySelected={handleCopySelected}
        onPasteClipboard={handlePasteClipboard}
        onRotateSelected90={handleRotateSelected90}
        onFlipSelectedArrow={handleFlipSelectedArrow}
        onDeleteSelected={handleDeleteSelected}
      />

      <PdfViewport
        pdfDoc={pdfDoc}
        pageNumber={pageNumber}
        numPages={numPages}
        annotations={currentPageAnnotations}
        allAnnotations={annotations}
        tool={tool}
        color={activeColor}
        strokeWidth={activeStrokeWidth}
        rectFillMode={rectFillMode}
        lockSquare={lockSquare}
        pencilOnly={pencilOnly}
        viewport={viewport}
        onViewportChange={setViewport}
        selectedId={selectedId}
        onSelectAnnotation={setSelectedId}
        onUpdateAnnotation={handleUpdateAnnotation}
        onBasePageSizeChange={(size) => {
          basePageSizeRef.current = size;
        }}
        onAddAnnotation={handleAddAnnotation}
        onSnipCapture={handleSnipCapture}
        onEraseAnnotations={handleEraseAnnotations}
        onPageChange={setPageNumber}
        onInsertBlankPage={() => void handleInsertBlankPage()}
        onMovePage={handleMovePage}
        onCreateBlankNotebook={() => void handleCreateBlankNotebook()}
        onOpenFileClick={openFilePicker}
        onResetZoomRequestRef={resetZoomRef}
      />

      {toast && <div className="toast-banner">{toast}</div>}
    </div>
  );
}
