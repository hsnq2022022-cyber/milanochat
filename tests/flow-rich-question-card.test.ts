/**
 * Image card question (ManyChat-style): a button question with ONE image block
 * is sent as one card with tappable buttons. Planner/ingress lifecycle tests
 * live in src/flow/runtimePlan.test.ts and tests/flow-durable-instagram-ingress
 * .test.ts; this file covers the send payloads per platform, the Instagram
 * postback ingress, the per-platform capability check, the wake guard and the
 * designer/server capability agreement.
 */
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {sendProviderMessage,deliveredText,type ProviderRequest}
 from "../supabase/functions/flow-outbox-worker/deliveryCore.ts";
import {buildWhatsAppRequest,buildFacebookRequest,multichannelPayloadProblem}
 from "../supabase/functions/flow-outbox-worker/multichannelSend.ts";
import {genericQuestionCard,questionCardProblem,metaQuickReplies}
 from "../supabase/functions/flow-outbox-worker/flowRichActions.ts";
import {instagramFlowPostbacks,flowChoiceFromPayload,normalizeMetaMessages}
 from "../supabase/functions/milan-api/normalizeMetaMessage.ts";
import {selectedFlowChoice} from "../supabase/functions/milan-api/flowDurableIngress.ts";
import {multichannelCapabilityProblem} from "../supabase/functions/milan-api/flowPlatformCapabilities.ts";
import {wakeEffectsMediaAllowed} from "../supabase/functions/flow-runtime-worker/mediaGuard.ts";
import {capabilityAvailability} from "../supabase/functions/flow-publication/capabilities.ts";
import {deriveRequirements} from "../src/flow/requirements.ts";
import {validateForRuntime,FLOW_QUESTION_RICH} from "../src/flow/runtimeSupport.ts";
import {richQuestionProblem} from "../src/flow/richQuestion.ts";
import {flowNeedsMedia} from "../src/flow/publicationGate.ts";

const HOST="https://abcd1234.supabase.co";
const IMG=HOST+"/storage/v1/object/public/flow-media/u1/0f8c2b1e-1111-4222-8333-444455556666.jpg";
const OPTS=[{id:"a",label:"نعم"},{id:"b",label:"لا"}];
function recorder(body:unknown={message_id:"mid.card"}){
 const calls:{url:string;body:any}[]=[];
 const fake=(async(url:string,init:RequestInit)=>{
  calls.push({url,body:JSON.parse(String(init.body))});
  return new Response(JSON.stringify(body),{status:200});
 }) as unknown as typeof fetch;
 return {calls,fake};
}
const card=(over:Partial<ProviderRequest>={}):ProviderRequest=>({platform:"instagram",token:"IGtoken",
 externalId:"17840000001",recipient:"123456",text:"اختر",quickReplies:OPTS,cardImageUrl:IMG,imageHost:HOST,...over});
const TEMPLATE={attachment:{type:"template",payload:{template_type:"generic",elements:[{title:"اختر",image_url:IMG,
 buttons:[{type:"postback",title:"نعم",payload:"flow-choice:a"},{type:"postback",title:"لا",payload:"flow-choice:b"}]}]}}};

