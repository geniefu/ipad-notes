import type {
  AnnotationItem,
  NormalizedPoint,
  PageSize,
  RectAnnotation,
  ViewportTransform,
} from '../types/annotation';

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 8;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Convert a client/container-relative screen coordinate into a normalized [0, 1] page coordinate.
 */
export function screenToNormalized(
  clientX: number,
  clientY: number,
  pageRect: { left: number; top: number; width: number; height: number },
  pressure?: number
): NormalizedPoint {
  const x = clamp((clientX - pageRect.left) / pageRect.width, 0, 1);
  const y = clamp((clientY - pageRect.top) / pageRect.height, 0, 1);
  return pressure !== undefined ? { x, y, pressure } : { x, y };
}

/**
 * Constrain an end point relative to a start point so the resulting rectangle
 * is a true visual 1:1 square on a page with arbitrary aspect ratio.
 */
export function constrainToSquare(
  start: NormalizedPoint,
  end: NormalizedPoint,
  pageSize: PageSize
): NormalizedPoint {
  const dxPx = (end.x - start.x) * pageSize.width;
  const dyPx = (end.y - start.y) * pageSize.height;
  const sidePx = Math.max(Math.abs(dxPx), Math.abs(dyPx));

  const signX = dxPx >= 0 ? 1 : -1;
  const signY = dyPx >= 0 ? 1 : -1;

  // Clamp while preserving 1:1 aspect ratio if hitting page boundary
  const maxSideX = signX > 0 ? (1 - start.x) * pageSize.width : start.x * pageSize.width;
  const maxSideY = signY > 0 ? (1 - start.y) * pageSize.height : start.y * pageSize.height;
  const clampedSide = Math.min(sidePx, maxSideX, maxSideY);

  return {
    x: clamp(start.x + (signX * clampedSide) / pageSize.width, 0, 1),
    y: clamp(start.y + (signY * clampedSide) / pageSize.height, 0, 1),
  };
}

/**
 * Compute new viewport transform when zooming around a focal point (in container coordinates).
 */
export function zoomAroundFocalPoint(
  current: ViewportTransform,
  nextScaleRaw: number,
  focalX: number,
  focalY: number
): ViewportTransform {
  const nextScale = clamp(nextScaleRaw, MIN_ZOOM, MAX_ZOOM);
  const ratio = nextScale / current.scale;
  return {
    scale: nextScale,
    offsetX: focalX - (focalX - current.offsetX) * ratio,
    offsetY: focalY - (focalY - current.offsetY) * ratio,
  };
}

/**
 * Compute viewport transform that frames a normalized selection box inside the container.
 */
export function computeZoomToBox(
  boxStart: NormalizedPoint,
  boxEnd: NormalizedPoint,
  basePageSize: PageSize,
  containerSize: PageSize,
  padding = 24
): ViewportTransform {
  const minX = Math.min(boxStart.x, boxEnd.x);
  const maxX = Math.max(boxStart.x, boxEnd.x);
  const minY = Math.min(boxStart.y, boxEnd.y);
  const maxY = Math.max(boxStart.y, boxEnd.y);

  const boxWidthPx = Math.max((maxX - minX) * basePageSize.width, 20);
  const boxHeightPx = Math.max((maxY - minY) * basePageSize.height, 20);

  const availW = Math.max(containerSize.width - padding * 2, 100);
  const availH = Math.max(containerSize.height - padding * 2, 100);

  const scale = clamp(Math.min(availW / boxWidthPx, availH / boxHeightPx), MIN_ZOOM, MAX_ZOOM);

  const boxCenterX = ((minX + maxX) / 2) * basePageSize.width;
  const boxCenterY = ((minY + maxY) / 2) * basePageSize.height;

  return {
    scale,
    offsetX: containerSize.width / 2 - boxCenterX * scale,
    offsetY: containerSize.height / 2 - boxCenterY * scale,
  };
}

/**
 * Distance from point P to segment AB in pixel space.
 */
export function pointToSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return Math.hypot(px - projX, py - projY);
}

/**
 * Check whether an eraser point hits a given annotation item.
 */
