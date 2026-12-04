// FLOW_OUTBOX_IMMEDIATE_KICK: best-effort "process now" tick of flow-outbox-worker after a durable commit.
// Run: node --experimental-strip-types --test tests/flow-outbox-immediate-kick.test.ts
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createOutboxKicker,outboxKickEnabled,outboxWorkerUrl,requestOutboxKick,OUTBOX_KICK_FLAG,
 OUTBOX_KICK_MAX_ROUNDS,OUTBOX_KICK_TIMEOUT_MS,type KickDeps,type KickFetch} from "../supabase/functions/flow-outbox-worker/immediateKick.ts";
import {executeOnce} from "../supabase/functions/flow-outbox-worker/executeOnce.ts";

const KEY="service-role-secret-value";
const baseEnv:Record<string,string>={SUPABASE_URL:"https://proj.supabase.co",SUPABASE_SERVICE_ROLE_KEY:KEY,
 [OUTBOX_KICK_FLAG]:"true"};
type Call={url:string;init:Parameters<KickFetch>[1]};
function harness(over:Partial<KickDeps>&{envOver?:Record<string,string|undefined>}={}){
 const calls:Call[]=[];const registered:Promise<unknown>[]=[];const logs:[string,Record<string,unknown>][]=[];
 const env={...baseEnv,...(over.envOver??{})};
 const deps:KickDeps={
  env:k=>env[k],
  fetch:async(url,init)=>{calls.push({url,init});return {status:200,body:null};},
  waitUntil:p=>{registered.push(p);},
  log:(m,f)=>{logs.push([m,f]);},
  ...over
 };
 return {calls,registered,logs,deps,settle:()=>Promise.all(registered)};
}

test("flag OFF (missing, 'false', '1', 'TRUE', throwing reader): no call, nothing registered",async()=>{
 for(const v of [undefined,"false","1","TRUE"," true"]){
  const h=harness({envOver:{[OUTBOX_KICK_FLAG]:v}});
  assert.equal(createOutboxKicker().request(h.deps),"disabled");
  await h.settle();
  assert.equal(h.calls.length,0);assert.equal(h.registered.length,0);
 }
 assert.equal(outboxKickEnabled(()=>{throw new Error("x");}),false);
});

test("flag ON: exactly one POST {mode:tick} with the service-role Bearer to the outbox worker",async()=>{
 const h=harness();
 assert.equal(createOutboxKicker().request(h.deps),"scheduled");
 assert.equal(h.registered.length,1,"registered with waitUntil, not awaited inline");
 await h.settle();
 assert.equal(h.calls.length,1);
 const c=h.calls[0];
 assert.equal(c.url,"https://proj.supabase.co/functions/v1/flow-outbox-worker");
 assert.equal(c.init.method,"POST");
 assert.equal(c.init.headers.authorization,"Bearer "+KEY);
 assert.deepEqual(JSON.parse(c.init.body),{mode:"tick"});
 assert.ok(c.init.signal,"bounded by a timeout signal");
 assert.equal(OUTBOX_KICK_TIMEOUT_MS,15000);
});

test("logs carry categories only: never the key, URL or response body",async()=>{
 const h=harness({fetch:async()=>{throw new TypeError("boom "+KEY);}});
 createOutboxKicker().request(h.deps);await h.settle();
 const text=JSON.stringify(h.logs);
 assert.ok(!text.includes(KEY));assert.ok(!text.includes("supabase.co"));assert.ok(!text.includes("boom"));
 assert.deepEqual(h.logs.map(([,f])=>f.outcome),["network"]);
});

test("missing configuration or no background registrar: skipped, never run inline",async()=>{
 for(const envOver of [{SUPABASE_URL:undefined},{SUPABASE_SERVICE_ROLE_KEY:""},{SUPABASE_URL:"ftp://x"},
  {SUPABASE_URL:"https://u:p@x.co"},{SUPABASE_URL:"not a url"}]){
  const h=harness({envOver});
  assert.equal(createOutboxKicker().request(h.deps),"not_configured");
  await h.settle();assert.equal(h.calls.length,0);
 }
 const h=harness({waitUntil:null});
 assert.equal(createOutboxKicker().request(h.deps),"no_background");
 await new Promise(r=>setTimeout(r,5));
 assert.equal(h.calls.length,0,"no inline tick that could delay the webhook response");
 assert.equal(outboxWorkerUrl("https://proj.supabase.co/rest/v1/"),"https://proj.supabase.co/functions/v1/flow-outbox-worker");
});

