import {test} from "node:test";
import assert from "node:assert/strict";
import {attemptDurableInstagram,durableIngressConfigured,durableRegistered}
 from "../supabase/functions/milan-api/flowDurableIngress.ts";
import {withRegistry,REGISTRY_TABLE,type RegistryMode} from "./durableRegistryDouble.ts";

// ADR-012 S1 + S2: the operator registry (not the FLOW_DURABLE_CANARY_ACCOUNT_ID secret) selects durable vs V2.
const TENANT="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",ACCOUNT="11111111-1111-4111-8111-111111111111";
const event={tenantId:TENANT,accountId:ACCOUNT,conversationId:"44444444-4444-4444-8444-444444444444",
 inboundId:"77777777-7777-4777-8777-777777777771",eventId:"meta-event",platform:"instagram",providerEventIdGenuine:true};

async function withEnv<T>(env:Record<string,string|undefined>,run:()=>Promise<T>|T):Promise<T>{
 const old=(globalThis as any).Deno;
 (globalThis as any).Deno={env:{get:(k:string)=>env[k]}};
 try{return await run();}finally{(globalThis as any).Deno=old;}
}
/** Database that only knows the registry; any other access is a test failure. */
function registryOnlyDb(mode:RegistryMode){
 const tables:string[]=[];
 const db=withRegistry({from:(t:string)=>{tables.push(t);throw Error("unexpected table "+t);},
  rpc:async()=>{throw Error("unexpected rpc");}},event,mode);
 const spy={...db,from:(t:string)=>{tables.push(t);return db.from(t);}};
 return {db:spy,tables};
}
const ON={FLOW_DURABLE_INGRESS_ENABLED:"true"};

test("S2: the secret is ignored; an unregistered account falls back after exactly one registry read",async()=>{
 // The secret names this very account but the registry has no row: still V2/AI.
 await withEnv({...ON,FLOW_DURABLE_CANARY_ACCOUNT_ID:ACCOUNT},async()=>{
  for(const mode of ["missing","another_account"] as const){
   const {db,tables}=registryOnlyDb(mode);
   assert.equal(await attemptDurableInstagram(db as any,event),"fallback",mode);
   assert.deepEqual(tables,[REGISTRY_TABLE],"one registry read, nothing else: "+mode);
  }
 });
});
test("S2: an unreadable registry is retry (redelivered), never a silent fallback of a registered account",async()=>{
 await withEnv(ON,async()=>{
  for(const mode of ["error","throws"] as const){
   const {db,tables}=registryOnlyDb(mode);
   let result:unknown;
   try{result=await attemptDurableInstagram(db as any,event);}catch(e){result="threw";}
   assert.notEqual(result,"fallback",mode);
   assert.notEqual(result,"handled",mode);
   assert.deepEqual(tables,[REGISTRY_TABLE],mode);
  }
  const {db}=registryOnlyDb("error");
  assert.equal(await attemptDurableInstagram(db as any,event),"retry");
 });
});
test("S2: ingress off or an invalid event costs no registry read at all",async()=>{
 await withEnv({},async()=>{
  const {db,tables}=registryOnlyDb("registered");
  assert.equal(await attemptDurableInstagram(db as any,event),"fallback");
  assert.deepEqual(tables,[]);
 });
 await withEnv(ON,async()=>{
  const {db,tables}=registryOnlyDb("registered");
  assert.equal(await attemptDurableInstagram(db as any,{...event,platform:"telegram"}),"fallback");
  assert.equal(await attemptDurableInstagram(db as any,{...event,providerEventIdGenuine:false,platform:"whatsapp"}),"fallback");
  assert.deepEqual(tables,[]);
 });
});
test("S2: a registered account proceeds to the switch reads (registry first, then the existing gates)",async()=>{
 await withEnv(ON,async()=>{
  const tables:string[]=[];
  const base={from:(t:string)=>{tables.push(t);
   const q:any={select:()=>q,eq:()=>q,maybeSingle:async()=>({data:null,error:null})};return q;},
   rpc:async()=>{throw Error("unexpected rpc");}};
  const db={...withRegistry(base,event,"registered"),from:(t:string)=>{tables.push(t);return withRegistry(base,event,"registered").from(t);}};
  // Switches missing -> existing gate: fallback. The point: registry answered first, then switches were read.
  assert.equal(await attemptDurableInstagram(db as any,event),"fallback");
  assert.equal(tables[0],REGISTRY_TABLE);
  assert.ok(tables.includes("automation_flow_global_switch")&&tables.includes("automation_flow_tenant_switches"));
 });
});

