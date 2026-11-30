// Advanced (durable) Flow rollout: FLOW_DURABLE_CANARY_ACCOUNT_ID is one account id (unchanged) OR a strict
// comma-separated allowlist (_shared/durableAccounts.ts). Tenant-aware rollout = this allowlist AND the
// operator-only SQL registry AND the switches AND the per-feature flags, all failing closed.
// Behavioural gates + a source pin that no raw single-account comparison is left in any Edge Function.
// Run: node --experimental-strip-types --test tests/flow-durable-accounts.test.ts
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync,readdirSync,statSync} from "node:fs";
import {join} from "node:path";
import {parseDurableAccountAllowlist,durableAccountAllowed,DURABLE_ACCOUNT_ALLOWLIST_MAX}
 from "../supabase/functions/_shared/durableAccounts.ts";
import {canDispatchOutbox} from "../supabase/functions/flow-outbox-worker/productionGate.ts";
import {canWakeDurableRun,type WakeEligibility} from "../supabase/functions/flow-runtime-worker/eligibility.ts";
import {durableIngressConfigured} from "../supabase/functions/milan-api/flowDurableIngress.ts";

const A="11111111-1111-4111-8111-111111111111",B="22222222-2222-4222-8222-222222222222",C="33333333-3333-4333-8333-333333333333";

test("one account id behaves exactly like the old equality gate",()=>{
 assert.equal(durableAccountAllowed(A,A),true);
 assert.equal(durableAccountAllowed(A,B),false);
 assert.equal(durableAccountAllowed(" "+A+" ",A),true); // surrounding whitespace is trimmed
 const L="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
 assert.equal(durableAccountAllowed(L,L),true);
 assert.equal(durableAccountAllowed(L,L.toUpperCase()),false); // exact, case-sensitive
});
test("a comma-separated allowlist admits exactly its members",()=>{
 const raw=[A,B].join(", ");
 assert.equal(durableAccountAllowed(raw,A),true);
 assert.equal(durableAccountAllowed(raw,B),true);
 assert.equal(durableAccountAllowed(raw,C),false);
 assert.deepEqual([...parseDurableAccountAllowlist(raw)!],[A,B]);
});
test("fail closed: missing, empty or ANY malformed entry invalidates the whole list",()=>{
 for(const raw of [undefined,null,"",", ",A+",",","+A,A+",,"+B,A+" "+B,A+";"+B,"*",A+",*",A+",b a d",42,{},[A]]){
  assert.equal(parseDurableAccountAllowlist(raw),null,JSON.stringify(raw));
  assert.equal(durableAccountAllowed(raw,A),false,JSON.stringify(raw));
 }
});
test("the account id being checked must be a non-empty string",()=>{
 for(const id of [undefined,null,"",0,{},[A]])assert.equal(durableAccountAllowed(A,id),false);
});
test("the allowlist ceiling covers the first-100-customer rollout (200 real account ids) and stays fail-closed above it",()=>{
 assert.equal(DURABLE_ACCOUNT_ALLOWLIST_MAX,200);
 const uuid=(i:number)=>`aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12,"0")}`;
 const list=Array.from({length:200},(_,i)=>uuid(i)).join(",");
 assert.ok(list.length<8000,"fits comfortably in one secret value");
 assert.equal(parseDurableAccountAllowlist(list)?.size,200);
 assert.equal(durableAccountAllowed(list,uuid(199)),true);
 assert.equal(durableAccountAllowed(list,uuid(200)),false,"an account outside the list is never admitted");
 assert.equal(parseDurableAccountAllowlist(list+","+uuid(200)),null,"201 entries invalidate the whole list");
});
test("the allowlist is bounded",()=>{
 const ok=Array.from({length:DURABLE_ACCOUNT_ALLOWLIST_MAX},(_,i)=>"acct-"+i).join(",");
 const tooMany=ok+",acct-extra";
 assert.notEqual(parseDurableAccountAllowlist(ok),null);
 assert.equal(parseDurableAccountAllowlist(tooMany),null);
 assert.equal(durableAccountAllowed(tooMany,"acct-0"),false,"an oversized list admits nobody");
});

