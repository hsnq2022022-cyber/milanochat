/**
 * Best-effort "process now" request for the Outbox worker (latency only).
 *
 * Without it a committed durable effect waits for the next every-minute cron
 * tick (0-60 s per step). With FLOW_OUTBOX_IMMEDIATE_KICK=true (exactly; any
 * other value, a missing value or a throwing reader = OFF, fail closed) the
 * durable ingress (milan-api) and the delay wake (flow-runtime-worker) ask the
 * Outbox worker for ONE ordinary tick right after their commit.
 *
 * Why this cannot lose or duplicate an effect:
 *  - The kick only POSTs {"mode":"tick"} to flow-outbox-worker, exactly what
 *    the cron job sends. Every gate, fairness.ts (per-tenant window cap and
 *    round-robin), effectOrder.ts and the per-tick limits apply unchanged.
 *  - A concurrent cron tick is the same situation as two overlapping cron
 *    ticks: flow_reserve_outbox_delivery (pending only, FOR UPDATE SKIP LOCKED,
 *    unique delivery attempt) lets exactly one caller send; the AI, comment
 *    and internal effects use their own conditional lease claims.
 *  - The kick never writes anything itself. If it fails, times out or is never
 *    started, the effect stays 'pending' and the cron tick (safety net) sends
 *    it as before.
 *  - It never runs inline: without a background registrar (EdgeRuntime.waitUntil)
 *    it is skipped, so the caller's response is never delayed. It never throws.
 *  - Per isolate at most ONE kick is in flight; requests arriving meanwhile are
 *    coalesced into one follow-up tick (bounded by OUTBOX_KICK_MAX_ROUNDS).
 *  - Logs carry fixed categories and a duration only: no URL, token, tenant,
 *    customer text or response body.
 * Auth: the built-in SUPABASE_SERVICE_ROLE_KEY Bearer, which flowWorkerAuth.ts
 * already accepts (its rules are unchanged).
 */
export const OUTBOX_KICK_FLAG="FLOW_OUTBOX_IMMEDIATE_KICK";
/** Same client timeout as the cron job (flow_scheduler_vault_jobs.review.sql). */
export const OUTBOX_KICK_TIMEOUT_MS=15000;
/** One tick plus at most two coalesced follow-ups per in-flight chain. */
export const OUTBOX_KICK_MAX_ROUNDS=3;

export type KickWaitUntil=(promise:Promise<unknown>)=>void;
export type KickFetch=(url:string,init:{method:string;headers:Record<string,string>;body:string;
 signal?:AbortSignal})=>Promise<{status:number;body?:{cancel():Promise<void>}|null}>;
export type KickDeps={
 env:(key:string)=>string|undefined;
 fetch:KickFetch;
 waitUntil:KickWaitUntil|null|undefined;
 log?:(message:string,fields:Record<string,unknown>)=>void;
 timeoutMs?:number;
 now?:()=>number;
};
/** Synchronous scheduling decision returned to the caller (never an error). */
export type KickRequest="disabled"|"not_configured"|"no_background"|"coalesced"|"scheduled";
/** Outcome of one tick request (logged as a category only). */
export type KickOutcome="ok"|"rejected"|"http_error"|"timeout"|"network"|"unknown";

