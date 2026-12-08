import { LineCapStyle, PDFDocument, degrees, rgb } from 'pdf-lib';
import type { AnnotationItem, DocumentAnnotations } from '../types/annotation';
import { getRotatedRectCornersNormalized, simplifyStrokePoints } from './geometry';

export function hexToPdfRgb(hex: string) {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const num = parseInt(full, 16);
  const r = ((num >> 16) & 255) / 255;
  const g = ((num >> 8) & 255) / 255;
  const b = (num & 255) / 255;
  return rgb(
    Number.isFinite(r) ? r : 0,
    Number.isFinite(g) ? g : 0,
    Number.isFinite(b) ? b : 0
  );
}

/**
 * Map normalized visual page coordinates (top-left origin, [0,1]x[0,1])
 * into PDF user-space coordinates (bottom-left origin), accounting for
 * page rotation and optional CropBox/MediaBox origin offset.
 */
export function normalizedToPdfPoint(
  nx: number,
  ny: number,
  rawWidth: number,
  rawHeight: number,
  rotationAngle: number,
  offsetX = 0,
  offsetY = 0
): { x: number; y: number } {
  const rot = ((rotationAngle % 360) + 360) % 360;
  if (rot === 90) {
    return {
      x: offsetX + ny * rawWidth,
      y: offsetY + nx * rawHeight,
    };
  }
  if (rot === 180) {
    return {
      x: offsetX + (1 - nx) * rawWidth,
      y: offsetY + ny * rawHeight,
    };
  }
  if (rot === 270) {
    return {
      x: offsetX + (1 - ny) * rawWidth,
      y: offsetY + (1 - nx) * rawHeight,
    };
  }
  // 0 degrees
  return {
    x: offsetX + nx * rawWidth,
    y: offsetY + (1 - ny) * rawHeight,
  };
}

function getVisualWidth(rawWidth: number, rawHeight: number, rotationAngle: number): number {
  const rot = ((rotationAngle % 360) + 360) % 360;
  return rot === 90 || rot === 270 ? rawHeight : rawWidth;
}

/**
 * Build a smooth quadratic SVG path string in pdf-lib drawSvgPath({ x: 0, y: 0 }) space,
 * where SVG (sx, sy) maps directly to PDF (sx, -sy).
 */
function buildSmoothPdfSvgPath(points: { x: number; y: number }[]): string {
  if (points.length === 0) return '';
  if (points.length === 1) {
    const p = points[0];
    return `M ${p.x.toFixed(2)} ${(-p.y).toFixed(2)} L ${(p.x + 0.1).toFixed(2)} ${(-p.y).toFixed(2)}`;
  }

  const cmds: string[] = [`M ${points[0].x.toFixed(2)} ${(-points[0].y).toFixed(2)}`];
  if (points.length === 2) {
    cmds.push(`L ${points[1].x.toFixed(2)} ${(-points[1].y).toFixed(2)}`);
  } else {
    for (let i = 1; i < points.length - 1; i++) {
      const midX = (points[i].x + points[i + 1].x) / 2;
      const midY = (points[i].y + points[i + 1].y) / 2;
      cmds.push(
        `Q ${points[i].x.toFixed(2)} ${(-points[i].y).toFixed(2)} ${midX.toFixed(2)} ${(-midY).toFixed(2)}`
      );
    }
    const last = points[points.length - 1];
    cmds.push(`L ${last.x.toFixed(2)} ${(-last.y).toFixed(2)}`);
  }
  return cmds.join(' ');
}

/**
 * Merge all annotations directly into the original PDF as crisp vector graphics.
 * Laser pointer strokes are ephemeral and never included.
 */
export async function exportAnnotatedPdf(
  originalPdfBytes: Uint8Array,
  annotations: DocumentAnnotations
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(originalPdfBytes, {
    ignoreEncryption: true,
  });
  const pages = pdfDoc.getPages();

  for (const [pageKey, items] of Object.entries(annotations)) {
    const pageIndex = Number(pageKey) - 1;
    if (pageIndex < 0 || pageIndex >= pages.length || !items || items.length === 0) {
      continue;
    }

    const page = pages[pageIndex];
    const box = page.getCropBox() ?? page.getMediaBox();
    const rawW = box.width;
    const rawH = box.height;
    const offsetX = box.x;
    const offsetY = box.y;
    const rotation = page.getRotation().angle;
    const visualW = getVisualWidth(rawW, rawH, rotation);

    // If any annotation extends outside the original PDF page, expand MediaBox & CropBox
    // so out-of-bounds infinite-canvas notes are never clipped on export.
    expandPdfPageBoxForItems(page, items, rawW, rawH, offsetX, offsetY, visualW, rotation);

    for (const item of items) {
      await drawItemOnPdfPage(pdfDoc, page, item, rawW, rawH, offsetX, offsetY, visualW, rotation);
    }
  }

  return pdfDoc.save();
}

