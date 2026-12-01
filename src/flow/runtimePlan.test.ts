import { test } from "node:test";
import assert from "node:assert/strict";
import { edgeFor, makeNode } from "./model.ts";
import type { FlowDocument, FlowNode } from "./model.ts";
import {
  createRuntimeState, planRuntimeTransition, MAX_RUNTIME_STEPS,
  MAX_TRANSITIONS_PER_TICK,
} from "./runtimePlan.ts";

const input = { eventKey: "verified-provider-event-123", nowMs: 1750000000000, seed: 123 };
function doc(nodes: FlowNode[], wires: Array<[FlowNode,string,FlowNode]>): FlowDocument {
  return { version: 3, name: "test", nodes, edges: wires.map(([a,port,b]) =>
    edgeFor({source:a.id,sourceHandle:port,target:b.id,targetHandle:"in"})) };
}
function trigger() { return makeNode("trigger",{x:0,y:0},{triggerMode:"message"}); }

test("plans but never sends a real message and preserves input state/document",()=>{
  const t=trigger(), m=makeNode("message",{x:0,y:100},{text:"Hi",options:[]});
  const flow=doc([t,m],[[t,"next",m]]);
  const original=JSON.stringify(flow), state=createRuntimeState(flow,"flow1",2);
  const result=planRuntimeTransition(flow,state,input);
  assert.equal(result.state.status,"completed");
  assert.equal(result.effects[0].kind,"message");
  assert.equal(result.effects[0].idempotencyKey,
    planRuntimeTransition(flow,state,input).effects[0].idempotencyKey);
  assert.equal(JSON.stringify(state),JSON.stringify(createRuntimeState(flow,"flow1",2)));
  assert.equal(JSON.stringify(flow),original);
});
test("requires explicit input and validates email before advancing",()=>{
  const t=trigger(),q=makeNode("question",{x:0,y:80},{text:"Email?",inputMode:"email",inputField:"email"});
  const msg=makeNode("message",{x:0,y:200},{text:"Thank you",options:[]});
  const flow=doc([t,q,msg],[[t,"next",q],[q,"valid",msg]]);
  const start=planRuntimeTransition(flow,createRuntimeState(flow,"a",1),input);
  assert.equal(start.state.status,"awaiting_input");
  assert.equal(start.effects[0].kind,"question");
  const invalid=planRuntimeTransition(flow,start.state,{...input,answer:"nope"});
  assert.equal(invalid.state.status,"awaiting_input");
  assert.equal(invalid.effects.length,0);
  const valid=planRuntimeTransition(flow,start.state,{...input,eventKey:"reply-1",answer:"a@example.com"});
  assert.equal(valid.state.variables.email,"a@example.com");
  assert.equal(valid.effects[0].kind,"message");
  assert.equal(valid.state.status,"completed");
});
test("question buttons route only supported step actions",()=>{
  const t=trigger(),q=makeNode("question",{x:0,y:80},{
    text:"Choose",inputMode:"buttons",options:[{id:"a",label:"A"},{id:"b",label:"B"}]
  });
  const a=makeNode("message",{x:0,y:250},{text:"A selected",options:[]});
  const b=makeNode("message",{x:200,y:250},{text:"B selected",options:[]});
  const flow=doc([t,q,a,b],[[t,"next",q],[q,"a",a],[q,"b",b]]);
  const ask=planRuntimeTransition(flow,createRuntimeState(flow,"f",1),input);
  assert.equal(ask.state.status,"awaiting_input");
  const reply=planRuntimeTransition(flow,ask.state,{...input,eventKey:"reply",answer:"B"});
  assert.equal(reply.effects[0].kind,"message");
  assert.equal((reply.effects[0] as {text:string}).text,"B selected");
});
test("delay uses persisted wake time and cannot emit twice before due",()=>{
  const t=trigger(),d=makeNode("delay",{x:0,y:70},{delayValue:2,delayUnit:"minutes"});
  const m=makeNode("message",{x:0,y:200},{text:"Due",options:[]});
  const flow=doc([t,d,m],[[t,"next",d],[d,"next",m]]);
  const scheduled=planRuntimeTransition(flow,createRuntimeState(flow,"f",1),input);
  assert.equal(scheduled.state.status,"sleeping");
  assert.equal(scheduled.effects[0].kind,"delay");
  const early=planRuntimeTransition(flow,scheduled.state,{...input,nowMs:input.nowMs+119999});
  assert.equal(early.state.status,"sleeping");
  assert.equal(early.effects.length,0);
  const due=planRuntimeTransition(flow,scheduled.state,{...input,nowMs:input.nowMs+120000,eventKey:"scheduled-wakeup"});
  assert.equal(due.state.status,"completed");
  assert.equal(due.effects[0].kind,"message");
});
test("untrusted external request is blocked with zero outbound effects",()=>{
  const t=trigger(),n=makeNode("request",{x:0,y:100},{
    requestUrl:"https://example.com"
  });
  const flow=doc([t,n],[[t,"next",n]]);
  const plan=planRuntimeTransition(flow,createRuntimeState(flow,"f",1),input);
  assert.equal(plan.state.status,"blocked");
  assert.equal(plan.effects.length,0);
});
test("AI action only plans an empty trusted-knowledge effect, never fabricates text",()=>{
  const t=trigger(),n=makeNode("action",{x:0,y:100},{actionType:"ai"});
  const flow=doc([t,n],[[t,"next",n]]);
  const plan=planRuntimeTransition(flow,createRuntimeState(flow,"f",1),input);
  assert.equal(plan.state.status,"completed");
  assert.equal(plan.effects.length,1);
  assert.equal(plan.effects[0].kind,"message");
  assert.equal((plan.effects[0] as {source?:string}).source,"knowledge_ai");
  assert.equal((plan.effects[0] as {text?:string}).text,"");
});
test("handoff is a single declared effect and stops the AI/automation path",()=>{
  const t=trigger(),n=makeNode("action",{x:0,y:100},{actionType:"handoff"});
  const flow=doc([t,n],[[t,"next",n]]);
  const state=planRuntimeTransition(flow,createRuntimeState(flow,"f",1),input);
  assert.equal(state.state.status,"handoff");
  assert.deepEqual(state.effects.map(x=>x.kind),["handoff"]);
  assert.deepEqual(planRuntimeTransition(flow,state.state,input).effects,[]);
});
test("cyclic goto and invalid input cannot cause an unbounded execution request",()=>{
  const t=trigger(),goto=makeNode("goto",{x:0,y:100},{});
  goto.data.gotoNode=goto.id;
  const flow=doc([t,goto],[[t,"next",goto]]);
  const result=planRuntimeTransition(flow,createRuntimeState(flow,"f",1),input);
  assert.equal(result.state.status,"blocked");
  assert.match(result.error||"",/too many synchronous transitions/);
  assert.ok(result.state.stepCount<=MAX_TRANSITIONS_PER_TICK);
  assert.equal(MAX_RUNTIME_STEPS,150);
  const invalid=planRuntimeTransition(flow,createRuntimeState(flow,"f",1),{...input,eventKey:""});
  assert.equal(invalid.state.status,"blocked");
});
test("missing published revision and malformed state are rejected",()=>{
  const t=trigger(), flow=doc([t],[]);
  assert.throws(()=>createRuntimeState(flow,"f",0),/invalid published/);
  const state=createRuntimeState(flow,"f",1);
  assert.equal(planRuntimeTransition(flow,{...state,stepCount:-1},input).state.status,"blocked");
});

