/**
 * SERVER ONLY. Signed Meta comment events -> comment automation run.
 * FLOW_COMMENT_AUTOMATION_ENABLED (default OFF, read fail-closed). OFF: the
 * webhook still calls ingestSignedComments, but ONLY the best-effort
 * inbound_comments persistence runs (persistSignedComments); no flow, claim,
 * conversation or message is touched and nothing is sent.
 *
 * Call ONLY after X-Hub-Signature-256 verification (milan-api/index.ts).
 * Never sends: flow_begin_comment_run (20261029300000) commits, in ONE
 * transaction, the durable dedupe row (automation_comment_replies, unique per
 * tenant/account/comment id), the claim, the receipt, the run and the effects
 * [reply_comment (seq 0), DM message (seq 1)]. flow-outbox-worker posts the
 * public reply first; the DM is not even reservable before it is 'sent'.
 *
 * Same operator gates as the durable DM path: FLOW_DURABLE_INGRESS_ENABLED and
 * the operator-selected FLOW_DURABLE_CANARY_ACCOUNT_ID; Facebook Page comments
 * additionally need FLOW_MULTICHANNEL_ENABLED. The SQL side re-verifies the
 * canary registration, switches, activation, trigger mode and reply text.
 * Logs carry codes only (never comment text, names or tokens).
 *
 * Event rules (Task 1 comment automation):
 *  - account: exactly ONE channel_accounts row of the platform whose status is
 *    not 'disconnected' (same filter as the IG/FB DM lookups, limit 2); a
 *    lookup error or 2+ rows (e.g. two tenants) drop the entry, no fallback
 *    candidate; a non-'active' match (needs_reauth, NULL) is ignored.
 *  - self/loop: comments by entry.id / the account's external id are dropped
 *    (normalizeMetaComments); defense in depth, a comment whose normalized
 *    text equals an active comment flow's public reply text is ignored too
 *    (our own reply echoed back under an id we do not recognize).
 *  - overlap: several matching flows -> the most specific wins (specific post +
 *    keyword > specific post + any > all posts + keyword > all posts + any); a tie
 *    at the top rank stays 'ambiguous' (nothing sent).
 *  - edits/removals never start (Facebook verb must be "add"); replies to
 *    comments (parent_id) are treated like top-level comments (unchanged).
 *  - private reply window: a comment whose created_time is older than
 *    COMMENT_START_MAX_AGE_MS starts NOTHING (also for public-reply-only flows:
 *    unchanged, conservative).
 *  - public-reply-only flows (trigger -> end, no message node): ONE effect
 *    [reply_comment]; no DM and no billing (supabase/proposals/comment_public_reply_only.review.sql).
 *  - dedupe: automation_comment_replies UNIQUE (tenant, account, comment id)
 *    inside flow_begin_comment_run + the inbound wa_message_id
 *    "comment:<id>" (23505 -> duplicate).
 */
import type {SupabaseClient} from "npm:@supabase/supabase-js@2";
import {durableRegistryStatus} from "../_shared/durableRegistry.ts";
import {normalizeMetaComments,commentFlowPlan,pickCommentFlow,commentStartAgeOk,normalizeCommentText,
 type NormalizedComment,type CommentFlowPlan} from "./commentTrigger.ts";
import {persistInboundOnce} from "./persistInboundOnce.ts";

type Db=Pick<SupabaseClient,"from"|"rpc">;
type Rec=Record<string,unknown>;
const rec=(v:unknown):v is Rec=>!!v&&typeof v==="object"&&!Array.isArray(v);
export type CommentIngressDeps={env:(k:string)=>string;encrypt:(plain:string)=>Promise<string>;
 /** Clock for the private reply age rule (tests); default Date.now. */
 nowMs?:()=>number};
/** Fail closed: no Deno runtime or any error = OFF. */
export const commentAutomationEnabled=()=>{
 try{return Deno.env.get("FLOW_COMMENT_AUTOMATION_ENABLED")==="true";}catch{return false;}
};
/** Max active activations read per account (a comment must match exactly one flow). */
export const COMMENT_FLOW_SCAN=10;
export type CommentOutcome="started"|"duplicate"|"no_match"|"ambiguous"|"ineligible"|"refused"|"error"|
 "too_old"|"self";