export function hitTestAnnotation(
  item: AnnotationItem,
  point: NormalizedPoint,
  pageSize: PageSize,
  eraserRadiusPx = 14
): boolean {
  const px = point.x * pageSize.width;
  const py = point.y * pageSize.height;

  if (item.kind === 'pen' || item.kind === 'highlighter') {
    const strokeRadius = (item.width * pageSize.width) / 2 + eraserRadiusPx;
    if (item.points.length === 0) return false;
    if (item.points.length === 1) {
      const p0 = item.points[0];
      return Math.hypot(px - p0.x * pageSize.width, py - p0.y * pageSize.height) <= strokeRadius;
    }
    for (let i = 1; i < item.points.length; i++) {
      const a = item.points[i - 1];
      const b = item.points[i];
      const dist = pointToSegmentDistance(
        px,
        py,
        a.x * pageSize.width,
        a.y * pageSize.height,
        b.x * pageSize.width,
        b.y * pageSize.height
      );
      if (dist <= strokeRadius) return true;
    }
    return false;
  }

  if (item.kind === 'line' || item.kind === 'arrow') {
    const threshold = (item.width * pageSize.width) / 2 + eraserRadiusPx;
    const dist = pointToSegmentDistance(
      px,
      py,
      item.start.x * pageSize.width,
      item.start.y * pageSize.height,
      item.end.x * pageSize.width,
      item.end.y * pageSize.height
    );
    return dist <= threshold;
  }

  if (item.kind === 'rect' || item.kind === 'image') {
    const x1 = Math.min(item.start.x, item.end.x) * pageSize.width;
    const x2 = Math.max(item.start.x, item.end.x) * pageSize.width;
    const y1 = Math.min(item.start.y, item.end.y) * pageSize.height;
    const y2 = Math.max(item.start.y, item.end.y) * pageSize.height;
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;

    // Transform test point into the box's unrotated local space
    const rot = item.rotation ?? 0;
    let localX = px;
    let localY = py;
    if (rot !== 0) {
      const cos = Math.cos(-rot);
      const sin = Math.sin(-rot);
      const dx = px - cx;
      const dy = py - cy;
      localX = cx + dx * cos - dy * sin;
      localY = cy + dx * sin + dy * cos;
    }

    if (item.kind === 'image' || item.fillMode !== 'outline') {
      return (
        localX >= x1 - eraserRadiusPx &&
        localX <= x2 + eraserRadiusPx &&
        localY >= y1 - eraserRadiusPx &&
        localY <= y2 + eraserRadiusPx
      );
    }

    const threshold = (item.width * pageSize.width) / 2 + eraserRadiusPx;
    const edges: [number, number, number, number][] = [
      [x1, y1, x2, y1],
      [x2, y1, x2, y2],
      [x2, y2, x1, y2],
      [x1, y2, x1, y1],
    ];
    return edges.some(([ax, ay, bx, by]) => pointToSegmentDistance(localX, localY, ax, ay, bx, by) <= threshold);
  }

  return false;
}

/**
 * Ramer-Douglas-Peucker polyline simplification in normalized [0, 1] page space.
 * Preserves endpoints, sharp turns, and noticeable stylus pressure transitions.
 */
export function simplifyStrokePoints(
  points: NormalizedPoint[],
  epsilon = 0.0008,
  preservePressure = false
): NormalizedPoint[] {
  if (points.length <= 2) {
    return points.slice();
  }

  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  const stack: [number, number][] = [[0, points.length - 1]];

  while (stack.length > 0) {
    const [startIdx, endIdx] = stack.pop()!;
    if (endIdx - startIdx <= 1) continue;

    const a = points[startIdx];
    const b = points[endIdx];
    let maxScore = -1;
    let maxIdx = -1;

    for (let i = startIdx + 1; i < endIdx; i++) {
      const p = points[i];
      const dist = pointToSegmentDistance(p.x, p.y, a.x, a.y, b.x, b.y);
      let score = dist;
      if (preservePressure && p.pressure !== undefined) {
        const expectedPressure =
          ((a.pressure ?? 0.5) + (b.pressure ?? 0.5)) / 2;
        const pressureDiff = Math.abs(p.pressure - expectedPressure);
        if (pressureDiff > 0.16) {
          score = Math.max(score, epsilon * 1.5);
        }
      }
      if (score > maxScore) {
        maxScore = score;
        maxIdx = i;
      }
    }

    if (maxScore > epsilon && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([startIdx, maxIdx]);
      stack.push([maxIdx, endIdx]);
    }
  }

  const simplified: NormalizedPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) simplified.push(points[i]);
  }
  return simplified;
}

export type CornerHandle = 'nw' | 'ne' | 'se' | 'sw';
export type SelectionHandleKind =
  | 'move'
  | 'rotate'
  | 'start'
  | 'end'
  | CornerHandle;

