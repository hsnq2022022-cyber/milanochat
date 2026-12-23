import { getSupabase } from "../lib/supabase";
import { resolveCloudTenant } from "./cloudDraft.ts";
import type { EditContext, EditOp } from "./aiEditApply.ts";

/**
 * "Edit my flow by description": asks `generate-flow` (mode "edit", 3 credits, refunded on failure
 * or when nothing can be changed) for a few operations on the open flow. Requires the server to know
 * mode "edit": an older deployment would treat the request as a full generation.
 */
export const AI_EDIT_CREDITS = 3;
export class EditError extends Error {
  readonly network: boolean;
  constructor(message: string, network = false) { super(message); this.network = network; }
}
export type EditProposal = { ops: EditOp[]; summary: string; cached: boolean };

type Reply = { ok?: boolean; error?: string; message?: string; cached?: boolean; edit?: { ops?: unknown; summary?: unknown } };
const NETWORK = "تعذر الاتصال، حاول مرة أخرى";

export async function requestAiEdit(prompt: string, flow: EditContext, requestId: string, signal: AbortSignal): Promise<EditProposal> {
  const client = getSupabase();
  if (!client) throw new EditError(NETWORK, true);
  const tenantId = await resolveCloudTenant(client).catch(() => null);
  if (signal.aborted) throw new DOMException("aborted", "AbortError");
  if (!tenantId) throw new EditError("سجّل الدخول ثم أعد المحاولة.");
  const { data, error } = await client.functions.invoke("generate-flow", {
    body: { mode: "edit", prompt, flow, tenant_id: tenantId, request_id: requestId }, signal,
  });
  let reply = (data ?? null) as Reply | null;
  if (error) {
    const ctx = (error as { context?: unknown }).context;
    reply = ctx instanceof Response ? await ctx.json().catch(() => null) as Reply | null : null;
    if (!reply) throw new EditError(NETWORK, true);
  }
  const e = reply?.edit;
  if (reply?.ok === true && e && Array.isArray(e.ops) && typeof e.summary === "string")
    return { ops: e.ops as EditOp[], summary: e.summary, cached: reply.cached === true };
  if (reply?.ok === true) throw new EditError("تعديل التدفق غير متاح على الخادم بعد. لم يتغيّر تدفقك.");
  if (reply?.error === "disabled") throw new EditError("الميزة غير مفعّلة بعد");
  if (reply?.error === "insufficient_credits") throw new EditError("رصيدك غير كافٍ لتعديل التدفق.");
  throw new EditError(typeof reply?.message === "string" && reply.message ? reply.message : "تعذر التعديل الآن، حاول لاحقاً.");
}
