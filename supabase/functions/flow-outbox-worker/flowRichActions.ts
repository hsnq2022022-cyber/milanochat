/**
 * Pure Meta payload adapter. The send worker owns token/recipient and MUST
 * persist its outbox attempt before calling the provider.
 * Not an authorization boundary; incoming events need HMAC + tenant/run checks.
 */
import {isAllowedFlowImageUrl} from "./mediaPolicy.ts";
import {GALLERY_MIN_CARDS,GALLERY_MAX_CARDS,GALLERY_TITLE_MAX,GALLERY_SUBTITLE_MAX,
 GALLERY_MAX_BUTTONS_PER_CARD,GALLERY_BUTTON_TITLE_MAX,GALLERY_IMAGE_URL_MAX} from "../../../src/flow/galleryQuestion.ts";
export type QuickOption={id:string;label:string};
export type WebOption={label:string;url:string};
const validText=(x:unknown,max:number):x is string=>
 typeof x==="string"&&x.trim().length>0&&x.length<=max;
const validId=(x:unknown):x is string=>
 typeof x==="string"&&/^[a-zA-Z0-9_-]{1,128}$/.test(x);
export function metaQuickReplies(options:unknown,platform:string){
 if(platform!=="facebook"&&platform!=="instagram")throw Error("Unsupported quick-reply channel");
 if(!Array.isArray(options)||options.length<1||options.length>13)
  throw Error("Quick replies must contain 1 to 13 options");
 const used=new Set<string>();
 return options.map((item:QuickOption)=>{
  if(!item||!validId(item.id)||!validText(item.label,20)||used.has(item.id))
   throw Error("Invalid quick-reply option");
  used.add(item.id);
  return {content_type:"text" as const,title:item.label,payload:"flow-choice:"+item.id};
 });
}
export function messengerWebsiteButtons(text:string,buttons:unknown){
 if(!validText(text,80)||!Array.isArray(buttons)||buttons.length<1||buttons.length>3)
  throw Error("Invalid website card");
 const rows=buttons.map((button:WebOption)=>{
  if(!validText(button?.label,20)||!validText(button?.url,2048))
   throw Error("Invalid website button");
  let url:URL;
  try{url=new URL(button.url);}catch{throw Error("Website URL invalid");}
  if(url.protocol!=="https:"||url.username||url.password||
     !url.hostname||["localhost","127.0.0.1","::1"].includes(url.hostname))
   throw Error("Website URL not allowed");
  return {type:"web_url" as const,title:button.label,url:url.toString()};
 });
 return {attachment:{type:"template",payload:{template_type:"generic",
  elements:[{title:text,buttons:rows}]}}};
}
/**
 * Instagram button template limits (Meta): 1..3 buttons, title <= 20, text <= 640.
 * Lengths are counted in code points (same rule as src/flow/model.ts).
 */
export const IG_BUTTONS_MAX=3,IG_BUTTON_TITLE_MAX=20,IG_BUTTON_TEXT_MAX=640,IG_BUTTON_URL_MAX=2000;
export type InstagramButtonProblem=
 "ig_buttons_text_invalid"|"ig_buttons_text_too_long"|"ig_buttons_count_invalid"|
 "ig_button_title_invalid"|"ig_button_url_invalid";
const CONTROL=/[\u0000-\u001F\u007F-\u009F]/;
const codePoints=(s:string)=>[...s].length;
/** Pre-send validation (no IO): null = representable as an Instagram button template. */
export function instagramButtonTemplateProblem(text:unknown,buttons:unknown):InstagramButtonProblem|null{
 if(typeof text!=="string"||!text.trim())return "ig_buttons_text_invalid";
 if(codePoints(text)>IG_BUTTON_TEXT_MAX)return "ig_buttons_text_too_long";
 if(!Array.isArray(buttons)||buttons.length<1||buttons.length>IG_BUTTONS_MAX)return "ig_buttons_count_invalid";
 for(const b of buttons as unknown[]){
  const button=b&&typeof b==="object"?b as Record<string,unknown>:null;
  const label=button?.label,raw=button?.url;
  if(typeof label!=="string"||!label.trim()||codePoints(label)>IG_BUTTON_TITLE_MAX||CONTROL.test(label))
   return "ig_button_title_invalid";
  if(typeof raw!=="string"||!raw||raw.length>IG_BUTTON_URL_MAX||/\s/.test(raw))return "ig_button_url_invalid";
  let url:URL;
  try{url=new URL(raw);}catch{return "ig_button_url_invalid";}
  if(url.protocol!=="https:"||url.username||url.password||
     !url.hostname||["localhost","127.0.0.1","[::1]","::1"].includes(url.hostname))
   return "ig_button_url_invalid";
 }
 return null;
}
/**
 * Instagram button template: {attachment:{type:"template",payload:{template_type:"button",
 * text,buttons:[{type:"web_url",url,title}]}}}. Buttons keep their order. Throws
 * (no request) when not representable; the worker checks the same rule BEFORE reserving.
 */
