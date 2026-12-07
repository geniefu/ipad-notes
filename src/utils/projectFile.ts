import type { DocumentAnnotations } from '../types/annotation';

const MAGIC = 'PDFNOTE1'; // 8 ASCII bytes
const HEADER_SIZE = 12; // 8 bytes magic + 4 bytes uint32 json byte length

export interface ProjectPayload {
  version: 1;
  fileName: string;
  annotations: DocumentAnnotations;
}

export interface DecodedProject {
  pdfBytes: Uint8Array;
  annotations: DocumentAnnotations;
  fileName: string;
}

export function isProjectFile(file: Pick<File, 'name' | 'type'>): boolean {
  return /\.pdfnote$/i.test(file.name);
}

/**
 * Pack original PDF bytes + editable annotations into a compact binary .pdfnote container
 * with zero base64 overhead.
 */
export function encodeProjectFile(
  pdfBytes: Uint8Array,
  annotations: DocumentAnnotations,
  fileName: string
): Uint8Array {
  const payload: ProjectPayload = {
    version: 1,
    fileName,
    annotations,
  };
  const encoder = new TextEncoder();
  const magicBytes = encoder.encode(MAGIC);
  const jsonBytes = encoder.encode(JSON.stringify(payload));

  const out = new Uint8Array(HEADER_SIZE + jsonBytes.byteLength + pdfBytes.byteLength);
  out.set(magicBytes, 0);

  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(8, jsonBytes.byteLength, false); // big-endian

  out.set(jsonBytes, HEADER_SIZE);
  out.set(pdfBytes, HEADER_SIZE + jsonBytes.byteLength);
  return out;
}

/**
 * Decode a .pdfnote binary container back into the underlying PDF bytes and editable annotations.
 */
export function decodeProjectFile(bytes: Uint8Array): DecodedProject {
  if (bytes.byteLength < HEADER_SIZE) {
    throw new Error('檔案格式不正確（資料過短）');
  }

  const decoder = new TextDecoder();
  const magic = decoder.decode(bytes.subarray(0, 8));
  if (magic !== MAGIC) {
    throw new Error('不是有效的 .pdfnote 可編輯筆記檔');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLen = view.getUint32(8, false);
  const pdfOffset = HEADER_SIZE + jsonLen;

  if (jsonLen === 0 || pdfOffset >= bytes.byteLength) {
    throw new Error('可編輯筆記檔結構損毀');
  }

  const jsonStr = decoder.decode(bytes.subarray(HEADER_SIZE, pdfOffset));
  const payload = JSON.parse(jsonStr) as Partial<ProjectPayload>;
  if (payload.version !== 1 || typeof payload.annotations !== 'object' || payload.annotations === null) {
    throw new Error('不支援的可編輯筆記檔版本');
  }

  // Copy slice so pdf.js worker transfer never mutates the caller's buffer
  const pdfBytes = bytes.slice(pdfOffset);
  return {
    pdfBytes,
    annotations: payload.annotations as DocumentAnnotations,
    fileName: typeof payload.fileName === 'string' && payload.fileName ? payload.fileName : 'document.pdf',
  };
}

/**
 * Save .pdfnote file via iPadOS native Share Sheet when available, falling back to download.
 */
export async function shareOrDownloadProjectBytes(
  bytes: Uint8Array,
  fileName: string
): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const safeBytes = new Uint8Array(bytes);
  const isTouchDevice =
    typeof navigator !== 'undefined' &&
    (navigator.maxTouchPoints > 0 || /iPad|iPhone|iPod/i.test(navigator.userAgent));

  if (isTouchDevice && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const file = new File([safeBytes], fileName, { type: 'application/octet-stream' });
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
    }
  }

  const blob = new Blob([safeBytes], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return 'downloaded';
}
