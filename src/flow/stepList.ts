/**
 * PURE (no React, no DOM, no storage). Derives the vertical STEP LIST view of a
 * flow document: the same FlowDocument the graph edits, read as an ordered tree
 * that starts at the trigger. Nothing here changes the document, the engine,
 * validation or publication; the list only reads, and every edit made from the
 * list goes through the existing store operations.
 *
 * Rules (deterministic: document order of nodes/edges, outputs() order of ports):
 *  - Each node is shown as a full card exactly ONCE ("owned"), numbered in
 *    pre-order from the trigger (1, 2, 3...).
 *  - A node with exactly one "next"/"valid" output continues inline: card,
 *    "+" insert slot, next card...
 *  - Branching outputs (question buttons, message buttons + next, condition
 *    yes/no, randomizer paths, request success/error) become one BRANCH GROUP
 *    per output (and per extra target when an output wrongly has several).
 *    Each group starts with an insert slot; an empty group's slot is the
 *    "+ add step here" placeholder.
 *  - A node reached again (join from several branches, a loop, or a Go-to step
 *    whose target is already shown) appears as a LINK row "continues at step N"
 *    pointing at its owned card. A Go-to whose target is not shown yet expands
 *    that target inline. Cycles terminate because owned nodes are never expanded
 *    twice.
 *  - Nodes the trigger never reaches are listed under "unconnected steps"
 *    (roots without incoming connections first, then the rest), so nothing is
 *    hidden.
 */
import { outputs } from "./model.ts";
import type { FlowDocument, FlowEdge, FlowNode } from "./model.ts";
import { galleryCardViews, isGalleryQuestion } from "./galleryQuestion.ts";
import { flowText } from "./uiLocale.ts";
import type { FlowLanguage, FlowUIText } from "./uiLocale.ts";

export type PortKind="next"|"valid"|"invalid"|"yes"|"no"|"success"|"error"|"option"|"path"|"extra";
export type StepPort={id:string;kind:PortKind;label:string;cardNo?:number;weight?:number};
export type StepCardItem={type:"step";key:string;nodeId:string;number:number};
export type StepLinkItem={type:"link";key:string;nodeId:string;number:number;via:"edge"|"goto"};
/** Insert point. source=null: no start step exists (adds an unconnected step). */
export type StepSlotItem={type:"slot";key:string;source:string|null;port:string|null;
  /** "between": an existing connection continues after it; "end": nothing follows yet; "empty": an empty branch. */
  place:"between"|"end"|"empty"};
export type StepBranchItem={type:"branch";key:string;source:string;port:StepPort;items:StepItem[]};
export type StepItem=StepCardItem|StepLinkItem|StepSlotItem|StepBranchItem;
export type StepTree={
  rootId:string|null;
  items:StepItem[];
  unconnected:StepItem[];
  /** Owned card number per node id (every node of the document has one). */
  numbers:ReadonlyMap<string,number>;
  /** Branch keys enclosing each owned card (outermost first): expand these to reveal it. */
  ancestors:ReadonlyMap<string,readonly string[]>;
  /** Number of owned cards (= document nodes). */
  cardCount:number;
};

const LINEAR=new Set<PortKind>(["next","valid"]);
const FIXED:Record<string,PortKind>={next:"next",valid:"valid",invalid:"invalid",yes:"yes",no:"no",success:"success",error:"error"};

/** Outputs shown for a node, in outputs() order, plus connected handles outputs() no longer lists. */
export function stepPorts(node:FlowNode,edges:readonly FlowEdge[]):StepPort[]{
  const d=node.data;
  const mine=edges.filter(e=>e.source===node.id);
  const has=(id:string)=>mine.some(e=>(e.sourceHandle||"next")===id);
  const cards=d.kind==="question"&&isGalleryQuestion(d)?galleryCardViews(d):[];
  const ports:StepPort[]=[];
  for(const out of outputs(node)){
    // Typed questions keep a legacy "invalid" handle; show it only while something still uses it.
    if(d.kind==="question"&&d.inputMode!=="buttons"&&out.id==="invalid"&&!has("invalid"))continue;
    const fixed=(d.kind==="question"&&d.inputMode==="buttons")||d.kind==="randomizer"?undefined:FIXED[out.id];
    if(fixed){ports.push({id:out.id,kind:fixed,label:""});continue;}
    const port:StepPort={id:out.id,kind:d.kind==="randomizer"?"path":"option",label:out.label||""};
    if(d.kind==="randomizer")port.weight=out.weight||0;
    const card=cards.findIndex(c=>c.optionIds.includes(out.id));
    if(card>=0)port.cardNo=card+1;
    ports.push(port);
  }
  for(const e of mine){
    const id=e.sourceHandle||"next";
    if(!ports.some(p=>p.id===id))ports.push({id,kind:"extra",label:typeof e.data?.label==="string"?e.data.label:""});
  }
  return ports;
}

