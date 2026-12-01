/**
 * PURE (no env, no IO, never throws). The ONE rule that says when a question
 * step that carries an image can go live as an image card with tappable
 * buttons (ManyChat-style): Instagram / Messenger generic template (image,
 * title, up to 3 postback buttons), WhatsApp interactive reply buttons with an
 * image header.
 *
 * Shared by the planner (runtimePlan.ts), the designer check
 * (runtimeSupport.ts richQuestionIssues), the live whitelist
 * (milan-api flowDurableIngress.ts durablePorts) and the per-platform
 * capability check (flowPlatformCapabilities.ts), so a card cannot look fine
 * in one place and fail in another. One limit set for every platform (the
 * strictest: Meta generic template), so a card never changes shape by channel:
 *  - inputMode "buttons", 1..3 step buttons (label 1..20 chars, safe id,
 *    unique ids, no website/flow/AI actions);
 *  - question text non-empty and <= 80 code points (template title);
 *  - exactly ONE content block, of type image, with an https flow-media URL
 *    in canonical form (the project host is checked server-side);
 *  - no legacy node image (data.image), no text/pdf/video/delay/collection
 *    blocks, no second image.
 * Anything else stays refused (planner error, designer error FLOW_QUESTION_RICH
 * with the "split" fix). Sending stays gated server-side by
 * FLOW_MEDIA_SEND_ENABLED (+ FLOW_RICH_BUTTONS_ENABLED for the buttons).
 */
import {isAllowedImageUrl} from "./model.ts";

export const RICH_QUESTION_MAX_BUTTONS=3;
export const RICH_QUESTION_TITLE_MAX=80;
export const RICH_QUESTION_BUTTON_TITLE_MAX=20;

export type RichQuestionProblem=
 |"rich_question_legacy_image"|"rich_question_typed"|"rich_question_blocks"
 |"rich_question_image_count"|"rich_question_image_url"|"rich_question_no_buttons"
 |"rich_question_too_many_buttons"|"rich_question_button_invalid"
 |"rich_question_text_invalid"|"rich_question_title_too_long";

type Rec=Record<string,unknown>;
const rec=(v:unknown):v is Rec=>!!v&&typeof v==="object"&&!Array.isArray(v);
const CONTROL=/[\u0000-\u001F\u007F-\u009F]/;
const safeId=(s:unknown):s is string=>typeof s==="string"&&/^[a-zA-Z0-9_-]{1,128}$/.test(s);

/** A question node that carries any image or content block (plain questions: false). */
export function isRichQuestion(data:unknown):boolean{
 try{
  if(!rec(data)||data.kind!=="question")return false;
  return (typeof data.image==="string"&&data.image.trim()!=="")||
   (Array.isArray(data.contentBlocks)&&data.contentBlocks.length>0);
 }catch{return false;}
}

/** Same canonical-form rule as the server sender (no query/fragment, parser leaves it unchanged). */
function canonical(raw:string):boolean{
 try{const u=new URL(raw);return u.href===raw&&!u.search&&!u.hash;}catch{return false;}
}

/**
 * null = this rich question can be sent as ONE image card. Callers must only
 * ask for rich questions (isRichQuestion); a plain question returns
 * "rich_question_image_count".
 */
export function richQuestionProblem(data:unknown):RichQuestionProblem|null{
 try{
  if(!rec(data)||data.kind!=="question")return "rich_question_blocks";
  if(typeof data.image==="string"&&data.image.trim()!=="")return "rich_question_legacy_image";
  if(data.image!==undefined&&data.image!==""&&typeof data.image!=="string")return "rich_question_legacy_image";
  if(data.inputMode!=="buttons")return "rich_question_typed";
  const blocks=Array.isArray(data.contentBlocks)?data.contentBlocks:[];
  if(blocks.some(b=>!rec(b)||b.type!=="image"))return "rich_question_blocks";
  if(blocks.length!==1)return "rich_question_image_count";
  const url=(blocks[0] as Rec).url;
  if(typeof url!=="string"||!isAllowedImageUrl(url,"")||!canonical(url))return "rich_question_image_url";
  const opts=Array.isArray(data.options)?data.options:[];
  if(opts.length<1)return "rich_question_no_buttons";
  if(opts.length>RICH_QUESTION_MAX_BUTTONS)return "rich_question_too_many_buttons";
  const ids=new Set<string>();
  for(const o of opts){
   if(!rec(o)||!safeId(o.id)||ids.has(o.id)||(o.action!==undefined&&o.action!=="step")||
      typeof o.label!=="string"||!o.label.trim()||o.label.length>RICH_QUESTION_BUTTON_TITLE_MAX||
      CONTROL.test(o.label)||(typeof o.url==="string"&&o.url!=="")||
      (typeof o.targetFlowId==="string"&&o.targetFlowId!==""))
    return "rich_question_button_invalid";
   ids.add(o.id);
  }
  const text=typeof data.text==="string"?data.text:"";
  if(!text.trim())return "rich_question_text_invalid";
  if([...text.trim()].length>RICH_QUESTION_TITLE_MAX)return "rich_question_title_too_long";
  return null;
 }catch{return "rich_question_blocks";}
}

/** Image URL of a supported rich question, else null. */
export function richQuestionImageUrl(data:unknown):string|null{
 if(richQuestionProblem(data)!==null)return null;
 return ((data as Rec).contentBlocks as Rec[])[0].url as string;
}

/** Plain-language reason per problem (designer list; Arabic + English). */
export const RICH_QUESTION_PROBLEM_TEXT:Record<RichQuestionProblem,{ar:string;en:string}>={
 rich_question_legacy_image:{ar:"أضف الصورة كمحتوى صورة داخل السؤال بدل الصورة القديمة",en:"use an image block instead of the old image field"},
 rich_question_typed:{ar:"بطاقة الصورة تعمل مع سؤال الأزرار فقط",en:"image cards work with button questions only"},
 rich_question_blocks:{ar:"بطاقة الصورة تقبل صورة واحدة فقط بلا نص أو ملفات إضافية",en:"an image card takes one image and no extra text, file or video"},
 rich_question_image_count:{ar:"بطاقة الصورة تقبل صورة واحدة فقط",en:"an image card takes exactly one image"},
 rich_question_image_url:{ar:"رابط الصورة يجب أن يكون صورة مرفوعة إلى مشروعنا",en:"the image must be uploaded to the project"},
 rich_question_no_buttons:{ar:"أضف زرًا واحدًا على الأقل",en:"add at least one button"},
 rich_question_too_many_buttons:{ar:"بطاقة الصورة تقبل 3 أزرار كحد أقصى",en:"an image card takes at most 3 buttons"},
 rich_question_button_invalid:{ar:"أزرار البطاقة يجب أن تنقل لخطوة وأن يكون عنوانها 20 حرفًا كحد أقصى",en:"card buttons must go to a step and have a title of at most 20 characters"},
 rich_question_text_invalid:{ar:"اكتب نص السؤال",en:"write the question text"},
 rich_question_title_too_long:{ar:"نص السؤال في بطاقة الصورة 80 حرفًا كحد أقصى",en:"the card text may have at most 80 characters"},
};
