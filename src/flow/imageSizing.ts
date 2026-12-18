/** Pure sizing/decision logic for flow image uploads (no DOM, unit-testable). */
export const FLOW_IMAGE_MAX_SIDE = 1080;
export const FLOW_IMAGE_QUALITY = 0.82;
/** Assumed customer-side carousel card aspect (Instagram/Messenger ~1.91:1). Unverified. */
export const CARD_PREVIEW_ASPECT = 1.91;

export function targetSize(width: number, height: number, maxSide = FLOW_IMAGE_MAX_SIDE): { width: number; height: number; resized: boolean } {
  const w = Math.max(1, Math.round(width || 1)), h = Math.max(1, Math.round(height || 1));
  const scale = Math.min(1, maxSide / Math.max(w, h));
  if (scale >= 1) return { width: w, height: h, resized: false };
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)), resized: true };
}

/** Only still raster images are processed; GIF/animated/non-image are left untouched. */
export function shouldProcessImage(type: string): boolean {
  return ["image/jpeg", "image/png", "image/webp"].includes(type);
}

/** PNG/WebP with real transparency stays PNG; everything else becomes JPEG. */
export function outputMime(type: string, hasAlpha: boolean): "image/jpeg" | "image/png" {
  return hasAlpha && (type === "image/png" || type === "image/webp") ? "image/png" : "image/jpeg";
}

/** Keep the processed blob only when it is strictly smaller than the original. */
export function pickSmaller(originalSize: number, processedSize: number): "original" | "processed" {
  return processedSize > 0 && processedSize < originalSize ? "processed" : "original";
}

export interface FlowImageInfo { width: number; height: number; bytes: number; originalBytes: number; originalWidth: number; originalHeight: number; resized: boolean }

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return Math.round(bytes) + "B";
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + "KB";
  return (bytes / 1024 / 1024).toFixed(1) + "MB";
}