function expandPdfPageBoxForItems(
  page: ReturnType<PDFDocument['getPages']>[number],
  items: AnnotationItem[],
  rawW: number,
  rawH: number,
  offsetX: number,
  offsetY: number,
  visualW: number,
  rotation: number
): void {
  let minX = offsetX;
  let minY = offsetY;
  let maxX = offsetX + rawW;
  let maxY = offsetY + rawH;
  let expanded = false;

  const includeNormPoint = (nx: number, ny: number, padPt: number) => {
    const pt = normalizedToPdfPoint(nx, ny, rawW, rawH, rotation, offsetX, offsetY);
    if (pt.x - padPt < minX) {
      minX = pt.x - padPt;
      expanded = true;
    }
    if (pt.x + padPt > maxX) {
      maxX = pt.x + padPt;
      expanded = true;
    }
    if (pt.y - padPt < minY) {
      minY = pt.y - padPt;
      expanded = true;
    }
    if (pt.y + padPt > maxY) {
      maxY = pt.y + padPt;
      expanded = true;
    }
  };

  const marginPt = 20;
  for (const item of items) {
    if (item.kind === 'pen' || item.kind === 'highlighter') {
      const pad = Math.max(marginPt, (item.width * visualW) / 2 + 12);
      for (const p of item.points) {
        includeNormPoint(p.x, p.y, pad);
      }
    } else if (item.kind === 'line' || item.kind === 'arrow') {
      const pad = Math.max(marginPt, item.width * visualW * 3 + 12);
      includeNormPoint(item.start.x, item.start.y, pad);
      includeNormPoint(item.end.x, item.end.y, pad);
    } else if (item.kind === 'rect') {
      const rotNorm = ((rotation % 360) + 360) % 360;
      const visualH = rotNorm === 90 || rotNorm === 270 ? rawW : rawH;
      const corners = getRotatedRectCornersNormalized(item, { width: visualW, height: visualH });
      const pad = Math.max(marginPt, (item.width * visualW) / 2 + 10);
      for (const c of corners) {
        includeNormPoint(c.x, c.y, pad);
      }
    } else if (item.kind === 'image') {
      const rotNorm = ((rotation % 360) + 360) % 360;
      const visualH = rotNorm === 90 || rotNorm === 270 ? rawW : rawH;
      const corners = getRotatedRectCornersNormalized(
        {
          id: item.id,
          kind: 'rect',
          color: '#000',
          width: 0,
          fillMode: 'solid',
          start: item.start,
          end: item.end,
          rotation: item.rotation,
        },
        { width: visualW, height: visualH }
      );
      for (const c of corners) {
        includeNormPoint(c.x, c.y, marginPt);
      }
    }
  }

  if (expanded) {
    const newW = maxX - minX;
    const newH = maxY - minY;
    page.setMediaBox(minX, minY, newW, newH);
    page.setCropBox(minX, minY, newW, newH);
  }
}

function decodeDataUrl(dataUrl: string): { bytes: Uint8Array; isPng: boolean } | null {
  const match = /^data:image\/(png|jpe?g);base64,(.+)$/i.exec(dataUrl);
  if (!match) return null;
  const isPng = match[1].toLowerCase() === 'png';
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { bytes, isPng };
}

/**
 * Create a brand-new single-page blank A4 PDF (595 x 842 pt).
 */
export async function createBlankPdfBytes(
  width = 595,
  height = 842
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.addPage([width, height]);
  return pdfDoc.save();
}

/**
 * Insert a blank white page immediately after `afterPageNumber` (1-based),
 * matching the visual aspect ratio (portrait/landscape) of the reference page.
 */
export async function insertBlankPageIntoPdf(
  originalPdfBytes: Uint8Array,
  afterPageNumber: number
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(originalPdfBytes, {
    ignoreEncryption: true,
  });
  const pages = pdfDoc.getPages();
  const refIndex = Math.min(Math.max(0, afterPageNumber - 1), Math.max(0, pages.length - 1));
  const refPage = pages[refIndex];

  let pageW = 595;
  let pageH = 842;
  if (refPage) {
    const box = refPage.getCropBox() ?? refPage.getMediaBox();
    const rot = ((refPage.getRotation().angle % 360) + 360) % 360;
    pageW = rot === 90 || rot === 270 ? box.height : box.width;
    pageH = rot === 90 || rot === 270 ? box.width : box.height;
  }

  const insertIndex = Math.min(Math.max(0, afterPageNumber), pages.length);
  pdfDoc.insertPage(insertIndex, [pageW, pageH]);
  return pdfDoc.save();
}

