import { getSupabase } from "../lib/supabase";
import { uuid } from "../lib/uuid.ts";
import { resolveCloudTenant } from "./cloudDraft.ts";
import type { FlowDocument, ValidationIssue } from "./model.ts";

/**
 * "Explain with AI": asks the `generate-flow` Edge Function (mode "explain", 1 credit, refunded on
 * failure) for a short explanation of ONE issue. Sends only the issue code, the validator message,
 * the step kind and title: never the conversation, customers or message bodies.
 */
export const AI_EXPLAIN_CREDITS = 1;
export class ExplainError extends Error {}

export function explainRequestText(issue: ValidationIssue, doc: FlowDocument): string {
  const node = issue.nodeId ? doc.nodes.find(n => n.id === issue.nodeId) : undefined;
  const parts = ["رمز المشكلة: " + (issue.code || "FLOW_ISSUE"), "الرسالة: " + issue.message.slice(0, 300)];
  if (node) parts.push("نوع الخطوة: " + String(node.data.kind), "عنوان الخطوة: " + String(node.data.title ?? "").slice(0, 80));
  return parts.join("\n");
}

type Reply = { ok?: boolean; error?: string; message?: string; explanation?: unknown };

export async function requestAiExplanation(text: string, signal?: AbortSignal): Promise<string> {
  const client = getSupabase();
  if (!client) throw new ExplainError("تعذر الاتصال، حاول مرة أخرى");
  const tenantId = await resolveCloudTenant(client).catch(() => null);
  if (!tenantId) throw new ExplainError("سجّل الدخول ثم أعد المحاولة.");
  const { data, error } = await client.functions.invoke("generate-flow", {
    body: { mode: "explain", prompt: text, tenant_id: tenantId, request_id: uuid() }, signal,
  });
  let reply = (data ?? null) as Reply | null;
  if (error) {
    const ctx = (error as { context?: unknown }).context;
    reply = ctx instanceof Response ? await ctx.json().catch(() => null) as Reply | null : null;
  }
  if (reply?.ok === true && typeof reply.explanation === "string" && reply.explanation.trim()) return reply.explanation;
  if (reply?.error === "disabled") throw new ExplainError("الميزة غير مفعّلة بعد");
  if (reply?.error === "insufficient_credits") throw new ExplainError("رصيدك غير كافٍ للشرح بالذكاء الاصطناعي.");
  throw new ExplainError(typeof reply?.message === "string" && reply.message ? reply.message : "تعذر الشرح الآن، لم يُخصم رصيد. حاول لاحقاً.");
}