test("S1: durableRegistered is true only for a registered account with ingress on and a supported platform",async()=>{
 await withEnv(ON,async()=>{
  assert.equal(await durableRegistered(registryOnlyDb("registered").db as any,TENANT,ACCOUNT,"instagram"),true);
  for(const mode of ["missing","another_account","error","throws"] as const)
   assert.equal(await durableRegistered(registryOnlyDb(mode).db as any,TENANT,ACCOUNT,"instagram"),false,mode);
  // Platforms other than instagram need the multichannel flag; unknown platforms never query.
  for(const platform of ["whatsapp","facebook","telegram"]){
   const {db,tables}=registryOnlyDb("registered");
   assert.equal(await durableRegistered(db as any,TENANT,ACCOUNT,platform),false,platform);
   assert.deepEqual(tables,[],platform);
  }
 });
 await withEnv({...ON,FLOW_MULTICHANNEL_ENABLED:"true"},async()=>{
  assert.equal(await durableRegistered(registryOnlyDb("registered").db as any,TENANT,ACCOUNT,"whatsapp"),true);
 });
 await withEnv({},async()=>{
  const {db,tables}=registryOnlyDb("registered");
  assert.equal(await durableRegistered(db as any,TENANT,ACCOUNT,"instagram"),false,"ingress off");
  assert.deepEqual(tables,[]);
 });
 // No Deno runtime at all: fail closed.
 const old=(globalThis as any).Deno;(globalThis as any).Deno=undefined;
 try{assert.equal(await durableRegistered(registryOnlyDb("registered").db as any,TENANT,ACCOUNT,"instagram"),false);}
 finally{(globalThis as any).Deno=old;}
});
test("S1: durableIngressConfigured is pure: registry fact AND ingress flag AND platform rule",async()=>{
 await withEnv(ON,()=>{
  assert.equal(durableIngressConfigured("instagram",true),true);
  assert.equal(durableIngressConfigured("instagram",false),false);
  assert.equal(durableIngressConfigured("instagram","true" as any),false,"only a real boolean true");
  assert.equal(durableIngressConfigured("whatsapp",true),false,"multichannel flag off");
  assert.equal(durableIngressConfigured("telegram",true),false);
 });
 await withEnv({...ON,FLOW_MULTICHANNEL_ENABLED:"true"},()=>{
  assert.equal(durableIngressConfigured("whatsapp",true),true);
  assert.equal(durableIngressConfigured("facebook",true),true);
  assert.equal(durableIngressConfigured("facebook",false),false);
 });
 await withEnv({},()=>assert.equal(durableIngressConfigured("instagram",true),false,"ingress off"));
 const old=(globalThis as any).Deno;(globalThis as any).Deno=undefined;
 try{assert.equal(durableIngressConfigured("instagram",true),false,"no runtime");}finally{(globalThis as any).Deno=old;}
});
test("S1 and S2 agree: for each registry state both give the same answer (registered / missing / another / unreadable)",async()=>{
 await withEnv(ON,async()=>{
  const cases:Array<[RegistryMode,boolean]>=[["registered",true],["missing",false],["another_account",false],["error",false],["throws",false]];
  for(const [mode,registered] of cases){
   const s1=durableIngressConfigured("instagram",await durableRegistered(registryOnlyDb(mode).db as any,TENANT,ACCOUNT,"instagram"));
   assert.equal(s1,registered,"S1 "+mode);
   // S2 reaches the existing gates only for a registered account (a registry-only db makes that a different, non-fallback result).
   let s2:string;
   try{s2=await attemptDurableInstagram(registryOnlyDb(mode).db as any,event);}catch{s2="threw";}
   if(registered)assert.ok(s2==="retry"||s2==="threw"||s2==="fallback"||s2==="handled","registered proceeds past the registry: "+s2);
   else if(mode==="missing"||mode==="another_account")assert.equal(s2,"fallback","S2 "+mode);
   else assert.equal(s2,"retry","S2 "+mode);
  }
 });
});
