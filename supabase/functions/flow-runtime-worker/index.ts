/**
 * REVIEW ONLY. One bounded server-only scheduled wake-up batch.
 * Does NOT send any provider message, debit, or activate a flow.
 * Requires installed flow_commit_run_step / flow_lease_due_runs proposal.
 * A scheduler/deployment is NOT approved or configured.
 */
import {workersReleased} from "../_shared/workerRelease.ts";
import {createClient} from "npm:@supabase/supabase-js@2";
import {acceptsFlowWorkerBearer} from "../flowWorkerAuth.ts";
import type {FlowDocument} from "../../../src/flow/model.ts";
// Chained planning: after a wake, messages, a second delay, a question or the
// end are planned together (max 5 effects, seq-tagged) and committed at once.
import {planUntilWait,seedFromEventKey} from "../../../src/flow/runtimeChain.ts";
import {aiStepEnabled} from "../flow-outbox-worker/aiStep.ts";
import {canWakeDurableRun,wakeEndReason,registryOnlyHold,allowlistOnlyHold,ALLOWLIST_PARK_MINUTES,
 type WakeEligibility} from "./eligibility.ts";
import {durableRegistryStatus,registryRequired} from "../_shared/durableRegistry.ts";
import {wakeMediaSendEnabled,wakeEffectsMediaAllowed,endWakeForDisallowedMedia,
 WAKE_MEDIA_END_REASON} from "./mediaGuard.ts";
import {wakeMaxOverdueMinutes,wakeOverdue,endOverdueWake} from "./overdueGuard.ts";