test("set_field updates bounded runtime state before a condition without any external effect",()=>{
  const start=trigger();
  const action=makeNode("action",{x:0,y:80},{actionType:"set_field",actionValue:"order_state=paid"});
  const condition=makeNode("condition",{x:0,y:160},{
    conditionField:"order_state",operator:"equals",conditionValue:"paid"
  });
  const yes=makeNode("message",{x:0,y:250},{text:"Order paid",options:[]});
  const no=makeNode("message",{x:200,y:250},{text:"Order unpaid",options:[]});
  const flow=doc([start,action,condition,yes,no],[
    [start,"next",action],[action,"next",condition],
    [condition,"yes",yes],[condition,"no",no]
  ]);
  const before=JSON.stringify(flow);
  const result=planRuntimeTransition(flow,createRuntimeState(flow,"f",1),input);
  assert.equal(result.state.status,"completed");
  assert.equal(result.state.variables.order_state,"paid");
  assert.equal(result.effects.length,1);
  assert.equal(result.effects[0].kind,"message");
  assert.equal((result.effects[0] as {text:string}).text,"Order paid");
  assert.equal(JSON.stringify(flow),before);
});

test("set_field rejects unsafe names and storage overflows",()=>{
  for(const assignment of ["__proto__=evil","bad-key=value","missingEquals",
    "name="+("x".repeat(501))]){
    const t=trigger(),action=makeNode("action",{x:0,y:80},{
      actionType:"set_field",actionValue:assignment
    });
    const flow=doc([t,action],[[t,"next",action]]);
    const result=planRuntimeTransition(flow,createRuntimeState(flow,"f",1),input);
    assert.equal(result.state.status,"blocked",assignment);
    assert.equal(result.effects.length,0);
  }
  const t=trigger(),action=makeNode("action",{x:0,y:80},{
    actionType:"set_field",actionValue:"fresh=some value"
  });
  const flow=doc([t,action],[[t,"next",action]]);
  const state=createRuntimeState(flow,"f",1);
  state.variables.extra="x".repeat(32760);
  const result=planRuntimeTransition(flow,state,input);
  assert.equal(result.state.status,"blocked");
  assert.equal(result.effects.length,0);
  assert.equal(result.state.variables.fresh,undefined);
});

