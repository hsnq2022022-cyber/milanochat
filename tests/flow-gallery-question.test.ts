/**
 * Gallery question (ManyChat "Gallery", src/flow/galleryQuestion.ts): ONE
 * button question sent as a carousel of 2..10 image cards, each card with its
 * own image, title, optional subtitle and its own 1..3 step buttons. Each
 * button keeps its own option id / edge. Covers: model import, publish
 * validation, planner + chain rendering, simulator, live whitelist + effect
 * check, per-platform capability (WhatsApp refused), the Outbox payload
 * builders, the payload size cap, the old-editor fail-closed path and the
 * single image card regression. Ingress lifecycle: tests/flow-durable-instagram-ingress.test.ts.
 */
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {makeNode,importFlow,GALLERY_OPTIONS_IMPORT_MAX,type FlowDocument,type FlowNode} from "../src/flow/model.ts";
import {galleryProblem,galleryEffectCards,galleryCardViews,isGalleryQuestion,GALLERY_MAX_OPTIONS,
 GALLERY_EFFECT_MAX_BYTES,GALLERY_PROBLEM_TEXT,type GalleryProblem} from "../src/flow/galleryQuestion.ts";
import {richQuestionProblem} from "../src/flow/richQuestion.ts";
import {validateForRuntime,FLOW_QUESTION_GALLERY,FLOW_QUESTION_RICH} from "../src/flow/runtimeSupport.ts";
import {createRuntimeState,planRuntimeTransition} from "../src/flow/runtimePlan.ts";
import {planUntilWait,FIRST_NAME_FALLBACK} from "../src/flow/runtimeChain.ts";
import {deriveRequirements} from "../src/flow/requirements.ts";
import {flowNeedsMedia} from "../src/flow/publicationGate.ts";
import {startSimulation,respond} from "../src/flow/simulatorEngine.ts";
import {galleryCardsFromEffect,galleryCardsProblem,metaGalleryTemplate,genericQuestionCard,galleryEffectGate,
 GALLERY_TEMPLATE_MAX_BYTES,type GalleryCardRequest} from "../supabase/functions/flow-outbox-worker/flowRichActions.ts";
import {sendProviderMessage,type ProviderRequest} from "../supabase/functions/flow-outbox-worker/deliveryCore.ts";
import {buildWhatsAppRequest,buildFacebookRequest,multichannelPayloadProblem}
 from "../supabase/functions/flow-outbox-worker/multichannelSend.ts";
import {multichannelCapabilityProblem} from "../supabase/functions/milan-api/flowPlatformCapabilities.ts";
import {supportedDurableDocument,safePlan} from "../supabase/functions/milan-api/flowDurableIngress.ts";
import {wakeEffectsMediaAllowed} from "../supabase/functions/flow-runtime-worker/mediaGuard.ts";

const HOST="https://abcd1234.supabase.co";
const IMG=(n:number|string)=>HOST+"/storage/v1/object/public/flow-media/u1/0f8c2b1e-1111-4222-8333-44445555666"+n+".jpg";
type Card={id:string;title:string;subtitle?:string;buttons:Array<{id:string;label:string}>};
const CARDS:Card[]=[
 {id:"c1",title:"قميص أزرق",buttons:[{id:"a1",label:"اشترِ"},{id:"a2",label:"التفاصيل"}]},
 {id:"c2",title:"قميص أحمر",subtitle:"مقاسات S-XL",buttons:[{id:"b1",label:"اشترِ"}]},
 {id:"c3",title:"قميص أسود",buttons:[{id:"d1",label:"اشترِ"},{id:"d2",label:"التفاصيل"},{id:"d3",label:"المقاسات"}]},
];
const node=(kind:Parameters<typeof makeNode>[0],nid:string,opts:Record<string,unknown>={}):FlowNode=>{
 const n=makeNode(kind,{x:0,y:0},opts as any);n.id=nid;return n;
};
/** Gallery data on a question node (the Phase 1 shape). */
const galleryData=(cards:Card[]=CARDS,over:Record<string,unknown>={})=>({
 text:"",inputMode:"buttons",title:"معرض",image:"",
 contentBlocks:cards.map((c,i)=>({id:c.id,type:"image",url:IMG(i%10),text:c.title,...(c.subtitle?{subtitle:c.subtitle}:{})})),
 options:cards.flatMap(c=>c.buttons.map(b=>({id:b.id,label:b.label,cardId:c.id}))),...over});
function galleryDoc(platform="instagram",cards:Card[]=CARDS,over:Record<string,unknown>={}):FlowDocument{
 const t=node("trigger","t",{platform,triggerMode:"message",title:"بداية"});
 const g=node("question","g",{platform,...galleryData(cards,over)});
 const targets=g.data.options.map(o=>node("message","m_"+o.id,{platform,text:"فرع "+o.id,options:[],title:"m"+o.id}));
 return {version:3,name:"gallery",nodes:[t,g,...targets],edges:[
  {id:"e0",type:"flowEdge",source:"t",target:"g",sourceHandle:"next",targetHandle:"in",data:{}},
  ...g.data.options.map(o=>({id:"e_"+o.id,type:"flowEdge" as const,source:"g",target:"m_"+o.id,sourceHandle:o.id,targetHandle:"in",data:{}}))]};
}
const gData=(doc:FlowDocument)=>doc.nodes.find(n=>n.id==="g")!.data;
const planStart=(doc:FlowDocument)=>planRuntimeTransition(doc,createRuntimeState(doc,"flow",1),{eventKey:"ev1",nowMs:1,seed:1});

