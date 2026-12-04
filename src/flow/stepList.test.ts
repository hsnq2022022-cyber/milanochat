import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStepTree, flattenStepTree, portLabel, stepPorts, stepSummary } from "./stepList.ts";
import type { StepItem, StepRow } from "./stepList.ts";
import { edgeFor, exampleFlow, makeNode } from "./model.ts";
import type { FlowDocument, FlowNode } from "./model.ts";

const link=(a:FlowNode,port:string,b:FlowNode)=>edgeFor({source:a.id,sourceHandle:port,target:b.id,targetHandle:"in"});
const doc=(nodes:FlowNode[],edges:FlowDocument["edges"]):FlowDocument=>({version:3,name:"t",nodes,edges});
const at={x:0,y:0};
/** Compact shape of a row list: step numbers, links, slots and branch labels. */
const shape=(rows:StepRow[])=>rows.map(r=>"  ".repeat(r.depth)+(
  r.type==="step"?"#"+r.number:
  r.type==="link"?"->"+r.number+(r.via==="goto"?" (goto)":""):
  r.type==="slot"?"+"+r.place:
  r.type==="branch"?"["+portLabel(r.port,"en")+"]"+(r.collapsed?" collapsed "+r.steps:""):
  "unconnected "+r.count));
const allItems=(items:readonly StepItem[]):StepItem[]=>items.flatMap(i=>i.type==="branch"?[i,...allItems(i.items)]:[i]);

test("6-node sample: trigger -> welcome -> question with one branch group per country", () => {
  const flow=exampleFlow();
  const tree=buildStepTree(flow);
  assert.equal(tree.rootId,flow.nodes[0].id);
  assert.equal(tree.cardCount,6);
  assert.deepEqual(shape(flattenStepTree(tree)),[
    "#1","+between","#2","+between","#3",
    "[العراق]","  +between","  #4","  +end",
    "[عمان]","  +between","  #5","  +end",
    "[الإمارات]","  +between","  #6","  +end",
  ]);
  assert.equal(tree.unconnected.length,0);
  // Slots carry the exact source/port the canvas "+" would use.
  const q=flow.nodes[2];
  const slots=allItems(tree.items).filter(i=>i.type==="slot"&&i.source===q.id);
  assert.deepEqual(slots.map(s=>s.type==="slot"?s.port:""),q.data.options.map(o=>o.id));
  // Every card is owned exactly once.
  const cards=allItems(tree.items).filter(i=>i.type==="step").map(i=>i.type==="step"?i.nodeId:"");
  assert.deepEqual([...cards].sort(),flow.nodes.map(n=>n.id).sort());
});

test("collapsing a branch hides its rows and reports how many steps it holds", () => {
  const flow=exampleFlow();
  const tree=buildStepTree(flow);
  const first=allItems(tree.items).find(i=>i.type==="branch")!;
  const rows=flattenStepTree(tree,new Set([first.key]));
  assert.deepEqual(shape(rows).slice(5,7),["[العراق] collapsed 1","[عمان]"]);
  assert.equal(tree.ancestors.get(flow.nodes[3].id)?.[0],first.key);
});

test("deterministic: same document gives identical rows and keys", () => {
  const flow=exampleFlow();
  const a=flattenStepTree(buildStepTree(flow)),b=flattenStepTree(buildStepTree(structuredClone(flow)));
  assert.deepEqual(a,b);
  assert.equal(new Set(a.map(r=>r.key)).size,a.length,"row keys are unique");
});

test("gallery: one group per button, labelled with its card number", () => {
  const t=makeNode("trigger",at,{keywords:"hi"});
  const g=makeNode("question",at,{text:"",contentBlocks:[
    {id:"c1",type:"image",url:"https://x/1.png",text:"Card one"},
    {id:"c2",type:"image",url:"https://x/2.png",text:"Card two"}],
    options:[{id:"o1",label:"Buy",cardId:"c1"},{id:"o2",label:"Info",cardId:"c1"},{id:"o3",label:"Buy",cardId:"c2"}]});
  const a=makeNode("message",at,{text:"A"}),b=makeNode("message",at,{text:"B"});
  const tree=buildStepTree(doc([t,g,a,b],[link(t,"next",g),link(g,"o1",a),link(g,"o3",b)]));
  assert.deepEqual(shape(flattenStepTree(tree)),[
    "#1","+between","#2",
    "[Card 1 · Buy]","  +between","  #3","  +end",
    "[Card 1 · Info]","  +empty",
    "[Card 2 · Buy]","  +between","  #4","  +end",
  ]);
  assert.equal(stepSummary(g,doc([g],[]),"en").meta,"Gallery · 2 cards");
});

test("join reached from two branches is shown once, the other branch links to it", () => {
  const t=makeNode("trigger",at,{keywords:"hi"});
  const c=makeNode("condition",at,{conditionField:"message",conditionValue:"x"});
  const y=makeNode("message",at,{text:"yes"}),n=makeNode("message",at,{text:"no"});
  const join=makeNode("message",at,{text:"join"}),end=makeNode("end",at);
  const tree=buildStepTree(doc([t,c,y,n,join,end],[link(t,"next",c),link(c,"yes",y),link(c,"no",n),link(y,"next",join),link(n,"next",join),link(join,"next",end)]));
  assert.deepEqual(shape(flattenStepTree(tree)),[
    "#1","+between","#2",
    "[Yes]","  +between","  #3","  +between","  #4","  +between","  #5",
    "[No]","  +between","  #6","  +between","  ->4",
  ]);
});

