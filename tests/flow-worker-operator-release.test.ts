import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const source=(name:string)=>readFileSync(
 "supabase/functions/"+name+"/index.ts","utf8");

test("durable wake Cron requires distinct operator release after authentication, before leasing",()=>{
 const code=source("flow-runtime-worker");
 const auth=code.indexOf("acceptsFlowWorkerBearer(authorization,service,cronKey)");
 const gate=code.indexOf('!workersReleased(k=>Deno.env.get(k))');
 const existing=code.indexOf('Deno.env.get("FLOW_DURABLE_SCHEDULER_ENABLED")!=="true"');
 const db=code.indexOf("const sb=createClient(base,service)");
 const lease=code.indexOf('sb.rpc("flow_lease_due_runs"');
 assert(auth>0 && gate>auth && existing>gate && db>existing && lease>db);
 assert.match(code,/return answer\("worker rollout not approved",423\)/);
});

test("outbox Cron requires same distinct operator release before any DB or provider send",()=>{
 const code=source("flow-outbox-worker");
 const auth=code.indexOf("acceptsFlowWorkerBearer(req.headers.get");
 const gate=code.indexOf('!workersReleased(env)');
 const existing=code.indexOf('env("FLOW_OUTBOX_SEND_ENABLED")!=="true"');
 const db=code.indexOf("const sb=createClient(base,secret");
 // Text and image sends share one executeOnce `send` (image-send commit),
 // wrapped by the T6-S4 captureFailure (a pure promise wrapper that only
 // records the failure and rethrows; it issues no DB or provider call).
 const send=code.indexOf("send:()=>captureFailure(failure,imageUrl!==undefined,imageUrl===undefined?sendProviderMessage({");
 assert(auth>0 && gate>auth && existing>gate && db>existing && send>db);
 // EVERY provider call and EVERY DB client/query comes after the gate: no
 // sendProviderMessage( call, createClient( or sb. use precedes it.
 const all=(re:RegExp)=>[...code.matchAll(re)].map(m=>m.index!);
 const sends=all(/sendProviderMessage\(/g);
 assert.equal(sends.length,2,"exactly the text and the image call");
 assert(sends.every(i=>i>db));
 assert(all(/createClient\(/g).every(i=>i===db+"const sb=".length));
 assert(all(/\bsb\./g).every(i=>i>db));
 assert.match(code,/return blocked\(\);/);
});

test("default-off operator release cannot be bypassed by an unrelated worker switch",()=>{
 for(const name of ["flow-runtime-worker","flow-outbox-worker"]){
  const code=source(name);
  // the gate is called exactly once per worker; its definition lives in ONE shared helper
  assert.equal((code.match(/workersReleased\(/g)??[]).length,1);
  assert.equal((code.match(/FLOW_WORKERS_OPERATOR_RELEASE|production-canary-approved/g)??[]).length,0);
 }
 const helper=readFileSync("supabase/functions/_shared/workerRelease.ts","utf8").replace(/\/\*[\s\S]*?\*\//g,"");
 assert.equal((helper.match(/FLOW_WORKERS_OPERATOR_RELEASE/g)??[]).length,1);
 assert.equal((helper.match(/production-canary-approved/g)??[]).length,1);
});
