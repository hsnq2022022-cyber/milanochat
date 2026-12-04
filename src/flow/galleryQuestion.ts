/**
 * PURE (no env, no IO, never throws). Gallery question (ManyChat "Gallery"):
 * ONE button question that is sent as a carousel of 2..10 image cards, each
 * card with its own image, title, optional subtitle and its own 1..3 step
 * buttons. Every button keeps its OWN option id, its own output handle and its
 * own edge, so a tap ("flow-choice:<id>") routes to that button's branch with
 * the existing answer path (no new runtime concept).
 *
 * DATA SHAPE (an extension of the existing question node, nothing else):
 *  - data.kind "question", data.inputMode "buttons", data.image "", data.text ""
 *    (a carousel has no message text; a non-empty text is refused, never
 *    silently dropped);
 *  - data.contentBlocks = the cards, in order: each block {id, type:"image",
 *    url, text = card title, subtitle? = optional card subtitle};
 *  - data.options = EVERY button of EVERY card (flat, as today), each with
 *    cardId = the id of the image block (card) it belongs to. Option ids are
 *    unique across the whole node.
 * "Gallery" = a question whose options carry a cardId (isGalleryQuestion).
 *
 * Fail-closed by construction: an OLDER editor/server that does not know
 * cardId sees (or, on save, normalizes to) a question with several image
 * blocks, which the single-card rule (richQuestion.ts) already refuses
 * ("rich_question_image_count") everywhere: designer check, publication,
 * planner, live whitelist. A 1-card gallery is REFUSED (gallery_card_count):
 * one card is the existing image-card question (no cardId), so there is
 * exactly one encoding per shape and the single card stays byte-for-byte.
 *
 * ASSUMPTION (Meta generic template carousel, not verifiable offline):
 * 2..10 elements, element title <= 80, subtitle <= 80 (optional), 1..3
 * postback buttons per element, button title <= 20. Instagram + Messenger
 * only: WhatsApp Cloud API has no free-form image carousel outside approved
 * templates, so a gallery on a WhatsApp flow is refused up front.
 * Sending stays gated server-side (FLOW_GALLERY_SEND_ENABLED +
 * FLOW_MEDIA_SEND_ENABLED + FLOW_RICH_BUTTONS_ENABLED, all default OFF).
 */
import {isAllowedImageUrl} from "./model.ts";

export const GALLERY_MIN_CARDS=2;
export const GALLERY_MAX_CARDS=10;
export const GALLERY_TITLE_MAX=80;
export const GALLERY_SUBTITLE_MAX=80;
export const GALLERY_MAX_BUTTONS_PER_CARD=3;
export const GALLERY_BUTTON_TITLE_MAX=20;
/** Bound on one card image URL (keeps the effect far below the outbox cap). */
export const GALLERY_IMAGE_URL_MAX=2000;
/** Most options a gallery node can carry (model.ts import keeps this many for a gallery). */
export const GALLERY_MAX_OPTIONS=GALLERY_MAX_CARDS*GALLERY_MAX_BUTTONS_PER_CARD;
/**
 * Bound on JSON.stringify(effect) bytes of ONE gallery effect. The outbox
 * payload cap is octet_length(payload::text) <= 65536 (flow_commit_run_step);
 * jsonb text adds separators, so the planner keeps a 16 KiB margin.
 */
export const GALLERY_EFFECT_MAX_BYTES=49152;
/** inputMode of a gallery question EFFECT (the node itself stays "buttons"). */
export const GALLERY_INPUT_MODE="gallery";
/** Document trigger platforms that can show a gallery (model.ts Platform ids). */
export const GALLERY_PLATFORMS:readonly string[]=["instagram","messenger"];
export const galleryPlatformSupported=(platform:unknown):boolean=>
 typeof platform==="string"&&GALLERY_PLATFORMS.includes(platform);

export type GalleryProblem=
 |"gallery_not_question"|"gallery_typed"|"gallery_legacy_image"|"gallery_text_not_sent"
 |"gallery_blocks"|"gallery_card_count"|"gallery_card_id"|"gallery_image_url"
 |"gallery_title_invalid"|"gallery_title_too_long"|"gallery_subtitle_invalid"
 |"gallery_button_invalid"|"gallery_button_card"|"gallery_card_no_buttons"
 |"gallery_card_too_many_buttons"|"gallery_too_large"|"gallery_platform_unsupported";

type Rec=Record<string,unknown>;
const rec=(v:unknown):v is Rec=>!!v&&typeof v==="object"&&!Array.isArray(v);
const CONTROL=/[\u0000-\u001F\u007F-\u009F]/;
const safeId=(s:unknown):s is string=>typeof s==="string"&&/^[a-zA-Z0-9_-]{1,128}$/.test(s);
const points=(s:string)=>[...s].length;
function canonical(raw:string):boolean{
 try{const u=new URL(raw);return u.href===raw&&!u.search&&!u.hash;}catch{return false;}
}