export function instagramWebsiteButtons(text:string,buttons:unknown){
 const problem=instagramButtonTemplateProblem(text,buttons);
 if(problem)throw Error("Invalid Instagram button template: "+problem);
 return {attachment:{type:"template",payload:{template_type:"button",text,
  buttons:(buttons as WebOption[]).map(b=>({type:"web_url" as const,url:new URL(b.url).href,title:b.label}))}}};
}
/**
 * Text-only Instagram Button Template for flow questions (no image dependency).
 * Postback payloads intentionally reuse the durable flow-choice namespace.
 */
export type InstagramPostbackOption=QuickOption;
export type InstagramPostbackButtonProblem=InstagramButtonProblem|"ig_button_payload_invalid";
export function instagramPostbackButtonTemplateProblem(text:unknown,buttons:unknown):InstagramPostbackButtonProblem|null{
 if(typeof text!=="string"||!text.trim())return "ig_buttons_text_invalid";
 if(codePoints(text)>IG_BUTTON_TEXT_MAX)return "ig_buttons_text_too_long";
 if(!Array.isArray(buttons)||buttons.length<1||buttons.length>IG_BUTTONS_MAX)return "ig_buttons_count_invalid";
 const used=new Set<string>();
 for(const raw of buttons as unknown[]){
  const b=raw&&typeof raw==="object"&&!Array.isArray(raw)?raw as Record<string,unknown>:null;
  const label=b?.label,id=b?.id;
  if(typeof label!=="string"||!label.trim()||codePoints(label)>IG_BUTTON_TITLE_MAX||CONTROL.test(label))
   return "ig_button_title_invalid";
  if(!validId(id)||used.has(id))return "ig_button_payload_invalid";
  used.add(id);
 }
 return null;
}
export function instagramPostbackButtons(text:string,buttons:unknown){
 const problem=instagramPostbackButtonTemplateProblem(text,buttons);
 if(problem)throw Error("Invalid Instagram postback button template: "+problem);
 return {attachment:{type:"template",payload:{template_type:"button",text,
  buttons:(buttons as InstagramPostbackOption[]).map(b=>({type:"postback" as const,title:b.label,payload:"flow-choice:"+b.id}))}}};
}
/** Extract candidate only; validated HMAC, active run and option list REQUIRED. */
export function metaSelectedQuickReply(message:unknown):string|null{
 if(!message||typeof message!=="object")return null;
 const raw=(message as {quick_reply?:{payload?:unknown}}).quick_reply?.payload;
 if(typeof raw!=="string"||!raw.startsWith("flow-choice:"))return null;
 const id=raw.slice("flow-choice:".length);
 return validId(id)?id:null;
}
/**
 * Image card question (planner src/flow/richQuestion.ts; FLOW_MEDIA_SEND_ENABLED
 * + FLOW_RICH_BUTTONS_ENABLED): Instagram / Messenger generic template with ONE
 * element {title, image_url, buttons:[postback]}. Limits (Meta): title <= 80,
 * 1..3 postback buttons, button title <= 20. Each button's payload is
 * "flow-choice:<option id>", the SAME payload the quick-reply button question
 * uses, so the tap reaches the same durable answer path (milan-api
 * selectedFlowChoice / normalizeMetaMessage flowChoiceFromPayload).
 */
export const CARD_TITLE_MAX=80,CARD_BUTTONS_MAX=3,CARD_BUTTON_TITLE_MAX=20;
export type QuestionCardProblem="card_title_invalid"|"card_title_too_long"|"card_buttons_invalid"|
 "card_button_invalid";