// ---------------------------------------------------------------- model / validation
test("valid 3-card gallery: no publish error, durable requirements = media_image + buttons",()=>{
 const doc=galleryDoc();
 assert.equal(isGalleryQuestion(gData(doc)),true);
 assert.equal(galleryProblem(gData(doc)),null);
 assert.deepEqual(validateForRuntime(doc).filter(i=>i.severity==="error"),[]);
 const req=deriveRequirements(doc,"instagram");
 assert.equal(req.engine,"durable");assert.deepEqual(req.unsupported,[]);
 assert.ok(req.required.includes("media_image")&&req.required.includes("buttons"));
 assert.equal(flowNeedsMedia(doc),true);
 assert.equal(GALLERY_OPTIONS_IMPORT_MAX,GALLERY_MAX_OPTIONS);
});
test("import keeps cardId / subtitle and up to 30 gallery buttons; other documents unchanged",()=>{
 const doc=galleryDoc();
 const back=importFlow(JSON.parse(JSON.stringify(doc)))!;
 assert.deepEqual(gData(back).options.map(o=>o.cardId),["c1","c1","c2","c3","c3","c3"]);
 assert.equal(gData(back).contentBlocks[1].subtitle,"مقاسات S-XL");
 assert.equal(galleryProblem(gData(back)),null);
 // 10 cards x 3 buttons survive import (a plain question still keeps 12 options).
 const ten=Array.from({length:10},(_,i)=>({id:"k"+i,title:"بطاقة "+i,buttons:[0,1,2].map(j=>({id:"k"+i+"o"+j,label:"زر "+j}))}));
 const big=importFlow(JSON.parse(JSON.stringify(galleryDoc("instagram",ten))))!;
 assert.equal(gData(big).options.length,30);
 assert.deepEqual(validateForRuntime(big).filter(i=>i.severity==="error"),[]);
 const plain=node("question","p",{options:Array.from({length:14},(_,i)=>({id:"o"+i,label:"o"+i}))});
 const imported=importFlow({version:3,name:"p",nodes:[node("trigger","t"),plain],edges:[]})!;
 assert.equal(imported.nodes[1].data.options.length,12);
 // No new keys on documents without cardId (serialization byte-identical).
 const json=JSON.stringify(imported);
 assert.equal(json.includes("cardId"),false);assert.equal(json.includes("subtitle"),false);
});
test("refused shapes: specific publish error, planner refusal, never sent",()=>{
 const eleven=Array.from({length:11},(_,i)=>({id:"k"+i,title:"t"+i,buttons:[{id:"o"+i,label:"x"}]}));
 const cases:Array<[string,FlowDocument,GalleryProblem]>=[
  ["11 cards",galleryDoc("instagram",eleven),"gallery_card_count"],
  ["0 cards",galleryDoc("instagram",CARDS,{contentBlocks:[]}),"gallery_card_count"],
  ["1 card",galleryDoc("instagram",CARDS.slice(0,1)),"gallery_card_count"],
  ["missing image",galleryDoc("instagram",CARDS,{contentBlocks:galleryData().contentBlocks.map((b,i)=>i===1?{...b,url:""}:b)}),"gallery_image_url"],
  ["foreign image",galleryDoc("instagram",CARDS,{contentBlocks:galleryData().contentBlocks.map((b,i)=>i===1?{...b,url:"https://evil.example/x.jpg"}:b)}),"gallery_image_url"],
  ["duplicate option id",galleryDoc("instagram",[CARDS[0],{...CARDS[1],buttons:[{id:"a1",label:"اشترِ"}]}]),"gallery_button_invalid"],
  [">3 buttons",galleryDoc("instagram",[{...CARDS[2],buttons:[...CARDS[2].buttons,{id:"d4",label:"x"}]},CARDS[0]]),"gallery_card_too_many_buttons"],
  ["title too long",galleryDoc("instagram",[{...CARDS[0],title:"ب".repeat(81)},CARDS[1]]),"gallery_title_too_long"],
  ["empty title",galleryDoc("instagram",[{...CARDS[0],title:" "},CARDS[1]]),"gallery_title_invalid"],
  ["subtitle too long",galleryDoc("instagram",[{...CARDS[0],subtitle:"ب".repeat(81)},CARDS[1]]),"gallery_subtitle_invalid"],
  ["question text",galleryDoc("instagram",CARDS,{text:"اختر"}),"gallery_text_not_sent"],
  ["unknown cardId",galleryDoc("instagram",CARDS,{options:galleryData().options.map((o,i)=>i===0?{...o,cardId:"nope"}:o)}),"gallery_button_card"],
  ["card without buttons",galleryDoc("instagram",CARDS,{options:galleryData().options.filter(o=>o.cardId!=="c2")}),"gallery_card_no_buttons"],
  ["legacy image",galleryDoc("instagram",CARDS,{image:IMG(0)}),"gallery_legacy_image"],
  ["text block",galleryDoc("instagram",CARDS,{contentBlocks:[...galleryData().contentBlocks,{id:"tx",type:"text",text:"x"}]}),"gallery_blocks"],
 ];
 for(const [name,doc,problem] of cases){
  assert.equal(galleryProblem(gData(doc)),problem,name);
  const issue=validateForRuntime(doc).find(i=>i.code===FLOW_QUESTION_GALLERY);
  assert.ok(issue,name);assert.equal(issue!.severity,"error");
  assert.ok(issue!.message.includes(GALLERY_PROBLEM_TEXT[problem].ar),name);
  // Never reported as the single image card (no "split" fix for a gallery).
  assert.equal(validateForRuntime(doc).some(i=>i.code===FLOW_QUESTION_RICH),false,name);
  const plan=planStart(doc);
  assert.equal(plan.state.status,"blocked",name);assert.deepEqual(plan.effects,[]);
  assert.equal(plan.error,"gallery question is not supported: "+problem,name);
 }
 // Website button inside a card: refused exactly like the single card refuses it.
 const web=galleryDoc("instagram",CARDS,{options:galleryData().options.map((o,i)=>i===0?{...o,action:"website",url:"https://x.example"}:o)});
 assert.equal(galleryProblem(gData(web)),"gallery_button_invalid");
 assert.equal(planStart(web).error,"gallery question is not supported: gallery_button_invalid");
 const flow=galleryDoc("instagram",CARDS,{options:galleryData().options.map((o,i)=>i===0?{...o,action:"flow",targetFlowId:"f2"}:o)});
 assert.equal(galleryProblem(gData(flow)),"gallery_button_invalid");
 // Gallery buttons on a MESSAGE step: refused (designer + planner), never plain quick replies.
 const msg=galleryDoc();
 msg.nodes=msg.nodes.map(n=>n.id==="m_a1"?{...n,data:{...n.data,options:[{id:"z",label:"z",cardId:"c1"}]}}:n);
 assert.ok(validateForRuntime(msg).some(i=>i.code===FLOW_QUESTION_GALLERY&&i.nodeId==="m_a1"));
 const atMsg=planRuntimeTransition(msg,{...createRuntimeState(msg,"flow",1),nodeId:"m_a1"},{eventKey:"e",nowMs:1,seed:1});
 assert.equal(atMsg.error,"gallery question is not supported: gallery_not_question");
});
test("WhatsApp: refused up front (Arabic publish error, capability check, sender); Messenger allowed",()=>{
 const wa=galleryDoc("whatsapp");
 const issue=validateForRuntime(wa).find(i=>i.code===FLOW_QUESTION_GALLERY)!;
 assert.ok(issue&&issue.message.includes(GALLERY_PROBLEM_TEXT.gallery_platform_unsupported.ar));
 assert.equal(multichannelCapabilityProblem(wa,"whatsapp"),"gallery_unsupported");
 assert.equal(multichannelCapabilityProblem(galleryDoc("messenger"),"facebook"),null);
 assert.deepEqual(validateForRuntime(galleryDoc("messenger")).filter(i=>i.severity==="error"),[]);
 assert.equal(multichannelCapabilityProblem(galleryDoc("messenger",CARDS.slice(0,1)),"facebook"),"media_unsupported");
 const cards=galleryCardsFromEffect(planStart(galleryDoc()).effects[0])!;
 const req:ProviderRequest={platform:"whatsapp",token:"t",externalId:"1234567",recipient:"123",text:"x",
  galleryCards:cards,imageHost:HOST};
 assert.deepEqual(buildWhatsAppRequest(req),{ok:false,code:"wa_gallery_unsupported"});
 assert.equal(multichannelPayloadProblem(req),"wa_gallery_unsupported");
});
test("old editor bundle that drops cardId: refused as a multi-image card everywhere (fail closed)",()=>{
 const doc=galleryDoc();
 // An older normalizer rebuilds options without cardId (and blocks without subtitle).
 const stripped={...doc,nodes:doc.nodes.map(n=>n.id!=="g"?n:{...n,data:{...n.data,
  options:n.data.options.map(({cardId,...o})=>o),contentBlocks:n.data.contentBlocks.map(({subtitle,...b})=>b)}})};
 assert.equal(isGalleryQuestion(gData(stripped)),false);
 assert.equal(richQuestionProblem(gData(stripped)),"rich_question_image_count");
 assert.ok(validateForRuntime(stripped).some(i=>i.code===FLOW_QUESTION_RICH&&i.severity==="error"));
 assert.equal(planStart(stripped).error,"rich question is not supported: rich_question_image_count");
});

