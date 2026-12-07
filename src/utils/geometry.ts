import type {
  AnnotationItem,
  NormalizedPoint,
  PageSize,
  ViewportTransform,
} from '../types/annotation';

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 4.5;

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

  if (item.kind === 'rect') {
    const x1 = Math.min(item.start.x, item.end.x) * pageSize.width;
    const x2 = Math.max(item.start.x, item.end.x) * pageSize.width;
    const y1 = Math.min(item.start.y, item.end.y) * pageSize.height;
    const y2 = Math.max(item.start.y, item.end.y) * pageSize.height;

    if (item.fillMode !== 'outline') {
      return (
        px >= x1 - eraserRadiusPx &&
        px <= x2 + eraserRadiusPx &&
        py >= y1 - eraserRadiusPx &&
        py <= y2 + eraserRadiusPx
      );
    }

    const threshold = (item.width * pageSize.width) / 2 + eraserRadiusPx;
    const edges: [number, number, number, number][] = [
      [x1, y1, x2, y1],
      [x2, y1, x2, y2],
      [x2, y2, x1, y2],
      [x1, y2, x1, y1],
    ];
    return edges.some(([ax, ay, bx, by]) => pointToSegmentDistance(px, py, ax, ay, bx, by) <= threshold);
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