/** Effects in the shape flowDurableIngress.ts commits (kind, idempotencyKey, payload). */
export function commentEffects(flowKey:string,revision:number,c:NormalizedComment,plan:CommentFlowPlan){
 const base=[flowKey,revision,"comment:"+c.commentId];
 const rk=JSON.stringify([...base,"reply"]);
 const reply={kind:"reply_comment",idempotencyKey:rk,payload:{kind:"reply_comment",idempotencyKey:rk,
  nodeId:plan.triggerId,commentId:c.commentId,postId:c.postId,text:plan.config.public_reply_text,seq:0}};
 // Public reply only (no message node): ONE effect, no DM, nothing to bill.
 if(plan.messageId===null||plan.dmText===null)return [reply];
 const mk=JSON.stringify([...base,"dm",plan.messageId]);
 return [
  reply,
  {kind:"message",idempotencyKey:mk,payload:{kind:"message",idempotencyKey:mk,
   nodeId:plan.messageId,text:plan.dmText,seq:1}}
 ];
}

type Account={id:string;tenant_id:string;platform:string;external_id:string};
async function accountFor(db:Db,object:string,entryId:string):Promise<Account|null>{
 const platform=object==="page"?"facebook":"instagram";
 const {data,error}=await db.from("channel_accounts")
  .select("id,tenant_id,platform,external_id,status")
  .eq("external_id",entryId).eq("platform",platform)
  // A disconnected row neither receives nor blocks (it is outside the global
  // unique index, 20261115120000); same rule as the IG/FB DM lookups.
  .or("status.is.null,status.neq.disconnected")
  .limit(2);
 // A shared or unknown id is never assigned to one tenant.
 if(error||!Array.isArray(data)||data.length>1){
  console.warn("[comment-ingress] account lookup failed or ambiguous — comments ignored");
  return null;
 }
 if(data.length===0)return null;
 const a=data[0] as Rec;
 if(a.status!==undefined&&a.status!=="active"){
  console.warn("[comment-ingress] account not active — comments ignored");
  return null;
 }
 return typeof a.id==="string"&&typeof a.tenant_id==="string"&&a.platform===platform&&
  String(a.external_id??"")===entryId?
  {id:a.id,tenant_id:a.tenant_id,platform,external_id:String(a.external_id??"")}:null;
}

/** Final automation_status of an outcome (inbound_comments); null = leave the row unchanged. */
export type InboundCommentStatus="matched"|"no_match"|"ambiguous"|"skipped"|"error";
export function commentStatusFor(o:CommentOutcome):InboundCommentStatus|null{
 switch(o){
  case "started":return "matched";
  case "no_match":return "no_match";
  case "ambiguous":return "ambiguous";
  case "error":return "error";
  case "refused":case "ineligible":case "too_old":case "self":return "skipped";
  default:return null; // duplicate
 }
}
const ID_RE=/^[0-9]{1,32}(_[0-9]{1,32})?$/;
const TEXT_MAX=65536;
/**
 * Best-effort: stores one inbound comment (text encrypted) BEFORE any flow
 * decision. INSERT .. ON CONFLICT DO NOTHING on (tenant, account, comment id):
 * a duplicate delivery neither duplicates nor overwrites. Tenant and account
 * come ONLY from accountFor (the verified external-id resolution). Never
 * throws; logs codes only (no text, names or tokens).
 */
