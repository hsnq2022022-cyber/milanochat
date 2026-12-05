/**
 * SERVER ONLY. Signed Instagram webhook -> durable question/delay plan.
 * Disabled until an explicit operator-selected account passes live send tests.
 * Never calls Meta or charges: effects are stored for the separate Outbox.
 */
import {workersReleased} from "../_shared/workerRelease.ts";
import type {SupabaseClient} from "npm:@supabase/supabase-js@2";
import {durableRegistryStatus} from "../_shared/durableRegistry.ts";
import {createRuntimeState,type RuntimeState} from "../../../src/flow/runtimePlan.ts";
import {planUntilWait,seedFromEventKey,MAX_CHAIN_EFFECTS,hash32,collectedFields,
 renderCollectedTemplate,type ChainPlan} from "../../../src/flow/runtimeChain.ts";
import type {FlowDocument} from "../../../src/flow/model.ts";
import {simpleFlowDocumentSupported,v2EngineAvailable} from "./flowPrepareMessage.ts";
import {selectActiveFlowForInbound,listActiveFlowDocuments} from "./flowInboundSelection.ts";
import {keywordTriggerProblem,dmTriggerAcceptsText,documentTriggerData} from "./triggerKeywords.ts";
import {classifyMessageScope,messageScopeAllowsFlow} from "./flowMessageScope.ts";
import {durableAnswerMode,normalizeDurableAnswer,reaskText,type DurableAnswerMode}
 from "./flowDurableAnswer.ts";
import {isAllowedFlowImageUrl} from "../flow-outbox-worker/mediaPolicy.ts";
import {instagramButtonTemplateProblem} from "../flow-outbox-worker/flowRichActions.ts";
import {multichannelCapabilityProblem,DOCUMENT_PLATFORM,type MultichannelPlatform}
 from "./flowPlatformCapabilities.ts";
import {whatsappCtaProblem,facebookButtonTemplateProblem}
 from "../flow-outbox-worker/multichannelSend.ts";
import {aiStepEnabled} from "../flow-outbox-worker/aiStep.ts";
import {requestOutboxKick} from "../flow-outbox-worker/immediateKick.ts";
import {richQuestionProblem,RICH_QUESTION_MAX_BUTTONS} from "../../../src/flow/richQuestion.ts";
import {isGalleryQuestion,galleryProblem,GALLERY_INPUT_MODE} from "../../../src/flow/galleryQuestion.ts";
import {galleryCardsFromEffect,galleryCardsProblem} from "../flow-outbox-worker/flowRichActions.ts";
import {handOffConversation} from "../_shared/conversationHandoff.ts";

type RecordValue=Record<string,unknown>;
const record=(v:unknown):v is RecordValue=>!!v&&typeof v==="object"&&!Array.isArray(v);
const safeId=(s:unknown):s is string=>typeof s==="string"&&/^[a-zA-Z0-9_-]{1,128}$/.test(s);
const MAX_NODES=100,MAX_EDGES=300,MAX_BUTTONS=13;
const textOk=(t:unknown)=>typeof t==="string"&&t.trim().length>0&&
 new TextEncoder().encode(t).byteLength<=1000;
/** No image, no content blocks (media/collections/inline delays). */
const plain=(d:RecordValue)=>(d.image===""||d.image===undefined)&&
 Array.isArray(d.contentBlocks)&&d.contentBlocks.length===0;
/**
 * FLOW_MEDIA_SEND_ENABLED (default OFF). DO NOT ENABLE before migrations
 * 20261029210000 (message_image effects) and 20261029220000 (stale sweep of
 * image effects) are applied, the operator GO, and a canary with a verified
 * Meta image send. When ON, this ingress accepts image message nodes
 * (imageMessage) and commits their message_image effects (safePlan), each URL
 * re-validated server-side. Read fail-closed: no Deno runtime (or any error)
 * means OFF.
 */
const mediaSendEnabled=()=>{
 try{return Deno.env.get("FLOW_MEDIA_SEND_ENABLED")==="true";}catch{return false;}
};
const supabaseHost=()=>{try{return Deno.env.get("SUPABASE_URL")??"";}catch{return "";}};
export const MAX_IMAGE_MESSAGE_BLOCKS=10;
/**
 * Flag ON only: a message whose content blocks are ONLY text and image blocks
 * (at least one image), every image URL in the project's public flow-media
 * bucket (mediaPolicy.ts, same rule as src/flow/model.ts isAllowedImageUrl).
 * Legacy d.image, pdf, collection and inline delay blocks stay refused.
 */
const imageMessage=(d:RecordValue)=>{
 if(!mediaSendEnabled()||!(d.image===""||d.image===undefined)||
    !Array.isArray(d.contentBlocks)||d.contentBlocks.length<1||
    d.contentBlocks.length>MAX_IMAGE_MESSAGE_BLOCKS)return false;
 const host=supabaseHost();
 let images=0;
 for(const b of d.contentBlocks as unknown[]){
  if(!record(b))return false;
  if(b.type==="image"){
   if(!isAllowedFlowImageUrl(b.url,host))return false;
   images++;
  }else if(b.type!=="text"||!textOk(b.text))return false;
 }
 return images>=1;
};
/**
 * FLOW_RICH_BUTTONS_ENABLED (default OFF), read fail-closed like the media
 * flag. When ON, an Instagram message whose options are ONLY website buttons
 * (1..3, label <= 20, https without credentials, text <= 640) is whitelisted;
 * the planner emits a "message" effect with websiteButtons and the Outbox
 * worker sends it as an Instagram button template. OFF: refused as before.
 */
const richButtonsEnabled=()=>{
 try{return Deno.env.get("FLOW_RICH_BUTTONS_ENABLED")==="true";}catch{return false;}
};
const websiteMessage=(d:RecordValue)=>{
 const opts=d.options;
 if(!richButtonsEnabled()||d.platform!=="instagram"||typeof d.text!=="string"||
    !Array.isArray(opts)||opts.length<1)return false;
 if(!opts.every(o=>record(o)&&safeId(o.id)&&o.action==="website"&&o.buttonType==="button"&&
    (o.targetFlowId===undefined||o.targetFlowId==="")))return false;
 if(new Set(opts.map(o=>(o as RecordValue).id)).size!==opts.length)return false;
 return instagramButtonTemplateProblem(d.text.trim(),
  (opts as RecordValue[]).map(o=>({label:o.label,url:o.url})))===null;
};
/**
 * FLOW_MULTICHANNEL_ENABLED (default OFF), read fail-closed like the media
 * flag (no Deno runtime or any error = OFF). OFF: only Instagram events can
 * reach the durable path (exactly as before). ON: WhatsApp and Facebook
 * Messenger events of the operator-selected canary account may too, with the
 * stricter per-platform whitelist below; the SQL side re-verifies the
 * registered canary (tenant, account, platform), switches and activation.
 * Requires migration 20261029230000_flow_multichannel_support.
 */
export const multichannelEnabled=()=>{
 try{return Deno.env.get("FLOW_MULTICHANNEL_ENABLED")==="true";}catch{return false;}
};
const isMultichannel=(p:unknown):p is MultichannelPlatform=>p==="whatsapp"||p==="facebook";
/** Document trigger platform of an account platform ("facebook" -> "messenger"). */
const triggerPlatformOf=(platform:string)=>
 isMultichannel(platform)?DOCUMENT_PLATFORM[platform]:platform;
/**
 * WhatsApp/Facebook only: node kinds whose live execution exists for every
 * platform. Delays (flow-runtime-worker wakes Instagram runs only) and the
 * internal actions tag/untag/notify/handoff (flow-internal-worker runs
 * Instagram only) are refused, so such a graph falls back to V2 instead of
 * stalling; typed questions are refused too. Image messages need
 * FLOW_MEDIA_SEND_ENABLED and website buttons FLOW_RICH_BUTTONS_ENABLED on
 * top of FLOW_MULTICHANNEL_ENABLED (multichannelWebsiteMessage / durablePorts).
 */
const MULTICHANNEL_NODE_KINDS=["trigger","message","question","condition","randomizer","goto","end"];
const multichannelNodeOk=(d:RecordValue)=>MULTICHANNEL_NODE_KINDS.includes(String(d.kind))||
 (d.kind==="action"&&d.actionType==="set_field");
/** Document trigger platforms of the multichannel accounts. */
const multichannelTrigger=(p:string)=>p==="whatsapp"||p==="messenger";
/**
 * WhatsApp / Messenger message whose options are ONLY website buttons, only
 * while FLOW_MULTICHANNEL_ENABLED and FLOW_RICH_BUTTONS_ENABLED are both on.
 * The node platform must be the trigger platform (the planner picks the
 * format from it). Limits = the Outbox builders (multichannelSend.ts):
 * WhatsApp exactly ONE cta_url button; Messenger 1..3 button-template
 * buttons (flowPlatformCapabilities.ts keeps the Messenger text <= 80).
 */
const multichannelWebsiteMessage=(d:RecordValue,triggerPlatform:string)=>{
 const opts=d.options;
 if(!multichannelTrigger(triggerPlatform)||!multichannelEnabled()||!richButtonsEnabled()||
    d.platform!==triggerPlatform||typeof d.text!=="string"||
    !Array.isArray(opts)||opts.length<1)return false;
 if(!opts.every(o=>record(o)&&safeId(o.id)&&o.action==="website"&&o.buttonType==="button"&&
    (o.targetFlowId===undefined||o.targetFlowId==="")))return false;
 if(new Set(opts.map(o=>(o as RecordValue).id)).size!==opts.length)return false;
 const buttons=(opts as RecordValue[]).map(o=>({label:o.label,url:o.url}));
 return (triggerPlatform==="whatsapp"?whatsappCtaProblem(d.text.trim(),buttons):
  facebookButtonTemplateProblem(d.text.trim(),buttons))===null;
};
/**
 * Image card question (src/flow/richQuestion.ts: buttons question, ONE image
 * block, 1..3 step buttons, text <= 80), ONLY while FLOW_MEDIA_SEND_ENABLED is
 * on (read fail-closed), with the image URL in the project's public
 * flow-media bucket (mediaPolicy.ts). Instagram; WhatsApp / Messenger only
 * with FLOW_MULTICHANNEL_ENABLED too. The buttons sender
 * (FLOW_RICH_BUTTONS_ENABLED) is required like any button question
 * (durableRuntimeNeeds). OFF / any other rich shape: refused as before.
 */
