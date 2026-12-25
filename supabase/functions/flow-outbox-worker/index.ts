/**
 * REVIEW-ONLY source. NOT deployed or scheduled.
 * Effect dispatcher: text messages only. Internal effects (tags, staff
 * notifications, handoff) are executed afterwards by the separate executor
 * flow-internal-worker/internalEffects.ts (FLOW_INTERNAL_ACTIONS_ENABLED),
 * never sent or billed. Never resend uncertain effects.
 *
 * Necessary server-side gates (ALL default OFF):
 * FLOW_OUTBOX_SEND_ENABLED, FLOW_ATOMIC_CONSUME_READY, global and tenant test_only,
 * activated publication, account permission, no human takeover, positive credit.
 *
 * Gallery questions ("question" effects with inputMode "gallery", planner
 * src/flow/galleryQuestion.ts) need FLOW_GALLERY_SEND_ENABLED,
 * FLOW_MEDIA_SEND_ENABLED and FLOW_RICH_BUTTONS_ENABLED (Messenger also
 * FLOW_MULTICHANNEL_ENABLED; WhatsApp never): otherwise held unsent.
 * Image card questions ("question" effects carrying imageUrl) need the same
 * FLOW_MEDIA_SEND_ENABLED gate as images (plus FLOW_RICH_BUTTONS_ENABLED like
 * every button question).
 * message_image effects (Instagram image attachment) additionally need
 * FLOW_MEDIA_SEND_ENABLED (default OFF; see mediaPolicy.ts). DO NOT ENABLE
 * before the operator GO and before 20261029210000_flow_media_effects is
 * applied (CHECK, flow_commit_run_step, flow_reserve_outbox_delivery and the
 * 'rejected' -> dead_letter outcome of flow_finish_outbox_delivery).
 */
import {workersReleased} from "../_shared/workerRelease.ts";
import {createClient} from "npm:@supabase/supabase-js@2";
import {acceptsFlowWorkerBearer} from "../flowWorkerAuth.ts";
import {sendProviderMessage,decryptAccountToken,encryptMessageBody,deliveredText,type ProviderRequest,
 describeTextSendFailure,type TextSendFailure} from "./deliveryCore.ts";
import {answerWithVerifiedKnowledgeOutcome,knowledgeQuestionValid,openAIKnowledgeDependencies}
 from "./flowKnowledge.ts";
import {aiStepEnabled,lastInboundQuestion,generateAiStepAnswer,liveBotKnowledgeDependencies}
 from "./aiStep.ts";
import {resolveKnowledgeEffect,recoverKnowledgeCharge,AI_MAX_ATTEMPTS,AI_CLAIM_LEASE_SECONDS,
 AI_ANSWER_MISSING_CODE,BILLING_BLOCKED_ANSWER_MISSING,type AiClaim,type AiEscalationReason}
 from "./knowledgeRetry.ts";
import {escalateAiFailure} from "./aiEscalation.ts";
import {executeOnce} from "./executeOnce.ts";
import {reauthReasonForFailure,markNeedsReauth} from "../_shared/channelReauth.ts";
import {canDispatchOutbox} from "./productionGate.ts";
import {readSupersession} from "./supersession.ts";
import {durableRegistryStatus,registryRequired} from "../_shared/durableRegistry.ts";
import {confirmedOutboxMid,matchesPreviouslyPersistedReply} from "./confirmedSettlement.ts";
import {interleaveByTenant,tenantsDominatingWindow,OUTBOX_SCAN_ROUNDS} from "./fairness.ts";
import {permanentOutboxBlock,temporaryOutboxPause,humanTakeoverActive,OUTBOX_SCAN_LIMIT,
 OUTBOX_DISPATCH_LIMIT,OUTBOX_STALE_MINUTES,type OutboxSkipReason} from "./skipPolicy.ts";
import {compareOutbox,heldByEarlierEffect,statusAfterOutcome,ORDERED_KINDS,
 ORDER_SIBLING_LIMIT,type OrderRow} from "./effectOrder.ts";
import {plainInputQuestion} from "./questionMode.ts";
import {instagramButtonTemplateProblem,instagramPostbackButtonTemplateProblem,questionCardProblem,galleryEffectGate,
 type GalleryCardRequest} from "./flowRichActions.ts";
import {sendMultichannelMessage,multichannelPayloadProblem,classifyMultichannelFailure,
 type MultichannelFailure} from "./multichannelSend.ts";
import {mediaEffectGate,classifyMediaFailure,finishOutcome,type MediaFailure,type FinishOutcome}
 from "./mediaPolicy.ts";
import {runInternalEffects,internalActionsReleased} from "../flow-internal-worker/internalEffects.ts";
import {executeCommentReply,COMMENT_REPLY_MAX_ATTEMPTS,type CommentClaim} from "./commentReply.ts";
import {recoverAbandonedLeases} from "./leaseRecovery.ts";
import {captureFailure,deliveryFailureRecord,finishFailure,newFailureCapture} from "./deliveryFailure.ts";

const env=(name:string)=>Deno.env.get(name)??"";
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),
 {status,headers:{"content-type":"application/json","cache-control":"no-store"}});
const blocked=()=>json({status:"disabled",sends:0},423);
const allowedChannel=(p:string):p is "instagram"|"facebook"|"whatsapp"=>
 ["instagram","facebook","whatsapp"].includes(p);
