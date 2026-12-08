import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  computeZoomToBox,
  constrainToSquare,
  hitTestAnnotation,
  resizeAnnotationByCorner,
  rotateAnnotation,
  screenToInfiniteNormalized,
  screenToNormalized,
  simplifyStrokePoints,
  translateAnnotation,
  zoomAroundFocalPoint,
} from '../geometry';
import {
  createBlankPdfBytes,
  exportAnnotatedPdf,
  insertBlankPageIntoPdf,
  movePdfPage,
  normalizedToPdfPoint,
  reorderAnnotationsForPageMove,
  shiftAnnotationsForInsertedPage,
} from '../pdfExporter';
import { computePdfPageDimensions, isPdfFile, isSupportedImageFile } from '../imageToPdf';
import { decodeProjectFile, encodeProjectFile, isProjectFile } from '../projectFile';
import type { DocumentAnnotations, RectAnnotation, StrokeAnnotation } from '../../types/annotation';

describe('geometry utilities', () => {
  it('converts screen coordinates into clamped normalized page coordinates', () => {
    const rect = { left: 100, top: 50, width: 400, height: 800 };
    expect(screenToNormalized(300, 450, rect, 0.7)).toEqual({
      x: 0.5,
      y: 0.5,
      pressure: 0.7,
    });
    expect(screenToNormalized(50, 999, rect)).toEqual({ x: 0, y: 1 });
    expect(screenToInfiniteNormalized(-100, 1250, rect)).toEqual({ x: -0.5, y: 1.5 });
  });

  it('constrains a rectangle to a true 1:1 visual square on non-square pages', () => {
    const pageSize = { width: 600, height: 800 };
    const start = { x: 0.2, y: 0.2 };
    const end = { x: 0.5, y: 0.25 }; // dx = 180px, dy = 40px -> side should be 180px
    const constrained = constrainToSquare(start, end, pageSize);

    const widthPx = Math.abs(constrained.x - start.x) * pageSize.width;
    const heightPx = Math.abs(constrained.y - start.y) * pageSize.height;
    expect(widthPx).toBeCloseTo(180, 4);
    expect(heightPx).toBeCloseTo(180, 4);
  });

  it('preserves the focal point when zooming', () => {
    const initial = { scale: 1, offsetX: 100, offsetY: 50 };
    const focalX = 300;
    const focalY = 250;
    const next = zoomAroundFocalPoint(initial, 2, focalX, focalY);

    // Content point under focal point before zoom: (300 - 100) / 1 = 200
    // After zoom at 2x: offsetX + 200 * 2 should still equal 300
    expect(next.offsetX + ((focalX - initial.offsetX) / initial.scale) * next.scale).toBeCloseTo(
      focalX,
      5
    );
    expect(next.offsetY + ((focalY - initial.offsetY) / initial.scale) * next.scale).toBeCloseTo(
      focalY,
      5
    );
  });

  it('computes zoom-to-box transform centering the selected region', () => {
    const vp = computeZoomToBox(
      { x: 0.25, y: 0.25 },
      { x: 0.75, y: 0.75 },
      { width: 600, height: 800 },
      { width: 1000, height: 900 }
    );
    expect(vp.scale).toBeGreaterThan(1.5);
    // Center of box (0.5 * 600, 0.5 * 800) should map to container center (500, 450)
    expect(vp.offsetX + 300 * vp.scale).toBeCloseTo(500, 4);
    expect(vp.offsetY + 400 * vp.scale).toBeCloseTo(450, 4);
  });

  it('hit-tests strokes, outline rectangles, and filled rectangles accurately', () => {
    const pageSize = { width: 1000, height: 1000 };

    const stroke: StrokeAnnotation = {
      id: 's1',
      kind: 'pen',
      color: '#000000',
      width: 0.004,
      opacity: 1,
      points: [
        { x: 0.1, y: 0.1 },
        { x: 0.5, y: 0.1 },
      ],
    };
    expect(hitTestAnnotation(stroke, { x: 0.3, y: 0.105 }, pageSize)).toBe(true);
    expect(hitTestAnnotation(stroke, { x: 0.3, y: 0.3 }, pageSize)).toBe(false);

    const outlineRect: RectAnnotation = {
      id: 'r1',
      kind: 'rect',
      color: '#2563eb',
      width: 0.004,
      fillMode: 'outline',
      start: { x: 0.2, y: 0.2 },
      end: { x: 0.6, y: 0.6 },
    };
    // Center of outline rect should NOT hit; edge SHOULD hit
    expect(hitTestAnnotation(outlineRect, { x: 0.4, y: 0.4 }, pageSize)).toBe(false);
    expect(hitTestAnnotation(outlineRect, { x: 0.2, y: 0.4 }, pageSize)).toBe(true);

    const filledRect: RectAnnotation = { ...outlineRect, id: 'r2', fillMode: 'solid' };
    expect(hitTestAnnotation(filledRect, { x: 0.4, y: 0.4 }, pageSize)).toBe(true);
  });

  it('simplifies redundant collinear points while preserving corners and pressure shifts', () => {
    const collinear = Array.from({ length: 50 }, (_, i) => ({
      x: i / 49,
      y: 0.5,
      pressure: 0.5,
    }));
    const reduced = simplifyStrokePoints(collinear, 0.001, false);
    expect(reduced.length).toBe(2);
    expect(reduced[0].x).toBe(0);
    expect(reduced[1].x).toBe(1);

    const lShape = [
      { x: 0.1, y: 0.1 },
      { x: 0.3, y: 0.1 },
      { x: 0.5, y: 0.1 },
      { x: 0.5, y: 0.4 },
      { x: 0.5, y: 0.7 },
    ];
    const simplifiedL = simplifyStrokePoints(lShape, 0.001, false);
    expect(simplifiedL).toEqual([
      { x: 0.1, y: 0.1 },
      { x: 0.5, y: 0.1 },
      { x: 0.5, y: 0.7 },
    ]);

    const pressureSpike = [
      { x: 0, y: 0.5, pressure: 0.2 },
      { x: 0.5, y: 0.5, pressure: 0.9 },
      { x: 1, y: 0.5, pressure: 0.2 },
    ];
    const keptPressure = simplifyStrokePoints(pressureSpike, 0.001, true);
    expect(keptPressure.length).toBe(3);
  });

  it('translates, resizes, rotates annotations and hit-tests rotated rectangles accurately', () => {
    const pageSize = { width: 1000, height: 1000 };
    const rect: RectAnnotation = {
      id: 'r-xform',
      kind: 'rect',
      color: '#2563eb',
      width: 0.004,
      fillMode: 'solid',
      start: { x: 0.3, y: 0.4 },
      end: { x: 0.7, y: 0.6 }, // 400x200 centered at (500, 500)
    };

    // Translate
    const moved = translateAnnotation(rect, 0.1, -0.1) as RectAnnotation;
    expect(moved.start.x).toBeCloseTo(0.4, 5);
    expect(moved.start.y).toBeCloseTo(0.3, 5);

    // Resize SE corner to expand width & height while NW corner (0.3, 0.4) stays anchored
    const resized = resizeAnnotationByCorner(rect, 'se', { x: 0.8, y: 0.7 }, pageSize) as RectAnnotation;
    expect(resized.start.x).toBeCloseTo(0.3, 4);
    expect(resized.start.y).toBeCloseTo(0.4, 4);
    expect(resized.end.x).toBeCloseTo(0.8, 4);
    expect(resized.end.y).toBeCloseTo(0.7, 4);

    // Rotate 90 degrees -> now spans 200 wide x 400 tall centered at (500, 500)
    const rotated = rotateAnnotation(rect, Math.PI / 2, pageSize) as RectAnnotation;
    expect(rotated.rotation).toBeCloseTo(Math.PI / 2, 5);
    // Point at (0.5, 0.35) was outside unrotated rect (y in [0.4, 0.6]) but IS inside 90-deg rotated rect (y in [0.3, 0.7])
    expect(hitTestAnnotation(rect, { x: 0.5, y: 0.35 }, pageSize, 2)).toBe(false);
    expect(hitTestAnnotation(rotated, { x: 0.5, y: 0.35 }, pageSize, 2)).toBe(true);
    // Point at (0.65, 0.5) was inside unrotated rect but is OUTSIDE 90-deg rotated rect (x in [0.4, 0.6])
    expect(hitTestAnnotation(rotated, { x: 0.65, y: 0.5 }, pageSize, 2)).toBe(false);
  });
});