const richQuestionCard=(d:RecordValue,triggerPlatform:string)=>{
 if(!mediaSendEnabled()||!(triggerPlatform==="instagram"||
   (multichannelTrigger(triggerPlatform)&&multichannelEnabled())))return false;
 if(richQuestionProblem(d)!==null||!stepButtons(d.options,1))return false;
 const block=(d.contentBlocks as RecordValue[])[0];
 return isAllowedFlowImageUrl(block.url,supabaseHost());
};
/**
 * FLOW_GALLERY_SEND_ENABLED (default OFF), read fail-closed like the media
 * flag. Gallery questions (src/flow/galleryQuestion.ts: 2..10 image cards,
 * each with its own 1..3 step buttons) are whitelisted ONLY while this flag
 * AND FLOW_MEDIA_SEND_ENABLED are on (the buttons sender,
 * FLOW_RICH_BUTTONS_ENABLED, is required like any button question by
 * durableRuntimeNeeds). DO NOT ENABLE before the Outbox worker (index.ts)
 * sends "gallery" effects: until then it holds them unsent.
 */
const galleryEnabled=()=>{
 try{return Deno.env.get("FLOW_GALLERY_SEND_ENABLED")==="true";}catch{return false;}
};
/**
 * Gallery question: Instagram, or Messenger with FLOW_MULTICHANNEL_ENABLED;
 * never WhatsApp (no free-form carousel). Every card image re-validated
 * against the project's public flow-media bucket (mediaPolicy.ts).
 */
const galleryQuestionCard=(d:RecordValue,triggerPlatform:string)=>{
 if(!galleryEnabled()||!mediaSendEnabled()||!(triggerPlatform==="instagram"||
   (triggerPlatform==="messenger"&&multichannelEnabled())))return false;
 if(galleryProblem(d)!==null)return false;
 const host=supabaseHost();
 return !!host&&(d.contentBlocks as RecordValue[]).every(b=>isAllowedFlowImageUrl(b.url,host));
};
/** Run variable names usable by set_field/condition. "message" (the inbound text) is never allowed. */
const fieldOk=(f:unknown):f is string=>typeof f==="string"&&
 /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(f)&&!f.startsWith("__")&&
 f.toLowerCase()!=="message"&&f!=="constructor"&&f!=="prototype";
/**
 * Tag names: exactly the planner rule (runtimePlan.ts) on the trimmed value,
 * which also satisfies the flow_conversation_tags CHECK (1..64, no <> or
 * control characters). Never rendered.
 */
export const tagOk=(t:string)=>/^[\p{L}\p{N}_ -]{1,64}$/u.test(t)&&t.trim()===t;
/**
 * Staff notification text: 1..500 characters after trim (planner rule and the
 * flow_staff_notifications body CHECK), no control characters except tab and
 * line breaks. Only the collected {{field}} placeholders are rendered.
 */
export const notifyOk=(t:unknown)=>typeof t==="string"&&t.trim().length>=1&&
 t.trim().length<=500&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(t);
/** Step buttons only (no website/flow/AI actions), same limits as before. */
const stepButtons=(opts:unknown,min:number)=>Array.isArray(opts)&&
 opts.length>=min&&opts.length<=MAX_BUTTONS&&
 opts.every(o=>record(o)&&safeId(o.id)&&typeof o.label==="string"&&
  o.label.trim().length>0&&o.label.length<=20&&
  (o.action===undefined||o.action==="step")&&
  (o.url===undefined||o.url==="")&&(o.targetFlowId===undefined||o.targetFlowId==="")&&
  (o.buttonType===undefined||o.buttonType==="button"||o.buttonType==="quick_reply"))&&
 new Set(opts.map(o=>(o as RecordValue).id)).size===opts.length;

/**
 * Output ports a whitelisted node may have; null = node not supported live.
 * `required` ports must each have exactly one edge.
 */
function durablePorts(d:RecordValue,triggerPlatform="instagram"):{ports:string[];required:string[]}|null{
 switch(d.kind){
  case "trigger":
   // "message" = every DM (unchanged). "keyword" = only DMs matching >= 1
   // valid keyword: a trigger PROPERTY checked by attemptDurableInstagram
   // before any claim/start; keyword lists that parse empty are refused.
   return d.platform===triggerPlatform&&(d.triggerMode==="message"||
    (d.triggerMode==="keyword"&&keywordTriggerProblem(d)===null))?
    {ports:["next"],required:["next"]}:null;
  case "message":{
   if(!textOk(d.text)||!Array.isArray(d.options))return null;
   // Image message (flag ON): no buttons, a single "next" port. WhatsApp /
   // Messenger additionally need FLOW_MULTICHANNEL_ENABLED.
   if(!plain(d))return (triggerPlatform==="instagram"||
     (multichannelTrigger(triggerPlatform)&&multichannelEnabled()))&&
    imageMessage(d)&&d.options.length===0?
    {ports:["next"],required:[]}:null;
   if(d.options.length===0)return {ports:["next"],required:[]};
   // Website buttons leave the flow: the run continues through "next".
   if(triggerPlatform==="instagram"&&websiteMessage(d))return {ports:["next"],required:[]};
   if(multichannelWebsiteMessage(d,triggerPlatform))return {ports:["next"],required:[]};
   if(!stepButtons(d.options,1))return null;
   const ids=(d.options as RecordValue[]).map(o=>o.id as string);
   return {ports:ids,required:ids};
  }
  case "question":{
   // Gallery (flag ON only): checked BEFORE the text rule (a gallery has no
   // text). Every button of every card is its own required port.
   if(isGalleryQuestion(d)){
    if(!galleryQuestionCard(d,triggerPlatform))return null;
    const galleryIds=(d.options as RecordValue[]).map(o=>o.id as string);
    return {ports:galleryIds,required:galleryIds};
   }
   if(!textOk(d.text))return null;
   if(!plain(d)){
    // Image card with buttons (flag ON only); every other rich question: refused.
    if(!richQuestionCard(d,triggerPlatform))return null;
    const cardIds=(d.options as RecordValue[]).map(o=>o.id as string);
    return {ports:cardIds,required:cardIds};
   }
   // Typed-answer questions (text/email/phone; number stays unsupported):
   // the answer is stored under inputField (same name rules as set_field,
   // never "message"). Planner ports: "valid", else "next"; exactly one of
   // them must be connected (checked below). No buttons on such a question.
   if(durableAnswerMode(d.inputMode))
    return fieldOk(d.inputField)&&(d.options===undefined||
     (Array.isArray(d.options)&&d.options.length===0))?
     {ports:["valid","next"],required:[]}:null;
   if(d.inputMode!=="buttons"||!stepButtons(d.options,1))return null;
   const ids=(d.options as RecordValue[]).map(o=>o.id as string);
   return {ports:ids,required:ids};
  }
  case "delay":
   return typeof d.delayValue==="number"&&Number.isSafeInteger(d.delayValue)&&
    d.delayValue>=1&&d.delayValue<=30&&
    ["seconds","minutes","hours","days"].includes(String(d.delayUnit))?
    {ports:["next"],required:["next"]}:null;
  case "condition":
   // Never on the inbound message (V2 owns that, and durable never stores it).
   return fieldOk(d.conditionField)&&
    ["contains","equals","not_equals","exists"].includes(String(d.operator))&&
    (d.operator==="exists"||(typeof d.conditionValue==="string"&&
     d.conditionValue.trim().length>0&&d.conditionValue.length<=250))?
    {ports:["yes","no"],required:["yes","no"]}:null;
  case "action":{
   // set_field, tag/untag, notify and handoff. Internal actions run in
   // flow-internal-worker/internalEffects.ts (never sent to Meta, never
   // billed) behind FLOW_INTERNAL_ACTIONS_ENABLED.
   // AI step (actionType "ai"; the button action "ai" creates the same node):
   // ONLY while FLOW_AI_STEP_ENABLED and FLOW_RAG_ENABLED are both on
   // (aiStep.ts, fail-closed), Instagram only (MULTICHANNEL_NODE_KINDS keeps
   // refusing it on WhatsApp/Facebook). The planner emits the existing
   // knowledge_ai effect; text typed into the node would never be used, so
   // it is refused. OFF: refused exactly as before.
   if(d.actionType==="ai")
    return triggerPlatform==="instagram"&&aiStepEnabled()&&
     (d.actionValue===undefined||d.actionValue===null||
      (typeof d.actionValue==="string"&&d.actionValue.trim()===""))?
     {ports:["next"],required:[]}:null;
   if(d.actionType==="handoff")
    // Terminal: the planner never follows an edge out of a handoff, so none
    // may exist. The optional handoff message is a message node BEFORE it;
    // text typed into the node itself would never be sent, so it is refused.
    return d.actionValue===undefined||d.actionValue===null||
     (typeof d.actionValue==="string"&&d.actionValue.trim()==="")?
     {ports:[],required:[]}:null;
   if(typeof d.actionValue!=="string")return null;
   if(d.actionType==="tag"||d.actionType==="untag")
    return tagOk(d.actionValue.trim())?{ports:["next"],required:[]}:null;
   if(d.actionType==="notify")
    return notifyOk(d.actionValue)?{ports:["next"],required:[]}:null;
   if(d.actionType!=="set_field")return null;
   const at=d.actionValue.indexOf("=");
   const value=d.actionValue.slice(at+1).trim();
   return at>=1&&fieldOk(d.actionValue.slice(0,at).trim())&&value.length<=500?
    {ports:["next"],required:[]}:null;
  }
  case "randomizer":{
   const opts=d.options;
   if(!Array.isArray(opts)||opts.length<1||opts.length>MAX_BUTTONS||
      !opts.every(o=>record(o)&&safeId(o.id)&&typeof o.weight==="number"&&
       Number.isFinite(o.weight)&&o.weight>=0)||
      new Set(opts.map(o=>(o as RecordValue).id)).size!==opts.length||
      (opts as RecordValue[]).reduce((s,o)=>s+(o.weight as number),0)<=0)return null;
   const ids=(opts as RecordValue[]).map(o=>o.id as string);
   return {ports:ids,required:ids};
  }
  case "goto":
   return safeId(d.gotoNode)?{ports:[],required:[]}:null;
  case "end":
   return {ports:[],required:[]};
  default:
   // request (HTTP), unknown kinds: never live.
   return null;
 }
}

/**
 * Whitelist of graphs the live durable engine runs. Accepts the two original
 * shapes and chained graphs built only from: one Instagram message trigger
 * (or keyword trigger with >= 1 valid keyword; matched before any claim),
 * text messages (optional step buttons), button questions, text/email/phone
 * questions (answer stored under a safe inputField), delay (1..30 units),
 * condition (not on the inbound message), set_field, randomizer, goto, end,
 * tag/untag (safe tag name), notify (bounded text) and handoff (terminal, no
 * outgoing edge). Every node must be reachable from the trigger and every
 * branch port connected exactly once. Graphs the existing V2 simple engine
 * (flowPrepareMessage.ts) handles are NEVER accepted, so they keep falling
 * back to V2 unchanged.
 */