// ---------------------------------------------------------------- planner / chain / simulator
test("planner: ONE question effect with N cards, unique flow-choice ids, each tap -> its own edge",()=>{
 const doc=galleryDoc();
 const plan=planStart(doc);
 assert.equal(plan.state.status,"awaiting_input");assert.equal(plan.state.nodeId,"g");
 assert.equal(plan.effects.length,1);
 const e=plan.effects[0] as any;
 assert.equal(e.kind,"question");assert.equal(e.inputMode,"gallery");
 assert.equal(e.text,"قميص أزرق\nقميص أحمر\nقميص أسود");
 assert.deepEqual(e.choiceIds,["a1","a2","b1","d1","d2","d3"]);
 assert.equal(e.imageUrl,IMG(0));
 assert.deepEqual(e.gallery,[
  {title:"قميص أزرق",imageUrl:IMG(0),choiceIds:["a1","a2"]},
  {title:"قميص أحمر",subtitle:"مقاسات S-XL",imageUrl:IMG(1),choiceIds:["b1"]},
  {title:"قميص أسود",imageUrl:IMG(2),choiceIds:["d1","d2","d3"]}]);
 for(const id of e.choiceIds){
  const next=planRuntimeTransition(doc,plan.state,{eventKey:"tap-"+id,nowMs:2,seed:1,answer:id});
  assert.equal(next.error,undefined,id);
  assert.equal(next.effects[0].nodeId,"m_"+id,id);
  assert.equal((next.effects[0] as any).text,"فرع "+id);
 }
 const stale=planRuntimeTransition(doc,plan.state,{eventKey:"x",nowMs:2,seed:1,answer:"gone"});
 assert.equal(stale.error,"unsupported button response");
});
test("chain: card titles / subtitles / labels rendered and clipped; ids and URLs untouched",()=>{
 const doc=galleryDoc("instagram",[{...CARDS[0],title:"مرحبا {{first_name}}",subtitle:"{{age}}"},CARDS[1]]);
 const chain=planUntilWait(doc,createRuntimeState(doc,"flow",1),{eventKey:"ev",nowMs:1,seed:1});
 const e=chain.effects[0] as any;
 assert.equal(e.seq,0);
 assert.equal(e.gallery[0].title,"مرحبا "+FIRST_NAME_FALLBACK);
 assert.equal(e.gallery[0].subtitle.includes("{{"),false);
 assert.equal(e.text.split("\n")[0],e.gallery[0].title);
 assert.equal(e.gallery[0].imageUrl,IMG(0));assert.deepEqual(e.gallery[0].choiceIds,["a1","a2"]);
 // Without placeholders the effect object is the planner's own (unchanged).
 const plain=planUntilWait(galleryDoc(),createRuntimeState(galleryDoc(),"flow",1),{eventKey:"ev",nowMs:1,seed:1});
 assert.equal((plain.effects[0] as any).gallery[0].title,"قميص أزرق");
});
test("simulator: one bubble per card, any card's button follows its own edge",()=>{
 const doc=galleryDoc();
 const start=startSimulation({doc,flowId:"f"});
 const bots=start.events.filter(e=>e.type==="bot") as any[];
 assert.deepEqual(bots.map(b=>b.image),[IMG(0),IMG(1),IMG(2)]);
 assert.equal(bots[1].text,"قميص أحمر\nمقاسات S-XL");
 assert.equal(start.cursor.status,"waiting");
 assert.deepEqual(start.cursor.wait&&start.cursor.wait.type==="choice"&&start.cursor.wait.options.map(o=>o.id),["a1","a2","b1","d1","d2","d3"]);
 const r=respond({doc,flowId:"f"},start.cursor,{type:"choice",optionId:"d2"});
 assert.ok(r.events.some(e=>e.type==="bot"&&e.text==="فرع d2"));
 assert.deepEqual(galleryCardViews(gData(doc)).map(c=>c.optionIds),[["a1","a2"],["b1"],["d1","d2","d3"]]);
});

