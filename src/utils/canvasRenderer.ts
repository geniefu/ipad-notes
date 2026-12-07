import type {
  AnnotationItem,
  LaserPoint,
  LineAnnotation,
  RectAnnotation,
  StrokeAnnotation,
} from '../types/annotation';

export const LASER_TTL_MS = 1200;

export function drawAnnotation(
  ctx: CanvasRenderingContext2D,
  item: AnnotationItem,
  width: number,
  height: number
): void {
  ctx.save();
  if (item.kind === 'pen' || item.kind === 'highlighter') {
    drawStroke(ctx, item, width, height);
  } else if (item.kind === 'line' || item.kind === 'arrow') {
    drawLineOrArrow(ctx, item, width, height);
  } else if (item.kind === 'rect') {
    drawRect(ctx, item, width, height);
  }
  ctx.restore();
}

export function drawAllAnnotations(
  ctx: CanvasRenderingContext2D,
  items: AnnotationItem[],
  width: number,
  height: number
): void {
  ctx.clearRect(0, 0, width, height);
  for (const item of items) {
    drawAnnotation(ctx, item, width, height);
  }
}

function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: StrokeAnnotation,
  width: number,
  height: number
): void {
  const pts = stroke.points;
  if (pts.length === 0) return;

  const baseLineWidth = Math.max(1, stroke.width * width);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.globalAlpha = stroke.opacity;

  if (stroke.kind === 'highlighter') {
    ctx.globalCompositeOperation = 'multiply';
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(pts[0].x * width, pts[0].y * height);
    if (pts.length === 1) {
      ctx.lineTo(pts[0].x * width + 0.5, pts[0].y * height);
    } else {
      for (let i = 1; i < pts.length - 1; i++) {
        const midX = ((pts[i].x + pts[i + 1].x) / 2) * width;
        const midY = ((pts[i].y + pts[i + 1].y) / 2) * height;
        ctx.quadraticCurveTo(pts[i].x * width, pts[i].y * height, midX, midY);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last.x * width, last.y * height);
    }
    ctx.lineWidth = baseLineWidth;
    ctx.stroke();
    return;
  }

  // Pen: smooth quadratic segments with subtle Apple Pencil pressure variation
  drawPenSegments(ctx, stroke, 0, width, height);
}

/**
 * Draw pen stroke segments starting from `fromIndex` (inclusive).
 * Enables O(1) incremental drawing on the live canvas during 120Hz Apple Pencil input.
 */
export function drawStrokeSegment(
  ctx: CanvasRenderingContext2D,
  stroke: StrokeAnnotation,
  fromIndex: number,
  width: number,
  height: number
): void {
  if (stroke.kind !== 'pen' || stroke.points.length === 0) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.globalAlpha = stroke.opacity;
  drawPenSegments(ctx, stroke, fromIndex, width, height);
  ctx.restore();
}

function drawPenSegments(
  ctx: CanvasRenderingContext2D,
  stroke: StrokeAnnotation,
  fromIndex: number,
  width: number,
  height: number
): void {
  const pts = stroke.points;
  const baseLineWidth = Math.max(1, stroke.width * width);

  if (pts.length === 1) {
    if (fromIndex > 0) return;
    const p0 = pts[0];
    const r = (baseLineWidth * pressureMultiplier(p0.pressure)) / 2;
    ctx.beginPath();
    ctx.arc(p0.x * width, p0.y * height, Math.max(0.8, r), 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  const startI = Math.max(1, fromIndex);
  for (let i = startI; i < pts.length; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const prevX = prev.x * width;
    const prevY = prev.y * height;
    const currX = curr.x * width;
    const currY = curr.y * height;

    const avgPressure = ((prev.pressure ?? 0.5) + (curr.pressure ?? 0.5)) / 2;
    ctx.lineWidth = Math.max(1, baseLineWidth * pressureMultiplier(avgPressure));

    ctx.beginPath();
    if (i === 1) {
      ctx.moveTo(prevX, prevY);
      ctx.lineTo(currX, currY);
    } else {
      const prevPrev = pts[i - 2];
      const startX = ((prevPrev.x + prev.x) / 2) * width;
      const startY = ((prevPrev.y + prev.y) / 2) * height;
      const endX = (prevX + currX) / 2;
      const endY = (prevY + currY) / 2;
      ctx.moveTo(startX, startY);
      ctx.quadraticCurveTo(prevX, prevY, endX, endY);
    }
    ctx.stroke();
  }
}

export function drawEraserCursor(
  ctx: CanvasRenderingContext2D,
  nx: number,
  ny: number,
  radiusPx: number,
  width: number,
  height: number
): void {
  const cx = nx * width;
  const cy = ny * height;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(4, radiusPx), 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(239, 68, 68, 0.12)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(220, 38, 38, 0.75)';
  ctx.lineWidth = Math.max(1.5, width * 0.0018);
  ctx.setLineDash([5, 4]);
  ctx.stroke();
  ctx.restore();
}

function pressureMultiplier(pressure?: number): number {
  if (pressure === undefined || pressure <= 0 || pressure === 0.5) return 1;
  // Gentle Apple Pencil dynamics: 0.65x at light touch to 1.45x at firm press
  return 0.65 + Math.min(1, Math.max(0, pressure)) * 0.8;
}

function drawLineOrArrow(
  ctx: CanvasRenderingContext2D,
  item: LineAnnotation,
  width: number,
  height: number
): void {
  const x1 = item.start.x * width;
  const y1 = item.start.y * height;
  const x2 = item.end.x * width;
  const y2 = item.end.y * height;
  const lineW = Math.max(1.5, item.width * width);

  ctx.strokeStyle = item.color;
  ctx.fillStyle = item.color;
  ctx.globalAlpha = item.opacity;
  ctx.lineWidth = lineW;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const angle = Math.atan2(y2 - y1, x2 - x1);
  const headLen = Math.max(12, lineW * 4.2);

  ctx.beginPath();
  ctx.moveTo(x1, y1);
  if (item.kind === 'arrow') {
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const shaftEndDist = Math.max(0, dist - headLen * 0.65);
    ctx.lineTo(x1 + Math.cos(angle) * shaftEndDist, y1 + Math.sin(angle) * shaftEndDist);
  } else {
    ctx.lineTo(x2, y2);
  }
  ctx.stroke();

  if (item.kind === 'arrow') {
    const spread = Math.PI / 6.5;
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - spread), y2 - headLen * Math.sin(angle - spread));
    ctx.lineTo(x2 - headLen * Math.cos(angle + spread), y2 - headLen * Math.sin(angle + spread));
    ctx.closePath();
    ctx.fill();
  }
}