// ---- Text + image message nodes (message_image effects; sending gated server-side).
const IMG="https://abcd1234.supabase.co/storage/v1/object/public/flow-media/u1/0f8c2b1e-1111-4222-8333-444455556666.webp";
function imageNode(blocks:unknown[],over:Record<string,unknown>={}){
  return makeNode("message",{x:0,y:0},{text:"Our product",options:[],contentBlocks:blocks as never,...over});
}
test("text+image message plans node text, then blocks in order as message / message_image, then proceeds",()=>{
  const t=trigger(),pic=imageNode([{id:"b1",type:"image",url:IMG},{id:"b2",type:"text",text:" Only today "},
    {id:"b3",type:"image",url:IMG}]),after=makeNode("message",{x:0,y:0},{text:"Thanks",options:[]});
  const flow=doc([t,pic,after],[[t,"next",pic],[pic,"next",after]]);
  const before=JSON.stringify(flow);
  const plan=planRuntimeTransition(flow,createRuntimeState(flow,"f",1),input);
  assert.equal(plan.error,undefined);
  assert.equal(plan.state.status,"ready");assert.equal(plan.state.nodeId,after.id);
  assert.deepEqual(plan.effects.map(e=>[e.kind,"text" in e?e.text:"url" in e?e.url:""]),
    [["message","Our product"],["message_image",IMG],["message","Only today"],["message_image",IMG]]);
  assert.equal(new Set(plan.effects.map(e=>e.idempotencyKey)).size,4,"distinct idempotency keys");
  assert.deepEqual(JSON.parse(plan.effects[0].idempotencyKey),["f",1,input.eventKey,2,pic.id],"node text keeps the plain-message key");
  assert.deepEqual(JSON.parse(plan.effects[1].idempotencyKey),["f",1,input.eventKey,2,pic.id,0]);
  for(const e of plan.effects)assert.equal(e.nodeId,pic.id);
  assert.equal(JSON.stringify(flow),before,"document not mutated");
});
test("image message refuses every other rich shape exactly like before; question nodes unchanged",()=>{
  const run=(n:FlowNode)=>{const t=trigger();const f=doc([t,n],[[t,"next",n]]);
    return planRuntimeTransition(f,createRuntimeState(f,"f",1),input);};
  const rich="rich message requires a verified sender";
  for(const [label,n,err] of [
    ["legacy d.image",imageNode([{id:"b",type:"image",url:IMG}],{image:IMG}),rich],
    ["legacy d.image only",makeNode("message",{x:0,y:0},{text:"x",image:IMG,options:[]}),rich],
    ["pdf block",imageNode([{id:"b",type:"pdf",url:IMG},{id:"c",type:"image",url:IMG}]),rich],
    ["collection block",imageNode([{id:"b",type:"collection",field:"x"},{id:"c",type:"image",url:IMG}]),rich],
    ["inline delay block",imageNode([{id:"b",type:"delay",seconds:3},{id:"c",type:"image",url:IMG}]),rich],
    ["text blocks without an image",imageNode([{id:"b",type:"text",text:"hi"}]),rich],
    ["buttons on an image message",imageNode([{id:"b",type:"image",url:IMG}],{options:[{id:"o",label:"Yes"}]}),rich],
    ["blank node text",imageNode([{id:"b",type:"image",url:IMG}],{text:"  "}),"empty message"],
    ["blank text block",imageNode([{id:"b",type:"text",text:" "},{id:"c",type:"image",url:IMG}]),"empty message block"],
    ["http image",imageNode([{id:"b",type:"image",url:IMG.replace("https:","http:")}]),"image block URL is not an allowed https flow-media URL"],
    ["data: image",imageNode([{id:"b",type:"image",url:"data:image/png;base64,AAAA"}]),"image block URL is not an allowed https flow-media URL"],
    ["other bucket",imageNode([{id:"b",type:"image",url:"https://abcd1234.supabase.co/storage/v1/object/public/avatars/a.webp"}]),"image block URL is not an allowed https flow-media URL"],
    ["traversal",imageNode([{id:"b",type:"image",url:"https://abcd1234.supabase.co/storage/v1/object/public/flow-media/u1/%2e%2e/x.webp"}]),"image block URL is not an allowed https flow-media URL"],
    ["query string",imageNode([{id:"b",type:"image",url:IMG+"?x=1"}]),"image block URL is not an allowed https flow-media URL"],
    ["missing url",imageNode([{id:"b",type:"image"}]),"image block URL is not an allowed https flow-media URL"],
    ["six effects",imageNode(Array.from({length:5},(_,i)=>({id:"b"+i,type:"image",url:IMG}))),"rich message exceeds 5 effects"]
  ] as Array<[string,FlowNode,string]>){
    const p=run(n);
    assert.equal(p.error,err,label);assert.deepEqual(p.effects,[],label);assert.equal(p.state.status,"blocked",label);
  }
  // Exactly five effects (node text + 4 blocks) are fine.
  assert.equal(run(imageNode(Array.from({length:4},(_,i)=>({id:"b"+i,type:"image",url:IMG})))).effects.length,5);
  // Typed questions keep refusing any content block (image cards are button questions only).
  const q=makeNode("question",{x:0,y:0},{text:"?",inputMode:"email",inputField:"email",contentBlocks:[{id:"b",type:"image",url:IMG}] as never});
  assert.equal(run(q).error,"rich question is not supported: rich_question_typed");
});

