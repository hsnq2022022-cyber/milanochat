import { getSupabase } from "../lib/supabase";
import { uuid } from "../lib/uuid.ts";
import { resolveCloudTenant } from "./cloudDraft.ts";
import type { FixPatch } from "./aiFixApply.ts";
import type { FlowDocument, ValidationIssue } from "./model.ts";

/**
 * "Fix it for me" (AI): asks `generate-flow` (mode "fix", 2 credits, refunded on failure or when
 * nothing can be fixed by text) for a TEXT-ONLY patch of ONE step. The patch is shown as
 * before/after, validated again here, and applied only after the user confirms (one undo entry).
 * Sends the issue code/message and that single step's kind, title and text (the user's own flow).
 */
export const AI_FIX_CREDITS = 2;
export class FixError extends Error {}
export { applyFixPatch } from "./aiFixApply.ts";
export type { FixPatch };
export type FixProposal = { patch: FixPatch; summary: string };

export function fixRequestText(issue: ValidationIssue, doc: FlowDocument): string {
  const node = issue.nodeId ? doc.nodes.find(n => n.id === issue.nodeId) : undefined;
  const parts = ["رمز المشكلة: " + (issue.code || "FLOW_ISSUE"), "الرسالة: " + issue.message.slice(0, 300)];
  if (node) parts.push("نوع الخطوة: " + String(node.data.kind), "عنوان الخطوة: " + String(node.data.title ?? "").slice(0, 80),
    "نص الخطوة: " + String(node.data.text ?? "").slice(0, 600));
  return parts.join("\n");
}

type Reply = { ok?: boolean; error?: string; message?: string; fix?: { patch?: unknown; summary?: unknown } };

export async function requestAiFix(text: string, signal?: AbortSignal): Promise<FixProposal> {
  const client = getSupabase();
  if (!client) throw new FixError("تعذر الاتصال، حاول مرة أخرى");
  const tenantId = await resolveCloudTenant(client).catch(() => null);
  if (!tenantId) throw new FixError("سجّل الدخول ثم أعد المحاولة.");
  const { data, error } = await client.functions.invoke("generate-flow", {
    body: { mode: "fix", prompt: text, tenant_id: tenantId, request_id: uuid() }, signal,
  });
  let reply = (data ?? null) as Reply | null;
  if (error) {
    const ctx = (error as { context?: unknown }).context;
    reply = ctx instanceof Response ? await ctx.json().catch(() => null) as Reply | null : null;
  }
  const f = reply?.fix;
  if (reply?.ok === true && f && typeof f.summary === "string" && f.patch && typeof f.patch === "object") {
    const p = f.patch as Record<string, unknown>;
    const patch: FixPatch = {};
    if (typeof p.title === "string") patch.title = p.title;
    if (typeof p.text === "string") patch.text = p.text;
    return { patch, summary: f.summary };
  }
  if (reply?.error === "disabled") throw new FixError("الميزة غير مفعّلة بعد");
  if (reply?.error === "insufficient_credits") throw new FixError("رصيدك غير كافٍ للإصلاح بالذكاء الاصطناعي.");
  throw new FixError(typeof reply?.message === "string" && reply.message ? reply.message : "تعذر الإصلاح الآن، لم يُخصم رصيد. حاول لاحقاً.");
}