export function supportedDurableDocument(raw:unknown,platform:string="instagram"):raw is FlowDocument{
 // Instagram (default): the rules above, unchanged. WhatsApp / Facebook
 // (FLOW_MULTICHANNEL_ENABLED only): the same rules with the platform's own
 // trigger, plus flowPlatformCapabilities.ts and MULTICHANNEL_NODE_KINDS.
 const multichannel=isMultichannel(platform);
 if(platform!=="instagram"&&!(multichannel&&multichannelEnabled()))return false;
 if(!record(raw)||raw.version!==3||!Array.isArray(raw.nodes)||
    !Array.isArray(raw.edges))return false;
 const nodes=raw.nodes as unknown[],edges=raw.edges as unknown[];
 if(nodes.length<2||nodes.length>MAX_NODES||edges.length>MAX_EDGES)return false;
 if(nodes.some(n=>!record(n)||!safeId(n.id)||!record(n.data))||
    edges.some(e=>!record(e))||
    new Set(nodes.map(n=>(n as RecordValue).id)).size!==nodes.length)return false;
 const byId=new Map((nodes as RecordValue[]).map(n=>[n.id as string,n.data as RecordValue]));
 const triggers=(nodes as RecordValue[]).filter(n=>(n.data as RecordValue).kind==="trigger");
 if(triggers.length!==1)return false;
 const ports=new Map<string,{ports:string[];required:string[]}>();
 for(const [nodeId,data] of byId){
  const p=durablePorts(data,triggerPlatformOf(platform));
  if(!p)return false;
  if(multichannel&&!multichannelNodeOk(data))return false;
  ports.set(nodeId,p);
 }
 // Same port semantics as the planner: a missing sourceHandle means "next".
 const out=new Map<string,Map<string,string>>();
 for(const e of edges as RecordValue[]){
  if(typeof e.source!=="string"||typeof e.target!=="string"||
     (e.sourceHandle!==undefined&&e.sourceHandle!==null&&typeof e.sourceHandle!=="string"))return false;
  const handle=(e.sourceHandle as string|undefined)||"next";
  const target=byId.get(e.target);
  if(!byId.has(e.source)||!target||target.kind==="trigger"||
     !ports.get(e.source)!.ports.includes(handle))return false;
  const m=out.get(e.source)??new Map<string,string>();
  if(m.has(handle))return false; // ambiguous branch
  m.set(handle,e.target);out.set(e.source,m);
 }
 for(const [nodeId,p] of ports){
  if(p.required.some(h=>!out.get(nodeId)?.has(h)))return false;
  const d=byId.get(nodeId)!;
  // A typed-answer question continues through exactly one destination.
  if(d.kind==="question"&&durableAnswerMode(d.inputMode)&&
     ["valid","next"].filter(h=>out.get(nodeId)?.has(h)).length!==1)return false;
  if(d.kind==="goto"){
   const to=byId.get(d.gotoNode as string);
   if(!to||to.kind==="trigger")return false;
  }
 }
 // Reachability from the trigger (edges + goto jumps).
 const start=triggers[0].id as string,seen=new Set([start]),queue=[start];
 while(queue.length){
  const at=queue.shift()!;
  const next=[...(out.get(at)?.values()??[])];
  const d=byId.get(at)!;
  if(d.kind==="goto")next.push(d.gotoNode as string);
  for(const n of next)if(!seen.has(n)){seen.add(n);queue.push(n);}
 }
 if(seen.size!==byId.size)return false;
 // V2 keeps its shapes (lone trigger->text, trigger->condition(message)->2 texts).
 // Shape check independent of inbound text (a keyword V2 document must stay
 // V2's even though it would not match an empty text).
 if(simpleFlowDocumentSupported(raw,multichannel?platform as MultichannelPlatform:"instagram"))return false;
 // A node the platform cannot represent: V2 answers instead.
 if(multichannel&&multichannelCapabilityProblem(raw,platform as MultichannelPlatform)!==null)return false;
 return true;
}
/** Operator flags a whitelisted graph needs (buttons sender, delay scheduler). */
export function durableRuntimeNeeds(doc:FlowDocument):{buttons:boolean;scheduler:boolean}{
 const nodes=doc.nodes as unknown as RecordValue[];
 const kind=(n:RecordValue)=>(n.data as RecordValue).kind;
 return {
  // Text/email/phone questions are plain messages: no buttons sender needed.
  buttons:nodes.some(n=>(kind(n)==="question"&&(n.data as RecordValue).inputMode==="buttons")||(kind(n)==="message"&&
   Array.isArray((n.data as RecordValue).options)&&((n.data as RecordValue).options as unknown[]).length>0)),
  scheduler:nodes.some(n=>kind(n)==="delay")
 };
}
/** Internal actions (FLOW_INTERNAL_ACTIONS_ENABLED) the graph needs: tag/untag/notify/handoff. */
export const INTERNAL_ACTION_TYPES=["tag","untag","notify","handoff"] as const;
export function durableNeedsInternalActions(doc:FlowDocument):boolean{
 return (doc.nodes as unknown as RecordValue[]).some(n=>{
  const d=n.data as RecordValue;
  return d.kind==="action"&&(INTERNAL_ACTION_TYPES as readonly unknown[]).includes(d.actionType);
 });
}
export type DurableCandidateKind="buttons"|"delay"|"mixed"|"text"|"unsupported";
/** Readiness/activation classification shared with flow-publication. */
export function durableCandidateKind(raw:unknown):DurableCandidateKind{
 if(!supportedDurableDocument(raw))return "unsupported";
 const n=durableRuntimeNeeds(raw);
 return n.buttons&&n.scheduler?"mixed":n.buttons?"buttons":n.scheduler?"delay":"text";
}
export function selectedFlowChoice(raw:unknown):string|null{
 if(!record(raw)||!record(raw.quick_reply))return null;
 const payload=raw.quick_reply.payload;
 if(typeof payload!=="string"||!payload.startsWith("flow-choice:"))return null;
 const value=payload.slice("flow-choice:".length);
 return safeId(value)?value:null;
}
// payload carries `seq` (order inside this commit) for the Outbox ordering.
const effectsPayload=(effects:ChainPlan["effects"])=>
 effects.map(e=>({kind:e.kind,idempotencyKey:e.idempotencyKey,payload:e}));
/**
 * Effects the live engine may commit. Internal kinds (tag/untag/
 * staff_notification/handoff) are executed by internalEffects.ts after every
 * earlier effect of the run; knowledge_ai ("source") stays excluded unless
 * FLOW_AI_STEP_ENABLED is on (aiEffectOk below).
 */
export const LIVE_EFFECT_KINDS=["message","question","delay","tag","untag","staff_notification","handoff"];
/** Image attachment effect kind (planner: {kind,idempotencyKey,nodeId,url}). */
export const IMAGE_EFFECT_KIND="message_image";
/**
 * Effect kinds committable right now: LIVE_EFFECT_KINDS, plus IMAGE_EFFECT_KIND
 * ONLY while FLOW_MEDIA_SEND_ENABLED is on (read fail-closed, see
 * mediaSendEnabled). Flag OFF: exactly LIVE_EFFECT_KINDS, as before.
 */
export const liveEffectKinds=():string[]=>
 mediaSendEnabled()?[...LIVE_EFFECT_KINDS,IMAGE_EFFECT_KIND]:LIVE_EFFECT_KINDS;
/**
 * An image effect is committed only with a server-side re-validated URL (the
 * project's public flow-media bucket, mediaPolicy.ts) and a safe node id; the
 * worker validates the stored url again before sending.
 */
const imageEffectOk=(e:ChainPlan["effects"][number],platform:string)=>e.kind!=="message_image"||
 ((platform==="instagram"||(isMultichannel(platform)&&multichannelEnabled()))&&
  safeId(e.nodeId)&&isAllowedFlowImageUrl(e.url,supabaseHost()));
/**
 * Image card question (a "question" effect carrying imageUrl, planner
 * richQuestion.ts): committed only while FLOW_MEDIA_SEND_ENABLED is on, on
 * Instagram (WhatsApp/Facebook with FLOW_MULTICHANNEL_ENABLED), with a safe
 * node id, 1..3 buttons and a server-side re-validated image URL. Every
 * effect without imageUrl is unaffected.
 */
const richQuestionEffectOk=(e:ChainPlan["effects"][number],platform:string)=>!("imageUrl" in e)||("gallery" in e)||
 (e.kind==="question"&&mediaSendEnabled()&&
  (platform==="instagram"||(isMultichannel(platform)&&multichannelEnabled()))&&
  safeId(e.nodeId)&&e.inputMode==="buttons"&&
  Array.isArray(e.choices)&&Array.isArray(e.choiceIds)&&e.choices.length>=1&&
  e.choices.length<=RICH_QUESTION_MAX_BUTTONS&&e.choiceIds.length===e.choices.length&&
  isAllowedFlowImageUrl(e.imageUrl,supabaseHost()));
/**
 * Gallery question effect (inputMode "gallery", planner galleryQuestion.ts):
 * committed only while FLOW_GALLERY_SEND_ENABLED and FLOW_MEDIA_SEND_ENABLED
 * are on, on Instagram (Facebook with FLOW_MULTICHANNEL_ENABLED; never
 * WhatsApp), with a safe node id and cards the Outbox builder can represent
 * (every image re-validated against SUPABASE_URL). Effects without "gallery"
 * are unaffected; a "gallery" effect never passes as a single image card.
 */
const galleryEffectOk=(e:ChainPlan["effects"][number],platform:string)=>!("gallery" in e)||
 (e.kind==="question"&&galleryEnabled()&&mediaSendEnabled()&&
  (platform==="instagram"||(platform==="facebook"&&multichannelEnabled()))&&
  safeId(e.nodeId)&&e.inputMode===GALLERY_INPUT_MODE&&
  galleryCardsProblem(galleryCardsFromEffect(e),supabaseHost())===null);
/**
 * Website buttons are committed only while FLOW_RICH_BUTTONS_ENABLED is on and
 * representable on the event platform: Instagram button template (unchanged);
 * WhatsApp cta_url / Messenger button template only with FLOW_MULTICHANNEL_ENABLED.
 */
const websiteEffectOk=(e:ChainPlan["effects"][number],platform:string)=>!("websiteButtons" in e)||
 (e.kind==="message"&&richButtonsEnabled()&&
  (platform==="instagram"?instagramButtonTemplateProblem(e.text,e.websiteButtons)===null:
   platform==="whatsapp"?multichannelEnabled()&&whatsappCtaProblem(e.text,e.websiteButtons)===null:
   platform==="facebook"?multichannelEnabled()&&facebookButtonTemplateProblem(e.text,e.websiteButtons)===null:
   false));
/**
 * knowledge_ai effect of an AI step: committed only while FLOW_AI_STEP_ENABLED
 * and FLOW_RAG_ENABLED are on, on Instagram, in the exact planner shape
 * (message, empty text, no buttons). The Outbox worker generates the answer
 * (aiStep.ts). OFF: any effect carrying "source" is refused, as before.
 */
