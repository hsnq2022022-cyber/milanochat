import { getSupabase } from "../lib/supabase";
import { uuid } from "../lib/uuid.ts";

/** The existing flow-media image upload (moved verbatim out of MessageBlocksEditor so the gallery reuses it). */
export async function uploadFlowImage(file?: File): Promise<{ url?: string; status: string }> {
  if (!file) return { status: "" };
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) return { status: "صيغة غير مدعومة. اختر JPG أو PNG أو WebP فقط." };
  if (file.size > 5 * 1024 * 1024) return { status: "حجم الصورة أكبر من 5MB، اختر صورة أصغر." };
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error()); image.src = url; });
    const size = Math.min(1, 1000 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas"); canvas.width = Math.max(1, Math.round(image.naturalWidth * size)); canvas.height = Math.max(1, Math.round(image.naturalHeight * size));
    const ctx = canvas.getContext("2d"); if (!ctx) throw new Error();
    ctx.fillStyle = "#FFFFFF"; ctx.fillRect(0, 0, canvas.width, canvas.height); // JPEG بلا شفافية: خلفية بيضاء بدل الأسود
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", .82));
    if (!blob) throw new Error();
    if (blob.size > 2 * 1024 * 1024) return { status: "الصورة كبيرة بعد الضغط (أكثر من 2MB)، اختر صورة أصغر." };
    const client = getSupabase();
    const uid = client ? (await client.auth.getSession()).data.session?.user?.id : undefined;
    if (!client || !uid) {
      const output = canvas.toDataURL("image/jpeg", .82);
      if (output.length > 700000) return { status: "الصورة كبيرة بعد الضغط، اختر صورة أصغر." };
      return { url: output, status: "الصورة مسودة محلية فقط ولا يمكن إرسالها فعليًا قبل تسجيل الدخول." };
    }
    const path = `${uid}/${uuid()}.jpg`;
    const { error } = await client.storage.from("flow-media").upload(path, blob, { contentType: "image/jpeg", upsert: false });
    if (error) return { status: "فشل رفع الصورة: " + (error.message || "خطأ غير معروف") };
    return { url: client.storage.from("flow-media").getPublicUrl(path).data.publicUrl, status: "رُفعت الصورة بنجاح وأُضيفت إلى الرسالة." };
  } catch { return { status: "لم نتمكن من معالجة هذه الصورة." }; } finally { URL.revokeObjectURL(url); }
}