export function buildStepTree(doc:FlowDocument):StepTree{
  const byId=new Map<string,FlowNode>();
  for(const n of doc.nodes)if(!byId.has(n.id))byId.set(n.id,n);
  const edges=doc.edges.filter(e=>byId.has(e.source)&&byId.has(e.target));
  const numbers=new Map<string,number>(),ancestors=new Map<string,readonly string[]>();
  let counter=0;

  /** Appends the run that starts at `start` to `out`. Recursion only nests per branch group. */
  const run=(start:string,out:StepItem[],via:"edge"|"goto",from:string,path:readonly string[])=>{
    let id:string|null=start,how=via,origin=from;
    while(id){
      const owned=numbers.get(id);
      if(owned!==undefined){out.push({type:"link",key:"l:"+origin+">"+id,nodeId:id,number:owned,via:how});return;}
      const node=byId.get(id);
      if(!node)return;
      const number=++counter;
      numbers.set(id,number);ancestors.set(id,path);
      out.push({type:"step",key:"s:"+id,nodeId:id,number});
      if(node.data.kind==="goto"){
        const target=node.data.gotoNode;
        if(!target||!byId.has(target))return;
        origin="g:"+id;how="goto";id=target;continue;
      }
      const ports=stepPorts(node,edges);
      const slots:Array<{port:StepPort;target:string|null;n:number}>=[];
      for(const port of ports){
        const targets=edges.filter(e=>e.source===node.id&&(e.sourceHandle||"next")===port.id).map(e=>e.target);
        if(!targets.length)slots.push({port,target:null,n:0});
        else targets.forEach((target,n)=>slots.push({port,target,n}));
      }
      if(!slots.length)return;
      if(slots.length===1&&LINEAR.has(slots[0].port.kind)){
        const s=slots[0],key=node.id+":"+s.port.id;
        out.push({type:"slot",key:"p:"+key,source:node.id,port:s.port.id,place:s.target?"between":"end"});
        origin=key;how="edge";id=s.target;continue;
      }
      for(const s of slots){
        const key=node.id+":"+s.port.id+(s.n?":"+s.n:"");
        const branch:StepBranchItem={type:"branch",key:"b:"+key,source:node.id,port:s.port,items:[]};
        branch.items.push({type:"slot",key:"p:"+key,source:node.id,port:s.port.id,place:s.target?"between":"empty"});
        if(s.target)run(s.target,branch.items,"edge",key,[...path,branch.key]);
        out.push(branch);
      }
      return;
    }
  };

  const items:StepItem[]=[];
  const root=doc.nodes.find(n=>n.data.kind==="trigger")||null;
  if(root)run(root.id,items,"edge","root",[]);
  else items.push({type:"slot",key:"p:root",source:null,port:null,place:"end"});

  const unconnected:StepItem[]=[];
  const incoming=new Set<string>(edges.map(e=>e.target));
  for(const n of doc.nodes)if(n.data.kind==="goto"&&n.data.gotoNode)incoming.add(n.data.gotoNode);
  for(const n of doc.nodes)if(!numbers.has(n.id)&&!incoming.has(n.id))run(n.id,unconnected,"edge","u",[]);
  for(const n of doc.nodes)if(!numbers.has(n.id))run(n.id,unconnected,"edge","u",[]);
  return {rootId:root?.id??null,items,unconnected,numbers,ancestors,cardCount:counter};
}

/** One flat, renderable row (collapsed groups hide their content). */
export type StepRow=
  |(StepCardItem&{depth:number})
  |(StepLinkItem&{depth:number})
  |(StepSlotItem&{depth:number})
  |{type:"branch";key:string;depth:number;source:string;port:StepPort;collapsed:boolean;steps:number;empty:boolean}
  |{type:"section";key:string;depth:number;count:number};

const countSteps=(items:readonly StepItem[]):number=>items.reduce((sum,item)=>
  sum+(item.type==="step"?1:item.type==="branch"?countSteps(item.items):0),0);

export function flattenStepTree(tree:StepTree,collapsed:ReadonlySet<string>=new Set()):StepRow[]{
  const rows:StepRow[]=[];
  const walk=(items:readonly StepItem[],depth:number)=>{
    for(const item of items){
      if(item.type!=="branch"){rows.push({...item,depth});continue;}
      const closed=collapsed.has(item.key);
      rows.push({type:"branch",key:item.key,depth,source:item.source,port:item.port,collapsed:closed,
        steps:countSteps(item.items),empty:!item.items.some(i=>i.type!=="slot")});
      if(!closed)walk(item.items,depth+1);
    }
  };
  walk(tree.items,0);
  if(tree.unconnected.length){
    rows.push({type:"section",key:"section:unconnected",depth:0,count:countSteps(tree.unconnected)});
    walk(tree.unconnected,0);
  }
  return rows;
}