/** A question node whose options carry a cardId (any value): it is judged ONLY by the gallery rule. */
export function isGalleryQuestion(data:unknown):boolean{
 try{
  if(!rec(data)||data.kind!=="question"||!Array.isArray(data.options))return false;
  return data.options.some(o=>rec(o)&&Object.prototype.hasOwnProperty.call(o,"cardId"));
 }catch{return false;}
}
/** Any node (message, question, ...) whose options carry a cardId. */
export function hasCardIds(data:unknown):boolean{
 try{
  return rec(data)&&Array.isArray(data.options)&&
   data.options.some(o=>rec(o)&&Object.prototype.hasOwnProperty.call(o,"cardId"));
 }catch{return false;}
}

/** One card of a VALID gallery effect (planner -> outbox payload `gallery`). */
export type GalleryEffectCard={title:string;subtitle?:string;imageUrl:string;choiceIds:string[]};

/**
 * null = this gallery question can be sent as ONE carousel message.
 * Platform-agnostic: callers add the platform rule (galleryPlatformSupported).
 */
export function galleryProblem(data:unknown):GalleryProblem|null{
 try{return check(data).problem;}catch{return "gallery_blocks";}
}

function check(data:unknown):{problem:GalleryProblem|null;cards?:GalleryEffectCard[]}{
 const no=(problem:GalleryProblem)=>({problem});
 if(!rec(data)||data.kind!=="question")return no("gallery_not_question");
 if(data.image!==undefined&&data.image!=="")return no("gallery_legacy_image");
 if(data.inputMode!=="buttons")return no("gallery_typed");
 if(data.text!==undefined&&(typeof data.text!=="string"||data.text.trim()!==""))return no("gallery_text_not_sent");
 const blocks=Array.isArray(data.contentBlocks)?data.contentBlocks:[];
 if(blocks.some(b=>!rec(b)||b.type!=="image"))return no("gallery_blocks");
 if(blocks.length<GALLERY_MIN_CARDS||blocks.length>GALLERY_MAX_CARDS)return no("gallery_card_count");
 const cards:GalleryEffectCard[]=[],index=new Map<string,number>();
 for(const b of blocks as Rec[]){
  if(!safeId(b.id)||index.has(b.id))return no("gallery_card_id");
  const url=b.url;
  if(typeof url!=="string"||url.length>GALLERY_IMAGE_URL_MAX||!isAllowedImageUrl(url,"")||!canonical(url))
   return no("gallery_image_url");
  if(typeof b.text!=="string"||!b.text.trim()||CONTROL.test(b.text))return no("gallery_title_invalid");
  const title=b.text.trim();
  if(points(title)>GALLERY_TITLE_MAX)return no("gallery_title_too_long");
  if(b.subtitle!==undefined&&(typeof b.subtitle!=="string"||CONTROL.test(b.subtitle)||
     points(b.subtitle.trim())>GALLERY_SUBTITLE_MAX))return no("gallery_subtitle_invalid");
  const subtitle=typeof b.subtitle==="string"?b.subtitle.trim():"";
  index.set(b.id,cards.length);
  cards.push(subtitle?{title,subtitle,imageUrl:url,choiceIds:[]}:{title,imageUrl:url,choiceIds:[]});
 }
 const opts=Array.isArray(data.options)?data.options:[];
 const ids=new Set<string>();
 for(const o of opts){
  if(!rec(o)||!safeId(o.id)||ids.has(o.id)||(o.action!==undefined&&o.action!=="step")||
     typeof o.label!=="string"||!o.label.trim()||o.label.length>GALLERY_BUTTON_TITLE_MAX||
     CONTROL.test(o.label)||(typeof o.url==="string"&&o.url!=="")||(o.url!==undefined&&typeof o.url!=="string")||
     (typeof o.targetFlowId==="string"&&o.targetFlowId!=="")||(o.targetFlowId!==undefined&&typeof o.targetFlowId!=="string"))
   return no("gallery_button_invalid");
  ids.add(o.id);
  const at=typeof o.cardId==="string"?index.get(o.cardId):undefined;
  if(at===undefined)return no("gallery_button_card");
  cards[at].choiceIds.push(o.id);
 }
 for(const c of cards){
  if(c.choiceIds.length<1)return no("gallery_card_no_buttons");
  if(c.choiceIds.length>GALLERY_MAX_BUTTONS_PER_CARD)return no("gallery_card_too_many_buttons");
 }
 // Worst-case effect size (labels/ids/urls bounded above; defense in depth).
 const sample={text:cards.map(c=>c.title).join("\n"),choices:(opts as Rec[]).map(o=>o.label),
  choiceIds:[...ids],imageUrl:cards[0].imageUrl,gallery:cards};
 if(new TextEncoder().encode(JSON.stringify(sample)).byteLength>GALLERY_EFFECT_MAX_BYTES-4096)
  return no("gallery_too_large");
 return {problem:null,cards};
}