/* ───────── gates that consume it ───────── */
const outbox={
 globalEnabled:true,tenantEnabled:true,testOnly:false,productionApproved:true,platform:"instagram",
 accountId:A,accountActive:true,agentEnabled:true,autoReply:true,
 tenantActive:true,credits:3,revisionActive:true,humanTakeover:false,registryRegistered:true,
} as const;
test("Outbox dispatch (ADR-012): the registry row decides, the allowlist secret is not read; all other gates still apply",()=>{
 assert.equal(canDispatchOutbox(outbox),true);
 assert.equal(canDispatchOutbox({...outbox,accountId:B}),true,"any registered account");
 assert.equal(canDispatchOutbox({...outbox,registryRegistered:false}),false,"no registry row");
 assert.equal(canDispatchOutbox({...outbox,registryRegistered:undefined}),false,"unreadable registry");
 assert.equal(canDispatchOutbox({...outbox,accountId:""}),false);
 for(const [k,v] of [["productionApproved",false],["tenantEnabled",false],["globalEnabled",false],["humanTakeover",true],["credits",0],["revisionActive",false]] as const)
  assert.equal(canDispatchOutbox({...outbox,[k]:v}),false,"still gated by "+k);
});
const now=Date.parse("2026-11-24T10:00:00Z");
const wake:WakeEligibility={
 runPlatform:"instagram",runStatus:"sleeping",runRevision:4,tenantActive:true,tenantSwitchEnabled:true,
 tenantTestOnly:false,tenantProductionApproved:true,globalEnabled:true,accountId:B,
 accountTenantMatches:true,accountActive:true,agentEnabled:true,autoReply:true,conversationTenantMatches:true,
 conversationAccountMatches:true,humanTransferred:false,humanAgentExpiresAt:null,humanPausedReason:null,
 activeRevision:4,revisionIsActive:true,registryRegistered:true,
};
test("scheduled wake (ADR-012): a registered account's sleeping run wakes; an unregistered one never",()=>{
 assert.equal(canWakeDurableRun(wake,now),true);
 assert.equal(canWakeDurableRun({...wake,registryRegistered:false},now),false);
 assert.equal(canWakeDurableRun({...wake,registryRegistered:undefined},now),false);
 assert.equal(canWakeDurableRun({...wake,tenantTestOnly:true,tenantProductionApproved:false,registryRegistered:false},now),false,"test mode needs the registry too");
 assert.equal(canWakeDurableRun({...wake,accountTenantMatches:false},now),false,"tenant/account binding still enforced");
 assert.equal(canWakeDurableRun({...wake,humanTransferred:true,humanPausedReason:"manual_takeover",humanAgentExpiresAt:"2026-11-24T11:00:00Z"},now),false);
});
function withEnv<T>(env:Record<string,string|undefined>,fn:()=>T):T{
 const g=globalThis as unknown as {Deno?:unknown};const prev=g.Deno;
 g.Deno={env:{get:(k:string)=>env[k]}};
 try{return fn();}finally{g.Deno=prev;}
}
test("ingress static gate (ADR-012): the registry fact, platform rule and master switch; the secret is ignored",()=>{
 const env={FLOW_DURABLE_INGRESS_ENABLED:"true",FLOW_DURABLE_CANARY_ACCOUNT_ID:[A,B].join(",")};
 withEnv(env,()=>{
  assert.equal(durableIngressConfigured("instagram",true),true);
  assert.equal(durableIngressConfigured("instagram",false),false,"in the secret but not registered");
  assert.equal(durableIngressConfigured("facebook",true),false,"multichannel flag OFF");
 });
 withEnv({...env,FLOW_MULTICHANNEL_ENABLED:"true"},()=>assert.equal(durableIngressConfigured("facebook",true),true));
 withEnv({...env,FLOW_DURABLE_INGRESS_ENABLED:"false"},()=>assert.equal(durableIngressConfigured("instagram",true),false,"master switch OFF = everyone OFF"));
 withEnv({FLOW_DURABLE_INGRESS_ENABLED:"true"},()=>assert.equal(durableIngressConfigured("instagram",true),true,"no secret needed"));
});

/* ───────── no raw single-account comparison left anywhere ───────── */
function walk(dir:string,out:string[]=[]):string[]{
 for(const n of readdirSync(dir)){
  const p=join(dir,n);
  if(statSync(p).isDirectory())walk(p,out);else if(p.endsWith(".ts"))out.push(p);
 }
 return out;
}
test("source pin (ADR-012 phase 2): no Edge Function reads the canary secret any more; the registry is the only account gate",()=>{
 const offenders:string[]=[];
 for(const file of walk("supabase/functions")){
  if(file.endsWith("_shared/durableAccounts.ts"))continue; // the retired helper itself (kept for rollback and its unit tests)
  const code=readFileSync(file,"utf8").replace(/\/\*[\s\S]*?\*\//g,"").replace(/^\s*\/\/.*$/gm,"");
  if(/FLOW_DURABLE_CANARY_ACCOUNT_ID|durableAccountAllowed|DURABLE_ACCOUNT_ALLOWLIST_ENV|parseDurableAccountAllowlist/.test(code))offenders.push(file);
 }
 assert.deepEqual(offenders,[]);
 // The same holds for the operator page: it no longer names the secret.
 assert.doesNotMatch(readFileSync("src/pages/AdminFlowProvisioning.tsx","utf8"),/FLOW_DURABLE_CANARY_ACCOUNT_ID/);
});
test("source pin: consumers read the registry through the shared helper (one implementation, no local copies)",()=>{
 for(const f of [
  "supabase/functions/milan-api/flowDurableIngress.ts","supabase/functions/milan-api/commentIngress.ts",
  "supabase/functions/milan-api/index.ts","supabase/functions/flow-publication/registryGate.ts",
  "supabase/functions/flow-publication/activeRuntimeStatus.ts","supabase/functions/flow-runtime-worker/index.ts",
  "supabase/functions/flow-internal-worker/internalEffects.ts","supabase/functions/flow-outbox-worker/index.ts",
 ])assert.match(readFileSync(f,"utf8"),/from "\.\.\/_shared\/durableRegistry\.ts"/,f);
});
