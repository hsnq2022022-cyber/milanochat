/**
 * PURE (no env, no IO). Per-platform representability of a durable flow
 * document for WhatsApp and Facebook Messenger, mirroring the Outbox senders
 * (flow-outbox-worker/multichannelSend.ts) so a graph a platform cannot show
 * is refused up front (V2 fallback) instead of being sent degraded.
 *
 * Used by flowDurableIngress.ts supportedDurableDocument (WhatsApp/Facebook
 * only, FLOW_MULTICHANNEL_ENABLED); Instagram rules stay there unchanged.
 * Representable (message_image / website_buttons): text + image content
 * blocks (no buttons) and website-only buttons within PLATFORM_LIMITS. This
 * Image card questions (src/flow/richQuestion.ts) are representable on both.
 * Gallery questions (src/flow/galleryQuestion.ts) on Messenger only
 * ("gallery_unsupported" on WhatsApp).
 * This module is pure: the operator flags (FLOW_MEDIA_SEND_ENABLED for images,
 * FLOW_RICH_BUTTONS_ENABLED for website buttons) and the image URL allowlist
 * are enforced by the ingress whitelist, safePlan and the Outbox worker.
 * Still refused: legacy node images, pdf/collection/delay blocks, delays and
 * internal actions (ingress), typed questions.
 *
 * Note the id mapping: channel_accounts / runs use "facebook", the flow
 * document trigger uses "messenger" (src/flow/model.ts Platform).
 */
import {isRichQuestion,richQuestionProblem} from "../../../src/flow/richQuestion.ts";
import {isGalleryQuestion,galleryProblem} from "../../../src/flow/galleryQuestion.ts";

export type MultichannelPlatform="whatsapp"|"facebook";
export const DOCUMENT_PLATFORM:Record<MultichannelPlatform,"whatsapp"|"messenger">=
 {whatsapp:"whatsapp",facebook:"messenger"};
export const PLATFORM_LIMITS={
 whatsapp:{replyButtons:3,title:20,websiteButtons:1,textPlain:4096,textWithButtons:1024,textWithWebsite:1024},
 facebook:{replyButtons:13,title:20,websiteButtons:3,textPlain:2000,textWithButtons:2000,textWithWebsite:80}
} as const;
export type CapabilityProblem=
 "document_invalid"|"trigger_platform_mismatch"|"media_unsupported"|"mixed_buttons"|
 "too_many_buttons"|"button_title_invalid"|"website_buttons_invalid"|"text_too_long"|
 "typed_question_unsupported"|
 /** Gallery question (several image cards) on WhatsApp: no free-form carousel there. */
 "gallery_unsupported";

type Rec=Record<string,unknown>;
const rec=(v:unknown):v is Rec=>!!v&&typeof v==="object"&&!Array.isArray(v);
const chars=(s:unknown)=>typeof s==="string"?[...s].length:0;
const titleOk=(s:unknown,max:number)=>typeof s==="string"&&s.trim().length>0&&chars(s)<=max;
const isWebsite=(o:Rec)=>o.action==="website";

function optionsProblem(platform:MultichannelPlatform,text:unknown,opts:unknown[]):CapabilityProblem|null{
 const lim=PLATFORM_LIMITS[platform];
 if(opts.length===0)return chars(text)>lim.textPlain?"text_too_long":null;
 if(!opts.every(rec))return "document_invalid";
 const web=(opts as Rec[]).filter(isWebsite).length;
 if(web>0&&web!==opts.length)return "mixed_buttons";
 if(web>0){
  if(web>lim.websiteButtons)return "website_buttons_invalid";
  if(!(opts as Rec[]).every(o=>titleOk(o.label,lim.title)))return "button_title_invalid";
  return chars(text)>lim.textWithWebsite?"text_too_long":null;
 }
 if(opts.length>lim.replyButtons)return "too_many_buttons";
 if(!(opts as Rec[]).every(o=>titleOk(o.label,lim.title)))return "button_title_invalid";
 return chars(text)>lim.textWithButtons?"text_too_long":null;
}

/** null = every node is representable on `platform`. Never throws. */
export function multichannelCapabilityProblem(raw:unknown,platform:MultichannelPlatform):
 CapabilityProblem|null{
 if(platform!=="whatsapp"&&platform!=="facebook")return "document_invalid";
 if(!rec(raw)||!Array.isArray(raw.nodes))return "document_invalid";
 for(const n of raw.nodes as unknown[]){
  if(!rec(n)||!rec(n.data))return "document_invalid";
  const d=n.data;
  if(d.kind==="trigger"&&d.platform!==DOCUMENT_PLATFORM[platform])return "trigger_platform_mismatch";
  if(d.kind==="message"){
   if(!(d.image===""||d.image===undefined))return "media_unsupported";
   if(Array.isArray(d.contentBlocks)&&d.contentBlocks.length>0){
    // message_image: text + image blocks only, at least one image, no buttons.
    const blocks=d.contentBlocks as unknown[];
    if((Array.isArray(d.options)&&d.options.length>0)||
       !blocks.every(b=>rec(b)&&(b.type==="image"||b.type==="text"))||
       !blocks.some(b=>rec(b)&&b.type==="image"))return "media_unsupported";
    const max=PLATFORM_LIMITS[platform].textPlain;
    if(chars(d.text)>max||blocks.some(b=>rec(b)&&b.type==="text"&&chars(b.text)>max))
     return "text_too_long";
    continue;
   }
   const p=optionsProblem(platform,d.text,Array.isArray(d.options)?d.options:[]);
   if(p)return p;
  }
  if(d.kind==="question"){
   // Gallery (galleryQuestion.ts): Messenger only here (generic template,
   // 2..10 cards); WhatsApp refused up front. Its buttons (up to 30, 1..3 per
   // card) follow the gallery rule, not the reply-button limits below.
   if(isGalleryQuestion(d)){
    if(platform==="whatsapp")return "gallery_unsupported";
    if(galleryProblem(d)!==null)return "media_unsupported";
    continue;
   }
   // The worker sends plain (typed-answer) questions on Instagram only.
   if(d.inputMode!=="buttons")return "typed_question_unsupported";
   // Image card (richQuestion.ts): one image + 1..3 buttons, text <= 80, any
   // other rich question is refused. WhatsApp image headers are JPEG/PNG only.
   if(isRichQuestion(d)){
    if(richQuestionProblem(d)!==null)return "media_unsupported";
    const url=String(((d.contentBlocks as unknown[])[0] as Rec).url);
    if(platform==="whatsapp"&&/\.webp$/i.test(url.split(/[?#]/)[0]))return "media_unsupported";
   }
   const opts=Array.isArray(d.options)?d.options:[];
   if(opts.some(o=>rec(o)&&isWebsite(o)))return "mixed_buttons";
   const p=optionsProblem(platform,d.text,opts);
   if(p)return p;
  }
 }
 return null;
}