export function outboxKickEnabled(env:(key:string)=>string|undefined):boolean{
 try{return env(OUTBOX_KICK_FLAG)==="true";}catch{return false;}
}
/** https (or http for a local stack) origin of SUPABASE_URL + the worker path; anything else null. */
export function outboxWorkerUrl(base:string|undefined):string|null{
 if(typeof base!=="string"||!base)return null;
 try{
  const u=new URL(base);
  if(u.protocol!=="https:"&&u.protocol!=="http:")return null;
  if(u.username||u.password)return null;
  return u.origin+"/functions/v1/flow-outbox-worker";
 }catch{return null;}
}
function outcomeOfStatus(status:number):KickOutcome{
 if(status>=200&&status<300)return "ok";
 // 401/423 (auth, rollout gates OFF): nothing was processed; cron behaves the same.
 if(status===401||status===423)return "rejected";
 return "http_error";
}
function outcomeOfError(e:unknown):KickOutcome{
 try{
  const n=typeof e==="object"&&e!==null?(e as {name?:unknown}).name:undefined;
  if(n==="AbortError"||n==="TimeoutError")return "timeout";
  if(n==="TypeError")return "network";
 }catch{/* hostile error object */}
 return "unknown";
}
async function postTick(deps:KickDeps,url:string,key:string):Promise<KickOutcome>{
 try{
  const ms=deps.timeoutMs??OUTBOX_KICK_TIMEOUT_MS;
  const signal=typeof AbortSignal!=="undefined"&&typeof AbortSignal.timeout==="function"?
   AbortSignal.timeout(ms):undefined;
  const res=await deps.fetch(url,{method:"POST",
   headers:{authorization:"Bearer "+key,"content-type":"application/json"},
   body:JSON.stringify({mode:"tick"}),...(signal?{signal}:{})});
  // The body (tick counters) is not needed; release it without reading.
  try{await res.body?.cancel();}catch{/* ignore */}
  return outcomeOfStatus(Number(res.status));
 }catch(e){return outcomeOfError(e);}
}

export type OutboxKicker={request(deps:KickDeps):KickRequest};
/** Per-isolate coalescing kicker (state lives in this closure). */
export function createOutboxKicker():OutboxKicker{
 let running=false,again=false;
 return {request(deps:KickDeps):KickRequest{
  try{
   if(!outboxKickEnabled(deps.env))return "disabled";
   let key="",url:string|null=null;
   try{key=deps.env("SUPABASE_SERVICE_ROLE_KEY")??"";url=outboxWorkerUrl(deps.env("SUPABASE_URL"));}
   catch{return "not_configured";}
   if(!key||!url)return "not_configured";
   if(typeof deps.waitUntil!=="function")return "no_background";
   if(running){again=true;return "coalesced";}
   running=true;again=false;
   const log=(m:string,f:Record<string,unknown>)=>{try{(deps.log??((a,b)=>console.log(a,b)))(m,f);}catch{/* never throws */}};
   const now=()=>{try{return (deps.now??Date.now)();}catch{return 0;}};
   const target=url;
   const work=(async()=>{
    try{
     let rounds=0;
     do{
      again=false;rounds++;
      const started=now();
      const outcome=await postTick(deps,target,key);
      log("[outbox-kick] tick",{outcome,ms:Math.max(0,now()-started),round:rounds});
     }while(again&&rounds<OUTBOX_KICK_MAX_ROUNDS);
    }finally{running=false;again=false;}
   })().catch(()=>{/* unreachable: postTick never rejects; keep the promise non-rejecting */});
   try{deps.waitUntil(work);}
   catch{/* registrar refused: the detached promise still settles on its own; never awaited inline */}
   return "scheduled";
  }catch{
   return "disabled";
  }
 }};
}

const defaultKicker=createOutboxKicker();
/** Edge Runtime defaults, resolved lazily (importable outside Deno for tests). */
export function edgeKickDeps():KickDeps{
 const g=globalThis as {Deno?:{env?:{get(k:string):string|undefined}};
  EdgeRuntime?:{waitUntil?:(p:Promise<unknown>)=>void};fetch?:unknown};
 const edge=g.EdgeRuntime;
 return {
  env:k=>g.Deno?.env?.get(k),
  fetch:(url,init)=>(g.fetch as KickFetch)(url,init),
  waitUntil:edge&&typeof edge.waitUntil==="function"?p=>edge.waitUntil!(p):null
 };
}
/**
 * Fire-and-forget entry point for milan-api and flow-runtime-worker. Call ONLY
 * after the effects are committed. Never throws, never awaits the tick.
 */
export function requestOutboxKick(deps?:KickDeps):KickRequest{
 try{return defaultKicker.request(deps??edgeKickDeps());}catch{return "disabled";}
}
