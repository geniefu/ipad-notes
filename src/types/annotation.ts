export type ToolType =
  | 'select'
  | 'pen'
  | 'highlighter'
  | 'line'
  | 'dashed-line'
  | 'arrow'
  | 'rect'
  | 'snip'
  | 'laser'
  | 'eraser'
  | 'pan';

export type RectFillMode = 'outline' | 'translucent' | 'solid';

export interface NormalizedPoint {
  /** 0..1 relative to page width */
  x: number;
  /** 0..1 relative to page height */
  y: number;
  /** 0..1 stylus pressure */
  pressure?: number;
}

export interface StrokeAnnotation {
  id: string;
  kind: 'pen' | 'highlighter';
  color: string;
  /** Width normalized to page width (e.g. 0.003 = 3px on 1000px wide page) */
  width: number;
  opacity: number;
  points: NormalizedPoint[];
}

export interface LineAnnotation {
  id: string;
  kind: 'line' | 'arrow';
  color: string;
  width: number;
  opacity: number;
  dashed?: boolean;
  start: NormalizedPoint;
  end: NormalizedPoint;
}

export interface RectAnnotation {
  id: string;
  kind: 'rect';
  color: string;
  width: number;
  fillMode: RectFillMode;
  start: NormalizedPoint;
  end: NormalizedPoint;
  /** Clockwise rotation in radians around the rectangle center in visual page space */
  rotation?: number;
}

export interface ImageAnnotation {
  id: string;
  kind: 'image';
  /** Encoded image data URL (image/png or image/jpeg) */
  dataUrl: string;
  start: NormalizedPoint;
  end: NormalizedPoint;
  /** Clockwise rotation in radians around the image center in visual page space */
  rotation?: number;
}

export type AnnotationItem =
  | StrokeAnnotation
  | LineAnnotation
  | RectAnnotation
  | ImageAnnotation;

/** Map of 1-based page number -> list of annotations on that page */
export type DocumentAnnotations = Record<number, AnnotationItem[]>;

export interface LaserPoint {
  x: number;
  y: number;
  timestamp: number;
}

export interface ViewportTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
}

export interface PageSize {
  width: number;
  height: number;
}

export const PRESET_COLORS = [
  { name: '墨黑', value: '#1e293b' },
  { name: '朱紅', value: '#ef4444' },
  { name: '鈷藍', value: '#2563eb' },
  { name: '翠綠', value: '#16a34a' },
  { name: '亮橘', value: '#f97316' },
  { name: '紫羅蘭', value: '#9333ea' },
  { name: '螢光黃', value: '#facc15' },
  { name: '粉紅', value: '#ec4899' },
] as const;

export const STROKE_WIDTH_PRESETS = [
  { label: '細', value: 0.0022 },
  { label: '中', value: 0.0042 },
  { label: '粗', value: 0.0075 },
  { label: '特粗', value: 0.012 },
] as const;