test("kick failure never throws, returns synchronously and the caller's result is unchanged",async()=>{
 const failures:KickFetch[]=[
  async()=>{throw new TypeError("network");},
  async()=>{const e=new Error("t");e.name="TimeoutError";throw e;},
  async()=>({status:500,body:null}),
  async()=>({status:423,body:null}),
  ()=>{throw new Error("sync throw");},
 ];
 const outcomes:unknown[]=[];
 for(const f of failures){
  const h=harness({fetch:f,log:(_m,fl)=>outcomes.push(fl.outcome)});
  let threw=false,r:string="";
  try{r=createOutboxKicker().request(h.deps);}catch{threw=true;}
  assert.equal(threw,false);assert.equal(r,"scheduled");
  await assert.doesNotReject(h.settle());
 }
 assert.deepEqual(outcomes,["network","timeout","http_error","rejected","unknown"]);
 // A throwing registrar is swallowed too (work still settles on its own).
 const h=harness({waitUntil:()=>{throw new Error("no");}});
 assert.equal(createOutboxKicker().request(h.deps),"scheduled");
 await new Promise(r=>setTimeout(r,5));
 assert.equal(h.calls.length,1);
 // Entry point with hostile deps never throws.
 assert.doesNotThrow(()=>requestOutboxKick({env:()=>{throw new Error("x");}} as unknown as KickDeps));
});

test("coalescing: one tick in flight per isolate, follow-up requests become ONE more tick (bounded)",async()=>{
 const releases:(()=>void)[]=[];
 const h=harness({fetch:(url,init)=>new Promise(res=>{h.calls.push({url,init});releases.push(()=>res({status:200,body:null}));})});
 const k=createOutboxKicker();
 assert.equal(k.request(h.deps),"scheduled");
 for(let i=0;i<5;i++)assert.equal(k.request(h.deps),"coalesced");
 await new Promise(r=>setTimeout(r,1));
 assert.equal(h.calls.length,1,"no parallel ticks from one isolate");
 releases.shift()!();await new Promise(r=>setTimeout(r,1));
 assert.equal(h.calls.length,2,"five requests during the first tick -> one follow-up tick");
 releases.shift()!();await h.settle();
 assert.equal(h.calls.length,2);
 // Free again afterwards.
 assert.equal(k.request(h.deps),"scheduled");releases.shift()!();await h.settle();
 assert.equal(h.calls.length,3);
 // Sustained requests during every round are capped per chain.
 const h2=harness();let k2=createOutboxKicker();let n=0;
 h2.deps.fetch=async()=>{n++;k2.request(h2.deps);return {status:200,body:null};};
 k2.request(h2.deps);await h2.settle();
 assert.equal(n,OUTBOX_KICK_MAX_ROUNDS);
});

// In-memory double of flow_reserve_outbox_delivery: pending -> leased once (row lock + unique attempt).
test("concurrent kick tick + cron tick on the same effect: exactly one provider send",async()=>{
 const row={status:"pending"};const sends:string[]=[];
 const reserve=async()=>{await Promise.resolve();if(row.status!=="pending")return false;row.status="leased";return true;};
 const deps=(who:string)=>({
  reserve,
  send:async()=>{sends.push(who);await new Promise(r=>setTimeout(r,2));return "mid.1";},
  confirm:async()=>{row.status="charge_pending";return true;},
  persistAndBill:async()=>{row.status="settled";return true;}
 });
 const [a,b]=await Promise.all([executeOnce(deps("kick")),executeOnce(deps("cron"))]);
 assert.equal(sends.length,1);
 assert.deepEqual([a,b].sort(),["not_reserved","settled"]);
 assert.equal(row.status,"settled");
});

test("a failed kick leaves the effect pending for the cron tick: sent once, later",async()=>{
 const row={status:"pending"};const sends:number[]=[];
 const h=harness({fetch:async()=>{throw new TypeError("down");}});
 createOutboxKicker().request(h.deps);await h.settle();
 assert.equal(row.status,"pending","the kick writes nothing");
 const r=await executeOnce({reserve:async()=>{if(row.status!=="pending")return false;row.status="leased";return true;},
  send:async()=>{sends.push(1);return "mid.2";},confirm:async()=>{row.status="charge_pending";return true;},
  persistAndBill:async()=>{row.status="settled";return true;}});
 assert.equal(r,"settled");assert.equal(sends.length,1);
});

// ---- Through the real durable ingress entry point (attemptDurableInstagram) ----
const IDS={tenantId:"11111111-1111-4111-8111-111111111111",accountId:"22222222-2222-4222-8222-222222222222",
 conversationId:"33333333-3333-4333-8333-333333333333",inboundId:"44444444-4444-4444-8444-444444444444"};