const aiEffectOk=(e:ChainPlan["effects"][number],platform:string)=>!("source" in e)||
 (platform==="instagram"&&aiStepEnabled()&&e.kind==="message"&&
  (e as {source?:unknown}).source==="knowledge_ai"&&(e as {text?:unknown}).text===""&&
  safeId(e.nodeId)&&!("websiteButtons" in e));
/**
 * A handoff ends the automated flow: it must be the LAST effect and the run
 * must end in status "handoff" (and "handoff" only with that effect).
 * `platform` = the event's account platform (default Instagram, unchanged).
 */
export const safePlan=(plan:ChainPlan,platform:string="instagram")=>{
 const kinds=liveEffectKinds();
 return !plan.error&&plan.state.status!=="blocked"&&
 ["completed","sleeping","awaiting_input","handoff"].includes(plan.state.status)&&
 plan.effects.length>=1&&plan.effects.length<=MAX_CHAIN_EFFECTS&&
 plan.effects.every((e,i)=>e.seq===i&&
  kinds.includes(e.kind)&&aiEffectOk(e,platform)&&imageEffectOk(e,platform)&&websiteEffectOk(e,platform)&&
  richQuestionEffectOk(e,platform)&&galleryEffectOk(e,platform)&&
  (e.kind!=="handoff"||i===plan.effects.length-1))&&
 (plan.state.status==="handoff")===(plan.effects[plan.effects.length-1].kind==="handoff");
};
/** After a typed answer a flow may also end silently (answer -> end). */
const safeAnswerPlan=(plan:ChainPlan,platform:string="instagram")=>safePlan(plan,platform)||
 (!plan.error&&plan.state.status==="completed"&&plan.effects.length===0);

export type DurableEvent={
 tenantId:string;accountId:string;conversationId:string;inboundId:string;
 eventId:string;platform:string;selectedChoiceId?:string|null;
 /**
  * Inbound text, used ONLY as the answer to a waiting text/email/phone
  * question and, for a NEW run of a keyword-trigger flow, for the keyword
  * match (triggerKeywords.ts). Never logged or stored by this module; above
  * MAX_INBOUND_ANSWER_CHARS it is ignored (an invalid answer).
  */
 text?:string|null;
 /**
  * True only when the provider itself supplied this message id (set where
  * milan-api/index.ts derives it). Fail closed: absent/false/non-true means
  * synthetic, and the event falls back to V2 before any database access.
  */
 providerEventIdGenuine:boolean;
 /**
  * True only when milan-api proved this is the conversation's first customer
  * DM (conversationStart.ts). Used ONLY when selecting a NEW run: a trigger
  * with messageScope "conversation_start" needs exactly true. Resume paths
  * (waiting question, button tap) never read it. Absent = not a start.
  */
 conversationStart?:boolean|null;
};
type Db=Pick<SupabaseClient,"from"|"rpc">;
/**
 * Result taxonomy (milan-api/index.ts acts on it):
 *  fallback: KNOWN that this path does not own the event (gates off,
 *            ineligible/no matching durable flow, waiting run ended): the V2/AI
 *            path decides, exactly as before.
 *  handled:  KNOWN TERMINAL outcome: a flow owns the event (claim acquired /
 *            run started or resumed), it was already claimed by a prior
 *            delivery (duplicate), a replay of the run's own start event, a
 *            button tap with no waiting run (re-entered or silently refused,
 *            see reenterButtonChoice), a pending human handoff, a re-ask, a
 *            re-ask bound handed to staff, or a RESUME plan
 *            the engine deterministically refuses. Never re-processed.
 *            (A refused plan of a NEW run, or workers that are not ready,
 *            is "fallback": nothing was claimed, V2/AI answers once.)
 *  retry:    UNKNOWN state: a READ error (switches, prior delivery, waiting
 *            runs, activations, publications, handoff queue), an unconfirmed
 *            cancel or claim RPC error, ambiguous data (two waiting runs, a
 *            foreign row) or an exception. No flow ran, no AI answers, nothing
 *            new is owned; the caller keeps the event retryable
 *            (inboundRoutingRetry.ts, bounded + observable). A retry is safe:
 *            every step re-checks the claim first (priorDelivery) and every
 *            write is a claim-first idempotent RPC.
 */
type Result="fallback"|"handled"|"retry";
/**
 * milan-api/index.ts substitutes `ig_${Date.now()}` when Meta sends no
 * message id. Such an id is new on every delivery, so neither the messages
 * index nor the claim key can recognize a replay: it is never a dedupe key.
 * Provenance comes ONLY from the explicit providerEventIdGenuine flag, never
 * from the id's format; without `true` the durable path refuses the event
 * before any database access (V2 unchanged).
 */
const validEvent=(e:DurableEvent)=>
 [e.tenantId,e.accountId,e.conversationId,e.inboundId].every(x=>
  typeof x==="string"&&/^[a-f\d]{8}-[a-f\d-]{27,36}$/i.test(x))&&
 typeof e.eventId==="string"&&e.eventId.length>=1&&e.eventId.length<=256&&
 e.providerEventIdGenuine===true&&(e.platform==="instagram"||
  (isMultichannel(e.platform)&&multichannelEnabled()));
type Prior="new"|"claimed"|"redelivered"|"error";
/**
 * READ-ONLY "already received?" check, run before anything can cancel,
 * supersede or resume a run. It consumes nothing, so a new free-text event
 * still reaches V2's own exclusive claim after its cancel.
 *  claimed:     the exact claim key (tenant, account, platform, provider id)
 *               exists: this event was already processed (V2 would see a
 *               duplicate claim and stay silent).
 *  redelivered: another inbound row of THIS tenant/conversation carries the
 *               same provider id (possible only without the messages unique
 *               index, or when its pre-check was skipped): a repeat delivery.
 */
async function priorDelivery(db:Db,event:DurableEvent):Promise<Prior>{
 const [claim,inbound]=await Promise.all([
  db.from("automation_message_claims").select("id")
   .eq("tenant_id",event.tenantId).eq("channel_account_id",event.accountId)
   .eq("platform",event.platform).eq("provider_event_id",event.eventId).limit(1),
  db.from("messages").select("id")
   .eq("tenant_id",event.tenantId).eq("conversation_id",event.conversationId)
   .eq("direction","in").eq("wa_message_id",event.eventId).limit(2)
 ]);
 if(claim.error||inbound.error||!Array.isArray(claim.data)||!Array.isArray(inbound.data))
  return "error";
 if(claim.data.length>0)return "claimed";
 if(inbound.data.some(m=>!record(m)||m.id!==event.inboundId))return "redelivered";
 return "new";
}
type CancelReason="free_text"|"revision_inactive";
/** Tenant-scoped cancel; true only when the RPC itself succeeded. */
async function cancelRun(db:Db,tenantId:string,runId:string,reason:CancelReason,
 expect:string):Promise<boolean>{
 const r=await db.rpc("flow_cancel_run",{
  p_tenant:tenantId,p_run:runId,p_reason:reason,p_expect_status:expect
 });
 // data=false means the run already left that state (tap/expiry won): not an error.
 return !r.error&&typeof r.data==="boolean";
}
/**
 * Ends a waiting run and hands the message to the existing V2/AI path.
 * Fails closed (handled) only when the cancel cannot be confirmed.
 */
async function cancelThenFallback(db:Db,tenantId:string,runId:string,
 reason:"free_text"|"revision_inactive"):Promise<Result>{
 if(await cancelRun(db,tenantId,runId,reason,"awaiting_input"))return "fallback";
 // Unconfirmed cancel (RPC error): state unknown, nothing claimed -> retry.
 console.warn("[flow-durable] waiting run cancel unconfirmed");
 return "retry";
}
/** Bound of the tenant-wide queued-handoff read (a full page fails closed). */
export const PENDING_HANDOFF_SCAN=100;
/**
 * Age limit of a queued handoff that may still silence a conversation. Must
 * equal flow-internal-worker INTERNAL_STALE_MINUTES (the worker never executes
 * an older one), so a handoff that can no longer run never holds the
 * conversation, whether or not FLOW_INTERNAL_ACTIONS_ENABLED is on.
 */
export const PENDING_HANDOFF_MAX_MINUTES=1440;
/**
 * READ-ONLY: is a handoff of THIS tenant/account/conversation committed but
 * not yet executed (outbox effect pending or leased) and younger than
 * PENDING_HANDOFF_MAX_MINUTES? Between the commit and the internal worker
 * switching conversations.transferred, the conversation must stay silent like
 * a human takeover. Executed, cancelled, failed (dead_letter) or expired
 * handoffs do not hold anything; expired rows are filtered in the query so
 * they never count toward the full-page cap. Errors fail closed.
 */
async function pendingHandoff(db:Db,event:DurableEvent):Promise<"none"|"pending"|"error">{
 const cutoff=new Date(Date.now()-PENDING_HANDOFF_MAX_MINUTES*60000).toISOString();
 const queued=await db.from("automation_flow_outbox").select("run_id,tenant_id")
  .eq("tenant_id",event.tenantId).eq("effect_kind","handoff")
  .in("delivery_status",["pending","leased"]).gt("created_at",cutoff)
  .limit(PENDING_HANDOFF_SCAN);
 if(queued.error||!Array.isArray(queued.data))return "error";
 if(queued.data.length>=PENDING_HANDOFF_SCAN)return "error";
 const runIds=[...new Set((queued.data as RecordValue[])
  .filter(r=>record(r)&&r.tenant_id===event.tenantId&&typeof r.run_id==="string")
  .map(r=>r.run_id as string))];
 if(runIds.length===0)return "none";
 const runs=await db.from("automation_flow_runs").select("id,tenant_id,channel_account_id,conversation_id")
  .eq("tenant_id",event.tenantId).eq("conversation_id",event.conversationId)
  .in("id",runIds).limit(PENDING_HANDOFF_SCAN);
 if(runs.error||!Array.isArray(runs.data))return "error";
 return (runs.data as RecordValue[]).some(r=>record(r)&&r.tenant_id===event.tenantId&&
  r.conversation_id===event.conversationId&&runIds.includes(r.id as string))?"pending":"none";
}
type Claimed="acquired"|Result;
/**
 * Exclusive inbound claim for the durable path.
 * TEST mode (test_only tenants): flow_claim_inbound (20261028220000),
 * unchanged; anything but an acquired 'flow' claim fails closed.
 * PRODUCTION CANARY mode (production_approved, test_only=false):
 * flow_claim_inbound_durable (20261029170000), which re-verifies the
 * operator-registered canary tenant/account/platform, switches, activation
 * and ownership in SQL. No row = not eligible and NO claim was written, so
 * the inbound is left to V2 ("fallback"); an RPC error also writes no claim
 * here (or, if it did, V2's own claim then sees a duplicate and stays
 * silent), so it falls back too. A returned non-acquired row means another
 * delivery already owns this event.
 */