/** Pre-send validation (no IO, image URL checked by the caller): null = representable. */
export function questionCardProblem(text:unknown,options:unknown):QuestionCardProblem|null{
 if(typeof text!=="string"||!text.trim())return "card_title_invalid";
 if(codePoints(text)>CARD_TITLE_MAX)return "card_title_too_long";
 if(!Array.isArray(options)||options.length<1||options.length>CARD_BUTTONS_MAX)return "card_buttons_invalid";
 const used=new Set<string>();
 for(const o of options as unknown[]){
  const item=o&&typeof o==="object"?o as Record<string,unknown>:null;
  const label=item?.label;
  if(!item||!validId(item.id)||used.has(item.id)||typeof label!=="string"||!label.trim()||
     codePoints(label)>CARD_BUTTON_TITLE_MAX||CONTROL.test(label))return "card_button_invalid";
  used.add(item.id);
 }
 return null;
}
/**
 * Gallery question (planner src/flow/galleryQuestion.ts; effect inputMode
 * "gallery"): Instagram / Messenger generic template with 2..10 elements
 * {title, image_url, subtitle?, buttons:[postback "flow-choice:<option id>"]}.
 * ASSUMED Meta limits (named constants in galleryQuestion.ts, not verifiable
 * offline): 2..10 elements, title <= 80, subtitle <= 80, 1..3 buttons per
 * element, button title <= 20. Option ids are unique across ALL cards, so each
 * tap resumes the run down that button's own edge. WhatsApp: never (no
 * free-form carousel; multichannelSend.ts refuses "wa_gallery_unsupported").
 */
export type GalleryCardRequest={title:string;subtitle?:string;imageUrl:string;buttons:QuickOption[]};
export type GalleryCardsProblem="gallery_cards_invalid"|"gallery_title_invalid"|"gallery_subtitle_invalid"|
 "gallery_buttons_invalid"|"gallery_button_invalid"|"gallery_image_invalid"|"gallery_too_large";
/** Bound on the JSON bytes of the built template (same cap as one outbox payload). */
export const GALLERY_TEMPLATE_MAX_BYTES=65536;
const buildGallery=(cards:GalleryCardRequest[])=>({attachment:{type:"template",payload:{template_type:"generic",
 elements:cards.map(c=>({title:c.title,image_url:c.imageUrl,...(c.subtitle?{subtitle:c.subtitle}:{}),
  buttons:c.buttons.map(o=>({type:"postback" as const,title:o.label,payload:"flow-choice:"+o.id}))}))}}});
/**
 * Pre-send validation (no IO). imageHost = SUPABASE_URL (required: every card
 * image must be in the project's public flow-media bucket). null = representable.
 */
export function galleryCardsProblem(cards:unknown,imageHost:unknown):GalleryCardsProblem|null{
 try{
  if(!Array.isArray(cards)||cards.length<GALLERY_MIN_CARDS||cards.length>GALLERY_MAX_CARDS)return "gallery_cards_invalid";
  if(typeof imageHost!=="string"||!imageHost)return "gallery_image_invalid";
  const used=new Set<string>();
  for(const raw of cards as unknown[]){
   const c=raw&&typeof raw==="object"&&!Array.isArray(raw)?raw as Record<string,unknown>:null;
   if(!c)return "gallery_cards_invalid";
   const title=c.title;
   if(typeof title!=="string"||!title.trim()||codePoints(title)>GALLERY_TITLE_MAX||CONTROL.test(title))
    return "gallery_title_invalid";
   if(c.subtitle!==undefined&&(typeof c.subtitle!=="string"||codePoints(c.subtitle)>GALLERY_SUBTITLE_MAX||
      CONTROL.test(c.subtitle)))return "gallery_subtitle_invalid";
   if(typeof c.imageUrl!=="string"||c.imageUrl.length>GALLERY_IMAGE_URL_MAX||
      !isAllowedFlowImageUrl(c.imageUrl,imageHost))return "gallery_image_invalid";
   const buttons=c.buttons;
   if(!Array.isArray(buttons)||buttons.length<1||buttons.length>GALLERY_MAX_BUTTONS_PER_CARD)
    return "gallery_buttons_invalid";
   for(const o of buttons as unknown[]){
    const item=o&&typeof o==="object"?o as Record<string,unknown>:null;
    const label=item?.label;
    if(!item||!validId(item.id)||used.has(item.id)||typeof label!=="string"||!label.trim()||
       codePoints(label)>GALLERY_BUTTON_TITLE_MAX||CONTROL.test(label))return "gallery_button_invalid";
    used.add(item.id);
   }
  }
  const bytes=new TextEncoder().encode(JSON.stringify(buildGallery(cards as GalleryCardRequest[]))).byteLength;
  return bytes>GALLERY_TEMPLATE_MAX_BYTES?"gallery_too_large":null;
 }catch{return "gallery_cards_invalid";}
}
/** Throws (no request) when not representable; the worker must check the same rule BEFORE reserving. */
export function metaGalleryTemplate(cards:unknown,imageHost:unknown){
 const problem=galleryCardsProblem(cards,imageHost);
 if(problem)throw Error("Invalid gallery: "+problem);
 return buildGallery(cards as GalleryCardRequest[]);
}
/**
 * Request cards of a stored gallery effect payload (planner shape: inputMode
 * "gallery", choices/choiceIds, gallery[{title,subtitle?,imageUrl,choiceIds}],
 * imageUrl = gallery[0].imageUrl). Every choice id must belong to exactly one
 * card. null = not a well-formed gallery effect (never sent). Labels/titles are
 * returned as stored; galleryCardsProblem still decides representability.
 */