export interface SelectionBoxMetrics {
  /** Center in page pixel space */
  cx: number;
  cy: number;
  /** Unrotated width & height in page pixel space */
  width: number;
  height: number;
  /** Clockwise rotation in radians */
  rotation: number;
}

/**
 * Compute visual-space bounding box metrics for a stroke or rectangle annotation.
 */
export function getSelectionBoxMetrics(
  item: AnnotationItem,
  pageSize: PageSize
): SelectionBoxMetrics {
  if (item.kind === 'rect' || item.kind === 'image') {
    const x1 = Math.min(item.start.x, item.end.x) * pageSize.width;
    const x2 = Math.max(item.start.x, item.end.x) * pageSize.width;
    const y1 = Math.min(item.start.y, item.end.y) * pageSize.height;
    const y2 = Math.max(item.start.y, item.end.y) * pageSize.height;
    return {
      cx: (x1 + x2) / 2,
      cy: (y1 + y2) / 2,
      width: Math.max(8, x2 - x1),
      height: Math.max(8, y2 - y1),
      rotation: item.rotation ?? 0,
    };
  }

  if (item.kind === 'line' || item.kind === 'arrow') {
    const x1 = item.start.x * pageSize.width;
    const y1 = item.start.y * pageSize.height;
    const x2 = item.end.x * pageSize.width;
    const y2 = item.end.y * pageSize.height;
    return {
      cx: (x1 + x2) / 2,
      cy: (y1 + y2) / 2,
      width: Math.max(8, Math.abs(x2 - x1)),
      height: Math.max(8, Math.abs(y2 - y1)),
      rotation: 0,
    };
  }

  // Pen or highlighter stroke
  if (item.kind !== 'pen' && item.kind !== 'highlighter') {
    return { cx: 0, cy: 0, width: 16, height: 16, rotation: 0 };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const pt of item.points) {
    const px = pt.x * pageSize.width;
    const py = pt.y * pageSize.height;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  if (!Number.isFinite(minX)) {
    return { cx: 0, cy: 0, width: 16, height: 16, rotation: 0 };
  }
  const pad = Math.max(6, (item.width * pageSize.width) / 2);
  return {
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    width: Math.max(16, maxX - minX + pad * 2),
    height: Math.max(16, maxY - minY + pad * 2),
    rotation: 0,
  };
}

function rotatePointPx(
  px: number,
  py: number,
  cx: number,
  cy: number,
  angleRad: number
): { x: number; y: number } {
  if (angleRad === 0) return { x: px, y: py };
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const dx = px - cx;
  const dy = py - cy;
  return {
    x: cx + dx * cos - dy * sin,
    y: cy + dx * sin + dy * cos,
  };
}

/**
 * Return the 4 visual corners of a RectAnnotation in normalized [0, 1] coordinates
 * (order: top-left, top-right, bottom-right, bottom-left in local space, rotated by item.rotation).
 */
export function getRotatedRectCornersNormalized(
  item: RectAnnotation,
  pageSize: PageSize
): NormalizedPoint[] {
  const x1 = Math.min(item.start.x, item.end.x) * pageSize.width;
  const x2 = Math.max(item.start.x, item.end.x) * pageSize.width;
  const y1 = Math.min(item.start.y, item.end.y) * pageSize.height;
  const y2 = Math.max(item.start.y, item.end.y) * pageSize.height;
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  const rot = item.rotation ?? 0;

  const rawCorners = [
    { x: x1, y: y1 },
    { x: x2, y: y1 },
    { x: x2, y: y2 },
    { x: x1, y: y2 },
  ];

  return rawCorners.map((c) => {
    const r = rotatePointPx(c.x, c.y, cx, cy, rot);
    return {
      x: r.x / pageSize.width,
      y: r.y / pageSize.height,
    };
  });
}

export interface SelectionHandlePoint {
  kind: Exclude<SelectionHandleKind, 'move'>;
  /** Position in page pixel space */
  x: number;
  y: number;
}

/**
 * Compute interactive handle positions in page pixel space for the selected item.
 */
export function getSelectionHandles(
  item: AnnotationItem,
  pageSize: PageSize,
  viewportScale: number
): SelectionHandlePoint[] {
  if (item.kind === 'line' || item.kind === 'arrow') {
    return [
      { kind: 'start', x: item.start.x * pageSize.width, y: item.start.y * pageSize.height },
      { kind: 'end', x: item.end.x * pageSize.width, y: item.end.y * pageSize.height },
    ];
  }

  const box = getSelectionBoxMetrics(item, pageSize);
  const hw = box.width / 2;
  const hh = box.height / 2;
  const rotateStem = 26 / Math.max(0.5, viewportScale);

  const localHandles: { kind: Exclude<SelectionHandleKind, 'move'>; lx: number; ly: number }[] = [
    { kind: 'nw', lx: -hw, ly: -hh },
    { kind: 'ne', lx: hw, ly: -hh },
    { kind: 'se', lx: hw, ly: hh },
    { kind: 'sw', lx: -hw, ly: hh },
    { kind: 'rotate', lx: 0, ly: -hh - rotateStem },
  ];

  return localHandles.map(({ kind, lx, ly }) => {
    const p = rotatePointPx(box.cx + lx, box.cy + ly, box.cx, box.cy, box.rotation);
    return { kind, x: p.x, y: p.y };
  });
}

/**
 * Hit-test handles first, then the item body / selection box interior for moving.
 */
export function hitTestSelectionHandle(
  item: AnnotationItem,
  point: NormalizedPoint,
  pageSize: PageSize,
  viewportScale: number
): SelectionHandleKind | null {
  const px = point.x * pageSize.width;
  const py = point.y * pageSize.height;
  const handleRadius = 18 / Math.max(0.5, viewportScale);

  const handles = getSelectionHandles(item, pageSize, viewportScale);
  for (const h of handles) {
    if (Math.hypot(px - h.x, py - h.y) <= handleRadius) {
      return h.kind;
    }
  }

  if (item.kind === 'line' || item.kind === 'arrow') {
    return hitTestAnnotation(item, point, pageSize, 14 / Math.max(0.5, viewportScale))
      ? 'move'
      : null;
  }

  // Allow dragging anywhere inside the selection bounding box to move
  const box = getSelectionBoxMetrics(item, pageSize);
  const local = rotatePointPx(px, py, box.cx, box.cy, -box.rotation);
  const pad = 8 / Math.max(0.5, viewportScale);
  if (
    Math.abs(local.x - box.cx) <= box.width / 2 + pad &&
    Math.abs(local.y - box.cy) <= box.height / 2 + pad
  ) {
    return 'move';
  }

  return null;
}

/**
 * Translate any annotation by normalized delta (dx, dy), clamping within page bounds.
 */
export function translateAnnotation(
  item: AnnotationItem,
  dxNorm: number,
  dyNorm: number
): AnnotationItem {
  if (item.kind === 'pen' || item.kind === 'highlighter') {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of item.points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const clampedDx = clamp(dxNorm, -minX, 1 - maxX);
    const clampedDy = clamp(dyNorm, -minY, 1 - maxY);
    return {
      ...item,
      points: item.points.map((p) =>
        p.pressure !== undefined
          ? { x: p.x + clampedDx, y: p.y + clampedDy, pressure: p.pressure }
          : { x: p.x + clampedDx, y: p.y + clampedDy }
      ),
    };
  }

  if (
    item.kind === 'line' ||
    item.kind === 'arrow' ||
    item.kind === 'rect' ||
    item.kind === 'image'
  ) {
    const startPt = item.start;
    const endPt = item.end;
    const minX = Math.min(startPt.x, endPt.x);
    const maxX = Math.max(startPt.x, endPt.x);
    const minY = Math.min(startPt.y, endPt.y);
    const maxY = Math.max(startPt.y, endPt.y);
    const clampedDx = clamp(dxNorm, -minX, 1 - maxX);
    const clampedDy = clamp(dyNorm, -minY, 1 - maxY);

    return {
      ...item,
      start: { x: startPt.x + clampedDx, y: startPt.y + clampedDy },
      end: { x: endPt.x + clampedDx, y: endPt.y + clampedDy },
    };
  }

  return item;
}

/**
 * Rotate any annotation clockwise by `deltaRad` in visual page pixel space around its center.
 */
export function rotateAnnotation(
  item: AnnotationItem,
  deltaRad: number,
  pageSize: PageSize
): AnnotationItem {
  if (item.kind === 'rect' || item.kind === 'image') {
    return {
      ...item,
      rotation: (item.rotation ?? 0) + deltaRad,
    };
  }

  if (item.kind === 'line' || item.kind === 'arrow') {
    const cx = ((item.start.x + item.end.x) / 2) * pageSize.width;
    const cy = ((item.start.y + item.end.y) / 2) * pageSize.height;
    const s = rotatePointPx(item.start.x * pageSize.width, item.start.y * pageSize.height, cx, cy, deltaRad);
    const e = rotatePointPx(item.end.x * pageSize.width, item.end.y * pageSize.height, cx, cy, deltaRad);
    return {
      ...item,
      start: { x: clamp(s.x / pageSize.width, 0, 1), y: clamp(s.y / pageSize.height, 0, 1) },
      end: { x: clamp(e.x / pageSize.width, 0, 1), y: clamp(e.y / pageSize.height, 0, 1) },
    };
  }

  // Pen or highlighter stroke: rotate all points around visual center
  if (item.kind !== 'pen' && item.kind !== 'highlighter') return item;
  const box = getSelectionBoxMetrics(item, pageSize);
  return {
    ...item,
    points: item.points.map((p) => {
      const r = rotatePointPx(p.x * pageSize.width, p.y * pageSize.height, box.cx, box.cy, deltaRad);
      const nx = clamp(r.x / pageSize.width, 0, 1);
      const ny = clamp(r.y / pageSize.height, 0, 1);
      return p.pressure !== undefined ? { x: nx, y: ny, pressure: p.pressure } : { x: nx, y: ny };
    }),
  };
}

/**
 * Resize a rectangle or stroke annotation by dragging one of its 4 corner handles,
 * keeping the opposite corner anchored in visual page space (even when rotated).
 */
export function resizeAnnotationByCorner(
  original: AnnotationItem,
  corner: CornerHandle,
  targetPoint: NormalizedPoint,
  pageSize: PageSize,
  keepAspect = false
): AnnotationItem {
  if (original.kind === 'line' || original.kind === 'arrow') return original;

  const box = getSelectionBoxMetrics(original, pageSize);
  const rot = box.rotation;

  // Opposite corner signs in local space relative to box center
  const dragSignX = corner === 'ne' || corner === 'se' ? 1 : -1;
  const dragSignY = corner === 'sw' || corner === 'se' ? 1 : -1;
  const anchorLocalX = -dragSignX * (box.width / 2);
  const anchorLocalY = -dragSignY * (box.height / 2);

  // Anchor world coordinates stay fixed
  const anchorWorld = rotatePointPx(box.cx + anchorLocalX, box.cy + anchorLocalY, box.cx, box.cy, rot);

  // Vector from anchor to pointer in local (unrotated) space
  const targetPxX = targetPoint.x * pageSize.width;
  const targetPxY = targetPoint.y * pageSize.height;
  const relLocal = rotatePointPx(
    anchorWorld.x + (targetPxX - anchorWorld.x),
    anchorWorld.y + (targetPxY - anchorWorld.y),
    anchorWorld.x,
    anchorWorld.y,
    -rot
  );

  let newW = (relLocal.x - anchorWorld.x) * dragSignX;
  let newH = (relLocal.y - anchorWorld.y) * dragSignY;

  const minSize = 14;
  newW = Math.max(minSize, newW);
  newH = Math.max(minSize, newH);

  if (keepAspect && box.width > 0 && box.height > 0) {
    const scale = Math.max(newW / box.width, newH / box.height);
    newW = Math.max(minSize, box.width * scale);
    newH = Math.max(minSize, box.height * scale);
  }

  // New center in local offset from anchor, then rotated back to world space
  const newCenterWorld = rotatePointPx(
    anchorWorld.x + (dragSignX * newW) / 2,
    anchorWorld.y + (dragSignY * newH) / 2,
    anchorWorld.x,
    anchorWorld.y,
    rot
  );

  if (original.kind === 'rect' || original.kind === 'image') {
    return {
      ...original,
      start: {
        x: (newCenterWorld.x - newW / 2) / pageSize.width,
        y: (newCenterWorld.y - newH / 2) / pageSize.height,
      },
      end: {
        x: (newCenterWorld.x + newW / 2) / pageSize.width,
        y: (newCenterWorld.y + newH / 2) / pageSize.height,
      },
    };
  }

  // Pen or highlighter stroke: scale all points relative to anchor
  if (original.kind !== 'pen' && original.kind !== 'highlighter') return original;
  const scaleX = newW / Math.max(1, box.width);
  const scaleY = newH / Math.max(1, box.height);

  return {
    ...original,
    points: original.points.map((p) => {
      const px = p.x * pageSize.width;
      const py = p.y * pageSize.height;
      const nx = clamp((anchorWorld.x + (px - anchorWorld.x) * scaleX) / pageSize.width, 0, 1);
      const ny = clamp((anchorWorld.y + (py - anchorWorld.y) * scaleY) / pageSize.height, 0, 1);
      return p.pressure !== undefined ? { x: nx, y: ny, pressure: p.pressure } : { x: nx, y: ny };
    }),
  };
}