describe('pdfExporter', () => {
  it('maps normalized coordinates into PDF space for all rotations and non-zero CropBox offsets', () => {
    expect(normalizedToPdfPoint(0.25, 0.2, 600, 800, 0)).toEqual({ x: 150, y: 640 });
    expect(normalizedToPdfPoint(0.25, 0.2, 600, 800, 90)).toEqual({ x: 120, y: 200 });
    expect(normalizedToPdfPoint(0.25, 0.2, 600, 800, 180)).toEqual({ x: 450, y: 160 });
    expect(normalizedToPdfPoint(0.25, 0.2, 600, 800, 270)).toEqual({ x: 480, y: 600 });
    expect(normalizedToPdfPoint(0.5, 0.5, 600, 800, 0, 50, 100)).toEqual({ x: 350, y: 500 });
  });

  it('exports multi-point highlighters, uniform strokes, and cropped pages cleanly', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 800]);
    page.setCropBox(50, 100, 500, 600);
    const baseBytes = await doc.save();

    const longHighlighterPts = Array.from({ length: 40 }, (_, i) => ({
      x: 0.1 + (i / 39) * 0.7,
      y: 0.3 + Math.sin(i * 0.2) * 0.01,
    }));

    const annotations: DocumentAnnotations = {
      1: [
        {
          id: 'h-multi',
          kind: 'highlighter',
          color: '#facc15',
          width: 0.018,
          opacity: 0.38,
          points: longHighlighterPts,
        },
        {
          id: 'p-uniform',
          kind: 'pen',
          color: '#2563eb',
          width: 0.004,
          opacity: 1,
          points: [
            { x: 0.1, y: 0.2, pressure: 0.5 },
            { x: 0.4, y: 0.25, pressure: 0.5 },
            { x: 0.7, y: 0.2, pressure: 0.5 },
          ],
        },
      ],
    };

    const exported = await exportAnnotatedPdf(baseBytes, annotations);
    const reloaded = await PDFDocument.load(exported);
    expect(reloaded.getPageCount()).toBe(1);
    expect(exported.byteLength).toBeGreaterThan(baseBytes.byteLength);
  });

  it('merges pen, highlighter, line, arrow, and rectangles into a valid PDF', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    doc.addPage([595, 842]);
    const baseBytes = await doc.save();

    const annotations: DocumentAnnotations = {
      1: [
        {
          id: 'p1',
          kind: 'pen',
          color: '#1e293b',
          width: 0.004,
          opacity: 1,
          points: [
            { x: 0.1, y: 0.1, pressure: 0.5 },
            { x: 0.3, y: 0.2, pressure: 0.8 },
          ],
        },
        {
          id: 'h1',
          kind: 'highlighter',
          color: '#facc15',
          width: 0.016,
          opacity: 0.38,
          points: [
            { x: 0.1, y: 0.3 },
            { x: 0.6, y: 0.3 },
          ],
        },
        {
          id: 'l1',
          kind: 'line',
          color: '#ef4444',
          width: 0.004,
          opacity: 1,
          start: { x: 0.1, y: 0.4 },
          end: { x: 0.5, y: 0.4 },
        },
        {
          id: 'l2-dashed',
          kind: 'line',
          color: '#2563eb',
          width: 0.004,
          opacity: 1,
          dashed: true,
          start: { x: 0.1, y: 0.45 },
          end: { x: 0.5, y: 0.45 },
        },
        {
          id: 'a1',
          kind: 'arrow',
          color: '#2563eb',
          width: 0.005,
          opacity: 1,
          start: { x: 0.1, y: 0.5 },
          end: { x: 0.5, y: 0.6 },
        },
        {
          id: 'r1',
          kind: 'rect',
          color: '#16a34a',
          width: 0.004,
          fillMode: 'translucent',
          start: { x: 0.6, y: 0.2 },
          end: { x: 0.85, y: 0.45 },
        },
        {
          id: 'r2-rot',
          kind: 'rect',
          color: '#9333ea',
          width: 0.004,
          fillMode: 'outline',
          start: { x: 0.2, y: 0.6 },
          end: { x: 0.45, y: 0.75 },
          rotation: Math.PI / 4,
        },
        {
          id: 'img1',
          kind: 'image',
          dataUrl:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
          start: { x: 0.5, y: 0.5 },
          end: { x: 0.75, y: 0.7 },
          rotation: 0.25,
        },
      ],
    };

    const exported = await exportAnnotatedPdf(baseBytes, annotations);
    expect(exported.byteLength).toBeGreaterThan(baseBytes.byteLength);

    const reloaded = await PDFDocument.load(exported);
    expect(reloaded.getPageCount()).toBe(2);
  });

  it('creates a blank PDF, inserts a matching blank page, and shifts subsequent page annotations', async () => {
    const blank = await createBlankPdfBytes(800, 600);
    const inserted = await insertBlankPageIntoPdf(blank, 1);
    const reloaded = await PDFDocument.load(inserted);
    expect(reloaded.getPageCount()).toBe(2);
    expect(reloaded.getPage(1).getSize()).toEqual({ width: 800, height: 600 });

    const shifted = shiftAnnotationsForInsertedPage(
      {
        1: [
          {
            id: 'a1',
            kind: 'line',
            color: '#000',
            width: 0.004,
            opacity: 1,
            start: { x: 0.1, y: 0.1 },
            end: { x: 0.2, y: 0.2 },
          },
        ],
        2: [
          {
            id: 'a2',
            kind: 'line',
            color: '#000',
            width: 0.004,
            opacity: 1,
            start: { x: 0.3, y: 0.3 },
            end: { x: 0.4, y: 0.4 },
          },
        ],
      },
      2
    );
    expect(shifted[1]?.[0].id).toBe('a1');
    expect(shifted[2]).toBeUndefined();
    expect(shifted[3]?.[0].id).toBe('a2');
  });

  it('reorders PDF pages and remaps page annotations accurately in both directions', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]); // page 1
    doc.addPage([500, 600]); // page 2
    doc.addPage([700, 800]); // page 3
    const baseBytes = await doc.save();

    // Move page 3 to page 1 -> order becomes [700x800, 300x400, 500x600]
    const movedUp = await movePdfPage(baseBytes, 3, 1);
    const reloaded = await PDFDocument.load(movedUp);
    expect(reloaded.getPageCount()).toBe(3);
    expect(reloaded.getPage(0).getSize()).toEqual({ width: 700, height: 800 });
    expect(reloaded.getPage(1).getSize()).toEqual({ width: 300, height: 400 });
    expect(reloaded.getPage(2).getSize()).toEqual({ width: 500, height: 600 });

    const sampleItem = (id: string) => ({
      id,
      kind: 'line' as const,
      color: '#000',
      width: 0.004,
      opacity: 1,
      start: { x: 0.1, y: 0.1 },
      end: { x: 0.2, y: 0.2 },
    });

    const remapped = reorderAnnotationsForPageMove(
      { 1: [sampleItem('p1')], 2: [sampleItem('p2')], 3: [sampleItem('p3')] },
      3,
      1
    );
    expect(remapped[1]?.[0].id).toBe('p3');
    expect(remapped[2]?.[0].id).toBe('p1');
    expect(remapped[3]?.[0].id).toBe('p2');
  });

  it('auto-expands PDF page dimensions on export when infinite-canvas annotations extend beyond page bounds', async () => {
    const baseBytes = await createBlankPdfBytes(600, 800);
    const outOfBounds: DocumentAnnotations = {
      1: [
        {
          id: 'margin-stroke',
          kind: 'pen',
          color: '#ef4444',
          width: 0.004,
          opacity: 1,
          points: [
            { x: -0.25, y: 0.2 },
            { x: 1.4, y: 1.2 },
          ],
        },
      ],
    };

    const exported = await exportAnnotatedPdf(baseBytes, outOfBounds);
    const reloaded = await PDFDocument.load(exported);
    const size = reloaded.getPage(0).getSize();
    expect(size.width).toBeGreaterThan(600);
    expect(size.height).toBeGreaterThan(800);
  });
});