// ---------------------------------------------------------------- outbox payload
const effectCards=()=>galleryCardsFromEffect(planStart(galleryDoc()).effects[0])!;
const TEMPLATE={attachment:{type:"template",payload:{template_type:"generic",elements:[
 {title:"قميص أزرق",image_url:IMG(0),buttons:[{type:"postback",title:"اشترِ",payload:"flow-choice:a1"},{type:"postback",title:"التفاصيل",payload:"flow-choice:a2"}]},
 {title:"قميص أحمر",image_url:IMG(1),subtitle:"مقاسات S-XL",buttons:[{type:"postback",title:"اشترِ",payload:"flow-choice:b1"}]},
 {title:"قميص أسود",image_url:IMG(2),buttons:[{type:"postback",title:"اشترِ",payload:"flow-choice:d1"},
  {type:"postback",title:"التفاصيل",payload:"flow-choice:d2"},{type:"postback",title:"المقاسات",payload:"flow-choice:d3"}]}]}}};
function recorder(){
 const calls:{url:string;body:any}[]=[];
 const fake=(async(url:string,init:RequestInit)=>{calls.push({url,body:JSON.parse(String(init.body))});
  return new Response(JSON.stringify({message_id:"mid.g"}),{status:200});}) as unknown as typeof fetch;
 return {calls,fake};
}
test("worker: ONE generic template with N elements and unique flow-choice payloads (Instagram + Messenger)",async()=>{
 const cards=effectCards();
 assert.deepEqual(metaGalleryTemplate(cards,HOST),TEMPLATE);
 const payloads=TEMPLATE.attachment.payload.elements.flatMap(e=>e.buttons.map(b=>b.payload));
 assert.equal(new Set(payloads).size,payloads.length);
 const r=recorder();
 const req:ProviderRequest={platform:"instagram",token:"IGtoken",externalId:"17840000001",recipient:"123456",
  text:"قميص أزرق\nقميص أحمر\nقميص أسود",galleryCards:cards,imageHost:HOST};
 assert.equal(await sendProviderMessage(req,r.fake),"mid.g");
 assert.equal(r.calls.length,1);
 assert.deepEqual(r.calls[0].body,{recipient:{id:"123456"},message:TEMPLATE});
 const fb=buildFacebookRequest({...req,platform:"facebook",token:"EAAtoken"});
 assert.ok(fb.ok);
 assert.deepEqual((fb as any).request.payload,{recipient:{id:"123456"},messaging_type:"RESPONSE",message:TEMPLATE});
 // Placeholders in a stored card are scrubbed before sending (defense in depth).
 const s=recorder();
 await sendProviderMessage({...req,galleryCards:[{...cards[0],title:"أهلا {{first_name}}"},...cards.slice(1)]},s.fake);
 assert.equal(s.calls[0].body.message.attachment.payload.elements[0].title.includes("{{"),false);
});
test("worker: not representable -> refused with NO request (checked before reserving)",async()=>{
 const cards=effectCards();
 const many=Array.from({length:11},(_,i)=>({...cards[0],buttons:[{id:"x"+i,label:"x"}]}));
 const bad:Array<[unknown,unknown,string]>=[
  [many,HOST,"gallery_cards_invalid"],[cards.slice(0,1),HOST,"gallery_cards_invalid"],[[],HOST,"gallery_cards_invalid"],
  [cards,"","gallery_image_invalid"],[cards,"https://other9999.supabase.co","gallery_image_invalid"],
  [[{...cards[0],imageUrl:IMG(0)+"?x=1"},cards[1]],HOST,"gallery_image_invalid"],
  [[{...cards[0],title:"ب".repeat(81)},cards[1]],HOST,"gallery_title_invalid"],
  [[{...cards[0],subtitle:"ب".repeat(81)},cards[1]],HOST,"gallery_subtitle_invalid"],
  [[{...cards[0],buttons:[...cards[2].buttons,{id:"z",label:"z"}]},cards[1]],HOST,"gallery_buttons_invalid"],
  [[cards[0],{...cards[1],buttons:[{id:"a1",label:"dup"}]}],HOST,"gallery_button_invalid"],
  [[cards[0],{...cards[1],buttons:[{id:"b1",label:"ب".repeat(21)}]}],HOST,"gallery_button_invalid"],
 ];
 for(const [c,host,code] of bad){
  assert.equal(galleryCardsProblem(c,host),code,code);
  const r=recorder();
  await assert.rejects(sendProviderMessage({platform:"instagram",token:"IGtoken",externalId:"17840000001",
   recipient:"123456",text:"x",galleryCards:c as GalleryCardRequest[],imageHost:host as string},r.fake));
  assert.equal(r.calls.length,0,code);
 }
 // Mixed with other rich formats or a private reply: refused, no request.
 for(const over of [{quickReplies:[{id:"q",label:"q"}]},{cardImageUrl:IMG(0)},{recipientCommentId:"1_2"},{platform:"whatsapp" as const}]){
  const r=recorder();
  await assert.rejects(sendProviderMessage({platform:"instagram",token:"IGtoken",externalId:"17840000001",
   recipient:"123456",text:"x",galleryCards:cards,imageHost:HOST,...over} as ProviderRequest,r.fake));
  assert.equal(r.calls.length,0);
 }
 assert.deepEqual(buildFacebookRequest({platform:"facebook",token:"t",externalId:"1",recipient:"1",text:"x",
  galleryCards:cards.slice(0,1),imageHost:HOST}),{ok:false,code:"mc_gallery_invalid"});
 // Malformed stored effects never become cards.
 const e=planStart(galleryDoc()).effects[0] as any;
 for(const broken of [{...e,inputMode:"buttons"},{...e,imageUrl:IMG(9)},{...e,choiceIds:["a1"],choices:["x"]},
  {...e,gallery:[{...e.gallery[0],choiceIds:["a1","a1","a2"]},...e.gallery.slice(1)]},{...e,gallery:"x"},null])
  assert.equal(galleryCardsFromEffect(broken),null);
});
test("payload size: worst-case 10x3 gallery stays under the outbox cap (65536 bytes JSON)",()=>{
 assert.ok(GALLERY_EFFECT_MAX_BYTES<65536);
 const longPath=HOST+"/storage/v1/object/public/flow-media/u1/"+"a".repeat(1900);
 const ten=Array.from({length:10},(_,i)=>({id:"k"+i+"_".repeat(100),title:"ب".repeat(80),subtitle:"ج".repeat(80),
  buttons:[0,1,2].map(j=>({id:("o"+i+"x"+j).padEnd(128,"z"),label:"د".repeat(20)}))}));
 const doc=galleryDoc("instagram",ten);
 doc.nodes=doc.nodes.map(n=>n.id!=="g"?n:{...n,data:{...n.data,contentBlocks:n.data.contentBlocks.map((b,i)=>({...b,url:longPath+i+".jpg"}))}});
 assert.equal(galleryProblem(gData(doc)),null);
 const plan=planStart(doc);
 assert.equal(plan.error,undefined);
 const bytes=new TextEncoder().encode(JSON.stringify({kind:"question",idempotencyKey:"k".repeat(300),payload:plan.effects[0]})).byteLength;
 assert.ok(bytes<=GALLERY_EFFECT_MAX_BYTES,"effect "+bytes);
 const cards=galleryCardsFromEffect(plan.effects[0])!;
 assert.equal(galleryCardsProblem(cards,HOST),null);
 assert.ok(new TextEncoder().encode(JSON.stringify(metaGalleryTemplate(cards,HOST))).byteLength<=GALLERY_TEMPLATE_MAX_BYTES);
 // An image URL above the bound is refused at publish time.
 const tooLong=galleryDoc();
 tooLong.nodes=tooLong.nodes.map(n=>n.id!=="g"?n:{...n,data:{...n.data,contentBlocks:n.data.contentBlocks.map(b=>({...b,url:HOST+"/storage/v1/object/public/flow-media/"+"a".repeat(2000)+".jpg"}))}});
 assert.equal(galleryProblem(gData(tooLong)),"gallery_image_url");
});