async function storeInbound(db:Db,a:Account,c:NormalizedComment,deps:CommentIngressDeps):Promise<void>{
 try{
  const enc=await deps.encrypt(c.text);
  if(typeof enc!=="string"||!enc.startsWith("enc:v1:")||enc.length>TEXT_MAX){
   console.warn("[comment-ingress] inbound store skipped",{reason:"text_not_storable"});
   return;
  }
  const name=typeof c.fromName==="string"?c.fromName.trim().slice(0,256):"";
  const at=typeof c.createdTimeMs==="number"&&Number.isFinite(c.createdTimeMs)?new Date(c.createdTimeMs):null;
  const r=await db.from("inbound_comments").upsert({
   tenant_id:a.tenant_id,channel_account_id:a.id,platform:a.platform,comment_id:c.commentId,
   post_id:c.postId,parent_id:c.parentId&&ID_RE.test(c.parentId)?c.parentId:null,
   from_id:c.fromId,from_name:name?name:null,comment_text_encrypted:enc,
   commented_at:at&&!Number.isNaN(at.getTime())?at.toISOString():null
  },{onConflict:"tenant_id,channel_account_id,comment_id",ignoreDuplicates:true});
  if(r&&r.error)console.warn("[comment-ingress] inbound store failed",{code:r.error.code??"db"});
 }catch(e){
  console.warn("[comment-ingress] inbound store failed",{type:e instanceof Error?e.name:"unknown"});
 }
}
/**
 * Best-effort status update after the flow decision. Tenant + account scoped,
 * updated_at always set, a 'matched' row is final (a late redelivery cannot
 * downgrade it). Never throws.
 */
async function markInbound(db:Db,a:Account,commentId:string,o:CommentOutcome):Promise<void>{
 const status=commentStatusFor(o);
 if(!status)return;
 try{
  const r=await db.from("inbound_comments").update({automation_status:status,updated_at:new Date().toISOString()})
   .eq("tenant_id",a.tenant_id).eq("channel_account_id",a.id).eq("comment_id",commentId)
   .neq("automation_status","matched");
  if(r&&r.error)console.warn("[comment-ingress] inbound status failed",{code:r.error.code??"db"});
 }catch(e){
  console.warn("[comment-ingress] inbound status failed",{type:e instanceof Error?e.name:"unknown"});
 }
}
/** Pure parse of one signed entry; empty when it carries no customer comment. */
function parseEntry(object:unknown,entry:unknown):{entryId:string;platform:"instagram"|"facebook";parsed:NormalizedComment[]}|null{
 if(object!=="instagram"&&object!=="page")return null;
 if(!rec(entry)||!Array.isArray(entry.changes)||
    !entry.changes.some(ch=>rec(ch)&&(ch.field==="comments"||ch.field==="feed")))return null;
 const entryId=typeof entry.id==="string"||typeof entry.id==="number"?String(entry.id):"";
 if(!/^[0-9]{1,32}$/.test(entryId))return null;
 // Page "feed" also carries posts/reactions/edits; those (and the account's own comments) are dropped.
 const parsed=normalizeMetaComments({object,entry:[entry]},[entryId]);
 return parsed.length?{entryId,platform:object==="page"?"facebook":"instagram",parsed}:null;
}
/**
 * Persists every parsed comment of a signed entry into inbound_comments,
 * independent of the FLOW_* flags. Returns the verified account (or null).
 * Never throws, never blocks automation.
 */
export async function persistSignedComments(db:Db,object:unknown,entry:unknown,deps:CommentIngressDeps):Promise<Account|null>{
 try{
  const p=parseEntry(object,entry);
  if(!p)return null;
  const account=await accountFor(db,object as string,p.entryId);
  if(!account)return null;
  for(const c of p.parsed)await storeInbound(db,account,c,deps);
  return account;
 }catch(e){
  console.warn("[comment-ingress] inbound persist failed",{type:e instanceof Error?e.name:"unknown"});
  return null;
 }
}
type Candidate={flowKey:string;revision:number;plan:CommentFlowPlan};
async function activeCommentFlows(db:Db,a:Account):Promise<Candidate[]|null>{
 const act=await db.from("automation_flow_activations").select("flow_key,revision,is_active")
  .eq("tenant_id",a.tenant_id).eq("channel_account_id",a.id).eq("platform",a.platform)
  .eq("is_active",true).limit(COMMENT_FLOW_SCAN);
 if(act.error||!Array.isArray(act.data)||act.data.length>=COMMENT_FLOW_SCAN)return null;
 const out:Candidate[]=[];
 for(const s of act.data as Rec[]){
  if(!rec(s)||s.is_active!==true||typeof s.flow_key!=="string"||!Number.isSafeInteger(Number(s.revision)))continue;
  const pub=await db.from("automation_flow_publications").select("document")
   .eq("tenant_id",a.tenant_id).eq("channel_account_id",a.id).eq("platform",a.platform)
   .eq("flow_key",s.flow_key).eq("revision",s.revision).maybeSingle();
  if(pub.error)return null;
  const plan=commentFlowPlan(pub.data?.document,a.platform);
  if(plan)out.push({flowKey:s.flow_key,revision:Number(s.revision),plan});
 }
 return out;
}

