/** Model, validation, planner and the publish block for Google steps; existing kinds unaffected. */
import test from "node:test";
import assert from "node:assert/strict";
import {makeNode,edgeFor,outputs,validateDocument,importFlow} from "../src/flow/model.ts";
import {planRuntimeTransition,createRuntimeState} from "../src/flow/runtimePlan.ts";
import {toGoogleSpec,googleConfigProblem,emptyGoogleConfig,googleIdFrom} from "../src/flow/googleNode.ts";
import {nodeRequirements} from "../src/flow/requirements.ts";
import {executeGoogleOperation,makeApi} from "../supabase/functions/_shared/google/ops.ts";

const SHEET="S".repeat(44);
const cfg={...emptyGoogleConfig("sheets"),target:`https://docs.google.com/spreadsheets/d/${SHEET}/edit#gid=0`,sheet:"Orders",match:"phone={{response}}",resultPrefix:"order"};
function doc(google=cfg){
 const t=makeNode("trigger",{x:0,y:0}),g=makeNode("googleSheets",{x:0,y:1},{google}),ok=makeNode("message",{x:0,y:2},{text:"ok"}),bad=makeNode("message",{x:1,y:2},{text:"bad"});
 const e=(s:string,h:string,d:string)=>edgeFor({source:s,sourceHandle:h,target:d,targetHandle:"in"});
 return {doc:{version:3 as const,nodes:[t,g,ok,bad],edges:[e(t.id,"next",g.id),e(g.id,"success",ok.id),e(g.id,"error",bad.id)],flows:[]} as any,g,ok,bad};
}
const input=(extra={})=>({eventKey:"ev1",nowMs:1000,seed:1,...extra});

test("config: URL to id, per-operation validation, success/error ports",()=>{
 assert.equal(googleIdFrom(cfg.target),SHEET);
 assert.equal(googleConfigProblem("sheets",cfg),null);
 assert.ok(googleConfigProblem("sheets",{...cfg,match:"nonsense"}));
 assert.ok(googleConfigProblem("drive",{...emptyGoogleConfig("drive"),op:"content"}));
 assert.deepEqual(outputs(makeNode("googleDrive",{x:0,y:0})).map(o=>o.id),["success","error"]);
});
test("planner emits one google effect and waits; the worker accepts exactly that spec; results continue the flow",async()=>{
 const {doc:d,ok,bad}=doc();
 const start={...createRuntimeState(d,"f1",1),variables:{response:"0770"}};
 const p=planRuntimeTransition(d,start,input());
 assert.equal(p.state.status,"awaiting_effect");assert.equal(p.effects.length,1);
 const eff=p.effects[0] as any;assert.equal(eff.kind,"google");assert.equal(eff.spec.conditions[0].value,"0770");
 assert.deepEqual(planRuntimeTransition(d,p.state,input()).effects,[],"no duplicate effect while waiting");
 const api=makeApi((async()=>new Response(JSON.stringify({values:[["phone","status"],["0770","sent"]]}))) as typeof fetch,"t");
 const r=await executeGoogleOperation(eff.spec,{api,idempotencyKey:eff.idempotencyKey,resultPrefix:eff.resultPrefix});
 assert.ok(r.ok);if(!r.ok)return;
 const next=planRuntimeTransition(d,p.state,input({effectResult:{ok:true,variables:r.variables}}));
 assert.equal(next.state.variables.order_col_status,"sent");assert.equal((next.effects[0] as any).nodeId,ok.id);
 const failed=planRuntimeTransition(d,p.state,input({effectResult:{ok:false}}));
 assert.equal((failed.effects[0] as any).nodeId,bad.id);
});
test("an empty customer value never turns into a match-anything search; file ids never come from variables",()=>{
 assert.equal(toGoogleSpec("sheets",cfg,{}),null);
 const s=toGoogleSpec("drive",{...emptyGoogleConfig("drive"),op:"content",target:"{{response}}"},{response:"x".repeat(20)});
 assert.equal(s,null);
});
test("publishing stays blocked until the engine is wired; import keeps the config; other nodes untouched",()=>{
 const {doc:d,g}=doc();
 assert.ok(JSON.stringify(nodeRequirements(g.data as any)).includes("google_not_live_yet"));
 const back=importFlow(JSON.parse(JSON.stringify(d)))!;
 assert.ok(back);
 assert.equal((back.nodes.find((n:any)=>n.data.kind==="googleSheets") as any).data.google.sheet,"Orders");
 assert.ok(!("google" in back.nodes.find((n:any)=>n.data.kind==="message")!.data));
 assert.ok(validateDocument(back).every(i=>!String((i as any).message??i).includes("undefined")));
});