const event={...IDS,eventId:"mid.kick-1",platform:"instagram",providerEventIdGenuine:true,text:"hi"};
/** Minimal tenant-scoped fake: registered test-mode account; the event's claim already exists (duplicate -> handled). */
function ingressDb(claimed:boolean,approved=true){
 const rows:Record<string,any>={
  automation_flow_canary_accounts:{data:{channel_account_id:IDS.accountId},error:null},
  automation_flow_global_switch:{data:{enabled:true},error:null},
  automation_flow_tenant_switches:{data:{enabled:true,test_only:true,production_approved:approved},error:null},
  automation_message_claims:{data:claimed?[{id:"c1"}]:[],error:null},
  messages:{data:[],error:null},
  automation_flow_runs:{data:[],error:null},
 };
 const q=(t:string)=>{const b:any={select:()=>b,eq:()=>b,in:()=>b,order:()=>b,neq:()=>b,is:()=>b,gte:()=>b,
  limit:async()=>rows[t]??{data:[],error:null},maybeSingle:async()=>rows[t]??{data:null,error:null},
  single:async()=>rows[t]??{data:null,error:null}};return b;};
 return {from:(t:string)=>q(t),rpc:async()=>({data:null,error:{code:"XX000"}})};
}
async function withEdge(envOver:Record<string,string|undefined>,fetchImpl:KickFetch,fn:(st:{calls:number;registered:Promise<unknown>[]})=>Promise<void>){
 const g=globalThis as any;const old={Deno:g.Deno,EdgeRuntime:g.EdgeRuntime,fetch:g.fetch};
 const env:Record<string,string|undefined>={...baseEnv,FLOW_DURABLE_INGRESS_ENABLED:"true",...envOver};
 const st={calls:0,registered:[] as Promise<unknown>[]};
 g.Deno={env:{get:(k:string)=>env[k]}};
 g.EdgeRuntime={waitUntil:(p:Promise<unknown>)=>{st.registered.push(p);}};
 g.fetch=async(u:string,i:any)=>{st.calls++;return fetchImpl(u,i);};
 const origLog=console.log;console.log=()=>{};
 try{await fn(st);await Promise.all(st.registered);}
 finally{console.log=origLog;g.Deno=old.Deno;g.EdgeRuntime=old.EdgeRuntime;g.fetch=old.fetch;}
}
const {attemptDurableInstagram}=await import("../supabase/functions/milan-api/flowDurableIngress.ts");

test("ingress: flag OFF -> handled result, no kick request",async()=>{
 await withEdge({[OUTBOX_KICK_FLAG]:undefined},async()=>({status:200,body:null}),async st=>{
  assert.equal(await attemptDurableInstagram(ingressDb(true) as any,event as any),"handled");
  assert.equal(st.calls,0);assert.equal(st.registered.length,0);
 });
});
test("ingress: flag ON + handled -> exactly one background tick request; fallback -> none",async()=>{
 await withEdge({},async()=>({status:200,body:null}),async st=>{
  assert.equal(await attemptDurableInstagram(ingressDb(true) as any,event as any),"handled");
  assert.equal(st.registered.length,1);
  await Promise.all(st.registered);assert.equal(st.calls,1);
  // Not owned by the durable path (tenant not production-approved): fallback, no kick.
  const r=await attemptDurableInstagram(ingressDb(false,false) as any,{...event,eventId:"mid.kick-2"} as any);
  assert.equal(r,"fallback");
  await Promise.all(st.registered);assert.equal(st.calls,1);
 });
});
test("ingress: a failing kick (network / 500 / sync throw) never changes the handled result",async()=>{
 for(const f of [async()=>{throw new TypeError("down");},async()=>({status:500,body:null}),
  ()=>{throw new Error("sync");}] as KickFetch[]){
  await withEdge({},f,async st=>{
   assert.equal(await attemptDurableInstagram(ingressDb(true) as any,event as any),"handled");
   await assert.doesNotReject(Promise.all(st.registered));
   assert.equal(st.calls,1);
  });
 }
 // No EdgeRuntime.waitUntil: skipped (never inline), result unchanged.
 await withEdge({},async()=>({status:200,body:null}),async st=>{
  (globalThis as any).EdgeRuntime=undefined;
  assert.equal(await attemptDurableInstagram(ingressDb(true) as any,event as any),"handled");
  assert.equal(st.calls,0);
 });
});

test("wiring: durable ingress kicks only after a handled result, never awaited; runtime worker only after commits",()=>{
 const api=readFileSync(new URL("../supabase/functions/milan-api/index.ts",import.meta.url),"utf8");
 assert.ok(!api.includes("requestOutboxKick"),"the webhook handler itself is unchanged");
 const ing=readFileSync(new URL("../supabase/functions/milan-api/flowDurableIngress.ts",import.meta.url),"utf8");
 assert.match(ing,/import \{requestOutboxKick\} from "\.\.\/flow-outbox-worker\/immediateKick\.ts";/);
 assert.match(ing,/const result=await durableIngressOnce\(db,event\);\n[\s\S]{0,700}?if\(result==="handled"\)\{try\{requestOutboxKick\(\);\}catch\{\/\* latency only \*\/\}\}\n return result;\n\}/);
 assert.equal((ing.match(/requestOutboxKick\(/g)??[]).length,1);
 assert.ok(!/await\s+requestOutboxKick/.test(ing),"never awaited");
 const rt=readFileSync(new URL("../supabase/functions/flow-runtime-worker/index.ts",import.meta.url),"utf8");
 assert.match(rt,/if\(committed>0\)\{try\{requestOutboxKick\(\);\}catch\{\/\* latency only \*\/\}\}/);
 assert.ok(rt.indexOf("requestOutboxKick();")>rt.lastIndexOf("committed++"));
 assert.ok(!/await\s+requestOutboxKick/.test(rt));
 // The worker itself is unchanged: same auth rule, tick mode only, no kick from inside the worker.
 const ow=readFileSync(new URL("../supabase/functions/flow-outbox-worker/index.ts",import.meta.url),"utf8");
 assert.ok(!ow.includes("requestOutboxKick"));
 assert.match(ow,/mode!=="tick"/);
});