/**
 * Shift 1-based page annotation keys upward when a new blank page is inserted at `insertedPageNumber`.
 */
export function shiftAnnotationsForInsertedPage(
  annotations: DocumentAnnotations,
  insertedPageNumber: number
): DocumentAnnotations {
  const next: DocumentAnnotations = {};
  for (const [key, items] of Object.entries(annotations)) {
    const p = Number(key);
    if (p >= insertedPageNumber) {
      next[p + 1] = items;
    } else {
      next[p] = items;
    }
  }
  return next;
}

/**
 * Remap a 1-based page number when the page at `fromPage` is moved to `toPage`.
 */
export function remapPageNumberAfterMove(
  page: number,
  fromPage: number,
  toPage: number
): number {
  if (fromPage === toPage) return page;
  if (page === fromPage) return toPage;
  if (fromPage < toPage && page > fromPage && page <= toPage) {
    return page - 1;
  }
  if (toPage < fromPage && page >= toPage && page < fromPage) {
    return page + 1;
  }
  return page;
}

/**
 * Remap all page annotation buckets when `fromPage` is moved to `toPage` (1-based).
 */
export function reorderAnnotationsForPageMove(
  annotations: DocumentAnnotations,
  fromPage: number,
  toPage: number
): DocumentAnnotations {
  if (fromPage === toPage) return annotations;
  const next: DocumentAnnotations = {};
  for (const [key, items] of Object.entries(annotations)) {
    const mapped = remapPageNumberAfterMove(Number(key), fromPage, toPage);
    next[mapped] = items;
  }
  return next;
}

/**
 * Reorder pages inside a PDF binary by moving `fromPageNumber` to `toPageNumber` (1-based).
 */
export async function movePdfPage(
  originalPdfBytes: Uint8Array,
  fromPageNumber: number,
  toPageNumber: number
): Promise<Uint8Array> {
  const srcDoc = await PDFDocument.load(originalPdfBytes, {
    ignoreEncryption: true,
  });
  const count = srcDoc.getPageCount();
  const fromIdx = Math.min(Math.max(0, fromPageNumber - 1), count - 1);
  const toIdx = Math.min(Math.max(0, toPageNumber - 1), count - 1);
  if (fromIdx === toIdx || count <= 1) {
    return originalPdfBytes;
  }

  const order = Array.from({ length: count }, (_, i) => i);
  const [moved] = order.splice(fromIdx, 1);
  order.splice(toIdx, 0, moved);

  const outDoc = await PDFDocument.create();
  const copiedPages = await outDoc.copyPages(srcDoc, order);
  for (const p of copiedPages) {
    outDoc.addPage(p);
  }
  return outDoc.save();
}