/** Cards of a VALID gallery (effect shape, buttons by option id), else null. */
export function galleryEffectCards(data:unknown):GalleryEffectCard[]|null{
 try{const r=check(data);return r.problem===null?r.cards!:null;}catch{return null;}
}

/** Editor/simulator view of a gallery (lenient, never throws; [] when not a gallery). */
export type GalleryCardView={id:string;title:string;subtitle:string;imageUrl:string;optionIds:string[]};
export function galleryCardViews(data:unknown):GalleryCardView[]{
 try{
  if(!isGalleryQuestion(data))return [];
  const d=data as Rec;
  const blocks=(Array.isArray(d.contentBlocks)?d.contentBlocks:[]).filter(rec);
  const opts=(d.options as unknown[]).filter(rec);
  return blocks.map(b=>({id:typeof b.id==="string"?b.id:"",title:typeof b.text==="string"?b.text:"",
   subtitle:typeof b.subtitle==="string"?b.subtitle:"",imageUrl:typeof b.url==="string"?b.url:"",
   optionIds:opts.filter(o=>o.cardId===b.id&&typeof o.id==="string").map(o=>o.id as string)}));
 }catch{return [];}
}

/** Plain-language reason per problem (designer list; Arabic + English). */
export const GALLERY_PROBLEM_TEXT:Record<GalleryProblem,{ar:string;en:string}>={
 gallery_not_question:{ar:"بطاقات المعرض تعمل داخل خطوة سؤال بأزرار فقط",en:"gallery cards only work in a button question"},
 gallery_typed:{ar:"المعرض يعمل مع سؤال الأزرار فقط",en:"a gallery works with button questions only"},
 gallery_legacy_image:{ar:"احذف الصورة القديمة؛ صورة كل بطاقة توضع داخل البطاقة",en:"remove the old image field; each card has its own image"},
 gallery_text_not_sent:{ar:"المعرض لا يرسل نص السؤال؛ احذف النص أو ضعه في رسالة قبل المعرض",en:"a gallery sends no question text; remove it or put it in a message before"},
 gallery_blocks:{ar:"المعرض يقبل بطاقات صور فقط بلا نص أو ملفات إضافية",en:"a gallery takes image cards only"},
 gallery_card_count:{ar:"المعرض يحتاج من 2 إلى 10 بطاقات (لبطاقة واحدة استخدم بطاقة الصورة)",en:"a gallery takes 2 to 10 cards (use an image card for one)"},
 gallery_card_id:{ar:"معرّفات البطاقات غير صالحة أو مكررة",en:"card ids are invalid or duplicated"},
 gallery_image_url:{ar:"صورة كل بطاقة يجب أن تكون صورة مرفوعة إلى مشروعنا",en:"each card image must be uploaded to the project"},
 gallery_title_invalid:{ar:"اكتب عنوانًا لكل بطاقة",en:"write a title for every card"},
 gallery_title_too_long:{ar:"عنوان البطاقة 80 حرفًا كحد أقصى",en:"a card title may have at most 80 characters"},
 gallery_subtitle_invalid:{ar:"الوصف الفرعي للبطاقة 80 حرفًا كحد أقصى",en:"a card subtitle may have at most 80 characters"},
 gallery_button_invalid:{ar:"أزرار البطاقات يجب أن تنقل لخطوة، وبعنوان 20 حرفًا كحد أقصى، وبمعرّفات غير مكررة",en:"card buttons must go to a step, have a title of at most 20 characters and unique ids"},
 gallery_button_card:{ar:"كل زر يجب أن يتبع بطاقة من بطاقات المعرض",en:"every button must belong to a card"},
 gallery_card_no_buttons:{ar:"أضف زرًا واحدًا على الأقل لكل بطاقة",en:"add at least one button to every card"},
 gallery_card_too_many_buttons:{ar:"كل بطاقة تقبل 3 أزرار كحد أقصى",en:"a card takes at most 3 buttons"},
 gallery_too_large:{ar:"المعرض أكبر من الحد المسموح؛ قلّل البطاقات أو النصوص",en:"the gallery is too large"},
 gallery_platform_unsupported:{ar:"معرض البطاقات غير مدعوم في WhatsApp؛ يعمل في Instagram وMessenger فقط",en:"galleries are not supported on WhatsApp (Instagram and Messenger only)"},
};