export function galleryCardsFromEffect(payload:unknown):GalleryCardRequest[]|null{
 try{
  if(!payload||typeof payload!=="object"||Array.isArray(payload))return null;
  const p=payload as Record<string,unknown>;
  if(p.kind!=="question"||p.inputMode!=="gallery"||!Array.isArray(p.gallery)||
     !Array.isArray(p.choices)||!Array.isArray(p.choiceIds)||p.choices.length!==p.choiceIds.length||
     p.gallery.length<1)return null;
  const labelOf=new Map<string,unknown>();
  (p.choiceIds as unknown[]).forEach((id,i)=>{if(typeof id==="string"&&!labelOf.has(id))labelOf.set(id,(p.choices as unknown[])[i]);});
  if(labelOf.size!==p.choiceIds.length)return null;
  const seen=new Set<string>();
  const cards:GalleryCardRequest[]=[];
  for(const raw of p.gallery as unknown[]){
   if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
   const c=raw as Record<string,unknown>;
   if(typeof c.title!=="string"||typeof c.imageUrl!=="string"||!Array.isArray(c.choiceIds)||
      (c.subtitle!==undefined&&typeof c.subtitle!=="string"))return null;
   const buttons:QuickOption[]=[];
   for(const id of c.choiceIds as unknown[]){
    if(typeof id!=="string"||seen.has(id)||!labelOf.has(id))return null;
    seen.add(id);
    buttons.push({id,label:labelOf.get(id) as string});
   }
   cards.push(typeof c.subtitle==="string"&&c.subtitle?{title:c.title,subtitle:c.subtitle,imageUrl:c.imageUrl,buttons}:
    {title:c.title,imageUrl:c.imageUrl,buttons});
  }
  if(seen.size!==labelOf.size||p.imageUrl!==cards[0].imageUrl)return null;
  return cards;
 }catch{return null;}
}
/**
 * Pre-send decision for ONE gallery question effect (payload.inputMode
 * "gallery"), used by index.ts BEFORE any reservation (pure, no IO):
 *  - "hold": a flag is not exactly "true" (FLOW_GALLERY_SEND_ENABLED,
 *    FLOW_MEDIA_SEND_ENABLED, FLOW_RICH_BUTTONS_ENABLED; Messenger also
 *    FLOW_MULTICHANNEL_ENABLED): row untouched, nothing sent, never sent as
 *    another format;
 *  - "fail": never representable (WhatsApp, other platforms, malformed
 *    effect, cards galleryCardsProblem refuses incl. any image outside the
 *    flow-media allowlist of imageHost): cancelled for good, no request;
 *  - "send": the cards to pass as ProviderRequest.galleryCards (no quick replies).
 */
export type GalleryGate={action:"send";cards:GalleryCardRequest[]}|{action:"hold"}|
 {action:"fail";code:"gallery_platform_unsupported"|"gallery_effect_invalid"|GalleryCardsProblem};
export function galleryEffectGate(input:{galleryEnabled:boolean;mediaEnabled:boolean;
 richButtonsEnabled:boolean;multichannelEnabled:boolean;platform:unknown;payload:unknown;imageHost:unknown}):GalleryGate{
 try{
  if(input.platform!=="instagram"&&input.platform!=="facebook")return {action:"fail",code:"gallery_platform_unsupported"};
  if(input.galleryEnabled!==true||input.mediaEnabled!==true||input.richButtonsEnabled!==true||
     (input.platform==="facebook"&&input.multichannelEnabled!==true))return {action:"hold"};
  const cards=galleryCardsFromEffect(input.payload);
  if(!cards)return {action:"fail",code:"gallery_effect_invalid"};
  const problem=galleryCardsProblem(cards,input.imageHost);
  return problem?{action:"fail",code:problem}:{action:"send",cards};
 }catch{return {action:"fail",code:"gallery_effect_invalid"};}
}
/** Throws (no request) when not representable; the worker checks the same rule BEFORE reserving. */
export function genericQuestionCard(text:string,imageUrl:string,options:unknown){
 const problem=questionCardProblem(text,options);
 if(problem)throw Error("Invalid question card: "+problem);
 return {attachment:{type:"template",payload:{template_type:"generic",elements:[{
  title:text,image_url:imageUrl,
  buttons:(options as QuickOption[]).map(o=>({type:"postback" as const,title:o.label,payload:"flow-choice:"+o.id}))
 }]}}};
}