async function startOne(db:Db,a:Account,c:NormalizedComment,flows:Candidate[],deps:CommentIngressDeps):Promise<CommentOutcome>{
 // Durable dedupe, read first (the RPC re-checks it under the unique key).
 const seen=await db.from("automation_comment_replies").select("id")
  .eq("tenant_id",a.tenant_id).eq("channel_account_id",a.id).eq("comment_id",c.commentId).limit(1);
 if(seen.error||!Array.isArray(seen.data))return "error";
 if(seen.data.length>0)return "duplicate";
 // Most specific matching flow wins (commentTrigger.ts pickCommentFlow); a tie at the top rank is ambiguous.
 const pick=pickCommentFlow(flows,c);
 if(pick.status==="none")return "no_match";
 if(pick.status==="ambiguous")return "ambiguous";
 const f=pick.flow;
 // Commenter conversation (same chat id shape as the DM path).
 const chatId=`${a.platform}:${c.fromId}`;
 const found=await db.from("conversations").select("id,tenant_id,account_id")
  .eq("tenant_id",a.tenant_id).eq("wa_chat_id",chatId).maybeSingle();
 if(found.error)return "error";
 let conv=found.data as Rec|null;
 if(!conv){
  const created=await db.from("conversations").insert({
   tenant_id:a.tenant_id,wa_chat_id:chatId,customer_phone_encrypted:await deps.encrypt(chatId),
   channel:a.platform,account_id:a.id,last_message_at:new Date().toISOString(),
   ...(c.fromName?{customer_name:c.fromName}:{})
  }).select("id,tenant_id,account_id").single();
  if(created.error||!created.data)return "error";
  conv=created.data as Rec;
 }
 if(conv.tenant_id!==a.tenant_id||conv.account_id!==a.id||typeof conv.id!=="string")return "ineligible";
 const event="comment:"+c.commentId;
 const encryptedText=await deps.encrypt(c.text);
 let inboundId:string|null=null;
 const stored=await persistInboundOnce(async()=>{
  const r=await db.from("messages").insert({
   conversation_id:conv!.id,tenant_id:a.tenant_id,direction:"in",
   body_encrypted:encryptedText,kind:"customer",is_auto:false,wa_message_id:event
  }).select("id").single();
  if(!r.error&&typeof r.data?.id==="string")inboundId=r.data.id;
  return r;
 });
 if(stored==="duplicate")return "duplicate";
 if(stored!=="saved"||!inboundId)return "error";
 const begin=await db.rpc("flow_begin_comment_run",{
  p_tenant:a.tenant_id,p_account:a.id,p_conversation:conv.id,p_inbound:inboundId,
  p_comment_id:c.commentId,p_post_id:c.postId,p_from_id:c.fromId,p_from_name:c.fromName,
  p_comment_encrypted:encryptedText,p_flow:f.flowKey,p_revision:f.revision,
  p_start:f.plan.triggerId,p_next:f.plan.endId??f.plan.messageId??f.plan.triggerId,
  p_next_step:f.plan.messageId!==null&&f.plan.endId?2:1,
  p_effects:commentEffects(f.flowKey,f.revision,c,f.plan)
 });
 if(begin.error){
  console.warn("[comment-ingress] begin failed",{code:begin.error.code??"rpc"});
  return "error";
 }
 // A public-reply-only run (ONE effect) is accepted only by the supabase/proposals/comment_public_reply_only.review.sql
 // flow_begin_comment_run; the older function refuses it (NULL = "refused", nothing sent,
 // no other flow affected), so deploying this code before the SQL is safe.
 return typeof begin.data==="string"?"started":"refused";
}