test("goto cycle terminates: the jump back is a link row, not a repeat", () => {
  const t=makeNode("trigger",at,{keywords:"hi"});
  const m=makeNode("message",at,{text:"menu"});
  const g=makeNode("goto",at);g.data.gotoNode=m.id;
  const tree=buildStepTree(doc([t,m,g],[link(t,"next",m),link(m,"next",g)]));
  assert.deepEqual(shape(flattenStepTree(tree)),["#1","+between","#2","+between","#3","->2 (goto)"]);
  // A goto to a step not shown yet expands that step inline.
  const far=makeNode("message",at,{text:"far"});
  const g2=makeNode("goto",at);g2.data.gotoNode=far.id;
  const tree2=buildStepTree(doc([t,g2,far],[link(t,"next",g2)]));
  assert.deepEqual(shape(flattenStepTree(tree2)),["#1","+between","#2","#3","+end"]);
  assert.equal(tree2.unconnected.length,0);
});

test("edge loop without goto terminates", () => {
  const t=makeNode("trigger",at,{keywords:"hi"});
  const a=makeNode("message",at,{text:"a"}),b=makeNode("message",at,{text:"b"});
  const tree=buildStepTree(doc([t,a,b],[link(t,"next",a),link(a,"next",b),link(b,"next",a)]));
  assert.deepEqual(shape(flattenStepTree(tree)),["#1","+between","#2","+between","#3","+between","->2"]);
});

test("orphans go to the unconnected group (roots first) so nothing is hidden", () => {
  const t=makeNode("trigger",at,{keywords:"hi"});
  const m=makeNode("message",at,{text:"main"});
  const tail=makeNode("message",at,{text:"tail"}),head=makeNode("message",at,{text:"head"});
  const tree=buildStepTree(doc([t,m,tail,head],[link(t,"next",m),link(head,"next",tail)]));
  assert.deepEqual(shape(flattenStepTree(tree)),["#1","+between","#2","+end","unconnected 2","#3","+between","#4","+end"]);
  const rows=flattenStepTree(tree);
  assert.equal(rows.filter(r=>r.type==="step").map(r=>r.type==="step"?r.nodeId:"").at(-1),tail.id);
  assert.equal(tree.numbers.size,4);
});

test("empty branch shows a '+ add step here' slot bound to its own port", () => {
  const t=makeNode("trigger",at,{keywords:"hi"});
  const r=makeNode("request",at,{requestUrl:"https://api.example.com"});
  const ok=makeNode("message",at,{text:"ok"});
  const tree=buildStepTree(doc([t,r,ok],[link(t,"next",r),link(r,"success",ok)]));
  const rows=flattenStepTree(tree);
  assert.deepEqual(shape(rows),["#1","+between","#2","[Success]","  +between","  #3","  +end","[Error]","  +empty"]);
  const empty=rows.find(x=>x.type==="slot"&&x.place==="empty");
  assert.ok(empty&&empty.type==="slot"&&empty.source===r.id&&empty.port==="error");
});

test("no trigger: a root slot plus every node in the unconnected group", () => {
  const a=makeNode("message",at,{text:"a"});
  const tree=buildStepTree(doc([a],[]));
  assert.equal(tree.rootId,null);
  assert.deepEqual(shape(flattenStepTree(tree)),["+end","unconnected 1","#1","+end"]);
});

test("ports: typed question hides the unused legacy path, message buttons branch with next", () => {
  const q=makeNode("question",at,{inputMode:"email",text:"mail?"});
  assert.deepEqual(stepPorts(q,[]).map(p=>p.kind),["valid"]);
  const m=makeNode("message",at,{text:"hi",options:[{id:"b1",label:"Go"},{id:"w",label:"Site",action:"website",url:"https://a.b"}]});
  assert.deepEqual(stepPorts(m,[]).map(p=>p.id),["next","b1"]);
  const rnd=makeNode("randomizer",at);
  assert.deepEqual(stepPorts(rnd,[]).map(p=>portLabel(p,"en")),["A · 50%","B · 50%"]);
  // A connection on a handle outputs() no longer lists stays visible.
  const x=makeNode("message",at,{text:"x"}),stale={...link(m,"gone",x)};
  assert.deepEqual(stepPorts(m,[stale]).map(p=>p.kind),["next","option","extra"]);
});

test("summaries: one line per kind in both languages", () => {
  const f=exampleFlow();
  assert.deepEqual(stepSummary(f.nodes[0],f,"ar"),{text:"TOD، اشتراكات",meta:"كلمات · 2",parts:["TOD","اشتراكات"]});
  assert.equal(stepSummary(f.nodes[2],f,"ar").meta,"3 أزرار");
  assert.equal(stepSummary(f.nodes[2],f,"en").text,"اختار دولتك");
  const delay=makeNode("delay",at,{delayValue:5,delayUnit:"minutes"});
  assert.equal(stepSummary(delay,f,"en").text,"Wait 5 minutes");
  const g=makeNode("goto",at);g.data.gotoNode=f.nodes[1].id;
  assert.equal(stepSummary(g,f,"ar").text,"انتقال إلى: الترحيب");
  const long=makeNode("message",at,{text:"x".repeat(400)});
  assert.ok([...stepSummary(long,f,"ar").text].length<=120);
});