test("Instagram card: generic template, postback payloads = the quick-reply payload format",async()=>{
 const r=recorder();
 assert.equal(await sendProviderMessage(card(),r.fake),"mid.card");
 assert.equal(r.calls.length,1);
 assert.equal(r.calls[0].url,"https://graph.instagram.com/v21.0/me/messages");
 assert.deepEqual(r.calls[0].body,{recipient:{id:"123456"},message:TEMPLATE});
 // Same payload string the existing quick replies carry (ingress tap path unchanged).
 assert.deepEqual(metaQuickReplies(OPTS,"instagram").map(q=>q.payload),
  TEMPLATE.attachment.payload.elements[0].buttons.map(b=>b.payload));
 // Page-token Instagram (EAA): graph.facebook.com/<ig id>/messages + access_token, same message.
 const p=recorder();
 await sendProviderMessage(card({token:"EAAtoken"}),p.fake);
 assert.equal(p.calls[0].url,"https://graph.facebook.com/v21.0/17840000001/messages");
 assert.deepEqual(p.calls[0].body,{recipient:{id:"123456"},message:TEMPLATE,access_token:"EAAtoken"});
});
test("Messenger card: legacy path and multichannel builder send the same generic template",async()=>{
 const r=recorder();
 await sendProviderMessage(card({platform:"facebook",token:"EAApage",externalId:"555000"}),r.fake);
 assert.equal(r.calls[0].url,"https://graph.facebook.com/v21.0/me/messages");
 assert.deepEqual(r.calls[0].body.message,TEMPLATE);
 const b=buildFacebookRequest(card({platform:"facebook",token:"EAApage",externalId:"555000"}));
 assert.equal(b.ok,true);
 const req=(b as any).request;
 assert.deepEqual(req.payload,{recipient:{id:"123456"},messaging_type:"RESPONSE",message:TEMPLATE});
 assert.equal(req.headers.authorization,"Bearer EAApage");
});
test("WhatsApp card: interactive reply buttons with an image header; .webp refused",()=>{
 const b=buildWhatsAppRequest(card({platform:"whatsapp",token:"WA",externalId:"1234567890",recipient:"9647712345678"}));
 assert.equal(b.ok,true);
 assert.deepEqual((b as any).request.payload,{messaging_product:"whatsapp",recipient_type:"individual",to:"9647712345678",
  type:"interactive",interactive:{type:"button",header:{type:"image",image:{link:IMG}},body:{text:"اختر"},
   action:{buttons:[{type:"reply",reply:{id:"flow-choice:a",title:"نعم"}},{type:"reply",reply:{id:"flow-choice:b",title:"لا"}}]}}});
 assert.equal(multichannelPayloadProblem(card({platform:"whatsapp",token:"WA",externalId:"1234567890",
  cardImageUrl:IMG.replace(".jpg",".webp")})),"wa_image_format_unsupported");
});
test("cards that cannot be represented are refused with NO request",async()=>{
 const four=[...OPTS,{id:"c",label:"C"},{id:"d",label:"D"}];
 for(const [label,req] of [
  ["4 buttons",card({quickReplies:four})],
  ["title 81",card({text:"x".repeat(81)})],
  ["foreign host",card({cardImageUrl:IMG.replace("abcd1234","evil0000")})],
  ["no host",card({imageHost:undefined})],
  ["query url",card({cardImageUrl:IMG+"?x=1"})],
  ["with website buttons",card({websiteButtons:[{label:"x",url:"https://a.example"}]})],
  ["no buttons",card({quickReplies:undefined})],
  ["whatsapp legacy path",card({platform:"whatsapp",externalId:"1234567890"})],
  ["private reply",card({recipientCommentId:"123_456"})],
 ] as Array<[string,ProviderRequest]>){
  const r=recorder();
  await assert.rejects(sendProviderMessage(req,r.fake),label);
  assert.equal(r.calls.length,0,label);
 }
 assert.equal(questionCardProblem("x".repeat(81),OPTS),"card_title_too_long");
 assert.equal(questionCardProblem("ok",[...OPTS,...OPTS]),"card_buttons_invalid");
 assert.equal(questionCardProblem("ok",[{id:"a",label:"x".repeat(21)}]),"card_button_invalid");
 assert.throws(()=>genericQuestionCard("x".repeat(81),IMG,OPTS));
 assert.equal(multichannelPayloadProblem(card({platform:"facebook",token:"EAA",quickReplies:four})),"mc_card_invalid");
 assert.equal(multichannelPayloadProblem(card({platform:"facebook",token:"EAA",imageHost:undefined})),"mc_card_image_invalid");
});
test("plain quick-reply question requests stay byte-identical (no cardImageUrl)",async()=>{
 const r=recorder();
 await sendProviderMessage({platform:"instagram",token:"IGtoken",externalId:"1",recipient:"123456",text:"hi",quickReplies:[{id:"a",label:"A"}]},r.fake);
 assert.equal(JSON.stringify(r.calls[0].body),
  '{"recipient":{"id":"123456"},"message":{"text":"hi","quick_replies":[{"content_type":"text","title":"A","payload":"flow-choice:a"}]}}');
});
test("stored body of a card = the sent title (placeholders scrubbed, clipped to 80)",async()=>{
 const text="{{x}} "+"س".repeat(90);
 const stored=deliveredText({platform:"instagram",text,cardImageUrl:IMG});
 assert.ok([...stored].length<=80);
 const r=recorder();
 await sendProviderMessage(card({text:"{{x}} "+"س".repeat(70)}),r.fake);
 assert.equal(r.calls[0].body.message.attachment.payload.elements[0].title,
  deliveredText({platform:"instagram",text:"{{x}} "+"س".repeat(70),cardImageUrl:IMG}));
 assert.equal(deliveredText({platform:"instagram",text:"plain"}),"plain");
});