/** Localised label of a branch group ("Card 2 · Buy", "Yes", "Path A · 50%"...). */
export function portLabel(port:StepPort,language:FlowLanguage):string{
  const t=(k:FlowUIText)=>flowText(k,language);
  switch(port.kind){
    case "next":return t("portNext");
    case "valid":return t("portValid");
    case "invalid":return t("portInvalid");
    case "yes":return t("portYes");
    case "no":return t("portNo");
    case "success":return t("portSuccess");
    case "error":return t("portError");
    case "path":return (port.label||t("slBranch"))+" · "+(port.weight??0)+"%";
    case "extra":return t("portExtra")+(port.label?" · "+port.label:"");
    default:return (port.cardNo?t("galCard")+" "+port.cardNo+" · ":"")+(port.label||t("portButton"));
  }
}

const oneLine=(s:string,max=120)=>{
  const flat=s.replace(/\s+/g," ").trim();
  return [...flat].length>max?[...flat].slice(0,max-1).join("")+"…":flat;
};

/**
 * One-line card summary: `text` is user content (render with dir="auto"), `meta` a short count/kind note,
 * `parts` (trigger keywords only) the separate items, each to be isolated (<bdi>) in the UI direction.
 */
export function stepSummary(node:FlowNode,doc:FlowDocument,language:FlowLanguage):{text:string;meta:string;parts?:string[]}{
  const t=(k:FlowUIText)=>flowText(k,language),d=node.data;
  const answer={text:"ansText",email:"ansEmail",phone:"ansPhone",number:"ansNumber"} as const;
  const units={seconds:"unitSeconds",minutes:"unitMinutes",hours:"unitHours",days:"unitDays"} as const;
  const ops={contains:"opContains",equals:"opEquals",not_equals:"opNotEquals",exists:"opExists",exact:"opEquals"} as const;
  const acts={tag:"actTag",untag:"actUntag",set_field:"actSetField",handoff:"actHandoff",notify:"actNotify",ai:"actAi"} as const;
  const blocks=d.contentBlocks||[];
  const contentText=()=>oneLine(d.text||blocks.find(b=>b.type==="text"&&b.text)?.text||blocks.find(b=>b.type==="image"&&b.text)?.text||"")||
    (d.image||blocks.some(b=>b.type==="image")?t("sumImage"):t("sumEmpty"));
  const stepButtons=d.options.length;
  switch(d.kind){
    case "trigger":{
      if(d.triggerMode==="keyword"||(d.triggerMode==="comment"&&d.keywords.trim())){
        const words=d.keywords.split(/[,،\n]+/).map(w=>w.trim()).filter(Boolean);
        return {text:oneLine(words.join("، ")),meta:t("sumKeywords")+" · "+words.length,parts:words.slice(0,8)};
      }
      if(d.triggerMode==="message")return {text:t("sumAnyMessage"),meta:""};
      if(d.triggerMode==="comment")return {text:t("sumAnyComment"),meta:""};
      return {text:d.triggerMode,meta:""};
    }
    case "message":
      return {text:contentText(),meta:stepButtons?stepButtons+" "+t("sumButtons"):""};
    case "question":{
      if(d.inputMode==="buttons"&&isGalleryQuestion(d)){
        const cards=galleryCardViews(d);
        return {text:oneLine(cards[0]?.title||"")||t("sumGallery"),meta:t("sumGallery")+" · "+cards.length+" "+t("sumCards")};
      }
      if(d.inputMode!=="buttons")return {text:contentText(),meta:t("sumAnswer")+": "+t(answer[d.inputMode])};
      return {text:contentText(),meta:stepButtons+" "+t("sumButtons")};
    }
    case "condition":
      return {text:oneLine(t("sumIf")+" "+d.conditionField+" "+t(ops[d.operator]??"opContains")+(d.operator==="exists"?"":" "+(d.conditionValue||"—"))),meta:""};
    case "delay":
      return {text:t("sumWait")+" "+d.delayValue+" "+t(units[d.delayUnit]??"unitMinutes"),meta:""};
    case "action":
      return {text:t(acts[d.actionType]??"actTag")+(d.actionValue.trim()&&d.actionType!=="ai"?": "+oneLine(d.actionValue,80):""),meta:""};
    case "randomizer":
      return {text:d.options.map(o=>(o.label||"—")+" "+(o.weight||0)+"%").join(" · "),meta:d.options.length+" "+t("sumPaths")};
    case "goto":{
      const target=doc.nodes.find(n=>n.id===d.gotoNode);
      return {text:target?t("sumGoto")+": "+oneLine(target.data.title||target.data.kind,80):t("sumGotoNone"),meta:""};
    }
    case "googleSheets":case "googleDrive":
      return {text:[d.google?.op,d.google?.sheet||d.google?.name||d.google?.query].filter(Boolean).join(" · "),meta:""};
    case "request":
      return {text:d.requestMethod+" "+(d.requestUrl||t("sumNoUrl")),meta:""};
    case "end":
      return {text:t("sumEnd"),meta:""};
    default:
      return {text:"",meta:""};
  }
}