async function drawItemOnPdfPage(
  pdfDoc: PDFDocument,
  page: ReturnType<PDFDocument['getPages']>[number],
  item: AnnotationItem,
  rawW: number,
  rawH: number,
  offsetX: number,
  offsetY: number,
  visualW: number,
  rotation: number
): Promise<void> {
  if (item.kind === 'image') {
    const decoded = decodeDataUrl(item.dataUrl);
    if (!decoded) return;

    const embedded = decoded.isPng
      ? await pdfDoc.embedPng(decoded.bytes)
      : await pdfDoc.embedJpg(decoded.bytes);

    const rotNorm = ((rotation % 360) + 360) % 360;
    const visualH = rotNorm === 90 || rotNorm === 270 ? rawW : rawH;
    const x1 = Math.min(item.start.x, item.end.x) * visualW;
    const x2 = Math.max(item.start.x, item.end.x) * visualW;
    const y1 = Math.min(item.start.y, item.end.y) * visualH;
    const y2 = Math.max(item.start.y, item.end.y) * visualH;
    const w = x2 - x1;
    const h = y2 - y1;
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const rot = item.rotation ?? 0;

    // Visual bottom-left corner (-w/2, +h/2) rotated clockwise by `rot` around center
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const blVisX = cx + (-w / 2) * cos - (h / 2) * sin;
    const blVisY = cy + (-w / 2) * sin + (h / 2) * cos;
    const pdfOrigin = normalizedToPdfPoint(
      blVisX / visualW,
      blVisY / visualH,
      rawW,
      rawH,
      rotation,
      offsetX,
      offsetY
    );

    const pdfDeg = (-rot * 180) / Math.PI + rotNorm;
    page.drawImage(embedded, {
      x: pdfOrigin.x,
      y: pdfOrigin.y,
      width: w,
      height: h,
      rotate: degrees(pdfDeg),
    });
    return;
  }

  const color = hexToPdfRgb(item.color);

  if (item.kind === 'pen' || item.kind === 'highlighter') {
    const rawPts = item.points;
    if (rawPts.length === 0) return;
    const baseThickness = Math.max(0.8, item.width * visualW);

    if (rawPts.length === 1) {
      const p = normalizedToPdfPoint(rawPts[0].x, rawPts[0].y, rawW, rawH, rotation, offsetX, offsetY);
      page.drawCircle({
        x: p.x,
        y: p.y,
        size: baseThickness / 2,
        color,
        opacity: item.opacity,
      });
      return;
    }

    const simplified = simplifyStrokePoints(
      rawPts,
      item.kind === 'highlighter' ? 0.0009 : 0.0006,
      item.kind === 'pen'
    );

    const hasPressureVariation =
      item.kind === 'pen' &&
      simplified.some((p) => p.pressure !== undefined && p.pressure > 0 && Math.abs(p.pressure - 0.5) > 0.05);

    // Use a single continuous vector SVG path for highlighters and uniform-pressure pen strokes.
    // This eliminates dark overlap dots at joints for translucent highlighters and cuts PDF size dramatically.
    if (item.kind === 'highlighter' || !hasPressureVariation) {
      const pdfPts = simplified.map((pt) =>
        normalizedToPdfPoint(pt.x, pt.y, rawW, rawH, rotation, offsetX, offsetY)
      );
      const svgPath = buildSmoothPdfSvgPath(pdfPts);
      page.drawSvgPath(svgPath, {
        x: 0,
        y: 0,
        borderColor: color,
        borderWidth: baseThickness,
        borderOpacity: item.opacity,
        borderLineCap: item.kind === 'highlighter' ? LineCapStyle.Butt : LineCapStyle.Round,
      });
      return;
    }

    // Variable-pressure Apple Pencil strokes
    for (let i = 1; i < simplified.length; i++) {
      const a = simplified[i - 1];
      const b = simplified[i];
      const p1 = normalizedToPdfPoint(a.x, a.y, rawW, rawH, rotation, offsetX, offsetY);
      const p2 = normalizedToPdfPoint(b.x, b.y, rawW, rawH, rotation, offsetX, offsetY);

      const pressure = ((a.pressure ?? 0.5) + (b.pressure ?? 0.5)) / 2;
      const mult =
        pressure > 0 && pressure !== 0.5
          ? 0.65 + Math.min(1, Math.max(0, pressure)) * 0.8
          : 1;

      page.drawLine({
        start: p1,
        end: p2,
        thickness: Math.max(0.8, baseThickness * mult),
        color,
        opacity: item.opacity,
        lineCap: LineCapStyle.Round,
      });
    }
    return;
  }

  if (item.kind === 'line' || item.kind === 'arrow') {
    const p1 = normalizedToPdfPoint(item.start.x, item.start.y, rawW, rawH, rotation, offsetX, offsetY);
    const p2 = normalizedToPdfPoint(item.end.x, item.end.y, rawW, rawH, rotation, offsetX, offsetY);
    const thickness = Math.max(1, item.width * visualW);

    if (item.kind === 'line') {
      page.drawLine({
        start: p1,
        end: p2,
        thickness,
        color,
        opacity: item.opacity,
        lineCap: LineCapStyle.Round,
        ...(item.dashed ? { dashArray: [thickness * 3.2, thickness * 2.4] } : {}),
      });
      return;
    }

    // Arrow shaft + filled triangular arrowhead in PDF coordinate space
    const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x);
    const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const headLen = Math.max(10, thickness * 4.2);
    const shaftLen = Math.max(0, dist - headLen * 0.65);

    page.drawLine({
      start: p1,
      end: {
        x: p1.x + Math.cos(angle) * shaftLen,
        y: p1.y + Math.sin(angle) * shaftLen,
      },
      thickness,
      color,
      opacity: item.opacity,
      lineCap: LineCapStyle.Round,
    });

    const spread = Math.PI / 6.5;
    const leftX = p2.x - headLen * Math.cos(angle - spread);
    const leftY = p2.y - headLen * Math.sin(angle - spread);
    const rightX = p2.x - headLen * Math.cos(angle + spread);
    const rightY = p2.y - headLen * Math.sin(angle + spread);

    const svgPath = `M ${p2.x.toFixed(2)} ${(-p2.y).toFixed(2)} L ${leftX.toFixed(2)} ${(-leftY).toFixed(2)} L ${rightX.toFixed(2)} ${(-rightY).toFixed(2)} Z`;
    page.drawSvgPath(svgPath, {
      x: 0,
      y: 0,
      color,
      opacity: item.opacity,
    });
    return;
  }

  if (item.kind === 'rect') {
    const borderWidth = Math.max(1, item.width * visualW);
    const rot = item.rotation ?? 0;

    if (rot !== 0) {
      const rotNorm = ((rotation % 360) + 360) % 360;
      const visualH = rotNorm === 90 || rotNorm === 270 ? rawW : rawH;
      const corners = getRotatedRectCornersNormalized(item, { width: visualW, height: visualH });
      const pdfCorners = corners.map((c) =>
        normalizedToPdfPoint(c.x, c.y, rawW, rawH, rotation, offsetX, offsetY)
      );
      const svgPath = `M ${pdfCorners[0].x.toFixed(2)} ${(-pdfCorners[0].y).toFixed(2)} L ${pdfCorners[1].x.toFixed(2)} ${(-pdfCorners[1].y).toFixed(2)} L ${pdfCorners[2].x.toFixed(2)} ${(-pdfCorners[2].y).toFixed(2)} L ${pdfCorners[3].x.toFixed(2)} ${(-pdfCorners[3].y).toFixed(2)} Z`;

      if (item.fillMode === 'translucent') {
        page.drawSvgPath(svgPath, {
          x: 0,
          y: 0,
          color,
          opacity: 0.28,
          borderColor: color,
          borderWidth,
          borderOpacity: 0.95,
        });
      } else if (item.fillMode === 'solid') {
        page.drawSvgPath(svgPath, {
          x: 0,
          y: 0,
          color,
          opacity: 1,
        });
      } else {
        page.drawSvgPath(svgPath, {
          x: 0,
          y: 0,
          borderColor: color,
          borderWidth,
          borderOpacity: 1,
        });
      }
      return;
    }

    const p1 = normalizedToPdfPoint(item.start.x, item.start.y, rawW, rawH, rotation, offsetX, offsetY);
    const p2 = normalizedToPdfPoint(item.end.x, item.end.y, rawW, rawH, rotation, offsetX, offsetY);
    const x = Math.min(p1.x, p2.x);
    const y = Math.min(p1.y, p2.y);
    const width = Math.abs(p2.x - p1.x);
    const height = Math.abs(p2.y - p1.y);

    if (item.fillMode === 'translucent') {
      page.drawRectangle({
        x,
        y,
        width,
        height,
        color,
        opacity: 0.28,
        borderColor: color,
        borderWidth,
        borderOpacity: 0.95,
      });
    } else if (item.fillMode === 'solid') {
      page.drawRectangle({
        x,
        y,
        width,
        height,
        color,
        opacity: 1,
      });
    } else {
      page.drawRectangle({
        x,
        y,
        width,
        height,
        borderColor: color,
        borderWidth,
        borderOpacity: 1,
      });
    }
  }
}

/**
 * Trigger standard browser download for the saved PDF.
 */
export function downloadPdfBytes(bytes: Uint8Array, fileName: string): void {
  const safeBytes = new Uint8Array(bytes);
  const blob = new Blob([safeBytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * On iPadOS / mobile browsers supporting Web Share API with files, invoke the native
 * Share Sheet (Save to Files, AirDrop, etc.). Falls back cleanly to browser download.
 */
export async function shareOrDownloadPdfBytes(
  bytes: Uint8Array,
  fileName: string
): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const safeBytes = new Uint8Array(bytes);
  const isTouchDevice =
    typeof navigator !== 'undefined' &&
    (navigator.maxTouchPoints > 0 || /iPad|iPhone|iPod/i.test(navigator.userAgent));

  if (isTouchDevice && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const file = new File([safeBytes], fileName, { type: 'application/pdf' });
      if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: fileName,
        });
        return 'shared';
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return 'cancelled';
      }
      // Fall through to standard download if share fails
    }
  }

  downloadPdfBytes(safeBytes, fileName);
  return 'downloaded';
}