// ---------------------------------------------------------------- ingress
const igBody=(ev:Record<string,unknown>)=>({object:"instagram",entry:[{id:"17840000001",time:1,messaging:[ev]}]});
const tap={sender:{id:"900001"},recipient:{id:"17840000001"},timestamp:1793200000000,
 postback:{mid:"aWdfZAG1faXRlbToxOklH",title:"نعم",payload:"flow-choice:a"}};
test("Instagram card postback reaches the tap path with the same choice id as a quick reply",()=>{
 assert.deepEqual(instagramFlowPostbacks(igBody(tap)),[{senderId:"900001",recipientId:"17840000001",text:"نعم",
  mid:"aWdfZAG1faXRlbToxOklH",choiceId:"a",timestampMs:1793200000000}]);
 // Identical id to the quick-reply extractor for the same payload.
 assert.equal(selectedFlowChoice({quick_reply:{payload:"flow-choice:a"}}),"a");
 assert.equal(flowChoiceFromPayload("flow-choice:a"),"a");
 // changes[] form (field messaging_postbacks).
 assert.equal(instagramFlowPostbacks({object:"instagram",entry:[{id:"1",changes:[{field:"messaging_postbacks",value:tap}]}]}).length,1);
 assert.equal(instagramFlowPostbacks({object:"instagram",entry:[{id:"1",changes:[{field:"messaging_postbacks",value:{messaging:[tap]}}]}]}).length,1);
 // Never: other payloads, missing mid/title, echoes, self-sent, other objects, malformed.
 for(const bad of [
  {...tap,postback:{...tap.postback,payload:"GET_STARTED"}},
  {...tap,postback:{...tap.postback,payload:"flow-choice:<x>"}},
  {...tap,postback:{...tap.postback,mid:undefined}},
  {...tap,postback:{...tap.postback,title:""}},
  {...tap,postback:{...tap.postback,is_echo:true}},
  {...tap,sender:{id:"17840000001"}},
  {sender:tap.sender,recipient:tap.recipient,message:{mid:"m",text:"hi"}},
 ])assert.deepEqual(instagramFlowPostbacks(igBody(bad)),[]);
 assert.deepEqual(instagramFlowPostbacks({...igBody(tap),object:"page"}),[]);
 for(const junk of [null,1,"x",{object:"instagram",entry:"x"},{object:"instagram",entry:[null,{messaging:[null]}]}])
  assert.deepEqual(instagramFlowPostbacks(junk),[]);
 // The Facebook normalizer is unchanged for Instagram bodies.
 assert.deepEqual(normalizeMetaMessages(igBody(tap)),[]);
});
test("index.ts: Instagram postbacks preserve both rich-button and image-card gates",()=>{
 const src=readFileSync("supabase/functions/milan-api/index.ts","utf8");
 const ig=src.slice(src.indexOf('case "instagram_webhook": {'));
 const gate=ig.indexOf('body.object === "instagram" &&\n            (env("FLOW_RICH_BUTTONS_ENABLED") === "true" ||\n             env("FLOW_MEDIA_SEND_ENABLED") === "true")');
 assert.ok(gate>0&&ig.indexOf("verifyMetaSignature(")<gate);
 assert.ok(ig.indexOf('if ("postback" in msg &&')>gate,"registry rule applies to Instagram postbacks too");
});