async function claimInbound(db:Db,event:DurableEvent,canary:boolean):Promise<Claimed>{
 if(canary){
  const r=await db.rpc("flow_claim_inbound_durable",{
   p_tenant_id:event.tenantId,p_account_id:event.accountId,
   p_platform:event.platform,p_provider_event_id:event.eventId,
   p_conversation_id:event.conversationId,p_inbound_message_id:event.inboundId
  });
  // RPC error: unknown whether the canary claim committed -> retry (a retry
  // re-reads the claim first). No row = KNOWN not eligible -> V2 (unchanged).
  if(r.error||!Array.isArray(r.data))return "retry";
  if(r.data.length===0)return "fallback";
  return r.data.length===1&&r.data[0].acquired===true&&r.data[0].route==="flow"?
   "acquired":"handled";
 }
 const claim=await db.rpc("flow_claim_inbound",{
  p_tenant_id:event.tenantId,p_account_id:event.accountId,
  p_platform:event.platform,p_provider_event_id:event.eventId,
  p_conversation_id:event.conversationId,p_inbound_message_id:event.inboundId,
  p_engine_ready:true
 });
 // RPC error / malformed reply: unknown whether a claim committed. A retry
 // re-reads the claim first (priorDelivery): committed -> duplicate, else
 // claims again. Never two owners (unique claim key).
 if(claim.error||!Array.isArray(claim.data))return "retry";
 if(claim.data.length!==1||claim.data[0].acquired!==true||claim.data[0].route!=="flow")
  return "handled";
 return "acquired";
}
/**
 * Max re-asks per waiting question (typed text/email/phone AND button
 * questions). The next unusable message ends the run and hands the
 * conversation to staff (endWithStaffHandoff); it is never given to the AI.
 */
export const MAX_REASKS=3;
type TypedQuestion={nodeId:string;mode:DurableAnswerMode;text:string};
/** The whitelisted text/email/phone question the run waits at, else null. */
function typedQuestionAt(raw:unknown,nodeId:unknown,platform="instagram"):TypedQuestion|null{
 if(typeof nodeId!=="string"||!supportedDurableDocument(raw,platform))return null;
 const n=(raw.nodes as unknown as RecordValue[]).find(x=>x.id===nodeId);
 const d=n?.data as RecordValue|undefined;
 return d&&d.kind==="question"&&durableAnswerMode(d.inputMode)&&typeof d.text==="string"?
  {nodeId,mode:d.inputMode,text:d.text}:null;
}
/**
 * True when the run waits at a step-button question (question inputMode
 * "buttons", or a message with step buttons) of a whitelisted document.
 */
function buttonQuestionAt(doc:FlowDocument,nodeId:string):boolean{
 const d=(doc.nodes as unknown as RecordValue[]).find(x=>x.id===nodeId)?.data as RecordValue|undefined;
 if(!d||!Array.isArray(d.options)||d.options.length<1)return false;
 return (d.kind==="question"&&d.inputMode==="buttons")||
  (d.kind==="message"&&stepButtons(d.options,1));
}
/**
 * Invalid-answer counter of one question. "__" names can never be read or
 * written by a document (fieldOk) or rendered; it exists only while the run
 * waits at that node and is removed by the valid answer (typed) or tap.
 */
export const reaskField=(nodeId:string)=>"__reask_"+hash32(nodeId).toString(16).padStart(8,"0");
const withoutReaskCounters=(v:Record<string,string>)=>
 Object.fromEntries(Object.entries(v).filter(([k])=>!k.startsWith("__reask_")));
/** Re-asks already sent for nodeId (an unreadable counter counts as the bound). */
const reaskCount=(variables:Record<string,string>,nodeId:string)=>{
 const raw=variables[reaskField(nodeId)];
 return raw===undefined?0:/^[0-9]$/.test(String(raw))?Number(raw):MAX_REASKS;
};
/** Effect key of a re-ask: never equal to a planner key (extra "reask" element). */
const reaskKey=(state:RuntimeState,eventId:string,nodeId:string)=>
 JSON.stringify([state.flowId,state.revision,eventId,state.stepCount,nodeId,"reask"]);
type ResumeNext={nodeId:string;stepCount:number;status:string;
 variables:Record<string,string>;wakeAt:number|null};
/**
 * Claim + commit of a resume or re-ask through the unchanged
 * flow_resume_button_run (claim 'flow' route, receipt per provider event,
 * FOR UPDATE on the expected step/node), so a redelivered or concurrent copy
 * of the same message can never resume or re-ask twice.
 */
async function commitResume(db:Db,event:DurableEvent,canary:boolean,runId:string,
 state:RuntimeState,next:ResumeNext,effects:ReturnType<typeof effectsPayload>,label:string):Promise<Result>{
 const claimed=await claimInbound(db,event,canary);
 if(claimed!=="acquired")return claimed;
 const r=await db.rpc("flow_resume_button_run",{
  p_tenant:event.tenantId,p_run:runId,p_event:event.eventId,
  p_inbound:event.inboundId,p_expect_step:state.stepCount,
  p_expect_node:state.nodeId,p_next:next.nodeId,
  p_next_step:next.stepCount,p_status:next.status,
  p_variables:next.variables,
  p_wake:next.wakeAt?new Date(next.wakeAt).toISOString():null,
  p_effects:effects
 });
 if(r.error||r.data!==true)
  console.warn("[flow-durable] "+label+" continuation pending manual review");
 return "handled";
}
/**
 * Re-ask bound reached (or no step budget left) on a waiting question: the
 * customer keeps sending messages the flow cannot use, so the run ends and a
 * person takes over (never the AI). Order (each step idempotent, so a retry
 * repeats them safely):
 *  1. hand the conversation to staff (_shared/conversationHandoff.ts, the
 *     same 'ai_handoff' patch as the handoff effect and the AI escalation).
 *     From here milan-api's ownership check stops every later delivery
 *     (live human takeover) before the durable path, so a retry can never
 *     start a new run or reach the AI;
 *  2. end the waiting run (flow_cancel_run, reason free_text; false = it
 *     already left awaiting_input, which is fine);
 *  3. claim the inbound as 'flow' (dedupe receipt for later copies).
 * An unconfirmed handoff or cancel is "retry"; otherwise "handled", never
 * "fallback" (the AI must not answer after the takeover). Logs carry codes only.
 */
async function endWithStaffHandoff(db:Db,event:DurableEvent,canary:boolean,runId:string):Promise<Result>{
 const h=await handOffConversation(db,{tenantId:event.tenantId,
  conversationId:event.conversationId,accountId:event.accountId,nowMs:Date.now()});
 if(h.status==="error"||h.status==="missing"){
  console.warn("[flow-durable] re-ask bound handoff unconfirmed",{code:"handoff_"+h.status});
  return "retry";
 }
 if(!await cancelRun(db,event.tenantId,runId,"free_text","awaiting_input")){
  console.warn("[flow-durable] re-ask bound cancel unconfirmed",{code:"cancel_unconfirmed"});
  return "retry";
 }
 const claimed=await claimInbound(db,event,canary);
 return claimed==="retry"?"retry":"handled";
}
/**
 * Typed answer to the waiting question, after priorDelivery, the run scope
 * checks and the activation check. Both outcomes commit through
 * commitResume. The answer is never logged or put into an error.
 *  valid:   normalized value -> variables[inputField]; plan from the next
 *           node with planUntilWait (same safety rules as a tap).
 *  invalid: the run stays awaiting_input at the SAME node (step + 1, counter
 *           + 1) with one plain re-ask message; after MAX_REASKS the run ends
 *           and staff take over (endWithStaffHandoff).
 */
async function answerTypedQuestion(db:Db,event:DurableEvent,canary:boolean,runId:string,
 doc:FlowDocument,state:RuntimeState,q:TypedQuestion):Promise<Result>{
 const variables=record(state.variables)?state.variables as Record<string,string>:{};
 const answer=normalizeDurableAnswer(q.mode,event.text);
 if(answer!==null){
  const plan=planUntilWait(doc,{...state,variables:withoutReaskCounters(variables)},{
   eventKey:event.eventId,nowMs:Date.now(),seed:seedFromEventKey(event.eventId),answer
  });
  if(!safeAnswerPlan(plan,event.platform))return "handled";
  return commitResume(db,event,canary,runId,state,plan.state,effectsPayload(plan.effects),"typed answer");
 }
 const count=reaskCount(variables,q.nodeId);
 // Bound reached (or no step budget left): the run ends, staff take over.
 if(count>=MAX_REASKS||state.stepCount+1>150)return endWithStaffHandoff(db,event,canary,runId);
 const effect={kind:"message" as const,
  idempotencyKey:reaskKey(state,event.eventId,q.nodeId),
  nodeId:q.nodeId,
  text:reaskText(q.mode,renderCollectedTemplate(q.text,variables,collectedFields(doc))),seq:0};
 return commitResume(db,event,canary,runId,state,{nodeId:q.nodeId,stepCount:state.stepCount+1,
  status:"awaiting_input",variables:{...variables,[reaskField(q.nodeId)]:String(count+1)},wakeAt:null},
  effectsPayload([effect]),"typed answer");
}
/**
 * Free text (or a missing payload) while the run waits at a BUTTON question,
 * after priorDelivery, the run scope checks, the activation check and the
 * supported-document check. The SAME question is sent again with its buttons:
 * the planner re-plans the waiting node (status "ready"), so text, labels and
 * rendering are exactly the original ask; the run stays awaiting_input at
 * that node (step + 1, counter + 1). The effect key is the typed re-ask key.
 * After MAX_REASKS the run ends and staff take over (endWithStaffHandoff).
 * The customer's text is never read, stored or logged here.
 */
