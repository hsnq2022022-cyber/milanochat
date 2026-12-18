import { useState } from "react";
import { flowText } from "./uiLocale";
import type { FlowLanguage } from "./uiLocale";
import { CARD_PREVIEW_ASPECT, formatBytes, type FlowImageInfo } from "./imageSizing";

/** Owner-side preview framed at the assumed customer carousel aspect (center-cropped). */
export default function FlowImagePreview({ src, info, language = "ar", alt }: { src: string; info?: FlowImageInfo; language?: FlowLanguage; alt: string }) {
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const t = (k: Parameters<typeof flowText>[0]) => flowText(k, language);
  const w = info?.width ?? dims?.w, h = info?.height ?? dims?.h;
  const bytes = info?.bytes ?? (src.startsWith("data:") ? Math.round(src.length * 0.75) : undefined);
  const parts = [w && h ? `${w}×${h}` : "", bytes ? formatBytes(bytes) : ""].filter(Boolean).join(" · ");
  return <figure className="mb-2 min-w-0" data-testid="flow-image-preview">
    <div className="w-full overflow-hidden rounded-lg border border-[#275443] bg-[#061A14]" style={{ aspectRatio: String(CARD_PREVIEW_ASPECT) }}>
      <img alt={alt} src={src} loading="lazy" className="h-full w-full object-cover object-center" onLoad={e => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />
    </div>
    <figcaption className="mt-1 text-[11px] leading-5 text-[#8B9E96]">
      <bdi dir="ltr">{parts}</bdi>{parts && " — "}{t("imgAsCustomer")} ({t("imgCropNote")})
      {info?.resized && <span className="block" data-testid="flow-image-before-after">{t("imgBefore")}: <bdi dir="ltr">{info.originalWidth}×{info.originalHeight} · {formatBytes(info.originalBytes)}</bdi> ← {t("imgAfter")}: <bdi dir="ltr">{info.width}×{info.height} · {formatBytes(info.bytes)}</bdi></span>}
      {info && !info.resized && info.bytes < info.originalBytes && <span className="block">{t("imgBefore")}: <bdi dir="ltr">{formatBytes(info.originalBytes)}</bdi> ← {t("imgAfter")}: <bdi dir="ltr">{formatBytes(info.bytes)}</bdi></span>}
    </figcaption>
  </figure>;
}