// ---------------------------------------------------------------- capabilities / validation
const cardDoc=(platform:string,over:Record<string,unknown>={})=>({version:3,name:"c",nodes:[
 {id:"t",position:{x:0,y:0},type:"flowNode",data:{kind:"trigger",platform,triggerMode:"message",title:"",text:"",image:"",options:[],contentBlocks:[]}},
 {id:"q",position:{x:0,y:0},type:"flowNode",data:{kind:"question",platform,title:"Q",inputMode:"buttons",inputField:"choice",text:"اختر",image:"",
  options:OPTS,contentBlocks:[{id:"i",type:"image",url:IMG}],...over}},
 {id:"y",position:{x:0,y:0},type:"flowNode",data:{kind:"message",platform,title:"Y",text:"نعم",image:"",options:[],contentBlocks:[]}},
 {id:"n",position:{x:0,y:0},type:"flowNode",data:{kind:"message",platform,title:"N",text:"لا",image:"",options:[],contentBlocks:[]}}],
 edges:[{id:"e1",source:"t",target:"q",sourceHandle:"next"},{id:"e2",source:"q",target:"y",sourceHandle:"a"},
  {id:"e3",source:"q",target:"n",sourceHandle:"b"}]});
test("multichannel capability: cards are representable on WhatsApp/Messenger; other rich shapes are not",()=>{
 assert.equal(multichannelCapabilityProblem(cardDoc("whatsapp"),"whatsapp"),null);
 assert.equal(multichannelCapabilityProblem(cardDoc("messenger"),"facebook"),null);
 assert.equal(multichannelCapabilityProblem(cardDoc("whatsapp",{contentBlocks:[{id:"i",type:"image",url:IMG.replace(".jpg",".webp")}]}),"whatsapp"),"media_unsupported");
 assert.equal(multichannelCapabilityProblem(cardDoc("messenger",{contentBlocks:[{id:"i",type:"image",url:IMG},{id:"j",type:"image",url:IMG}]}),"facebook"),"media_unsupported");
 assert.equal(multichannelCapabilityProblem(cardDoc("messenger",{image:IMG,contentBlocks:[]}),"facebook"),"media_unsupported");
});
test("designer + server agree: a card needs buttons + media_image (FLOW_MEDIA_SEND_ENABLED), never unsupported",()=>{
 const doc=cardDoc("instagram") as any;
 assert.equal(validateForRuntime(doc).some(i=>i.code===FLOW_QUESTION_RICH),false);
 assert.equal(richQuestionProblem(doc.nodes[1].data),null);
 const req=deriveRequirements(doc,"instagram");
 assert.equal(req.engine,"durable");
 assert.deepEqual(req.unsupported,[]);
 assert.ok(req.required.includes("media_image")&&req.required.includes("buttons"));
 assert.equal(flowNeedsMedia(doc),true);
 const base={platform:"instagram" as const,tenantActive:true,accountActive:true,agentEnabled:true,autoReply:true,
  globalEnabled:true,tenantEnabled:true,productionApproved:true,testOnly:false,activationReady:true,durableIngress:true,
  canaryMatched:true,operatorReleased:true,outboxEnabled:true,atomicDebitReady:true,encryptionConfigured:true,
  richButtons:true,scheduler:true,internalActions:true,mediaAllowed:true,aiStep:true,commentAutomation:true,multichannel:true};
 const on=capabilityAvailability(base).capabilities;
 assert.equal(on.media_image.available,true);assert.equal(on.buttons.available,true);
 const off=capabilityAvailability({...base,mediaAllowed:false}).capabilities;
 assert.deepEqual(off.media_image,{available:false,reason:"media_not_enabled"});
 // Unsupported shapes keep a specific designer error.
 for(const over of [{options:[...OPTS,{id:"c",label:"C"},{id:"d",label:"D"}]},{text:"x".repeat(81)},
  {inputMode:"text"},{image:IMG,contentBlocks:[]}]){
  const issue=validateForRuntime(cardDoc("instagram",over) as any).find(i=>i.code===FLOW_QUESTION_RICH);
  assert.ok(issue,JSON.stringify(over));assert.equal(issue!.severity,"error");
 }
});
test("wake guard: a card question after a delay follows the image rule; plain questions unaffected",()=>{
 const q={kind:"question",nodeId:"q",imageUrl:IMG};
 assert.equal(wakeEffectsMediaAllowed([q],true,HOST),true);
 assert.equal(wakeEffectsMediaAllowed([q],false,HOST),false);
 assert.equal(wakeEffectsMediaAllowed([{...q,imageUrl:IMG.replace("abcd1234","evil0000")}],true,HOST),false);
 assert.equal(wakeEffectsMediaAllowed([{kind:"question",nodeId:"q"}],false,HOST),true);
 assert.equal(wakeEffectsMediaAllowed([{kind:"message",nodeId:"m"}],false,HOST),true);
});