function drawRect(
  ctx: CanvasRenderingContext2D,
  item: RectAnnotation,
  width: number,
  height: number
): void {
  const x = Math.min(item.start.x, item.end.x) * width;
  const y = Math.min(item.start.y, item.end.y) * height;
  const w = Math.abs(item.end.x - item.start.x) * width;
  const h = Math.abs(item.end.y - item.start.y) * height;
  const lineW = Math.max(1.5, item.width * width);

  if (item.fillMode === 'translucent') {
    ctx.save();
    ctx.fillStyle = item.color;
    ctx.globalAlpha = 0.28;
    ctx.fillRect(x, y, w, h);
    ctx.restore();

    ctx.strokeStyle = item.color;
    ctx.lineWidth = lineW;
    ctx.lineJoin = 'miter';
    ctx.globalAlpha = 0.95;
    ctx.strokeRect(x, y, w, h);
  } else if (item.fillMode === 'solid') {
    ctx.fillStyle = item.color;
    ctx.globalAlpha = 1;
    ctx.fillRect(x, y, w, h);
  } else {
    ctx.strokeStyle = item.color;
    ctx.lineWidth = lineW;
    ctx.lineJoin = 'miter';
    ctx.globalAlpha = 1;
    ctx.strokeRect(x, y, w, h);
  }
}

/**
 * Draw glowing fading laser pointer trail. Returns true if any points are still alive.
 */
export function drawLaserTrail(
  ctx: CanvasRenderingContext2D,
  points: LaserPoint[],
  width: number,
  height: number,
  now: number
): boolean {
  const active = points.filter((p) => now - p.timestamp < LASER_TTL_MS);
  if (active.length === 0) return false;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (let i = 1; i < active.length; i++) {
    const p0 = active[i - 1];
    const p1 = active[i];
    const age = now - p1.timestamp;
    const life = Math.max(0, 1 - age / LASER_TTL_MS);

    // Outer red glow
    ctx.beginPath();
    ctx.moveTo(p0.x * width, p0.y * height);
    ctx.lineTo(p1.x * width, p1.y * height);
    ctx.strokeStyle = `rgba(239, 68, 68, ${life * 0.55})`;
    ctx.lineWidth = 10 * life + 3;
    ctx.stroke();

    // Inner bright core
    ctx.beginPath();
    ctx.moveTo(p0.x * width, p0.y * height);
    ctx.lineTo(p1.x * width, p1.y * height);
    ctx.strokeStyle = `rgba(255, 255, 255, ${life * 0.95})`;
    ctx.lineWidth = 3.5 * life + 1;
    ctx.stroke();
  }

  // Glowing tip at the newest point
  const head = active[active.length - 1];
  const headLife = Math.max(0, 1 - (now - head.timestamp) / LASER_TTL_MS);
  const hx = head.x * width;
  const hy = head.y * height;

  const grad = ctx.createRadialGradient(hx, hy, 1, hx, hy, 14);
  grad.addColorStop(0, `rgba(255, 255, 255, ${headLife})`);
  grad.addColorStop(0.35, `rgba(239, 68, 68, ${headLife * 0.9})`);
  grad.addColorStop(1, 'rgba(239, 68, 68, 0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(hx, hy, 14, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
  return true;
}
