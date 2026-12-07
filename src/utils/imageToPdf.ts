import { PDFDocument } from 'pdf-lib';

const IMAGE_EXTENSIONS = /\.(png|jpe?g|webp|gif|bmp|heic|heif|avif)$/i;
const MAX_IMAGE_DIM_PX = 2400;
const TARGET_PAGE_LONG_EDGE_PT = 842; // Standard A4 long edge in PDF points

export function isPdfFile(file: Pick<File, 'name' | 'type'>): boolean {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
}

export function isSupportedImageFile(file: Pick<File, 'name' | 'type'>): boolean {
  return file.type.startsWith('image/') || IMAGE_EXTENSIONS.test(file.name);
}

/**
 * Compute PDF page dimensions (in points) preserving exact image aspect ratio,
 * normalized so the longer edge matches standard A4 height (842pt) for consistent stroke weights.
 */
export function computePdfPageDimensions(
  imgWidth: number,
  imgHeight: number
): { width: number; height: number } {
  const safeW = Math.max(1, imgWidth);
  const safeH = Math.max(1, imgHeight);
  const scale = TARGET_PAGE_LONG_EDGE_PT / Math.max(safeW, safeH);
  return {
    width: Math.round(safeW * scale * 100) / 100,
    height: Math.round(safeH * scale * 100) / 100,
  };
}

/**
 * Decode an image file via the browser so EXIF orientation (e.g. iPhone vertical photos)
 * and formats like WebP/HEIC are normalized cleanly onto a white-backed JPEG buffer.
 */
async function decodeImageToJpegBytes(
  file: File
): Promise<{ jpegBytes: Uint8Array; width: number; height: number }> {
  let sourceWidth = 0;
  let sourceHeight = 0;
  let drawable: CanvasImageSource;
  let cleanup: (() => void) | null = null;

  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    sourceWidth = bitmap.width;
    sourceHeight = bitmap.height;
    drawable = bitmap;
    cleanup = () => bitmap.close();
  } else {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error(`無法讀取圖片：${file.name}`));
        el.src = url;
      });
      sourceWidth = img.naturalWidth || img.width;
      sourceHeight = img.naturalHeight || img.height;
      drawable = img;
      cleanup = () => URL.revokeObjectURL(url);
    } catch (err) {
      URL.revokeObjectURL(url);
      throw err;
    }
  }

  try {
    let targetW = sourceWidth;
    let targetH = sourceHeight;
    if (targetW > MAX_IMAGE_DIM_PX || targetH > MAX_IMAGE_DIM_PX) {
      const down = MAX_IMAGE_DIM_PX / Math.max(targetW, targetH);
      targetW = Math.max(1, Math.round(targetW * down));
      targetH = Math.max(1, Math.round(targetH * down));
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('無法初始化畫布');

    // Fill white background so transparent PNGs look crisp on PDF pages
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(drawable, 0, 0, targetW, targetH);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('圖片編碼失敗'))),
        'image/jpeg',
        0.92
      );
    });
    const buffer = await blob.arrayBuffer();
    return {
      jpegBytes: new Uint8Array(buffer),
      width: targetW,
      height: targetH,
    };
  } finally {
    cleanup?.();
  }
}

/**
 * Convert one or more image files into a single multi-page PDF document in memory.
 * Each image becomes one full-bleed page matching its exact aspect ratio.
 */
export async function imagesToPdfBytes(files: File[]): Promise<Uint8Array> {
  if (files.length === 0) {
    throw new Error('未選取任何圖片');
  }

  const pdfDoc = await PDFDocument.create();

  for (const file of files) {
    const { jpegBytes, width, height } = await decodeImageToJpegBytes(file);
    const embedded = await pdfDoc.embedJpg(jpegBytes);
    const pageDims = computePdfPageDimensions(width, height);
    const page = pdfDoc.addPage([pageDims.width, pageDims.height]);
    page.drawImage(embedded, {
      x: 0,
      y: 0,
      width: pageDims.width,
      height: pageDims.height,
    });
  }

  return pdfDoc.save();
}