async function reaskButtonQuestion(db:Db,event:DurableEvent,canary:boolean,runId:string,
 doc:FlowDocument,state:RuntimeState):Promise<Result>{
 const variables=record(state.variables)?state.variables as Record<string,string>:{};
 const count=reaskCount(variables,state.nodeId);
 if(count>=MAX_REASKS||state.stepCount+1>150)return endWithStaffHandoff(db,event,canary,runId);
 const next={...variables,[reaskField(state.nodeId)]:String(count+1)};
 const plan=planUntilWait(doc,{...state,status:"ready",variables:next},{
  eventKey:event.eventId,nowMs:Date.now(),seed:seedFromEventKey(event.eventId)
 });
 // Exactly one question effect at the same node, the run waiting there again.
 if(!safePlan(plan,event.platform)||plan.state.status!=="awaiting_input"||
    plan.state.nodeId!==state.nodeId||plan.state.stepCount!==state.stepCount+1||
    plan.effects.length!==1||plan.effects[0].kind!=="question"||
    plan.effects[0].nodeId!==state.nodeId)return "handled";
 const effect={...plan.effects[0],idempotencyKey:reaskKey(state,event.eventId,state.nodeId)};
 return commitResume(db,event,canary,runId,state,{nodeId:state.nodeId,stepCount:state.stepCount+1,
  status:"awaiting_input",variables:next,wakeAt:null},effectsPayload([effect]),"button re-ask");
}
const UUID_SHAPE=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * New durable run: claim (+ canary audit) + supersede + begin in ONE
 * transaction (20261029330000 flow_claim_begin_durable_run, p_canary picks
 * flow_claim_inbound_durable or test-mode flow_claim_inbound). The SQL rolls
 * the claim back whenever the start is refused or raises. A thrown request,
 * an RPC error or an empty result is AMBIGUOUS from here (the transaction
 * may have committed before the response was lost), so the SAME call with
 * the SAME arguments is retried exactly once, without delay or re-planning:
 * the claim unique entry makes it idempotent. Attempt 2: (false,NULL) means
 * the first attempt (or another delivery) committed -> "handled"; (true,run)
 * -> "handled"; empty -> nothing committed, V2 answers ("fallback"); a
 * second throw/error -> "retry" (unknown: no AI; the event stays retryable),
 * logged ambiguous_after_retry. A committed start (acquired=true) is "handled" even if its run id
 * looks malformed: a run exists, so V2 would only duplicate it. An
 * unexpected shape on attempt 1 falls back without retry. Logs carry only
 * {attempt,outcome,code?}: no ids, text or arguments.
 */
async function claimAndStart(db:Db,event:DurableEvent,canary:boolean,
 step:RecordValue):Promise<Result>{
 const warn=(detail:RecordValue)=>console.warn("[flow-durable] atomic start",detail);
 const args={
  p_canary:canary,p_tenant:event.tenantId,p_account:event.accountId,
  p_platform:event.platform,p_event:event.eventId,
  p_conversation:event.conversationId,p_inbound:event.inboundId,...step
 };
 type Outcome={kind:"ambiguous";outcome:"exception"|"rpc_error"|"empty";code?:string}|
  {kind:"row";acquired:boolean;runOk:boolean}|{kind:"unexpected"};
 const call=async():Promise<Outcome>=>{
  let r:{data:unknown;error:unknown};
  try{
   r=await db.rpc("flow_claim_begin_durable_run",args);
  }catch{
   return {kind:"ambiguous",outcome:"exception"};
  }
  try{
   if(r.error){
    const code=record(r.error)&&typeof r.error.code==="string"&&
     /^([0-9A-Z]{5}|PGRST[0-9]{3})$/.test(r.error.code)?r.error.code:"unknown";
    return {kind:"ambiguous",outcome:"rpc_error",code};
   }
   if(!Array.isArray(r.data)||r.data.length===0)return {kind:"ambiguous",outcome:"empty"};
   const row=r.data.length===1&&record(r.data[0])?r.data[0]:null;
   if(row?.acquired===false)return {kind:"row",acquired:false,runOk:true};
   if(row?.acquired===true)return {kind:"row",acquired:true,
    runOk:typeof row.run_id==="string"&&UUID_SHAPE.test(row.run_id)};
   return {kind:"unexpected"};
  }catch{
   return {kind:"unexpected"};
  }
 };
 const first=await call();
 if(first.kind==="row"){
  if(!first.runOk)warn({attempt:1,outcome:"unexpected_result"});
  return "handled";
 }
 if(first.kind==="unexpected"){
  warn({attempt:1,outcome:"unexpected_result"});
  return "fallback";
 }
 warn(first.code===undefined?{attempt:1,outcome:first.outcome}:
  {attempt:1,outcome:first.outcome,code:first.code});
 const second=await call();
 if(second.kind==="row"){
  warn({attempt:2,outcome:second.runOk?(second.acquired?"acquired_true":"acquired_false"):"unexpected_result"});
  return "handled";
 }
 if(second.kind==="ambiguous"&&second.outcome==="empty"){
  warn({attempt:2,outcome:"empty"});
  return "fallback";
 }
 if(second.kind==="unexpected"){
  warn({attempt:2,outcome:"unexpected_result"});
  return "fallback";
 }
 warn(second.code===undefined?{attempt:2,outcome:"ambiguous_after_retry"}:
  {attempt:2,outcome:"ambiguous_after_retry",code:second.code});
 // The function itself is missing (migration 20261029330000 not applied):
 // KNOWN that nothing committed -> V2 answers, the documented fail-safe.
 if(second.code==="PGRST202"||second.code==="42883")return "fallback";
 // Still unknown whether a start committed: retryable (no AI). A redelivery
 // re-reads the claim first (committed -> duplicate/handled, else starts once).
 return "retry";
}
/**
 * READINESS GUARD of a NEW durable run (flow-claim-then-silence fix).
 *
 * A durable run never answers from this function: its reply is produced later
 * by flow-outbox-worker (every plan), flow-runtime-worker (any delay) and
 * flow-internal-worker (tag/notify/handoff). Once a run is started the event
 * is "handled" and neither V2 nor the AI answers it, so starting a run the
 * workers cannot serve leaves the customer with no reply at all. Before
 * claimAndStart the ingress therefore requires:
 *  1. (durableWorkerGatesOpen, no IO) the SAME operator gates the workers
 *     check before doing any work: FLOW_WORKERS_OPERATOR_RELEASE,
 *     FLOW_OUTBOX_SEND_ENABLED + FLOW_ATOMIC_CONSUME_READY and a field key
 *     (outbox), FLOW_DURABLE_SCHEDULER_ENABLED when the document has a delay,
 *     FLOW_RICH_BUTTONS_ENABLED when it has buttons, FLOW_INTERNAL_ACTIONS_ENABLED
 *     when it has tag/untag/notify/handoff. Edge secrets are project-wide, so
 *     milan-api reads the values the workers read. Fail-closed: any error or
 *     missing value = not ready.
 *  2. (durableWorkersStalled, two bounded tenant-scoped reads) NO evidence
 *     that the workers are not running: a sleeping run of this account still
 *     not woken DURABLE_STALL_GRACE_MINUTES after its wake time, or a
 *     message/question effect of this tenant still pending after the same
 *     grace (the crons tick every minute).
 * Not ready -> "fallback" BEFORE any claim: nothing is claimed, started,
 * cancelled or superseded, and V2 / the legacy AI answers under its own
 * exclusive claim (one reply at most, as for an ineligible document). A read
 * error is unknown state -> "retry" (no flow, no AI; event stays retryable).
 *
 * LIMIT (what the ingress cannot know): a worker that is configured but
 * rejected or unreachable (e.g. the cron bearer answering 401) is invisible
 * here until the first run/effect is overdue, so the events of the first
 * DURABLE_STALL_GRACE_MINUTES of an outage are still claimed. Closing that
 * window needs a positive worker heartbeat (schema + an always-on cron tick):
 * an owner decision, not implemented. Resume paths (button tap, typed
 * answer) are unchanged: their run already exists.
 */
export const DURABLE_STALL_GRACE_MINUTES=3;
export const DURABLE_STALL_SCAN=20;
const WORKER_KINDS=["message","question"];
export function durableWorkerGatesOpen(needs:{scheduler:boolean;buttons:boolean;internal:boolean}):boolean{
 try{
  const on=(k:string)=>Deno.env.get(k)==="true";
  return workersReleased(k=>Deno.env.get(k))&&
   on("FLOW_OUTBOX_SEND_ENABLED")&&on("FLOW_ATOMIC_CONSUME_READY")&&
   (Deno.env.get("FIELD_ENCRYPTION_KEY")??"").length>0&&
   (!needs.scheduler||on("FLOW_DURABLE_SCHEDULER_ENABLED"))&&
   (!needs.buttons||on("FLOW_RICH_BUTTONS_ENABLED"))&&
   (!needs.internal||on("FLOW_INTERNAL_ACTIONS_ENABLED"));
 }catch{return false;}
}
/**
 * READ-ONLY stall evidence, scoped to the verified tenant (and account for
 * runs). Rows that are not exactly this tenant/account are ignored; a full
 * page of pending effects counts as a backlog (stalled).
 */
export async function durableWorkersStalled(db:Db,event:{tenantId:string;accountId:string},
 nowMs:number):Promise<"ok"|"stalled"|"error">{
 const cutoffMs=nowMs-DURABLE_STALL_GRACE_MINUTES*60000;
 const cutoff=new Date(cutoffMs).toISOString();
 const [runs,effects]=await Promise.all([
  db.from("automation_flow_runs").select("id,tenant_id,channel_account_id,run_status,wake_at")
   .eq("tenant_id",event.tenantId).eq("channel_account_id",event.accountId)
   .eq("run_status","sleeping").lte("wake_at",cutoff).limit(1),
  db.from("automation_flow_outbox").select("id,tenant_id,delivery_status,effect_kind,created_at")
   .eq("tenant_id",event.tenantId).eq("delivery_status","pending")
   .in("effect_kind",WORKER_KINDS).lte("created_at",cutoff).limit(DURABLE_STALL_SCAN)
 ]);
 if(runs.error||effects.error||!Array.isArray(runs.data)||!Array.isArray(effects.data))return "error";
 const at=(v:unknown)=>typeof v==="string"?Date.parse(v):Number.NaN;
 if((runs.data as unknown[]).some(r=>record(r)&&r.tenant_id===event.tenantId&&
   r.channel_account_id===event.accountId&&r.run_status==="sleeping"&&at(r.wake_at)<=cutoffMs))
  return "stalled";
 if((effects.data as unknown[]).some(e=>record(e)&&e.tenant_id===event.tenantId&&
   e.delivery_status==="pending"&&WORKER_KINDS.includes(String(e.effect_kind))&&at(e.created_at)<=cutoffMs))
  return "stalled";
 return "ok";
}
/**
 * Static part of the durable gate (no IO): FLOW_DURABLE_INGRESS_ENABLED and the platform rule of
 * validEvent, plus the registry fact the caller already read (ADR-012 S1: the account is allowed
 * only when the operator registry holds exactly (tenant, account, platform); the secret allowlist is
 * no longer consulted). True does not mean a run starts (switches, prior delivery, waiting runs, the
 * SQL re-checks still apply); it only tells the V2 path that durable documents of this account are
 * ranked by the same selection (flowPrepareMessage.ts PrepareOptions.durableDocument). Fail-closed:
 * any error, and any registry status other than "registered" (missing, another account, unreadable)
 * -> false.
 */
