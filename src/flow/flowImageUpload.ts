import { getSupabase } from "../lib/supabase";
import { uuid } from "../lib/uuid.ts";
import { FLOW_IMAGE_MAX_SIDE, FLOW_IMAGE_QUALITY, targetSize, shouldProcessImage, outputMime, pickSmaller, type FlowImageInfo } from "./imageSizing";

/** The existing flow-media image upload (moved verbatim out of MessageBlocksEditor so the gallery reuses it). */
export async function uploadFlowImage(file?: File): Promise<{ url?: string; status: string; info?: FlowImageInfo }> {
  if (!file) return { status: "" };
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) return { status: "صيغة غير مدعومة. اختر JPG أو PNG أو WebP فقط." };
  if (file.size > 5 * 1024 * 1024) return { status: "حجم الصورة أكبر من 5MB، اختر صورة أصغر." };
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error()); image.src = url; });
    const ow = image.naturalWidth, oh = image.naturalHeight;
    let blob: Blob = file, w = ow, h = oh, resized = false, canvas: HTMLCanvasElement | null = null;
    if (shouldProcessImage(file.type)) {
      try { // أي فشل في الـ canvas = نستخدم الملف الأصلي كما هو
        const t = targetSize(ow, oh, FLOW_IMAGE_MAX_SIDE);
        const c = document.createElement("canvas"); c.width = t.width; c.height = t.height;
        const ctx = c.getContext("2d"); if (!ctx) throw new Error();
        ctx.drawImage(image, 0, 0, t.width, t.height);
        let hasAlpha = false;
        if (file.type !== "image/jpeg") { const px = ctx.getImageData(0, 0, t.width, t.height).data; for (let i = 3; i < px.length; i += 4) if (px[i] < 255) { hasAlpha = true; break; } }
        const mime = outputMime(file.type, hasAlpha);
        if (mime === "image/jpeg") { ctx.globalCompositeOperation = "destination-over"; ctx.fillStyle = "#FFFFFF"; ctx.fillRect(0, 0, t.width, t.height); }
        const out = await new Promise<Blob | null>(resolve => c.toBlob(resolve, mime, FLOW_IMAGE_QUALITY));
        if (out && pickSmaller(file.size, out.size) === "processed") { blob = out; w = t.width; h = t.height; resized = t.resized; canvas = c; }
      } catch { blob = file; w = ow; h = oh; resized = false; canvas = null; }
    }
    if (blob.size > 2 * 1024 * 1024) return { status: "الصورة كبيرة بعد الضغط (أكثر من 2MB)، اختر صورة أصغر." };
    const info: FlowImageInfo = { width: w, height: h, bytes: blob.size, originalBytes: file.size, originalWidth: ow, originalHeight: oh, resized };
    const mimeOut = blob.type || file.type;
    const ext = mimeOut === "image/png" ? "png" : mimeOut === "image/webp" ? "webp" : "jpg";
    const client = getSupabase();
    const uid = client ? (await client.auth.getSession()).data.session?.user?.id : undefined;
    if (!client || !uid) {
      const output = canvas ? canvas.toDataURL(mimeOut, FLOW_IMAGE_QUALITY) : await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(new Error()); r.readAsDataURL(blob); });
      if (output.length > 700000) return { status: "الصورة كبيرة بعد الضغط، اختر صورة أصغر." };
      return { url: output, info, status: "الصورة مسودة محلية فقط ولا يمكن إرسالها فعليًا قبل تسجيل الدخول." };
    }
    const path = `${uid}/${uuid()}.${ext}`;
    const { error } = await client.storage.from("flow-media").upload(path, blob, { contentType: mimeOut, upsert: false });
    if (error) return { status: "فشل رفع الصورة: " + (error.message || "خطأ غير معروف") };
    return { info, url: client.storage.from("flow-media").getPublicUrl(path).data.publicUrl, status: "رُفعت الصورة بنجاح وأُضيفت إلى الرسالة." };
  } catch { return { status: "لم نتمكن من معالجة هذه الصورة." }; } finally { URL.revokeObjectURL(url); }
}
