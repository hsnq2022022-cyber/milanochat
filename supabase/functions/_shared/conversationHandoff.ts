/**
 * SERVER ONLY. The automatic staff hand-over of a conversation, shared by
 * flow-internal-worker (handoff effect) and milan-api flowDurableIngress
 * (re-ask bound reached). flow-outbox-worker/aiEscalation.ts writes the
 * identical patch inline (that module is pinned import-free by
 * tests/flow-ai-step-escalation.test.ts); keep the two in step. Same
 * fields as the live bot's automatic handoff (server/src/rag/reply.ts):
 * transferred=true, auto_paused_reason='ai_handoff',
 * human_agent_expires_at=now+15 min. Like every 'ai_handoff' it stays a
 * takeover until staff release it (milan-api only auto-releases
 * 'manual_takeover').
 *
 * Only a conversation that is not transferred yet is switched (false, then
 * NULL), so an existing takeover and its expiry are never overwritten and a
 * repeated call is idempotent. Every statement is scoped to the verified
 * tenant, conversation and channel account (service role bypasses RLS).
 * Never logs, never throws on a database error (the caller decides).
 * Pure: no Deno / npm imports (node --experimental-strip-types).
 */

// deno-lint-ignore no-explicit-any
type Query=any;
export type HandoffDb={from(table:string):Query};
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);

/** Expiry the automatic handoff writes (reply.ts, internalEffects.ts, aiEscalation.ts). */
export const AI_HANDOFF_EXPIRY_MINUTES=15;

/** The conversation patch of the automatic 'ai_handoff' takeover. */
export function aiHandoffPatch(nowMs:number){
 return {transferred:true,auto_paused_reason:"ai_handoff",
  human_agent_expires_at:new Date(nowMs+AI_HANDOFF_EXPIRY_MINUTES*60000).toISOString()};
}

export type HandoffContext={tenantId:string;conversationId:string;accountId:string;nowMs:number};
/**
 *  applied: this call switched the conversation;
 *  already: it was transferred already (staff or an earlier attempt);
 *  missing: no such conversation in this tenant/account, not transferred;
 *  error:   a database error (state unknown), with the raw error and step.
 */
export type HandoffOutcome={status:"applied"|"already"|"missing"}|
 {status:"error";error:unknown};

export async function handOffConversation(db:HandoffDb,ctx:HandoffContext):Promise<HandoffOutcome>{
 const patch=aiHandoffPatch(ctx.nowMs);
 const scoped=(q:Query)=>q.eq("tenant_id",ctx.tenantId).eq("id",ctx.conversationId)
  .eq("account_id",ctx.accountId);
 const u=await scoped(db.from("conversations").update(patch)).eq("transferred",false).select("id");
 if(u.error)return {status:"error",error:u.error};
 if(Array.isArray(u.data)&&u.data.length===1)return {status:"applied"};
 const n=await scoped(db.from("conversations").update(patch)).is("transferred",null).select("id");
 if(n.error)return {status:"error",error:n.error};
 if(Array.isArray(n.data)&&n.data.length===1)return {status:"applied"};
 const cur=await scoped(db.from("conversations").select("id,tenant_id,transferred")).maybeSingle();
 if(cur.error)return {status:"error",error:cur.error};
 return record(cur.data)&&cur.data.tenant_id===ctx.tenantId&&cur.data.transferred===true?
  {status:"already"}:{status:"missing"};
}