export function durableIngressConfigured(platform:string,registered:boolean):boolean{
 try{
  return registered===true&&Deno.env.get("FLOW_DURABLE_INGRESS_ENABLED")==="true"&&
   (platform==="instagram"||(isMultichannel(platform)&&multichannelEnabled()));
 }catch{return false;}
}
/**
 * The registry fact for durableIngressConfigured, read only when the cheap static conditions already
 * hold (so a deployment with durable ingress off, or an unsupported platform, costs no query). One
 * primary-key read on a small table; never cached across requests (a removed row must stop traffic at
 * once). A read error is "unavailable" -> not registered (V2 behaves as for an unregistered account).
 */
export async function durableRegistered(db:Db,tenantId:string,accountId:string,platform:string):Promise<boolean>{
 try{
  if(Deno.env.get("FLOW_DURABLE_INGRESS_ENABLED")!=="true"||
     !(platform==="instagram"||(isMultichannel(platform)&&multichannelEnabled())))return false;
  return await durableRegistryStatus(db,{tenantId,accountId,platform})==="registered";
 }catch{return false;}
}
/**
 * BUTTON RE-ENTRY (ManyChat behaviour): every step button of a question the
 * customer already received keeps working, repeatedly, after its run ended or
 * moved on. Used for a tap ("flow-choice:<id>") when NO run waits, or when the
 * waiting run's CURRENT button question does not own the id. Rule:
 *  1. Kill switch FLOW_BUTTON_REENTRY_DISABLED exactly "true" (or an env read
 *     error) -> "not_found": the caller keeps today's behaviour.
 *  2. Owner flow: among the ACTIVE activations of the verified tenant/account/
 *     platform (exact activated revision, listActiveFlowDocuments), those whose
 *     document passes supportedDurableDocument and has exactly ONE step-button
 *     question/message (buttonQuestionAt) with an option of this exact id
 *     (step action). None -> "not_found" (unknown id, removed option,
 *     deactivated flow/revision, gallery, typed question).
 *  3. Evidence: at least one automation_flow_runs row of THIS tenant/account/
 *     conversation and THAT flow_key (any status/revision). None ->
 *     "not_found" (a crafted id of a flow this conversation never ran).
 *     More than one evidenced owner flow (copied ids) -> refused (silent).
 *  4. Abuse guard: >= REENTRY_MAX_PER_WINDOW runs of this conversation touched
 *     (updated_at) in the last REENTRY_WINDOW_MINUTES -> silent ("handled").
 *     Derived from run rows only; it over-counts (normal starts too), never under.
 *  5. Pending committed handoff -> silent, as for any new run.
 *  6. Plan from the question node: state awaiting_input at that node, step 0,
 *     no variables, answer = the tapped id (planUntilWait, same safePlan).
 *  7. Same worker readiness gates / stall check as a normal start.
 *  8. Commit: claimAndStart (flow_claim_begin_durable_run, unchanged SQL):
 *     claim-first per provider event id, then flow_begin_durable_run_superseding
 *     ends every other active run of the conversation with reason 'superseded'
 *     in the SAME transaction, then inserts the new run at the trigger node
 *     (p_start: the SQL requires the trigger) and commits the planned step.
 * Every refusal after an owner flow was found is "handled" (silent), never a
 * fallback to the legacy AI. Read errors -> "retry". Logs: fixed codes only.
 */
export const REENTRY_MAX_PER_WINDOW=20;
export const REENTRY_WINDOW_MINUTES=60;
export const buttonReentryEnabled=()=>{
 try{return Deno.env.get("FLOW_BUTTON_REENTRY_DISABLED")!=="true";}catch{return false;}
};
/** The ONE step-button node of `doc` owning option `choice`, else null. */
export function choiceQuestionNode(doc:FlowDocument,choice:string):string|null{
 const hits=(doc.nodes as unknown as RecordValue[]).filter(n=>{
  if(typeof n.id!=="string"||!buttonQuestionAt(doc,n.id))return false;
  const opts=(n.data as RecordValue).options as unknown[];
  return opts.some(o=>record(o)&&o.id===choice&&(o.action===undefined||o.action==="step"));
 });
 return hits.length===1?hits[0].id as string:null;
}
type Reentry=Result|"not_found";
async function reenterButtonChoice(db:Db,event:DurableEvent,canary:boolean,choice:string):Promise<Reentry>{
 if(!buttonReentryEnabled()||!safeId(choice))return "not_found";
 const warn=(code:string)=>console.warn("[flow-durable] button re-entry",{code});
 const active=await listActiveFlowDocuments(db,
  {tenantId:event.tenantId,accountId:event.accountId,platform:event.platform});
 if(active===null)return "retry";
 const owners:Array<{flowKey:string;revision:number;doc:FlowDocument;nodeId:string}>=[];
 for(const c of active){
  const d=c.document;
  if(!supportedDurableDocument(d,event.platform))continue;
  const nodeId=choiceQuestionNode(d,choice);
  if(nodeId)owners.push({flowKey:c.flowKey,revision:c.revision,doc:d,nodeId});
 }
 if(owners.length===0)return "not_found";
 const evidence=await Promise.all(owners.map(o=>db.from("automation_flow_runs")
  .select("id,tenant_id,channel_account_id,conversation_id,flow_key")
  .eq("tenant_id",event.tenantId).eq("channel_account_id",event.accountId)
  .eq("conversation_id",event.conversationId).eq("flow_key",o.flowKey).limit(1)));
 if(evidence.some(r=>r.error||!Array.isArray(r.data)))return "retry";
 const seen=owners.filter((o,i)=>(evidence[i].data as unknown[]).some(r=>record(r)&&
  r.tenant_id===event.tenantId&&r.channel_account_id===event.accountId&&
  r.conversation_id===event.conversationId&&r.flow_key===o.flowKey));
 if(seen.length===0)return "not_found";
 if(seen.length>1){warn("reentry_ambiguous");return "handled";}
 const owner=seen[0];
 const nowMs=Date.now();
 const cutoffMs=nowMs-REENTRY_WINDOW_MINUTES*60000;
 const recent=await db.from("automation_flow_runs")
  .select("id,tenant_id,channel_account_id,conversation_id,updated_at")
  .eq("tenant_id",event.tenantId).eq("channel_account_id",event.accountId)
  .eq("conversation_id",event.conversationId).gt("updated_at",new Date(cutoffMs).toISOString())
  .limit(REENTRY_MAX_PER_WINDOW);
 if(recent.error||!Array.isArray(recent.data))return "retry";
 // Rows without a readable timestamp count (fail toward the cap).
 const touched=(recent.data as unknown[]).filter(r=>record(r)&&r.tenant_id===event.tenantId&&
  r.conversation_id===event.conversationId&&
  !(typeof r.updated_at==="string"&&Date.parse(r.updated_at)<=cutoffMs)).length;
 if(touched>=REENTRY_MAX_PER_WINDOW){warn("reentry_cap");return "handled";}
 const handoff=await pendingHandoff(db,event);
 if(handoff==="error")return "retry";
 if(handoff!=="none")return "handled";
 const doc=owner.doc;
 const trigger=createRuntimeState(doc,owner.flowKey,owner.revision).nodeId;
 const plan=planUntilWait(doc,{flowId:owner.flowKey,revision:owner.revision,nodeId:owner.nodeId,
  status:"awaiting_input",stepCount:0,variables:{},wakeAt:null},{
  eventKey:event.eventId,nowMs,seed:seedFromEventKey(event.eventId),answer:choice
 });
 if(!safePlan(plan,event.platform)||plan.state.stepCount<1){warn("reentry_plan_refused");return "handled";}
 if(!durableWorkerGatesOpen({...durableRuntimeNeeds(doc),internal:durableNeedsInternalActions(doc)})){
  warn("worker_gates_closed");return "handled";
 }
 const stall=await durableWorkersStalled(db,event,Date.now());
 if(stall==="error")return "retry";
 if(stall==="stalled"){warn("worker_stalled");return "handled";}
 const started=await claimAndStart(db,event,canary,{
  p_flow:owner.flowKey,p_revision:owner.revision,
  p_start:trigger,p_next:plan.state.nodeId,
  p_next_step:plan.state.stepCount,p_status:plan.state.status,
  p_variables:plan.state.variables,
  p_wake:plan.state.wakeAt?new Date(plan.state.wakeAt).toISOString():null,
  p_effects:effectsPayload(plan.effects)
 });
 // "fallback" = KNOWN nothing committed (not eligible in SQL): a tap is never
 // handed to the legacy AI, it stays silent exactly as before this feature.
 return started==="fallback"?"handled":started;
}
/**
 * Returns handled only when this server-owned path has taken responsibility
 * or must fail closed. false/fallback allows the existing text-only engine.
 */