/**
 * One signed webhook entry. Never throws; returns per-outcome counts.
 * `object` = body.object ("instagram" | "page").
 */
export async function ingestSignedComments(db:Db,object:unknown,entry:unknown,deps:CommentIngressDeps):
 Promise<Partial<Record<CommentOutcome,number>>>{
 const out:Partial<Record<CommentOutcome,number>>={};
 const count=(k:CommentOutcome)=>{out[k]=(out[k]??0)+1;};
 try{
  // 1. Persist first, outside every flag (best-effort, never throws).
  const persisted=await persistSignedComments(db,object,entry,deps);
  // 2. Automation (unchanged gates).
  if(deps.env("FLOW_COMMENT_AUTOMATION_ENABLED")!=="true"||
     deps.env("FLOW_DURABLE_INGRESS_ENABLED")!=="true")return out;
  if(object!=="instagram"&&object!=="page")return out;
  if(object==="page"&&deps.env("FLOW_MULTICHANNEL_ENABLED")!=="true")return out;
  const p=parseEntry(object,entry);
  if(!p)return out;
  const {entryId,parsed}=p;
  const now=(deps.nowMs??Date.now)();
  const fresh=parsed.filter(c=>commentStartAgeOk(c.createdTimeMs,now));
  if(fresh.length<parsed.length){
   for(let i=fresh.length;i<parsed.length;i++)count("too_old");
   console.warn("[comment-ingress] comment older than the private reply window — not started");
  }
  // Status updates reuse the account verified for persistence; same resolution rule.
  const mark=async(list:NormalizedComment[],o:CommentOutcome)=>{
   if(persisted)for(const c of list)await markInbound(db,persisted,c.commentId,o);
  };
  await mark(parsed.filter(c=>!commentStartAgeOk(c.createdTimeMs,now)),"too_old");
  if(fresh.length===0)return out;
  const account=await accountFor(db,object,entryId);
  if(!account){count("ineligible");return out;}
  // Same operator registry as the durable DM path (ADR-012: exactly this tenant, account and platform).
  // An unreadable registry is an error, not "ineligible": the comment is not silently dropped as unserved.
  const registry=await durableRegistryStatus(db,{tenantId:account.tenant_id,accountId:account.id,platform:account.platform});
  if(registry==="unavailable"){count("error");await mark(fresh,"error");return out;}
  if(registry!=="registered"){count("ineligible");await mark(fresh,"ineligible");return out;}
  const own=new Set([entryId,account.external_id].filter(Boolean));
  const comments=fresh.filter(c=>!own.has(c.fromId));
  if(comments.length===0)return out;
  const flows=await activeCommentFlows(db,account);
  if(!flows){count("error");await mark(comments,"error");return out;}
  // Loop breaker (defense in depth): our own public reply echoed back.
  const replyTexts=new Set(flows.map(f=>normalizeCommentText(f.plan.config.public_reply_text)));
  for(const c of comments){
   if(replyTexts.has(normalizeCommentText(c.text))){count("self");await markInbound(db,account,c.commentId,"self");continue;}
   try{
    const o=await startOne(db,account,c,flows,deps);
    count(o);
    await markInbound(db,account,c.commentId,o);
   }
   catch(e){
    count("error");
    console.error("[comment-ingress] comment failed",{type:e instanceof Error?e.name:"unknown"});
    await markInbound(db,account,c.commentId,"error");
   }
  }
 }catch(e){
  count("error");
  console.error("[comment-ingress] entry failed",{type:e instanceof Error?e.name:"unknown"});
 }
 if(Object.keys(out).length)console.info("[comment-ingress] outcomes",out);
 return out;
}