// ---------------------------------------------------------------- live whitelist / effect gate
const withEnv=<T,>(env:Record<string,string>,fn:()=>T):T=>{
 const old=(globalThis as any).Deno;(globalThis as any).Deno={env:{get:(k:string)=>env[k]}};
 try{return fn();}finally{(globalThis as any).Deno=old;}
};
const ON={FLOW_GALLERY_SEND_ENABLED:"true",FLOW_MEDIA_SEND_ENABLED:"true",SUPABASE_URL:HOST};
test("ingress: gallery whitelisted ONLY with FLOW_GALLERY_SEND_ENABLED + FLOW_MEDIA_SEND_ENABLED; effect re-validated",()=>{
 const doc=galleryDoc();
 withEnv(ON,()=>assert.equal(supportedDurableDocument(doc),true));
 for(const env of [{},{...ON,FLOW_GALLERY_SEND_ENABLED:"false"},{...ON,FLOW_GALLERY_SEND_ENABLED:"TRUE"},
  {...ON,FLOW_MEDIA_SEND_ENABLED:"false"},{FLOW_GALLERY_SEND_ENABLED:"true",FLOW_MEDIA_SEND_ENABLED:"true"}])
  withEnv(env as Record<string,string>,()=>assert.equal(supportedDurableDocument(doc),false,JSON.stringify(env)));
 const old=(globalThis as any).Deno;delete (globalThis as any).Deno;
 try{assert.equal(supportedDurableDocument(doc),false,"no Deno runtime");}finally{(globalThis as any).Deno=old;}
 withEnv({...ON,SUPABASE_URL:"https://other9999.supabase.co"},()=>assert.equal(supportedDurableDocument(doc),false));
 withEnv(ON,()=>{
  assert.equal(supportedDurableDocument(galleryDoc("instagram",CARDS.slice(0,1))),false);
  assert.equal(supportedDurableDocument(galleryDoc("instagram",CARDS,{text:"x"})),false);
  // Every button needs its own edge (required ports).
  const missing={...doc,edges:doc.edges.filter(e=>e.sourceHandle!=="d3")};
  assert.equal(supportedDurableDocument(missing),false);
  // WhatsApp / Messenger: never WhatsApp; Messenger only with FLOW_MULTICHANNEL_ENABLED.
  assert.equal(supportedDurableDocument(galleryDoc("whatsapp"),"whatsapp"),false);
  assert.equal(supportedDurableDocument(galleryDoc("messenger"),"facebook"),false);
 });
 withEnv({...ON,FLOW_MULTICHANNEL_ENABLED:"true"},()=>{
  assert.equal(supportedDurableDocument(galleryDoc("messenger"),"facebook"),true);
  assert.equal(supportedDurableDocument(galleryDoc("whatsapp"),"whatsapp"),false);
 });
 const chain=planUntilWait(doc,createRuntimeState(doc,"flow",1),{eventKey:"ev",nowMs:1,seed:1});
 withEnv(ON,()=>{
  assert.equal(safePlan(chain),true);
  assert.equal(safePlan(chain,"whatsapp"),false);
  const e=chain.effects[0] as any;
  const tampered=(over:Record<string,unknown>)=>({...chain,effects:[{...e,...over}]});
  assert.equal(safePlan(tampered({imageUrl:IMG(7)})),false);
  assert.equal(safePlan(tampered({inputMode:"buttons"})),false);
  assert.equal(safePlan(tampered({gallery:e.gallery.map((c:any,i:number)=>i===1?{...c,imageUrl:"https://other9999.supabase.co/storage/v1/object/public/flow-media/u1/x.jpg"}:c)})),false);
  // Without "gallery" the same effect is judged as a single card: 6 buttons -> refused.
  const {gallery,...single}=e;
  assert.equal(safePlan({...chain,effects:[{...single,inputMode:"buttons"}]}),false);
 });
 withEnv({...ON,FLOW_GALLERY_SEND_ENABLED:"false"},()=>assert.equal(safePlan(chain),false));
 withEnv({...ON,FLOW_MEDIA_SEND_ENABLED:"false"},()=>assert.equal(safePlan(chain),false));
 // Wake path (mediaGuard, unchanged): imageUrl = first card -> the media flag still gates it.
 assert.equal(wakeEffectsMediaAllowed([chain.effects[0]],false,HOST),false);
 assert.equal(wakeEffectsMediaAllowed([chain.effects[0]],true,HOST),true);
});
// Phase 1b: this test used to pin that the UNWIRED index.ts held every gallery
// effect (question inputMode !== "buttons" -> blocked). index.ts now sends
// galleries through galleryEffectGate, so the pin is replaced by the wiring
// order below; the non-gallery hold (inputMode neither "buttons" nor
// "gallery" -> blocked before any gate) is still asserted.
test("index.ts wiring: gallery gate decided before the image-card gate, quick replies and any reservation",()=>{
 const src=readFileSync("supabase/functions/flow-outbox-worker/index.ts","utf8");
 const hold=src.indexOf('(payload.inputMode!=="buttons"&&payload.inputMode!=="gallery")))');
 assert.ok(hold>0);
 assert.ok(src.indexOf('report("blocked");continue;',hold)>hold);
 const gate=src.indexOf("const gate=galleryEffectGate({");
 assert.ok(gate>hold);
 assert.match(src,/galleryEnabled:env\("FLOW_GALLERY_SEND_ENABLED"\)==="true"/);
 assert.match(src,/mediaEnabled:env\("FLOW_MEDIA_SEND_ENABLED"\)==="true",richButtonsEnabled:env\("FLOW_RICH_BUTTONS_ENABLED"\)==="true"/);
 assert.match(src,/multichannelEnabled:env\("FLOW_MULTICHANNEL_ENABLED"\)==="true",platform:account\.platform,payload,imageHost:base/);
 assert.match(src,/if\(gate\.action==="hold"\|\|\(effect\.delivery_status==="charge_pending"&&gate\.action!=="send"\)\)\{\n\s*report\("blocked"\);continue;/);
 assert.match(src,/if\(gate\.action==="fail"\)\{[\s\S]{0,160}await skip\("ineligible","invalid"\);continue;/);
 assert.ok(gate<src.indexOf("let cardImageUrl:string|undefined;"));
 assert.ok(gate<src.indexOf('sb.rpc("flow_reserve_outbox_delivery"'));
 assert.match(src,/payload\.imageUrl!==undefined&&!galleryEffect\)/,"a gallery never takes the single-card path");
 assert.match(src,/const quickReplies=effect\.effect_kind==="question" && !plainQuestion && !galleryEffect &&/);
 // Both send paths pass the cards with the allowlist host.
 assert.equal(src.split("...(galleryCards!==undefined?{galleryCards,imageHost:base}:{})").length-1,2);
});
const GATE_ON={galleryEnabled:true,mediaEnabled:true,richButtonsEnabled:true,multichannelEnabled:true};
test("gallery gate: any flag off = held (nothing sent); all on = one template with N elements",async()=>{
 const payload=planStart(galleryDoc()).effects[0];
 for(const off of ["galleryEnabled","mediaEnabled","richButtonsEnabled"] as const)
  for(const platform of ["instagram","facebook"])
   assert.deepEqual(galleryEffectGate({...GATE_ON,[off]:false,platform,payload,imageHost:HOST}),{action:"hold"},off+platform);
 assert.deepEqual(galleryEffectGate({...GATE_ON,multichannelEnabled:false,platform:"facebook",payload,imageHost:HOST}),{action:"hold"});
 // Instagram does not need the multichannel flag.
 const ig=galleryEffectGate({...GATE_ON,multichannelEnabled:false,platform:"instagram",payload,imageHost:HOST});
 assert.equal(ig.action,"send");
 const cards=(ig as {action:"send";cards:GalleryCardRequest[]}).cards;
 const r=recorder();
 await sendProviderMessage({platform:"instagram",token:"IGtoken",externalId:"17840000001",recipient:"123456",
  text:(payload as any).text,galleryCards:cards,imageHost:HOST},r.fake);
 assert.equal(r.calls.length,1);
 const msg=r.calls[0].body.message;
 assert.equal(msg.quick_replies,undefined);
 assert.equal(msg.attachment.payload.template_type,"generic");
 assert.equal(msg.attachment.payload.elements.length,3);
 const ids=msg.attachment.payload.elements.flatMap((e:any)=>e.buttons.map((b:any)=>b.payload));
 assert.deepEqual(ids,["a1","a2","b1","d1","d2","d3"].map(i=>"flow-choice:"+i));
 const fb=galleryEffectGate({...GATE_ON,platform:"facebook",payload,imageHost:HOST});
 assert.equal(fb.action,"send");
 assert.equal(multichannelPayloadProblem({platform:"facebook",token:"t",externalId:"1",recipient:"1",
  text:(payload as any).text,galleryCards:(fb as any).cards,imageHost:HOST}),null);
});
test("gallery gate: invalid cards / WhatsApp / malformed effect refused before reserving",()=>{
 const payload=planStart(galleryDoc()).effects[0] as any;
 const gate=(over:Record<string,unknown>)=>galleryEffectGate({...GATE_ON,platform:"instagram",payload,imageHost:HOST,...over});
 for(const platform of ["whatsapp","telegram",undefined])
  assert.deepEqual(gate({platform}),{action:"fail",code:"gallery_platform_unsupported"});
 // WhatsApp is refused even with every flag off (never sendable, never held forever).
 assert.deepEqual(galleryEffectGate({galleryEnabled:false,mediaEnabled:false,richButtonsEnabled:false,
  multichannelEnabled:false,platform:"whatsapp",payload,imageHost:HOST}),{action:"fail",code:"gallery_platform_unsupported"});
 assert.deepEqual(gate({imageHost:"https://other9999.supabase.co"}),{action:"fail",code:"gallery_image_invalid"});
 assert.deepEqual(gate({imageHost:""}),{action:"fail",code:"gallery_image_invalid"});
 assert.deepEqual(gate({payload:{...payload,gallery:[{...payload.gallery[0],title:"ب".repeat(81)},...payload.gallery.slice(1)]}}),
  {action:"fail",code:"gallery_title_invalid"});
 assert.deepEqual(gate({payload:{...payload,gallery:payload.gallery.slice(0,1),choiceIds:["a1","a2"],choices:["x","y"]}}),
  {action:"fail",code:"gallery_cards_invalid"});
 for(const broken of [{...payload,imageUrl:IMG(9)},{...payload,inputMode:"buttons"},{...payload,gallery:null},null])
  assert.deepEqual(gate({payload:broken}),{action:"fail",code:"gallery_effect_invalid"});
});
test("wake guard: a gallery after a delay needs EVERY card image allowlisted",()=>{
 const e=planStart(galleryDoc()).effects[0] as any;
 assert.equal(wakeEffectsMediaAllowed([e],true,HOST),true);
 assert.equal(wakeEffectsMediaAllowed([e],false,HOST),false);
 const evil={...e,gallery:e.gallery.map((c:any,i:number)=>i===2?{...c,imageUrl:"https://evil.example/x.jpg"}:c)};
 assert.equal(wakeEffectsMediaAllowed([evil],true,HOST),false);
 for(const gallery of [[],"x",[null]])assert.equal(wakeEffectsMediaAllowed([{...e,gallery}],true,HOST),false);
 const {imageUrl,...noFirst}=e;
 assert.equal(wakeEffectsMediaAllowed([noFirst],true,HOST),false);
});

// ---------------------------------------------------------------- single image card regression
test("single image card: same effect and payload as before (no gallery key, inputMode buttons)",()=>{
 const doc=galleryDoc("instagram",CARDS,{contentBlocks:[{id:"i",type:"image",url:IMG(0),text:""}],
  options:[{id:"a",label:"نعم"},{id:"b",label:"لا"}],text:"اختر"});
 assert.deepEqual(doc.nodes.map(n=>n.id),["t","g","m_a","m_b"]);
 assert.equal(isGalleryQuestion(gData(doc)),false);
 assert.equal(richQuestionProblem(gData(doc)),null);
 assert.deepEqual(validateForRuntime(doc).filter(i=>i.severity==="error"),[]);
 const e=planStart(doc).effects[0] as any;
 assert.deepEqual(e,{kind:"question",idempotencyKey:e.idempotencyKey,nodeId:"g",text:"اختر",inputMode:"buttons",
  choices:["نعم","لا"],choiceIds:["a","b"],imageUrl:IMG(0)});
 assert.equal("gallery" in e,false);
 assert.deepEqual(genericQuestionCard("اختر",IMG(0),[{id:"a",label:"نعم"}]),{attachment:{type:"template",payload:{
  template_type:"generic",elements:[{title:"اختر",image_url:IMG(0),buttons:[{type:"postback",title:"نعم",payload:"flow-choice:a"}]}]}}});
 assert.equal(galleryEffectCards(gData(doc)),null);
});