export async function attemptDurableInstagram(
 db:Db,event:DurableEvent
):Promise<Result>{
 const result=await durableIngressOnce(db,event);
 // FLOW_OUTBOX_IMMEDIATE_KICK (default OFF, flow-outbox-worker/immediateKick.ts):
 // "handled" = the durable path owns the event and its effects are committed
 // (or it was a duplicate: then the tick simply finds nothing new). Ask the
 // Outbox worker for ONE ordinary tick in the background instead of waiting for
 // the cron minute. Never awaited, never throws, never changes this result;
 // cron stays the safety net and flow_reserve_outbox_delivery prevents a resend.
 if(result==="handled"){try{requestOutboxKick();}catch{/* latency only */}}
 return result;
}
async function durableIngressOnce(
 db:Db,event:DurableEvent
):Promise<Result>{
 if(Deno.env.get("FLOW_DURABLE_INGRESS_ENABLED")!=="true"||
    !validEvent(event))return "fallback";
 try{
  // ADR-012 S2: durable-vs-V2 is decided by the operator registry (exactly this tenant, account and
  // platform), for test mode and production canary mode alike. An unregistered account costs this one
  // read and then takes the existing V2/AI path; an unreadable registry is "retry" (redelivered), never
  // a silent fallback of a registered account. flow_claim_inbound_durable re-checks it per event.
  const registry=await durableRegistryStatus(db as any,
   {tenantId:event.tenantId,accountId:event.accountId,platform:event.platform});
  if(registry==="unavailable")return "retry";
  if(registry!=="registered")return "fallback";
  const [g,s]=await Promise.all([
   db.from("automation_flow_global_switch").select("enabled")
    .eq("singleton",true).maybeSingle(),
   db.from("automation_flow_tenant_switches").select("enabled,test_only,production_approved")
    .eq("tenant_id",event.tenantId).maybeSingle()
  ]);
  if(g.error||s.error)return "retry";
  // flow_claim_inbound (20261028220000) routes an inbound to 'flow' only for
  // test_only tenants. Without test_only it would be acquired as 'legacy_ai',
  // this path would return "handled" and the existing reply path would then
  // see a duplicate claim: the customer gets no answer at all. So:
  //  * test_only + approved  -> TEST mode, flow_claim_inbound (unchanged);
  //  * approved, test_only=false -> PRODUCTION CANARY mode, the separate
  //    flow_claim_inbound_durable, which writes no claim unless the SQL side
  //    confirms the registered canary (then V2 claims as before);
  //  * anything else -> leave the inbound unclaimed for V2/AI.
  if(g.data?.enabled!==true||s.data?.enabled!==true||
     s.data?.production_approved!==true)return "fallback";
  const testMode=s.data?.test_only===true;
  const canaryMode=s.data?.test_only===false;
  if(!testMode&&!canaryMode)return "fallback";
  // A duplicate or previously processed event must never cancel, supersede
  // or resume a (newer) run. Checked read-only BEFORE the waiting-run logic.
  const prior=await priorDelivery(db,event);
  if(prior==="error")return "retry";
  if(prior==="claimed")return "handled"; // duplicate of a processed event
  // Repeat delivery not claimed yet (the first copy is still in flight, or
  // was never claimed): leave every run alone; V2's exclusive claim on the
  // same key answers at most once (silent if the first copy claims first).
  if(prior==="redelivered")return "fallback";
  const waiting=await db.from("automation_flow_runs")
   .select("id,tenant_id,channel_account_id,platform,conversation_id,provider_event_id,flow_key,publication_revision,current_node_id,run_status,step_count,variables,wake_at")
   .eq("tenant_id",event.tenantId).eq("channel_account_id",event.accountId)
   .eq("conversation_id",event.conversationId).eq("run_status","awaiting_input")
   .limit(2);
  if(waiting.error||!Array.isArray(waiting.data))return "retry";
  const current=waiting.data;
  // Two waiting runs cannot exist (one-active-run guard): ambiguous -> retry.
  if(current.length>1)return "retry";
  const choice=event.selectedChoiceId??null;
  if(current.length===1){
   const run=current[0];
   // Fail closed: never act on a row that is not exactly this tenant/account/conversation.
   if(!record(run)||run.tenant_id!==event.tenantId||
      run.channel_account_id!==event.accountId||
      run.conversation_id!==event.conversationId||
      typeof run.id!=="string"||run.platform!==event.platform)return "retry";
   // A replay of the event that started this run is already claimed and
   // answered by it: never let it end the wait as "free text".
   if(run.provider_event_id===event.eventId)return "handled";
   const tapped=typeof choice==="string"&&safeId(choice);
   const readPublication=()=>db.from("automation_flow_publications")
    .select("document").eq("tenant_id",event.tenantId)
    .eq("channel_account_id",event.accountId).eq("platform",event.platform)
    .eq("flow_key",run.flow_key).eq("revision",run.publication_revision).maybeSingle();
   let publication:Awaited<ReturnType<typeof readPublication>>|null=null;
   if(!tapped){
    // Free text / missing payload: a waiting text/email/phone question takes
    // it as its answer, a waiting button question is asked again (after the
    // activation and document checks below, which still end the run).
    publication=await readPublication();
    if(publication.error)return "retry";
   }
   const live=await db.from("automation_flow_activations")
    .select("flow_key,revision,is_active").eq("tenant_id",event.tenantId)
    .eq("channel_account_id",event.accountId).eq("platform",event.platform)
    .eq("flow_key",run.flow_key).eq("revision",run.publication_revision)
    .eq("is_active",true).limit(2);
   if(live.error)return "retry";
   if(!Array.isArray(live.data)||!live.data.some(a=>record(a)&&a.is_active===true&&
      a.flow_key===run.flow_key&&Number(a.revision)===Number(run.publication_revision)))
    return cancelThenFallback(db,event.tenantId,run.id,"revision_inactive");
   if(!publication){
    publication=await readPublication();
    if(publication.error)return "retry";
   }
   if(!supportedDurableDocument(publication.data?.document,event.platform))
    return cancelThenFallback(db,event.tenantId,run.id,"revision_inactive");
   const doc=publication.data.document;
   const state:RuntimeState={
    flowId:run.flow_key,revision:Number(run.publication_revision),
    nodeId:run.current_node_id,status:"awaiting_input",stepCount:Number(run.step_count),
    variables:run.variables??{},wakeAt:null
   };
   const typed=typedQuestionAt(doc,state.nodeId,event.platform);
   if(typed){
    // A button tap (current or stale) is not an answer to a typed question:
    // the run keeps waiting unchanged and V2 answers this message.
    if(tapped)return "fallback";
    return answerTypedQuestion(db,event,canaryMode,run.id as string,doc,state,typed);
   }
   if(!tapped){
    if(typeof state.nodeId==="string"&&buttonQuestionAt(doc,state.nodeId))
     return reaskButtonQuestion(db,event,canaryMode,run.id as string,doc,state);
    // Any other wait (never produced by the whitelisted planner): unchanged.
    return cancelThenFallback(db,event.tenantId,run.id,"free_text");
   }
   // A valid tap ends the wait at this node: its re-ask counter goes.
   const plan=planUntilWait(doc,{...state,variables:withoutReaskCounters(
    record(state.variables)?state.variables as Record<string,string>:{})},{
    eventKey:event.eventId,nowMs:Date.now(),seed:seedFromEventKey(event.eventId),answer:choice as string
   });
   // A button of an EARLIER question (any active flow this conversation ran):
   // re-entry starts a new run at that question; the waiting run is
   // superseded in the same transaction (reenterButtonChoice). An id no active
   // flow owns behaves like free text, exactly as before.
   if(plan.error==="unsupported button response"){
    const reentry=await reenterButtonChoice(db,event,canaryMode,choice as string);
    if(reentry!=="not_found")return reentry;
    return cancelThenFallback(db,event.tenantId,run.id,"free_text");
   }
   if(!safePlan(plan,event.platform))return "handled";
   const tapClaim=await claimInbound(db,event,canaryMode);
   if(tapClaim!=="acquired")return tapClaim;
   const commit=await db.rpc("flow_resume_button_run",{
    p_tenant:event.tenantId,p_run:run.id,p_event:event.eventId,
    p_inbound:event.inboundId,p_expect_step:state.stepCount,
    p_expect_node:state.nodeId,p_next:plan.state.nodeId,
    p_next_step:plan.state.stepCount,p_status:plan.state.status,
    p_variables:plan.state.variables,
    p_wake:plan.state.wakeAt?new Date(plan.state.wakeAt).toISOString():null,
    p_effects:effectsPayload(plan.effects)
   });
   if(commit.error||commit.data!==true)
    console.warn("[flow-durable] button continuation pending manual review");
   return "handled";
  }
  // A tap with no waiting run: a button of a question this conversation
  // already received re-enters its flow at that question (reenterButtonChoice:
  // active flow, exact revision, prior run evidence, cap, gates). Anything
  // else (unknown id, removed option, inactive revision, never-run flow, kill
  // switch) stays silent and never starts the trigger or reaches the AI.
  if(choice){
   const reentry=await reenterButtonChoice(db,event,canaryMode,choice);
   return reentry==="not_found"?"handled":reentry;
  }
  // A committed handoff whose conversation switch is still queued: the human
  // takeover is about to start, so neither a new run nor V2/AI may answer.
  const handoff=await pendingHandoff(db,event);
  if(handoff==="error")return "retry";
  if(handoff!=="none")return "handled";
  // ONE deterministic winner among ALL active flows of this verified
  // tenant/account/platform (flowInboundSelection.ts), each at its exact
  // activated revision. A read error is never "no match": "retry" (no flow,
  // no AI; milan-api keeps the event retryable). No match -> nothing is claimed, started, cancelled or
  // superseded; V2/legacy AI answers exactly as for an ineligible document.
  // A V2 winner is left to the V2 path, which re-selects with the same rule.
  const v2=v2EngineAvailable(event.platform);
  const picked=await selectActiveFlowForInbound(db,
   {tenantId:event.tenantId,accountId:event.accountId,platform:event.platform},event.text,
   d=>supportedDurableDocument(d,event.platform)?"durable":
    v2&&simpleFlowDocumentSupported(d,event.platform as "instagram"|"facebook"|"whatsapp")?"v2":null,
   event.conversationStart);
  if(picked.status==="error")return "retry";
  if(picked.status!=="selected"||picked.flow.engine!=="durable")return "fallback";
  const selection={flow_key:picked.flow.flowKey,revision:picked.flow.revision};
  const doc=picked.flow.document;
  // Re-checked on the exact document (selection already required both):
  // whitelisted durable graph, a trigger accepting this DM text and a
  // messageScope allowing this message (conversation_start: first DM only).
  if(!supportedDurableDocument(doc,event.platform)||
     !dmTriggerAcceptsText(documentTriggerData(doc),event.text)||
     !messageScopeAllowsFlow(classifyMessageScope(documentTriggerData(doc)),event.conversationStart))
   return "fallback";
  const state=createRuntimeState(doc,selection.flow_key,Number(selection.revision));
  const plan=planUntilWait(doc,state,{
   eventKey:event.eventId,nowMs:Date.now(),seed:seedFromEventKey(event.eventId)
  });
  // A NEW run whose first plan the engine deterministically refuses can never
  // answer, and nothing is claimed or started yet: leave the event to V2 / the
  // legacy AI (one reply under its own exclusive claim) instead of silencing
  // it. (The resume paths above keep "handled": their run already exists.)
  if(!safePlan(plan,event.platform)){
   console.warn("[flow-durable] start plan refused",{code:"unsafe_start_plan"});
   return "fallback";
  }
  // Readiness guard (see durableWorkerGatesOpen): never start a run whose
  // reply the workers cannot produce. Nothing has been claimed or changed.
  const needs=durableRuntimeNeeds(doc);
  if(!durableWorkerGatesOpen({...needs,internal:durableNeedsInternalActions(doc)})){
   console.warn("[flow-durable] workers not ready",{code:"worker_gates_closed"});
   return "fallback";
  }
  const stall=await durableWorkersStalled(db,event,Date.now());
  if(stall==="error")return "retry";
  if(stall==="stalled"){
   console.warn("[flow-durable] workers not ready",{code:"worker_stalled"});
   return "fallback";
  }
  return await claimAndStart(db,event,canaryMode,{
   p_flow:selection.flow_key,p_revision:selection.revision,
   p_start:state.nodeId,p_next:plan.state.nodeId,
   p_next_step:plan.state.stepCount,p_status:plan.state.status,
   p_variables:plan.state.variables,
   p_wake:plan.state.wakeAt?new Date(plan.state.wakeAt).toISOString():null,
   p_effects:effectsPayload(plan.effects)
  });
 }catch(error){
  console.error("[flow-durable] guarded path failed",error instanceof Error?error.name:"unknown");
  // Unknown state. Every write above is a claim-first RPC, so a retry first
  // sees a committed claim (duplicate) and never executes twice.
  return "retry";
 }
}