describe('imageToPdf helpers', () => {
  it('identifies PDF and supported image files by MIME type or extension', () => {
    expect(isPdfFile({ name: 'notes.pdf', type: 'application/pdf' })).toBe(true);
    expect(isPdfFile({ name: 'NOTES.PDF', type: '' })).toBe(true);
    expect(isSupportedImageFile({ name: 'photo.jpg', type: 'image/jpeg' })).toBe(true);
    expect(isSupportedImageFile({ name: 'shot.HEIC', type: '' })).toBe(true);
    expect(isSupportedImageFile({ name: 'doc.pdf', type: 'application/pdf' })).toBe(false);
  });

  it('normalizes image dimensions to A4 long edge while preserving aspect ratio', () => {
    const landscape = computePdfPageDimensions(4000, 3000);
    expect(landscape.width).toBe(842);
    expect(landscape.height).toBeCloseTo(631.5, 1);

    const portrait = computePdfPageDimensions(1500, 3000);
    expect(portrait.height).toBe(842);
    expect(portrait.width).toBeCloseTo(421, 1);
  });
});

describe('editable .pdfnote projectFile', () => {
  it('encodes and decodes PDF bytes and editable annotations losslessly', async () => {
    expect(isProjectFile({ name: 'lesson1.pdfnote', type: '' })).toBe(true);
    expect(isProjectFile({ name: 'lesson1.pdf', type: 'application/pdf' })).toBe(false);

    const pdfBytes = await createBlankPdfBytes();
    const annotations: DocumentAnnotations = {
      1: [
        {
          id: 'cover-1',
          kind: 'rect',
          color: '#1e293b',
          width: 0.004,
          fillMode: 'solid',
          start: { x: 0.2, y: 0.3 },
          end: { x: 0.5, y: 0.4 },
          rotation: 0.5,
        },
      ],
    };

    const encoded = encodeProjectFile(pdfBytes, annotations, 'lesson1.pdf');
    const decoded = decodeProjectFile(encoded);

    expect(decoded.fileName).toBe('lesson1.pdf');
    expect(decoded.annotations).toEqual(annotations);
    expect(decoded.pdfBytes).toEqual(pdfBytes);

    expect(() => decodeProjectFile(new Uint8Array([1, 2, 3, 4]))).toThrow();
  });
});