const base=Deno.env.get("SUPABASE_URL")??"";
const service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"";
const maxPerTick=20;
function answer(message:string,status=200){return new Response(JSON.stringify({message}),{
 status,headers:{"content-type":"application/json;charset=utf-8"}});
}
// Permanent ineligibility ENDS the run via flow_cancel_run (see
// eligibility.ts wakeEndReason). Temporary pauses (tenant/account inactive,
// agent_enabled/auto_reply off) and operator rollout gates return null: those
// runs stay sleeping and resume when re-enabled.
function validVariables(value:unknown):value is Record<string,string>{
 return !!value&&typeof value==="object"&&!Array.isArray(value)&&
 Object.entries(value).every(([k,v])=>/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(k)&&
 !k.startsWith("__")&&typeof v==="string") &&
 new TextEncoder().encode(JSON.stringify(value)).length<=32768;
}
Deno.serve(async(req)=>{
 if(req.method!=="POST")return answer("method not allowed",405);
 const authorization=req.headers.get("authorization");
 const cronKey=Deno.env.get("flow_worker_service_role_key")??"";
 if(!acceptsFlowWorkerBearer(authorization,service,cronKey))
  return answer("unauthorized",401);
 // Safe to deploy the authentication fix while existing Cron jobs run.
 // Do not lease or process any live work until a separate operator GO.
 if(!workersReleased(k=>Deno.env.get(k)))
  return answer("worker rollout not approved",423);
 // Installation of this endpoint must NEVER start queued production delays.
 // A separate operator-controlled secret enables the scheduler only after E2E.
 if(Deno.env.get("FLOW_DURABLE_SCHEDULER_ENABLED")!=="true")
  return answer("durable scheduler disabled",423);
 if(!base)return answer("backend not configured",503);
 const sb=createClient(base,service);
 let body:unknown;
 try{body=await req.json();}catch{return answer("invalid json",400);}
 if(!body||typeof body!=="object"||(body as Record<string,unknown>).mode!=="tick")
  return answer("unsupported operation",400);
 const {data:gate,error:ge}=await sb.from("automation_flow_global_switch")
  .select("enabled").eq("singleton",true).single();
 if(ge||gate?.enabled!==true)return answer("flow global switch OFF",423);
 // Best-effort bounded sweep: ends awaiting_input/ready runs that waited past
 // 24h or whose revision is inactive. Never blocks the delay tick.
 const {data:expired,error:xe}=await sb.rpc("flow_expire_waiting_runs",{
  p_max_age_minutes:1440,p_limit:100
 });
 if(xe)console.error("[flow-worker] expiry sweep failed",{code:xe.code});
 const {data:leases,error:le}=await sb.rpc("flow_lease_due_runs",{p_limit:maxPerTick});
 if(le||!Array.isArray(leases)){
  console.error("[flow-worker] lease failed",{code:le?.code??"invalid_result"});
  return answer("unable to lease due runs",503);
 }
 let committed=0,blocked=0,cancelled=0,held=0,parked=0;
 for(const item of leases){
  const tenantId=String(item.tenant_id??""),runId=String(item.run_id??"");
  const lease=String(item.lease_token??"");
  try{
   const {data:run,error:re}=await sb.from("automation_flow_runs").select("*")
    .eq("tenant_id",tenantId).eq("id",runId).single();
   if(re||!run||run.run_status!=="sleeping")throw Error("missing sleeping run");
   // FLOW_WAKE_MAX_OVERDUE_MINUTES (overdueGuard.ts, default OFF): a run this
   // worker could not serve in time is ended ('stale'), never sent late.
   const overdueMax=wakeMaxOverdueMinutes(()=>Deno.env.get("FLOW_WAKE_MAX_OVERDUE_MINUTES"));
   if(wakeOverdue(run.wake_at,Date.now(),overdueMax)){
    if(await endOverdueWake((fn,args)=>sb.rpc(fn,args),tenantId,runId)){
     cancelled++;
     console.warn("[flow-worker] overdue run ended",{tenantId,runId,reason:"wake_overdue"});
     continue;
    }
    throw Error("overdue run not ended");
   }
   // The lease is not permission to continue an inactive revision. Recheck
   // tenant, exact canary account and human takeover before planning effects.
   const [tenant,flags,account,conversation,activation]=await Promise.all([
    sb.from("tenants").select("is_active").eq("id",tenantId).maybeSingle(),
    sb.from("automation_flow_tenant_switches")
     .select("enabled,test_only,production_approved").eq("tenant_id",tenantId).maybeSingle(),
    sb.from("channel_accounts")
     .select("id,tenant_id,platform,is_active,agent_enabled,auto_reply")
     .eq("tenant_id",tenantId).eq("id",run.channel_account_id).maybeSingle(),
    // human_agent_expires_at is the canonical takeover expiry (milan-api,
    // human_agent_migration.sql); selecting a missing column fails the query.
    sb.from("conversations")
     .select("tenant_id,account_id,transferred,auto_paused_reason,human_agent_expires_at")
     .eq("tenant_id",tenantId).eq("id",run.conversation_id).maybeSingle(),
    sb.from("automation_flow_activations")
     .select("revision,is_active").eq("tenant_id",tenantId)
     .eq("channel_account_id",run.channel_account_id)
     .eq("platform",run.platform).eq("flow_key",run.flow_key)
     .eq("revision",run.publication_revision).maybeSingle()
   ]);
   if([tenant,flags,account,conversation,activation].some(v=>v.error))
    throw Error("wake eligibility query failed");
   // Operator registry (production mode only): a removed row HOLDS the run (see registryOnlyHold).
   const registry=registryRequired(flags.data?.test_only)?
    await durableRegistryStatus(sb,{tenantId,accountId:String(run.channel_account_id),platform:String(run.platform)}):
    "registered";
   const nowMs=Date.now();
   const wake:WakeEligibility={
    runPlatform:run.platform,runStatus:run.run_status,
    runRevision:Number(run.publication_revision),
    tenantFound:tenant.data!=null,
    tenantActive:tenant.data?.is_active,
    tenantSwitchEnabled:flags.data?.enabled,
    tenantTestOnly:flags.data?.test_only,
    tenantProductionApproved:flags.data?.production_approved,
    globalEnabled:gate?.enabled,
    accountId:run.channel_account_id,
    canaryAccountId:Deno.env.get("FLOW_DURABLE_CANARY_ACCOUNT_ID"),
    accountTenantMatches:account.data?.tenant_id===tenantId,
    accountActive:account.data?.is_active,
    agentEnabled:account.data?.agent_enabled,autoReply:account.data?.auto_reply,
    conversationTenantMatches:conversation.data?.tenant_id===tenantId,
    conversationAccountMatches:conversation.data?.account_id===run.channel_account_id,
    humanTransferred:conversation.data?.transferred,
    humanAgentExpiresAt:conversation.data?.human_agent_expires_at,
    humanPausedReason:conversation.data?.auto_paused_reason,
    activeRevision:activation.data?Number(activation.data.revision):null,
    revisionIsActive:activation.data?.is_active,
    registryRegistered:registry==="registered"
   };
   if(!canWakeDurableRun(wake,nowMs)){
    const reason=wakeEndReason(wake,nowMs);
    if(reason){
     const {data:ended,error:ee}=await sb.rpc("flow_cancel_run",{
      p_tenant:tenantId,p_run:runId,p_reason:reason,p_expect_status:"sleeping"
     });
     if(!ee&&ended===true){
      cancelled++;
      console.warn("[flow-worker] ineligible run ended",{tenantId,runId,reason});
      continue;
     }
     console.error("[flow-worker] cancel failed",{tenantId,runId,code:ee?.code??"not_cancelled"});
    }
    // Registry hold (row removed after the lease, or the registry could not be read): release THIS
    // lease so the run keeps its retry budget (attempts is counted per lease row) and stays sleeping.
    // Anything else keeps the previous behaviour (blocked, lease expires, bounded by lease_exhausted).
    if(!reason&&registryOnlyHold(wake,nowMs)){
     const {error:releaseError}=await sb.from("automation_flow_run_leases").delete()
      .eq("tenant_id",tenantId).eq("run_id",runId).eq("token",lease);
     if(!releaseError){
      held++;
      console.warn("[flow-worker] wake held by registry",{tenantId,runId,registry});
      continue;
     }
     console.error("[flow-worker] lease release failed",{tenantId,runId,code:releaseError.code??"unknown"});
    }
    // Allowlist hold (the account is not in FLOW_DURABLE_CANARY_ACCOUNT_ID and nothing else refuses):
    // PARK the lease instead of failing it. attempts goes back to 0 and expires_at moves
    // ALLOWLIST_PARK_MINUTES ahead, so flow_lease_due_runs skips the run until then (no lease per tick,
    // no batch slot taken) and its next lease starts again at attempts=1: an absent account can never
    // reach lease_exhausted. A re-allowlisted account resumes on the first lease after the park expires.
    // Only with a valid FLOW_WAKE_MAX_OVERDUE_MINUTES: that bound (checked at the top of every lease) is
    // what ends a parked run, so without it the previous behaviour stays (fail the lease, bounded by
    // lease_exhausted). Registry holds, read errors and every other refusal are unchanged.
    if(!reason&&overdueMax!==null&&allowlistOnlyHold(wake,nowMs)){
     const {data:parkedRows,error:parkError}=await sb.from("automation_flow_run_leases")
      .update({attempts:0,expires_at:new Date(nowMs+ALLOWLIST_PARK_MINUTES*60000).toISOString()})
      .eq("tenant_id",tenantId).eq("run_id",runId).eq("token",lease).select("run_id");
     if(!parkError&&Array.isArray(parkedRows)&&parkedRows.length===1){
      parked++;
      console.warn("[flow-worker] wake parked by allowlist",{tenantId,runId,parkMinutes:ALLOWLIST_PARK_MINUTES});
      continue;
     }
     console.error("[flow-worker] lease park failed",{tenantId,runId,code:parkError?.code??"not_parked"});
    }
    throw Error("wake not eligible for current canary activation");
   }
   const {data:published,error:pe}=await sb.from("automation_flow_publications")
    .select("document")
    .eq("tenant_id",tenantId).eq("flow_key",run.flow_key)
    .eq("revision",run.publication_revision)
    .eq("channel_account_id",run.channel_account_id)
    .eq("platform",run.platform).single();
   if(pe||!published?.document)throw Error("missing immutable publication");
   const doc=published.document as FlowDocument;
   if(!validVariables(run.variables))throw Error("invalid run variables");
   const state={
    flowId:run.flow_key,revision:Number(run.publication_revision),
    nodeId:run.current_node_id,status:run.run_status as "sleeping",
    stepCount:Number(run.step_count),variables:run.variables,
    wakeAt:run.wake_at?new Date(run.wake_at).getTime():null
   };
   const plan=planUntilWait(doc,state,{
    eventKey:"scheduled:"+runId,nowMs:Date.now(),seed:seedFromEventKey("scheduled:"+runId)
   });
   if(plan.error||plan.state.status==="blocked")throw Error("blocked runtime plan");
   // LLM needs owner-scoped verified knowledge and human/credit checks before
   // any send. This worker does not emit unsupported AI effects. AI step
   // (FLOW_AI_STEP_ENABLED + FLOW_RAG_ENABLED, aiStep.ts, fail-closed):
   // Instagram runs may commit the knowledge_ai effect; the Outbox worker
   // generates and sends the answer with all its gates. OFF: as before.
   if(plan.effects.some(e=>e.kind==="message"&&"source" in e&&e.source==="knowledge_ai")&&
      !(run.platform==="instagram"&&aiStepEnabled()))
    throw Error("knowledge AI requires trusted handler, no emission");
   // Same image rule as the ingress (liveEffectKinds/safePlan): message_image
   // only with FLOW_MEDIA_SEND_ENABLED on and a re-validated URL. Otherwise
   // commit NOTHING and end the run (blocked runs are never leased again).
   if(!wakeEffectsMediaAllowed(plan.effects,
     wakeMediaSendEnabled(()=>Deno.env.get("FLOW_MEDIA_SEND_ENABLED")),base)){
    if(await endWakeForDisallowedMedia((fn,args)=>sb.rpc(fn,args),tenantId,runId)){
     cancelled++;
     console.warn("[flow-worker] image wake ended",{tenantId,runId,reason:WAKE_MEDIA_END_REASON});
     continue;
    }
    throw Error("image effect not allowed, run not ended");
   }
   const effects=plan.effects.map(e=>({
    kind:e.kind,idempotencyKey:e.idempotencyKey,
    payload:e
   }));
   const metric=plan.state.status==="completed"?"completed":
    plan.state.status==="handoff"?"handoff":"transition";
   const {data:ok,error:ce}=await sb.rpc("flow_commit_run_step",{
    p_tenant:tenantId,p_run:runId,p_expect_step:run.step_count,
    p_expect_status:run.run_status,p_next_node:plan.state.nodeId,
    p_next_step:plan.state.stepCount,p_next_status:plan.state.status,
    p_variables:plan.state.variables,
    p_wake_at:plan.state.wakeAt?new Date(plan.state.wakeAt).toISOString():null,
    p_effects:effects,p_metric:metric,p_lease_token:lease
   });
   if(ce||ok!==true)throw Error("atomic transition not committed");
   committed++;
  }catch(e){
   blocked++;
   // Expiring lease permits later manual review, NOT provider send retries.
   console.error("[flow-worker] run blocked",{
    tenantId,runId,reason:e instanceof Error?e.message:"unknown"
   });
  }
 }
 return new Response(JSON.stringify({leased:leases.length,committed,blocked,cancelled,held,parked,
  expired:typeof expired==="number"?expired:0,sends:0}),
  {headers:{"content-type":"application/json"}});
});
