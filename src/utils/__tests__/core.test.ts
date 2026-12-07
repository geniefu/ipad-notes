import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  computeZoomToBox,
  constrainToSquare,
  hitTestAnnotation,
  screenToNormalized,
  simplifyStrokePoints,
  zoomAroundFocalPoint,
} from '../geometry';
import { exportAnnotatedPdf, normalizedToPdfPoint } from '../pdfExporter';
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
      ],
    };

    const exported = await exportAnnotatedPdf(baseBytes, annotations);
    expect(exported.byteLength).toBeGreaterThan(baseBytes.byteLength);

    const reloaded = await PDFDocument.load(exported);
    expect(reloaded.getPageCount()).toBe(2);
  });
});