// ---------------------------------------------------------------- image card question
const cardQ=(over:Record<string,unknown>={})=>makeNode("question",{x:0,y:0},{text:"Pick one",inputMode:"buttons",
  options:[{id:"a",label:"A"},{id:"b",label:"B"}],contentBlocks:[{id:"i",type:"image",url:IMG}],...over} as never);
function cardFlow(q:FlowNode){
  const t=trigger(),a=makeNode("message",{x:0,y:200},{text:"chose A"}),b=makeNode("message",{x:0,y:200},{text:"chose B"});
  const ids=q.data.options.map(o=>o.id);
  const targets=[a,b];
  return {f:doc([t,q,a,b],[[t,"next",q],...ids.slice(0,2).map((id,i)=>[q,id,targets[i]] as [FlowNode,string,FlowNode])]),a,b};
}
test("image card question: ONE question effect with imageUrl, run waits exactly like a button question",()=>{
  const q=cardQ();const {f}=cardFlow(q);
  const p=planRuntimeTransition(f,createRuntimeState(f,"f",1),input);
  assert.equal(p.error,undefined);
  assert.equal(p.state.status,"awaiting_input");
  assert.equal(p.state.nodeId,q.id);
  assert.equal(p.effects.length,1);
  const e=p.effects[0];
  assert.equal(e.kind,"question");
  assert.deepEqual(e,{kind:"question",idempotencyKey:e.idempotencyKey,nodeId:q.id,text:"Pick one",inputMode:"buttons",
    choices:["A","B"],choiceIds:["a","b"],imageUrl:IMG});
  // Tap -> own branch.
  const tap=planRuntimeTransition(f,p.state,{...input,eventKey:"tap-1",answer:"b"});
  assert.equal(tap.error,undefined);
  assert.equal(tap.effects[0].kind,"message");
  assert.equal((tap.effects[0] as {text:string}).text,"chose B");
  // A plain button question keeps its exact previous effect (no imageUrl key at all).
  const plain=makeNode("question",{x:0,y:0},{text:"Pick one",inputMode:"buttons",options:[{id:"a",label:"A"},{id:"b",label:"B"}]});
  const pf=cardFlow(plain).f;
  const pe=planRuntimeTransition(pf,createRuntimeState(pf,"f",1),input).effects[0];
  assert.equal("imageUrl" in pe,false);
});
test("image card question: every unsupported rich shape is refused with a specific reason",()=>{
  const run=(q:FlowNode)=>{const {f}=cardFlow(q);return planRuntimeTransition(f,createRuntimeState(f,"f",1),input);};
  const four=[1,2,3,4].map(i=>({id:"o"+i,label:"L"+i}));
  for(const [label,q,reason] of [
    ["typed",cardQ({inputMode:"text",inputField:"name",options:[]}),"rich_question_typed"],
    ["legacy image",cardQ({image:IMG,contentBlocks:[]}),"rich_question_legacy_image"],
    ["legacy + block",cardQ({image:IMG}),"rich_question_legacy_image"],
    ["two images",cardQ({contentBlocks:[{id:"i",type:"image",url:IMG},{id:"j",type:"image",url:IMG}]}),"rich_question_image_count"],
    ["text block",cardQ({contentBlocks:[{id:"t",type:"text",text:"x"},{id:"i",type:"image",url:IMG}]}),"rich_question_blocks"],
    ["pdf",cardQ({contentBlocks:[{id:"p",type:"pdf",url:IMG}]}),"rich_question_blocks"],
    ["delay block",cardQ({contentBlocks:[{id:"d",type:"delay",seconds:3}]}),"rich_question_blocks"],
    ["http image",cardQ({contentBlocks:[{id:"i",type:"image",url:IMG.replace("https:","http:")}]}),"rich_question_image_url"],
    ["query image",cardQ({contentBlocks:[{id:"i",type:"image",url:IMG+"?x=1"}]}),"rich_question_image_url"],
    ["data image",cardQ({contentBlocks:[{id:"i",type:"image",url:"data:image/png;base64,AAAA"}]}),"rich_question_image_url"],
    ["four buttons",cardQ({options:four}),"rich_question_too_many_buttons"],
    ["website button",cardQ({options:[{id:"a",label:"A",action:"website",url:"https://a.example"}]}),"rich_question_button_invalid"],
    ["long label",cardQ({options:[{id:"a",label:"x".repeat(21)}]}),"rich_question_button_invalid"],
    ["long title",cardQ({text:"x".repeat(81)}),"rich_question_title_too_long"],
    ["blank text",cardQ({text:"  "}),"rich_question_text_invalid"],
  ] as Array<[string,FlowNode,string]>){
    const p=run(q);
    assert.equal(p.error,"rich question is not supported: "+reason,label);
    assert.deepEqual(p.effects,[],label);
    assert.equal(p.state.status,"blocked",label);
  }
  // Exactly 80 code points (Arabic) and 3 buttons are fine.
  const ok=run(cardQ({text:"س".repeat(80),options:[1,2,3].map(i=>({id:"o"+i,label:"L"+i}))}));
  assert.equal(ok.error,undefined);
  assert.equal(ok.effects.length,1);
});
