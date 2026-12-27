/**
 * Honest-display tests: the palette names the missing ops requirement, while
 * availability / publish decisions stay byte-identical to origin/main.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {capabilityAvailability,missingOpsReason} from "../supabase/functions/flow-publication/capabilities.ts";
import {OPS_REQUIREMENT_NAMES,REASON_TEXT,blockGate,parseCapabilities} from "../src/flow/capabilityReasons.ts";
import {makeNode} from "../src/flow/model.ts";

const ACC="11111111-1111-4111-8111-111111111111";
const base={platform:"instagram" as const,tenantActive:true,accountActive:true,agentEnabled:true,autoReply:true,
 globalEnabled:true,tenantEnabled:true,productionApproved:true,testOnly:false,accountReady:true,activationReady:true,durableIngress:true,canaryMatched:true,
 operatorReleased:true,outboxEnabled:true,atomicDebitReady:true,encryptionConfigured:true,richButtons:true,scheduler:true,
 internalActions:true,mediaAllowed:true,aiStep:true,commentAutomation:true,multichannel:true};
const st=(i:any)=>parseCapabilities(ACC,{ok:true,platform:i.platform,capabilities:capabilityAvailability(i).capabilities})!;
const at=(kind:any,opts?:any)=>makeNode(kind,{x:0,y:0},opts).data;
const ADV=[()=>at("delay"),()=>at("randomizer"),()=>at("goto"),()=>at("question"),()=>at("action",{actionType:"tag"}),()=>at("action",{actionType:"ai"})];
const nm=(t:string)=>OPS_REQUIREMENT_NAMES.filter(n=>t.includes(n));

test("1. activationReady absent: every advanced step locks and the text names FLOW_DURABLE_ACTIVATION_READY",()=>{
 const s=st({...base,activationReady:false});
 for(const f of ADV){const g=blockGate(f(),s,ACC);assert.equal(g?.reason,"ops_activation_not_ready");assert.deepEqual(nm(g!.text),["FLOW_DURABLE_ACTIVATION_READY"]);}
 assert.equal(blockGate(at("message"),s,ACC),null,"basic text stays open");
});

test("2. every other real ops requirement absent still locks (fail closed) and names only itself",()=>{
 const cases:[string,string,string][]=[["durableIngress","ops_ingress_off","FLOW_DURABLE_INGRESS_ENABLED"],
  ["operatorReleased","ops_release_missing","FLOW_WORKERS_OPERATOR_RELEASE"],["outboxEnabled","ops_outbox_off","FLOW_OUTBOX_SEND_ENABLED"],
  ["atomicDebitReady","ops_atomic_off","FLOW_ATOMIC_CONSUME_READY"],["encryptionConfigured","ops_key_missing","FIELD_ENCRYPTION_KEY"],
  ["canaryMatched","ops_account_not_registered",""]];
 for(const [k,code,name] of cases){
  const s=st({...base,[k]:false});
  for(const f of ADV){const g=blockGate(f(),s,ACC);assert.equal(g?.reason,code,k);assert.deepEqual(nm(g!.text),name?[name]:[],k);}
  assert.equal(capabilityAvailability({...base,[k]:false}as any).canPublish.advanced,false,k);
 }
 assert.equal(missingOpsReason(base as any),"advanced_not_enabled","nothing missing: legacy fallback");
});

test("3. category A flag off: only its own message, not the generic ops one",()=>{
 const cases:[string,string,()=>any][]=[["scheduler","delay_not_enabled",()=>at("delay")],["internalActions","internal_actions_not_enabled",()=>at("action",{actionType:"tag"})],
  ["aiStep","ai_not_enabled",()=>at("action",{actionType:"ai"})],["richButtons","buttons_not_enabled",()=>at("question")]];
 for(const [k,code,f] of cases){
  const g=blockGate(f(),st({...base,[k]:false}),ACC);
  assert.equal(g?.reason,code,k);assert.deepEqual(nm(g!.text),[],k);
  for(const o of cases)if(o[0]!==k)assert.equal(blockGate(o[2](),st({...base,[k]:false}),ACC),null,k+" must not lock "+o[0]);
 }
 assert.equal(REASON_TEXT.delay_not_enabled.ar.includes("FLOW_"),false);
});

// Frozen from origin/main (0bfbf69) capabilities.ts over a stride-13 subset of 3 platforms x 2^19 inputs
// (the full 1,572,864-input grid gave an identical digest, c3ece790…846f, when proven before commit).
const FROZEN_STRIDE13="826d7316dc5b831a7939b3b5c2d8c658989e104977a79fcb12523a577412447c";
function digest(stride:number){
 const KEYS=["accountReady","globalEnabled","tenantEnabled","productionApproved","testOnly","activationReady","durableIngress","canaryMatched",
  "operatorReleased","outboxEnabled","atomicDebitReady","encryptionConfigured","richButtons","scheduler","internalActions","mediaAllowed","aiStep","commentAutomation","multichannel"];
 const PLAT=["instagram","facebook","whatsapp"] as const,h=createHash("sha256");let n=0;
 for(let idx=0;idx<PLAT.length*(1<<KEYS.length);idx+=stride){
  const m=Math.floor(idx/3),b=(k:number)=>((m>>k)&1)===1,ready=b(0);
  const inp:any={platform:PLAT[idx%3],tenantActive:ready,accountActive:ready,agentEnabled:ready,autoReply:ready};
  KEYS.slice(1).forEach((k,j)=>{inp[k]=b(j+1);});
  const r=capabilityAvailability(inp);
  h.update(Object.values(r.capabilities).map((e:any)=>e.available?"1":"0").join("")+(r.canPublish.basic?"1":"0")+(r.canPublish.advanced?"1":"0")+(r.canPublish.comments?"1":"0")+"|");n++;
 }
 return {n,hash:h.digest("hex")};
}
test("5+6. availability and canPublish (WhatsApp, Facebook, Instagram; publish decisions) are identical to origin/main",()=>{
 const d=digest(13);assert.equal(d.n,120990);assert.equal(d.hash,FROZEN_STRIDE13);
});