Deno.serve(async req=>{
 if(req.method!=="POST")return json({error:"Method not allowed"},405);
 // Do not rely on a public Bearer supplied by a browser.
 const secret=env("SUPABASE_SERVICE_ROLE_KEY");
 const cronKey=env("flow_worker_service_role_key");
 if(!acceptsFlowWorkerBearer(req.headers.get("authorization"),secret,cronKey))
  return json({error:"Unauthorized"},401);
 // A separate fail-closed rollout gate prevents existing Cron from sending
 // or charging after this authentication fix is deployed.
 if(!workersReleased(env))return blocked();
 if(env("FLOW_OUTBOX_SEND_ENABLED")!=="true"||
    env("FLOW_ATOMIC_CONSUME_READY")!=="true")return blocked();
 const base=env("SUPABASE_URL"),fieldKey=env("FIELD_ENCRYPTION_KEY");
 if(!base||!fieldKey)return json({error:"Service configuration unavailable"},503);
 let input:unknown;
 try{input=await req.json();}catch{return json({error:"Bad JSON"},400);}
 if(!input||typeof input!=="object"||
    (input as Record<string,unknown>).mode!=="tick")return json({error:"Invalid mode"},400);
 const sb=createClient(base,secret,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data:g,error:ge}=await sb.from("automation_flow_global_switch")
  .select("enabled").eq("singleton",true).single();
 if(ge||g?.enabled!==true)return blocked();
 // Cancel stale effects and effects whose run ended, whose revision is inactive
 // or whose conversation is under human takeover BEFORE listing, so they are
 // never sent later. Fail closed: without this sweep a stale message could be
 // delivered after a takeover ends.
 const {error:sweepError}=await sb.rpc("flow_skip_blocked_outbox",{
  p_max_age_minutes:OUTBOX_STALE_MINUTES,p_limit:200
 });
 if(sweepError){
  console.error("[outbox] stale sweep failed",{code:sweepError.code});
  return json({error:"Outbox lifecycle unavailable",sends:0},503);
 }
 // Abandoned delivery leases (leaseRecovery.ts): 'leased' message/question/
 // message_image rows whose lease expired more than the grace ago are
 // finished 'uncertain' (never resent, never billed) BEFORE listing, so later
 // effects of the run see them as attempted. Never throws, never sends.
 await recoverAbandonedLeases(sb,Date.now());
 const OUTBOX_COLUMNS="id,tenant_id,run_id,delivery_status,effect_kind,payload,outgoing_message_id,provider_message_id,created_at";
 const {data:listed,error:listError}=await sb.from("automation_flow_outbox")
  .select(OUTBOX_COLUMNS)
  .in("delivery_status",["pending","charge_pending"]).in("effect_kind",["message","question","message_image"])
  .order("created_at",{ascending:true}).limit(OUTBOX_SCAN_LIMIT);
 if(listError)return json({error:"Outbox lookup failed"},503);
 // Failure isolation: a saturated window is topped up (bounded rounds) with the oldest rows of tenants that do not
 // dominate it, so a paused tenant's backlog cannot starve the others (fairness.ts). Only adds candidates; every
 // gate below (switches, credit, takeover, ordering, reservation) still decides whether anything is sent.
 const scanned=[...(listed??[])];
 for(let round=1;round<OUTBOX_SCAN_ROUNDS&&scanned.length>=OUTBOX_SCAN_LIMIT*round;round++){
  const dominating=tenantsDominatingWindow(scanned);
  if(dominating.length===0)break;
  let moreQuery=sb.from("automation_flow_outbox")
   .select(OUTBOX_COLUMNS)
   .in("delivery_status",["pending","charge_pending"]).in("effect_kind",["message","question","message_image"]);
  for(const t of dominating)moreQuery=moreQuery.neq("tenant_id",t); // repeated neq = AND (PostgREST)
  const {data:more,error:moreError}=await moreQuery.order("created_at",{ascending:true}).limit(OUTBOX_SCAN_LIMIT);
  if(moreError){console.error("[outbox] fairness scan failed",{code:moreError.code});break;}
  const have=new Set(scanned.map(r=>r.id));
  const fresh=(more??[]).filter(r=>!have.has(r.id));
  if(fresh.length===0)break;
  scanned.push(...fresh);
 }
 // retry_wait rows (knowledge_ai backoff) are read only once retry_at is due,
 // in a separate bounded query: a backed-off effect never occupies a scan slot
 // of newer effects. A failure here only delays retries; it never sends.
 const {data:dueRetries,error:retryListError}=await sb.from("automation_flow_outbox")
  .select(OUTBOX_COLUMNS)
  .eq("delivery_status","retry_wait").lte("retry_at",new Date().toISOString())
  .in("effect_kind",["message","question"])
  .order("retry_at",{ascending:true}).limit(OUTBOX_DISPATCH_LIMIT);
 if(retryListError)console.error("[outbox] retry lookup failed",{code:retryListError.code});
 // FLOW_COMMENT_AUTOMATION_ENABLED (default OFF; 20261029300000): reply_comment
 // effects (public reply BEFORE the DM). Their own bounded query, so the
 // queries above stay exactly as before; flow_claim_comment_reply decides
 // whether a pending / due retry_wait / lease-expired row is claimable.
 const commentOn=env("FLOW_COMMENT_AUTOMATION_ENABLED")==="true";
 let replyRows:typeof listed=[];
 if(commentOn){
  const {data:rr,error:replyListError}=await sb.from("automation_flow_outbox")
   .select(OUTBOX_COLUMNS)
   .eq("effect_kind","reply_comment").in("delivery_status",["pending","retry_wait","leased"])
   .order("created_at",{ascending:true}).limit(OUTBOX_DISPATCH_LIMIT);
  if(replyListError)console.error("[outbox] reply lookup failed",{code:replyListError.code});
  else replyRows=rr??[];
 }
 const seen=new Set<string>();
 const items=interleaveByTenant([...scanned,...(retryListError?[]:dueRetries??[]),...(replyRows??[])]
  .filter(e=>!seen.has(e.id)&&!!seen.add(e.id))
  .sort(compareOutbox));
 // Per-run order (effectOrder.ts): ONE tenant-scoped query per tenant per tick
 // loads every provider effect of the candidate runs. Lookup error or a
 // truncated result holds that tenant's effects this tick (fail closed).
 const siblingsByTenant=new Map<string,OrderRow[]|null>();
 for(const tenantId of new Set(items.map(e=>String(e.tenant_id)))){
  const runIds=[...new Set(items.filter(e=>e.tenant_id===tenantId).map(e=>String(e.run_id)))];
  const {data:siblings,error:siblingError}=await sb.from("automation_flow_outbox")
   .select("id,tenant_id,run_id,delivery_status,effect_kind,payload,created_at")
   .eq("tenant_id",tenantId).in("run_id",runIds).in("effect_kind",ORDERED_KINDS)
   .limit(ORDER_SIBLING_LIMIT);
  if(siblingError)console.error("[outbox] order lookup failed",{code:siblingError.code});
  siblingsByTenant.set(tenantId,siblingError||!Array.isArray(siblings)||
   siblings.length>=ORDER_SIBLING_LIMIT?null:
   (siblings as OrderRow[]).filter(r=>r.tenant_id===tenantId));
 }
 // Status changes made during this tick (sent/cancelled/uncertain) so a later
 // seq of the same run can follow in the same tick.
 const localStatus=new Map<string,string>();
 const outcomes:Record<string,number>={};
 // Scan more rows than are dispatched: rows still waiting on an operator gate
 // (paused tenant, approval, credit, flags) must not starve newer effects.
 let dispatched=0;
 let commentReplies=0;
 for(const effect of items??[]){
  if(dispatched>=OUTBOX_DISPATCH_LIMIT)break;
  const report=(key:string)=>{
   const after=statusAfterOutcome(key);
   if(after)localStatus.set(effect.id,after);
   return outcomes[key]=(outcomes[key]??0)+1;
  };
  const siblings=siblingsByTenant.get(String(effect.tenant_id));
  if(!siblings){report("blocked_order");continue;}
  if(heldByEarlierEffect(effect as OrderRow,siblings,localStatus)){report("held_order");continue;}
  // Permanently unsendable: mark cancelled (tenant-scoped, pending rows only)
  // so it is never sent later. In-flight/charge_pending rows are never touched.
  const skip=async(reason:OutboxSkipReason,fallback="blocked")=>{
   // retry_wait = not yet sent (AI backoff); leased/charge_pending never skipped.
   if(effect.delivery_status!=="pending"&&effect.delivery_status!=="retry_wait"){
    report(fallback);return;
   }
   const {data:skipped,error:skipError}=await sb.rpc("flow_skip_outbox_effect",{
    p_tenant:effect.tenant_id,p_outbox:effect.id,p_reason:reason
   });
   if(skipError)console.error("[outbox] skip failed",{code:skipError.code,id:effect.id});
   // Cancelled public reply: mirror it into the comment activity (DM skipped).
   if(!skipError&&skipped===true&&effect.effect_kind==="reply_comment"){
    const {error:mirrorError}=await sb.from("automation_comment_replies")
     .update({reply_status:"failed",reply_error_code:"cancelled_"+reason,dm_status:"skipped",
      dm_updated_at:new Date().toISOString(),updated_at:new Date().toISOString()})
     .eq("tenant_id",effect.tenant_id).eq("run_id",effect.run_id)
     .in("reply_status",["pending","uncertain","attempting"]);
    if(mirrorError)console.error("[outbox] comment mirror failed",{code:mirrorError.code});
   }
   report(!skipError&&skipped===true?"skipped_"+reason:fallback);
  };
  try{
   const {data:tenant,error:tenantError}=await sb.from("tenants")
    .select("id,business_name,is_active,credits_remaining")
    .eq("id",effect.tenant_id).maybeSingle();
   const {data:sw,error:switchError}=await sb.from("automation_flow_tenant_switches")
    .select("enabled,test_only,production_approved").eq("tenant_id",effect.tenant_id).maybeSingle();
   const {data:run,error:runError}=await sb.from("automation_flow_runs").select("*")
    .eq("id",effect.run_id).eq("tenant_id",effect.tenant_id).maybeSingle();
   if(tenantError||switchError||runError){report("blocked");continue;}
   // Missing tenant/run is permanent. An inactive tenant is a TEMPORARY pause
   // (classified below): the effect stays pending, bounded by the stale sweep.
   if(!tenant||!run){await skip("ineligible");continue;}
   // Paused tenant: stays pending (bounded by the stale sweep), not cancelled.
   if(!sw?.enabled){report("blocked");continue;}
   const [accountResult,conversationResult,activationResult]=await Promise.all([
    sb.from("channel_accounts").select("id,tenant_id,platform,status,is_active,agent_enabled,auto_reply,external_id,access_token_encrypted")
      .eq("tenant_id",effect.tenant_id).eq("id",run.channel_account_id).maybeSingle(),
    // human_agent_expires_at is the canonical takeover expiry (milan-api,
    // human_agent_migration.sql); selecting a missing column fails the query.
    sb.from("conversations").select("id,tenant_id,account_id,wa_chat_id,transferred,auto_paused_reason,human_agent_expires_at")
      .eq("tenant_id",effect.tenant_id).eq("id",run.conversation_id).maybeSingle(),
    sb.from("automation_flow_activations").select("revision,is_active")
      .eq("tenant_id",effect.tenant_id)
      .eq("channel_account_id",run.channel_account_id)
      .eq("platform",run.platform).eq("flow_key",run.flow_key)
      .eq("revision",run.publication_revision)
      .eq("is_active",true).maybeSingle()
   ]);
   const account=accountResult.data,conversation=conversationResult.data;
   if(accountResult.error||conversationResult.error||activationResult.error){
    report("blocked");continue;
   }
   const permanent=permanentOutboxBlock({
    tenantFound:true,tenantActive:tenant.is_active,runFound:true,
    accountFound:!!account,conversationFound:!!conversation,
    accountTenantMatches:account?.tenant_id===tenant.id,
    conversationTenantMatches:conversation?.tenant_id===tenant.id,
    accountPlatformMatchesRun:account?.platform===run.platform,
    conversationAccountMatches:!!account&&conversation?.account_id===account.id,
    accountActive:account?.is_active,agentEnabled:account?.agent_enabled,
    autoReply:account?.auto_reply,allowedChannel:allowedChannel(String(account?.platform??"")),
    humanTransferred:conversation?.transferred,
    humanAgentExpiresAt:conversation?.human_agent_expires_at,
    humanPausedReason:conversation?.auto_paused_reason,
    revisionActive:activationResult.data?.is_active
   },Date.now());
   if(permanent){await skip(permanent);continue;}
   // auto_reply/agent_enabled off or tenant/account inactive: keep pending
   // (resumes when re-enabled; flow_skip_blocked_outbox cancels it as 'stale'
   // after OUTBOX_STALE_MINUTES). Never cancelled here.
   // A channel that needs reauthorization (status needs_reauth, set after a confirmed Meta token failure) must not
   // be sent to: the effect stays pending (never cancelled here) and resumes after the owner reconnects; the SQL
   // staleness rule cancels it as 'stale' if that takes too long. Only needs_reauth is added to the old rule.
   const pause=temporaryOutboxPause({tenantActive:tenant.is_active,
    accountActive:account?.status==="needs_reauth"?false:account?.is_active,agentEnabled:account?.agent_enabled,
    autoReply:account?.auto_reply});
   if(pause){report("paused_"+pause);continue;}
   const takeover=humanTakeoverActive(conversation?.transferred,
    conversation?.human_agent_expires_at,conversation?.auto_paused_reason,Date.now());
   // Registry membership is re-read per effect (same question as the SQL claim). test_only tenants
   // never used the registry. A removed row or a read error HOLDS the effect (see canDispatchOutbox).
   // charge_pending is the exception: the provider ALREADY accepted this exact message (a confirmed,
   // unique delivery attempt), and the only code that can run for it below is persistence + billing
   // recovery, never a send. The registry decides whether NEW work may start; it must not strand
   // the bookkeeping of a message the customer already received. Every other gate still applies.
   const recoveryOnly=effect.delivery_status==="charge_pending";
   const registryOk=recoveryOnly||!registryRequired(sw?.test_only)||!account?true:
    (await durableRegistryStatus(sb,{tenantId:String(tenant.id),accountId:String(account.id),
     platform:String(run.platform)}))==="registered";
   // Defense in depth: the original full gate still decides every dispatch.
   if(!account||!conversation||
      account.tenant_id!==tenant.id||conversation.tenant_id!==tenant.id||
      account.platform!==run.platform||
      conversation.account_id!==account.id||account.is_active!==true||account.status==="needs_reauth"||
      account.agent_enabled!==true||account.auto_reply!==true||
      !allowedChannel(String(account.platform))||
      takeover||
      !canDispatchOutbox({
       globalEnabled:g?.enabled,tenantEnabled:sw?.enabled,
       testOnly:sw?.test_only,productionApproved:sw?.production_approved,
       platform:account.platform,accountId:account.id,
       accountActive:account.is_active,
       agentEnabled:account.agent_enabled,autoReply:account.auto_reply,
       tenantActive:tenant.is_active,credits:tenant.credits_remaining,
       revisionActive:activationResult.data?.is_active,
       humanTakeover:takeover,
       multichannelEnabled:env("FLOW_MULTICHANNEL_ENABLED")==="true",
       registryRegistered:registryOk
      })){
    report("blocked");continue;
   }
   // Supersession (production mode, effects not yet sent): a NEWER AI reply was actually DELIVERED in
   // this conversation. A `legacy_ai` claim alone is NOT proof (it is made before the answer is
   // generated or sent and stays after an empty answer or a failed send), so the verdict needs
   // delivery evidence (supersession.ts / skipPolicy.ts supersessionVerdict): superseded = cancelled
   // 'superseded' (audited, never resent); an in-flight send, a read error or unknown state HOLDS the
   // effect; no evidence proceeds. Public comment replies are not part of the DM conversation order.
   if(!recoveryOnly&&registryRequired(sw?.test_only)&&effect.effect_kind!=="reply_comment"){
    const verdict=await readSupersession(sb,{tenantId:String(effect.tenant_id),
     conversationId:String(conversation.id),effectCreatedAt:String(effect.created_at)});
    if(verdict==="error"||verdict==="hold"){report("blocked");continue;}
    if(verdict==="supersede"){await skip("superseded");continue;}
   }
   const recipientRaw=String(conversation.wa_chat_id??"");
   const expectedPrefix=account.platform==="facebook"?"facebook":account.platform;
   if(!recipientRaw.startsWith(expectedPrefix+":")){await skip("ineligible");continue;}
   const recipient=recipientRaw.slice(expectedPrefix.length+1);
   // Comment runs (provider event "comment:<id>", 20261029300000) exist only
   // through flow_begin_comment_run. Flag OFF: held, never sent as a plain DM.
   const commentRun=String(run.provider_event_id??"").startsWith("comment:");
   if(commentRun&&!commentOn){report("blocked");continue;}
   // Comment runs only: a disconnected / needs_reauth account never replies
   // (held, never sent; the stale sweep cancels it). Other runs unchanged.
   if(commentRun&&account.status!=="active"){report("blocked");continue;}
   if(effect.effect_kind==="reply_comment"){
    if(!commentRun||(account.platform!=="instagram"&&account.platform!=="facebook")){
     report("blocked");continue;
    }
    // Own per-tick budget: public replies never consume the DM dispatch slots.
    if(++commentReplies>OUTBOX_DISPATCH_LIMIT){report("comment_reply_deferred");continue;}
    let replyToken="";
    try{replyToken=await decryptAccountToken(String(account.access_token_encrypted??""),fieldKey);}
    catch{report("blocked");continue;}
    if(!replyToken){report("blocked");continue;}
    const outcome=await executeCommentReply({
     claim:async():Promise<CommentClaim|null>=>{
      const {data,error}=await sb.rpc("flow_claim_comment_reply",{
       p_tenant:effect.tenant_id,p_outbox:effect.id,p_lease_seconds:120
      });
      if(error){console.error("[outbox] comment claim error",{code:error.code});return null;}
      const row=Array.isArray(data)?data[0]:data;
      if(!row||row.outcome!=="claimed")return row?.outcome==="not_claimable"?{outcome:"not_claimable"}:null;
      return typeof row.claim_token==="string"&&typeof row.comment_id==="string"&&
       typeof row.reply_text==="string"&&(row.prior_status==="pending"||row.prior_status==="uncertain")&&
       Number.isInteger(row.attempts)?
       {outcome:"claimed",token:row.claim_token,commentId:row.comment_id,replyText:row.reply_text,
        prior:row.prior_status,attempts:row.attempts}:null;
     },
     finish:async(token,result,replyId,code,delaySeconds,posted)=>{
      const {data,error}=await sb.rpc("flow_finish_comment_reply",{
       p_tenant:effect.tenant_id,p_outbox:effect.id,p_token:token,p_result:result,
       p_reply_id:replyId,p_error_code:code,p_delay_seconds:delaySeconds,p_posted:posted,
       p_max_attempts:COMMENT_REPLY_MAX_ATTEMPTS
      });
      if(error){console.error("[outbox] comment finish error",{code:error.code});return null;}
      return typeof data==="string"?data:null;
     },
     request:(commentId,text)=>({platform:account.platform as "instagram"|"facebook",token:replyToken,
      externalId:String(account.external_id??""),commentId,text})
    });
    if(outcome==="comment_reply_failed")
     console.warn("[outbox] public reply failed; DM skipped",{tenantId:effect.tenant_id,outboxId:effect.id});
    report(outcome);
    if(outcome==="comment_reply_sent")localStatus.set(effect.id,"settled");
    continue;
   }
   // DM of a comment run: only after the public reply is 'sent' (the reserve
   // RPC refuses it otherwise); sent as a private reply to the comment.
   let commentRecipientId:string|undefined;
   if(commentRun){
    const {data:cr,error:crError}=await sb.from("automation_comment_replies")
     .select("tenant_id,run_id,comment_id,reply_status,dm_status")
     .eq("tenant_id",effect.tenant_id).eq("run_id",effect.run_id).maybeSingle();
    if(crError){report("blocked");continue;}
    if(!cr||cr.tenant_id!==effect.tenant_id||cr.run_id!==effect.run_id){await skip("ineligible");continue;}
    if(cr.reply_status!=="sent"){report("held_comment_reply");continue;}
    if(cr.dm_status!=="pending"||effect.effect_kind!=="message"||typeof cr.comment_id!=="string"){
     report("blocked");continue;
    }
    commentRecipientId=cr.comment_id;
   }
   // FLOW_MULTICHANNEL_ENABLED (default OFF): WhatsApp/Facebook effects use the
   // separate multichannelSend.ts senders. OFF: false, every gate and request
   // below is exactly as before. Instagram is never affected.
   const multichannel=env("FLOW_MULTICHANNEL_ENABLED")==="true"&&
    (account.platform==="whatsapp"||account.platform==="facebook");
   const multichannelWhatsApp=multichannel&&account.platform==="whatsapp";
   // Do not allow the AI prompt to dictate recipient, account, URL or tenant.
   const payload=effect.payload;
   if(!payload||typeof payload!=="object"||payload.kind!==effect.effect_kind){
    await skip("ineligible","invalid");continue;
   }
   // Only knowledge_ai effects have an AI backoff; anything else in retry_wait
   // is left alone (flow_reserve_outbox_delivery only accepts 'pending').
   if(effect.delivery_status==="retry_wait"&&payload.source!=="knowledge_ai"){
    report("blocked");continue;
   }
   // Durable text/email/phone question (Instagram): plain text, no buttons.
   const plainQuestion=effect.effect_kind==="question"&&
    plainInputQuestion(payload,account.platform);
   if(effect.effect_kind==="question" && !plainQuestion &&
      (env("FLOW_RICH_BUTTONS_ENABLED")!=="true" ||
       (!["instagram","facebook"].includes(account.platform) && !multichannelWhatsApp) ||
       (payload.inputMode!=="buttons"&&payload.inputMode!=="gallery"))){
    report("blocked");continue;
   }
   // Gallery question (payload.inputMode "gallery", flowRichActions.ts
   // galleryEffectGate): decided BEFORE any reservation. A flag not exactly
   // "true": row untouched (held), never sent as another format. WhatsApp,
   // malformed cards or any card image outside the flow-media allowlist:
   // cancelled for good without a request. Already sent: billing recovery only.
   let galleryCards:GalleryCardRequest[]|undefined;
   const galleryEffect=effect.effect_kind==="question"&&payload.inputMode==="gallery";
   if(galleryEffect){
    const gate=galleryEffectGate({galleryEnabled:env("FLOW_GALLERY_SEND_ENABLED")==="true",
     mediaEnabled:env("FLOW_MEDIA_SEND_ENABLED")==="true",richButtonsEnabled:env("FLOW_RICH_BUTTONS_ENABLED")==="true",
     multichannelEnabled:env("FLOW_MULTICHANNEL_ENABLED")==="true",platform:account.platform,payload,imageHost:base});
    if(gate.action==="hold"||(effect.delivery_status==="charge_pending"&&gate.action!=="send")){
     report("blocked");continue;
    }
    if(gate.action==="fail"){
     console.warn("[outbox] gallery not sendable",{id:effect.id,code:gate.code});
     report(gate.code);await skip("ineligible","invalid");continue;
    }
    galleryCards=gate.cards;
   }
   // Image card question (payload.imageUrl, planner src/flow/richQuestion.ts):
   // the SAME media gate as message_image (FLOW_MEDIA_SEND_ENABLED, allowlisted
   // flow-media URL; WhatsApp/Facebook also FLOW_MULTICHANNEL_ENABLED), decided
   // before any send. Flag OFF: row untouched. Not sendable: cancelled for
   // good without a request. Questions without imageUrl: unchanged.
   let cardImageUrl:string|undefined;
   if(effect.effect_kind==="question"&&payload.imageUrl!==undefined&&!galleryEffect){
    const card=mediaEffectGate({flagEnabled:env("FLOW_MEDIA_SEND_ENABLED")==="true",
     platform:account.platform,payload:{url:payload.imageUrl},supabaseUrl:base,
     multichannelEnabled:env("FLOW_MULTICHANNEL_ENABLED")==="true"});
    if(card.action==="hold"||(effect.delivery_status==="charge_pending"&&card.action!=="send")){
     report("blocked");continue;
    }
    if(card.action==="fail"){
     console.warn("[outbox] image card not sendable",{id:effect.id,code:card.code});
     report(card.code);await skip("ineligible","invalid");continue;
    }
    cardImageUrl=card.url;
   }
   // Image attachment (mediaPolicy.ts), decided before any send. Instagram:
   // deliveryCore as before; WhatsApp/Facebook: multichannelSend.ts only while
   // FLOW_MULTICHANNEL_ENABLED is on too. A flag OFF: row untouched (any
   // status). Other platform / URL outside the allowlist: cancelled for good
   // without a request. Already sent (charge_pending): billing recovery below.
   let imageUrl:string|undefined;
   if(effect.effect_kind==="message_image"){
    const media=mediaEffectGate({flagEnabled:env("FLOW_MEDIA_SEND_ENABLED")==="true",
     platform:account.platform,payload,supabaseUrl:base,
     multichannelEnabled:env("FLOW_MULTICHANNEL_ENABLED")==="true"});
    if(media.action==="hold"||(effect.delivery_status==="charge_pending"&&media.action!=="send")){
     report("blocked");continue;
    }
    if(media.action==="fail"){
     console.warn("[outbox] image effect not sendable",{id:effect.id,code:media.code});
     report(media.code);await skip("ineligible","invalid");continue;
    }
    if("source" in payload){await skip("ineligible","invalid");continue;}
    imageUrl=media.url;
   }
   dispatched++;
   // An image is persisted (encrypted, like text) with its URL as the body.
   let messageText=imageUrl!==undefined?imageUrl:
    typeof payload.text==="string"?payload.text.trim():"";
   if(payload.source==="knowledge_ai"){
    if(env("FLOW_RAG_ENABLED")!=="true"){report("blocked");continue;}
    if(effect.delivery_status==="charge_pending"){
     // Billing recovery persists EXACTLY the answer that was sent: read the
     // stored encrypted answer, never call the model again. Fail closed.
     // Legacy rows without a stored answer end ONCE as billing_blocked
     // (no send, no debit) instead of occupying the scan forever.
     const recovered=await recoverKnowledgeCharge({
      readStored:async()=>{
       const {data:cachedRow,error:cachedError}=await sb.from("automation_flow_outbox")
        .select("ai_answer_encrypted").eq("tenant_id",effect.tenant_id).eq("id",effect.id)
        .maybeSingle();
       if(cachedError)return null;
       return {found:!!cachedRow,answerEncrypted:typeof cachedRow?.ai_answer_encrypted==="string"?
        cachedRow.ai_answer_encrypted:null};
      },
      decrypt:enc=>decryptAccountToken(enc,fieldKey),
      markAnswerMissing:async()=>{
       const {data:marked,error:markError}=await sb.from("automation_flow_outbox")
        .update({delivery_status:"billing_blocked",ai_last_error_code:AI_ANSWER_MISSING_CODE})
        .eq("tenant_id",effect.tenant_id).eq("id",effect.id)
        .eq("delivery_status","charge_pending").is("ai_answer_encrypted",null)
        .select("id").maybeSingle();
       if(markError)console.error("[outbox] answer-missing mark failed",{code:markError.code});
       return !markError&&!!marked;
      }
     });
     if(recovered.status!=="bill"){
      if(recovered.key===BILLING_BLOCKED_ANSWER_MISSING)
       console.warn("[outbox] charge_pending without stored answer: billing_blocked",
        {tenantId:effect.tenant_id,outboxId:effect.id});
      report(recovered.key);continue;
     }
     messageText=recovered.text;
    }else{
     // FLOW_AI_STEP_ENABLED (+ FLOW_RAG_ENABLED, aiStep.ts; default OFF): the
     // question is the customer's last inbound message of THIS tenant
     // conversation (decrypted in memory, never logged), the tenant system
     // message and the live bot's provider configuration are used. OFF:
     // exactly the previous source (run variable) and dependencies.
     const aiStep=aiStepEnabled();
     let question=typeof run.variables?.message==="string"?run.variables.message:"";
     if(aiStep){
      const last=await lastInboundQuestion(sb,{tenantId:String(tenant.id),
       conversationId:String(conversation.id),before:String(effect.created_at)},
       enc=>decryptAccountToken(enc,fieldKey));
      // Read error: hold the effect (no state change), retried next tick.
      if(last.kind==="error"){report("blocked");continue;}
      question=last.kind==="ok"?last.text:"";
     }
     // No customer question is not retryable (previous behaviour: skipped).
     if(!knowledgeQuestionValid(question)){await skip("ineligible","invalid");continue;}
     const resolved=await resolveKnowledgeEffect({
      claim:async():Promise<AiClaim|null>=>{
       const {data,error}=await sb.rpc("flow_claim_outbox_ai",{
        p_tenant:effect.tenant_id,p_outbox:effect.id,
        p_max_attempts:AI_MAX_ATTEMPTS,p_lease_seconds:AI_CLAIM_LEASE_SECONDS
       });
       if(error){console.error("[outbox] ai claim error",{code:error.code});return null;}
       const row=Array.isArray(data)?data[0]:data;
       if(!row||typeof row.outcome!=="string")return null;
       if(row.outcome==="claimed")
        return typeof row.claim_token==="string"&&Number.isInteger(row.attempt)?
         {outcome:"claimed",token:row.claim_token,attempt:row.attempt}:null;
       if(row.outcome==="cached")
        return typeof row.answer_encrypted==="string"?
         {outcome:"cached",answerEncrypted:row.answer_encrypted}:null;
       return ["busy","not_due","not_claimable","exhausted"].includes(row.outcome)?
        {outcome:row.outcome} as AiClaim:null;
      },
      decrypt:enc=>decryptAccountToken(enc,fieldKey),
      generate:()=>{
       const knowledgeScope={
        tenantId:tenant.id,publishedTenantId:run.tenant_id,
        conversationTenantId:conversation.tenant_id,agentEnabled:account.agent_enabled,
        humanTakeover:takeover,credits:tenant.credits_remaining,
        businessName:tenant.business_name
       };
       return aiStep?
        generateAiStepAnswer(sb,knowledgeScope,question,liveBotKnowledgeDependencies()):
        answerWithVerifiedKnowledgeOutcome(sb,knowledgeScope,question,openAIKnowledgeDependencies());
      },
      store:async(token,text)=>{
       const {data,error}=await sb.rpc("flow_store_outbox_ai_answer",{
        p_tenant:effect.tenant_id,p_outbox:effect.id,p_token:token,
        p_answer_encrypted:await encryptMessageBody(text,fieldKey)
       });
       if(error)console.error("[outbox] ai store error",{code:error.code});
       return !error&&data===true;
      },
      finish:async(token,decision)=>{
       const {data,error}=await sb.rpc("flow_finish_outbox_ai",{
        p_tenant:effect.tenant_id,p_outbox:effect.id,p_token:token,
        p_result:decision.result,
        p_error_code:"code" in decision?decision.code:null,
        p_delay_seconds:decision.result==="retry"?decision.delaySeconds:60,
        p_max_attempts:AI_MAX_ATTEMPTS
       });
       if(error)console.error("[outbox] ai finish error",{code:error.code});
       return !error&&typeof data==="string"?data:null;
      },
      // I4 (aiEscalation.ts): FLOW_AI_STEP_ENABLED only. An AI step that ends
      // without an answer is escalated (unresolved question + 'ai_handoff'),
      // idempotently and tenant-scoped, before it is finished. OFF: absent,
      // so knowledge_ai behaves exactly as before. No credit is touched.
      ...(aiStep?{escalate:async(reason:AiEscalationReason)=>{
       const ok=await escalateAiFailure(sb,{tenantId:String(tenant.id),
        conversationId:String(conversation.id),accountId:String(account.id),
        since:String(effect.created_at),question,nowMs:Date.now()},
        plain=>encryptMessageBody(plain,fieldKey));
       if(ok)console.info("[outbox] ai step escalated",{tenantId:effect.tenant_id,outboxId:effect.id,reason});
       else console.error("[outbox] ai step escalation failed",{tenantId:effect.tenant_id,outboxId:effect.id,reason});
       return ok;
      }}:{})
     });
     if(resolved.status!=="send"){
      if(resolved.key!=="ai_retry_scheduled"&&resolved.key!=="ai_busy"&&resolved.key!=="ai_not_due")
       console.warn("[outbox] knowledge effect not sent",{id:effect.id,result:resolved.key});
      report(resolved.key);continue;
     }
     messageText=resolved.text;
    }
   }
   if(!messageText||messageText.length>4000){await skip("ineligible","invalid");continue;}
   // A gallery carries its buttons inside its cards: never quick replies.
   const quickReplies=effect.effect_kind==="question" && !plainQuestion && !galleryEffect &&
     Array.isArray(payload.choices)&&Array.isArray(payload.choiceIds)&&
     payload.choiceIds.length===payload.choices.length?
     payload.choices.map((label:unknown,i:number)=>({id:payload.choiceIds[i],label})):undefined;
   if(effect.effect_kind==="question" && !plainQuestion && !quickReplies && !galleryCards){await skip("ineligible","invalid");continue;}
   // Only ordinary Instagram button questions use the text-only postback template.
   // Image cards keep their existing generic-template path; 4..13 options keep Quick Replies.
   const instagramPostbackButtons=effect.effect_kind==="question"&&account.platform==="instagram"&&
    cardImageUrl===undefined&&quickReplies!==undefined&&quickReplies.length<=3?quickReplies:undefined;
   const providerQuickReplies=instagramPostbackButtons?undefined:quickReplies;
   const websiteButtons=effect.effect_kind==="message" &&
     Array.isArray(payload.websiteButtons)?payload.websiteButtons:undefined;
   if(websiteButtons && (env("FLOW_RICH_BUTTONS_ENABLED")!=="true" ||
      (!["facebook","instagram"].includes(account.platform) && !multichannelWhatsApp))){
     report("blocked");continue;
   }
   // WhatsApp/Facebook (flag ON only, multichannelSend.ts): not representable
   // (more than 3 WhatsApp reply buttons, cta_url mixed or with several URLs,
   // text/title over the platform limit, WhatsApp .webp image, ...) is
   // cancelled for good BEFORE any reservation and without a request.
   // Already sent: left for review.
   const multichannelRequest=(token:string):ProviderRequest=>imageUrl!==undefined?
    {platform:account.platform,externalId:String(account.external_id??""),
     token,recipient,text:"",imageUrl,imageHost:base}:
    {platform:account.platform,externalId:String(account.external_id??""),
     token,recipient,text:messageText,quickReplies:providerQuickReplies,instagramPostbackButtons,websiteButtons,
     ...(commentRecipientId!==undefined?{recipientCommentId:commentRecipientId}:{}),
     ...(cardImageUrl!==undefined?{cardImageUrl,imageHost:base}:{}),
     ...(galleryCards!==undefined?{galleryCards,imageHost:base}:{})};
   if(multichannel){
     const problem=multichannelPayloadProblem(multichannelRequest("validation-only"));
     if(problem){
      if(effect.delivery_status==="charge_pending"){report("blocked");continue;}
      console.warn("[outbox] multichannel payload not sendable",{id:effect.id,code:problem});
      report(problem);await skip("ineligible","invalid");continue;
     }
   }
   // Instagram website buttons: validate before reservation.
   // Instagram flow questions with 1..3 choices use text-only postback templates;
   // 4..13 retain Quick Replies. Neither path depends on media/image flags.
   if(websiteButtons && account.platform==="instagram"){
     const problem=instagramButtonTemplateProblem(messageText,websiteButtons);
     if(problem){
      if(effect.delivery_status==="charge_pending"){report("blocked");continue;}
      console.warn("[outbox] instagram button template not sendable",{id:effect.id,code:problem});
      report(problem);await skip("ineligible","invalid");continue;
     }
   }
   if(instagramPostbackButtons){
     const problem=instagramPostbackButtonTemplateProblem(messageText,instagramPostbackButtons);
     if(problem){
      if(effect.delivery_status==="charge_pending"){report("blocked");continue;}
      console.warn("[outbox] instagram postback buttons not sendable",{id:effect.id,code:problem});
      report(problem);await skip("ineligible","invalid");continue;
     }
   }
   // Image card question (Instagram / legacy Messenger path): not representable
   // (title over 80, more than 3 buttons, ...) is cancelled for good BEFORE any
   // reservation and without a request. Already sent: left for review.
   if(cardImageUrl!==undefined&&!multichannel){
     const problem=questionCardProblem(messageText,quickReplies);
     if(problem){
      if(effect.delivery_status==="charge_pending"){report("blocked");continue;}
      console.warn("[outbox] image card not sendable",{id:effect.id,code:problem});
      report(problem);await skip("ineligible","invalid");continue;
     }
   }
   // Stored body = exactly what the customer received: the same single scrub
   // pass sendProviderMessage applies to the raw messageText (pre-fix effects
   // may hold {{...}}), computed BEFORE encryption. Images keep their URL.
   // The send below still receives the raw messageText (scrubbed once there).
   const storedBody=imageUrl!==undefined?messageText:
    deliveredText({platform:account.platform,text:messageText,websiteButtons,quickReplies:providerQuickReplies,
     instagramPostbackButtons,...(cardImageUrl!==undefined?{cardImageUrl}:{})});
   const persistAndBill=async(providerId:string):Promise<boolean>=>{
     if(typeof providerId!=="string"||!providerId.trim())return false;
     const encrypted=await encryptMessageBody(storedBody,fieldKey);
     const {error:insertError}=await sb.from("messages").insert({
      id:effect.outgoing_message_id,tenant_id:tenant.id,
      conversation_id:conversation.id,direction:"out",body_encrypted:encrypted,
      kind:"answer",is_auto:true,wa_message_id:providerId,
      external_message_id:providerId
     });
     if(insertError?.code==="23505"){
      // Unique conflicts on a different provider MID must NEVER authorize
      // a debit of the expected outgoing UUID.
      const {data:prior,error:priorError}=await sb.from("messages")
       .select("id,tenant_id,conversation_id,direction,wa_message_id,external_message_id,is_auto")
       .eq("id",effect.outgoing_message_id).maybeSingle();
      if(priorError||!matchesPreviouslyPersistedReply(prior,{
       id:effect.outgoing_message_id,tenantId:tenant.id,
       conversationId:conversation.id,providerMid:providerId
      }))return false;
     }else if(insertError){
      console.error("[outbox] outgoing persisted failed",{code:insertError.code});
      return false;
     }
     const {data:charge,error:chargeError}=await sb.rpc("consume_flow_reply",{
      p_tenant_id:tenant.id,p_message_id:effect.outgoing_message_id
     });
     if(chargeError||typeof charge!=="number"||!(charge>=0||charge===-2)){
      console.error("[outbox] charge pending",{
       code:chargeError?.code??"credit_status",
       tenantId:tenant.id,outboxId:effect.id,result:charge
      });
      return false;
     }
     const {data:settled,error:finalizeError}=await sb.from("automation_flow_outbox")
      .update({delivery_status:"settled"}).eq("tenant_id",tenant.id)
      .eq("id",effect.id).eq("delivery_status","charge_pending")
      .select("id").maybeSingle();
     if(finalizeError||!settled){
      console.error("[outbox] settlement failed",{code:finalizeError?.code??"missing_transition"});
      return false;
     }
     return true;
   };
   // A previous Meta 2xx cannot be re-sent. Recover an already confirmed
   // journal entry by persisting and billing only, never using sendProviderMessage.
   if(effect.delivery_status==="charge_pending"){
    const {data:attempt,error:attemptError}=await sb
     .from("automation_flow_delivery_attempts")
     .select("status,provider_message_id")
     .eq("tenant_id",effect.tenant_id).eq("outbox_id",effect.id).maybeSingle();
    const mid=confirmedOutboxMid(effect,attempt);
    if(attemptError||!mid){report("blocked");continue;}
    report(await persistAndBill(mid)?"settled":"billing_pending");
    continue;
   }
   const token=account.platform==="whatsapp"?
    (env("WA_ACCESS_TOKEN")||env("WHATSAPP_ACCESS_TOKEN")):
    await decryptAccountToken(String(account.access_token_encrypted??""),fieldKey);
   if(!token){report("blocked");continue;}
   // Images are not idempotent: NO failure is ever resent. A permanent Meta
   // rejection of the image (4xx such as code 100) is finished as 'rejected'
   // (dead_letter, 20261029210000); auth/5xx/429/network stay uncertain.
   const media:{failure:MediaFailure|null;rejected:boolean}={failure:null,rejected:false};
   // T6-S3: coarse class + Meta status/code of a failed TEXT send, logged
   // only (no ids/text/token/body). textSend never changes the finish
   // outcome; the only text 'rejected' case is T6-S4's `failure` below.
   const textSend:{failure:TextSendFailure|null}={failure:null};
   // T6-S4 (deliveryFailure.ts): validated status/code/subcode/type/class of a
   // failed provider HTTP send, persisted with the failure outcome through
   // flow_fail_outbox_delivery (20261115150000). Only a text with Meta 4xx +
   // code 100 ('rejected_invalid') is finished 'rejected' (dead_letter);
   // every other text failure stays 'uncertain'. Missing function / error ->
   // the unchanged flow_finish_outbox_delivery path below. Never resent.
   const failure=newFailureCapture();
   // Comment runs only: activity log of the private reply DM (tenant-scoped;
   // only after a sent public reply). Used by BOTH send branches below.
   const mirrorCommentDm=async(outcome:string)=>{
    if(commentRecipientId===undefined)return;
    // A send failure (incl. a T6-S4 rejection) returns "uncertain": 'failed'.
    const dm=["settled","billing_pending","sent_unconfirmed"].includes(outcome)?"sent":
     outcome==="uncertain"?"failed":null;
    if(!dm)return;
    const {error:dmError}=await sb.from("automation_comment_replies")
     .update({dm_status:dm,dm_updated_at:new Date().toISOString(),updated_at:new Date().toISOString()})
     .eq("tenant_id",effect.tenant_id).eq("run_id",effect.run_id)
     .eq("reply_status","sent").eq("dm_status","pending");
    if(dmError)console.error("[outbox] comment dm status failed",{code:dmError.code});
   };
   // WhatsApp/Facebook (FLOW_MULTICHANNEL_ENABLED only): same reserve ->
   // send once -> finish -> persist/bill sequence. Failures are classified for
   // the report; text finishes 'uncertain' (never resent; T6-S4: Meta 4xx +
   // code 100 -> 'rejected' / dead_letter, see `failure`). An image (also
   // FLOW_MEDIA_SEND_ENABLED) permanently rejected by Meta (4xx, e.g. 131047
   // or 100) is finished 'rejected' (dead_letter) exactly like Instagram images.
   if(multichannel){
    let multichannelFailure:MultichannelFailure|null=null;
    const sent=await executeOnce({
     reserve:async()=>{
      const {data,error}=await sb.rpc("flow_reserve_outbox_delivery",{
       p_tenant:effect.tenant_id,p_outbox:effect.id
      });
      if(error){console.error("[outbox] reserve error",{code:error.code});return false;}
      return data===true;
     },
     send:()=>sendMultichannelMessage(multichannelRequest(token)).catch(e=>{
      multichannelFailure=classifyMultichannelFailure(e);
      if(imageUrl!==undefined)media.failure=classifyMediaFailure(e);
      if(imageUrl===undefined)textSend.failure=describeTextSendFailure(e);
      failure.record=deliveryFailureRecord(e,imageUrl!==undefined);
      throw e;
     }),
     confirm:async(status,providerId)=>{
      // T6-S4: a provider HTTP failure is finished WITH its validated record.
      // Confirmed Meta code 190 only: persist needs_reauth (CAS on the token used). Best effort; never resends or alters settlement.
      {const reason=status==="uncertain"?reauthReasonForFailure(failure.record):null;if(reason)await markNeedsReauth(sb,{id:account.id,tenant_id:effect.tenant_id,access_token_encrypted:account.access_token_encrypted??null},reason);}
      if(status==="uncertain"&&failure.record){
       const failed=await finishFailure(sb,effect.tenant_id,effect.id,failure.record,imageUrl!==undefined);
       if(failed==="rejected"){if(imageUrl!==undefined)media.rejected=true;else failure.rejected=true;return true;}
       if(failed==="uncertain")return true;
      }
      const finish=async(result:FinishOutcome):Promise<boolean|null>=>{
       const {data,error}=await sb.rpc("flow_finish_outbox_delivery",{
        p_tenant:effect.tenant_id,p_outbox:effect.id,p_result:result,
        p_provider_message_id:providerId
       });
       if(error){console.error("[outbox] finish error",{code:error.code});return null;}
       return data===true;
      };
      // Text: media.failure stays null, so this is exactly finish(status).
      if(finishOutcome(status,media.failure)==="rejected"){
       const rejected=await finish("rejected");
       if(rejected===true){media.rejected=true;return true;}
       if(rejected===null)return false;
      }
      return await finish(status)===true;
     },
     persistAndBill
    });
    report(media.rejected?"dead_letter_media_rejected":sent);
    if(failure.rejected)report("dead_letter_text_rejected");
    // Facebook Page private reply (FLOW_MULTICHANNEL_ENABLED): same mirror.
    await mirrorCommentDm(sent);
    if(multichannelFailure){
     console.warn("[outbox] multichannel send failed",{id:effect.id,code:multichannelFailure});
     report("multichannel_"+multichannelFailure);
    }
    if(textSend.failure)console.warn("[outbox] text send failed",textSend.failure);
    continue;
   }
   const res=await executeOnce({
    reserve:async()=>{
     const {data,error}=await sb.rpc("flow_reserve_outbox_delivery",{
      p_tenant:effect.tenant_id,p_outbox:effect.id
     });
     if(error){console.error("[outbox] reserve error",{code:error.code});return false;}
     return data===true;
    },
    send:()=>captureFailure(failure,imageUrl!==undefined,imageUrl===undefined?sendProviderMessage({
     platform:account.platform,externalId:String(account.external_id??""),
     token,recipient,text:messageText,quickReplies:providerQuickReplies,instagramPostbackButtons,websiteButtons,
     ...(commentRecipientId!==undefined?{recipientCommentId:commentRecipientId}:{}),
     ...(cardImageUrl!==undefined?{cardImageUrl,imageHost:base}:{}),
     ...(galleryCards!==undefined?{galleryCards,imageHost:base}:{})
    }).catch(e=>{textSend.failure=describeTextSendFailure(e);throw e;}):sendProviderMessage({
     platform:account.platform,externalId:String(account.external_id??""),
     token,recipient,text:"",imageUrl,imageHost:base
    }).catch(e=>{media.failure=classifyMediaFailure(e);throw e;})),
    confirm:async(status,providerId)=>{
     // T6-S4: a provider HTTP failure is finished WITH its validated record.
     // Confirmed Meta code 190 only: persist needs_reauth (CAS on the token used). Best effort; never resends or alters settlement.
     {const reason=status==="uncertain"?reauthReasonForFailure(failure.record):null;if(reason)await markNeedsReauth(sb,{id:account.id,tenant_id:effect.tenant_id,access_token_encrypted:account.access_token_encrypted??null},reason);}
     if(status==="uncertain"&&failure.record){
      const failed=await finishFailure(sb,effect.tenant_id,effect.id,failure.record,imageUrl!==undefined);
      if(failed==="rejected"){if(imageUrl!==undefined)media.rejected=true;else failure.rejected=true;return true;}
      if(failed==="uncertain")return true;
     }
     const finish=async(result:FinishOutcome):Promise<boolean|null>=>{
      const {data,error}=await sb.rpc("flow_finish_outbox_delivery",{
       p_tenant:effect.tenant_id,p_outbox:effect.id,p_result:result,
       p_provider_message_id:providerId
      });
      if(error){console.error("[outbox] finish error",{code:error.code});return null;}
      return data===true;
     };
     if(finishOutcome(status,media.failure)==="rejected"){
      const rejected=await finish("rejected");
      if(rejected===true){media.rejected=true;return true;}
      // Database without the 'rejected' outcome: record uncertain as before.
      if(rejected===null)return false;
     }
     return await finish(status)===true;
    },

    persistAndBill
   });
   report(media.rejected?"dead_letter_media_rejected":res);
   if(failure.rejected)report("dead_letter_text_rejected");
   await mirrorCommentDm(res);
   if(media.failure){
    console.warn("[outbox] image send failed",{id:effect.id,code:media.failure});
    report(media.failure==="media_rejected"?"media_rejected":"media_"+media.failure);
   }
   if(textSend.failure)console.warn("[outbox] text send failed",textSend.failure);
  }catch(err){
   // No automatic retry of any reserved provider call, even on timeout.
   console.error("[outbox] effect blocked/uncertain",{id:effect.id,
    type:err instanceof Error?err.name:"unknown"});
   report("error");
  }
 }
 // Internal effects (tag/untag/staff_notification/handoff) after the message
 // pass, so a handoff/tag that follows a message sent in THIS tick can run in
 // the same tick. Never sends, never bills; OFF unless both operator flags.
 const internal=internalActionsReleased(k=>Deno.env.get(k))?
  await runInternalEffects(sb,{}).catch(e=>{
   // Effects stay pending/leased (reclaimed later); log the type only, never data.
   console.error("[outbox] internal pass failed",{type:e instanceof Error?e.name:"unknown"});
   return {error:1};
  }):
  undefined;
 return json({processed:(items??[]).length,dispatched,status:outcomes,
  ...(internal?{internal}:{})});
});
