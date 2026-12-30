import type { Node, Edge, XYPosition, Connection } from "@xyflow/react";
import { uuid } from "../lib/uuid.ts";
import { emptyGoogleConfig, sanitizeGoogleConfig, googleConfigProblem, type GoogleNodeConfig } from "./googleNode.ts";
import { keywordMatchMode, keywordListProblem } from "./eventRouting.ts";
/**
 * Raw keywords string bound for DM keyword triggers: large enough for the
 * maximum valid list (40 keywords x 120 characters + separators), so a VALID
 * list is never silently truncated on import/publish; an invalid one is
 * reported (keywordListProblem) instead. Comment triggers keep 500.
 */
const KEYWORD_TRIGGER_RAW_MAX=6000;

export type Kind = "trigger" | "message" | "question" | "condition" | "delay" | "action" | "randomizer" | "goto" | "request" | "googleSheets" | "googleDrive" | "end";
export type Platform = "instagram" | "messenger" | "whatsapp";
export type TriggerMode = "keyword" | "message" | "comment" | "story" | "ad" | "live" | "referral";
export type ButtonAction = "step" | "flow" | "website" | "ai" | "actions" | "condition" | "randomizer";
export type Choice = {
  id: string; label: string; weight?: number;
  buttonType?: "button" | "quick_reply";
  action?: ButtonAction;
  targetFlowId?: string;
  url?: string;
  /**
   * Gallery questions only (galleryQuestion.ts): id of the image content block
   * (card) this button belongs to. Absent on every other option; never defaulted.
   */
  cardId?: string;
};
export const URL_BUTTON_LABEL_MAX = 20;
export const URL_BUTTON_URL_MAX = 2000;
/** Meta button template limits: at most 3 website buttons, message text <= 640 code points. */
export const WEBSITE_BUTTONS_MAX = 3;
export const WEBSITE_BUTTON_TEXT_MAX = 640;
/** Publish-time problems (Arabic) for a website/URL button; empty array means valid. */
export function websiteButtonProblems(label:string|undefined,url:string|undefined):string[]{
  const out:string[]=[], l=(label||"").trim(), u=url||"", name=" «"+l+"»";
  if(!l)out.push("نص زر الرابط مطلوب");
  else{
    if([...l].length>URL_BUTTON_LABEL_MAX)out.push("نص زر الرابط"+name+" يجب ألا يتجاوز "+URL_BUTTON_LABEL_MAX+" حرفًا");
    if(/[\u0000-\u001F\u007F-\u009F]/.test(l))out.push("نص زر الرابط"+name+" يحتوي على رموز تحكم غير مسموحة");
  }
  let ok=!!u&&u.length<=URL_BUTTON_URL_MAX&&!/\s/.test(u)&&/^https:\/\//i.test(u);
  if(ok){
    try{const p=new URL(u);ok=p.protocol==="https:"&&!p.username&&!p.password&&!!p.hostname;}catch{ok=false;}
  }
  if(!ok)out.push("رابط الزر"+name+" يجب أن يكون HTTPS صالحًا بدون مسافات أو بيانات دخول وبحد أقصى "+URL_BUTTON_URL_MAX+" حرف");
  return out;
}
export type ContentBlock = {
  id: string;
  type: "text" | "image" | "pdf" | "delay" | "collection";
  text?: string;
  url?: string;
  seconds?: number;
  field?: string;
  inputMode?: "text" | "email" | "phone" | "number";
  /** Gallery card (image block of a gallery question) only: optional subtitle; `text` is the card title. */
  subtitle?: string;
};
export const PLATFORM_LABELS: Record<Platform,string> = {
  instagram:"Instagram", messenger:"Messenger", whatsapp:"WhatsApp"
};
export const TRIGGER_OPTIONS: Record<Platform,Array<{id:TriggerMode;label:string}>> = {
  instagram:[
    {id:"message",label:"العميل يرسل رسالة"}, {id:"keyword",label:"رسالة تحتوي كلمة"},
    {id:"comment",label:"تعليق على منشور أو Reel"}, {id:"story",label:"رد على Story"},
    {id:"ad",label:"النقر على إعلان Instagram"}, {id:"live",label:"تعليق على البث المباشر"}
  ],
  messenger:[
    {id:"message",label:"العميل يرسل رسالة"}, {id:"keyword",label:"رسالة تحتوي كلمة"},
    {id:"comment",label:"تعليق على منشور"}, {id:"referral",label:"الدخول من رابط Messenger"}
  ],
  whatsapp:[
    {id:"message",label:"وصول رسالة WhatsApp"}, {id:"keyword",label:"رسالة تحتوي كلمة"}
  ]
};
export type FlowData = Record<string, unknown> & {
  kind: Kind;
  title: string;
  text: string;
  image: string;
  options: Choice[];
  contentBlocks: ContentBlock[];
  platform: Platform;
  keywords: string;
  triggerMode: TriggerMode;
  /** Comment triggers only. Old documents lack these; they are defaulted on load. */
  commentScope: "all" | "specific";
  commentPostId: string;
  commentMatchType: "any" | "keyword";
  publicReplyText: string;
  inputMode: "buttons" | "text" | "email" | "phone" | "number";
  inputField: string;
  conditionField: string;
  /**
   * Condition nodes: contains/equals/not_equals/exists. Keyword TRIGGERS reuse
   * this field as the match mode: "exact" (whole message) or "contains" (whole
   * word/phrase); legacy values on a trigger (equals/not_equals/exists) mean
   * "contains" (eventRouting.ts keywordMatchMode).
   */
  operator: "contains" | "equals" | "not_equals" | "exists" | "exact";
  conditionValue: string;
  delayValue: number;
  delayUnit: "seconds" | "minutes" | "hours" | "days";
  actionType: "tag" | "untag" | "set_field" | "handoff" | "notify" | "ai";
  actionValue: string;
  gotoNode: string;
  requestMethod: "GET" | "POST";
  requestUrl: string;
  /** googleSheets / googleDrive nodes only; absent on every other node. */
  google?: GoogleNodeConfig;
  /**
   * Optional, message triggers only (triggerMode "message"). Absent means the
   * legacy behaviour (every message). Never defaulted: old documents keep no key.
   */
  messageScope?: MessageScope;
};
/** Allowed values for a message trigger's optional `messageScope`. */
export const MESSAGE_SCOPES = ["conversation_start", "every_message"] as const;
export type MessageScope = typeof MESSAGE_SCOPES[number];
/** Exact match only: no trimming, no case folding, no coercion. */
export function isMessageScope(v: unknown): v is MessageScope {
  return typeof v === "string" && (MESSAGE_SCOPES as readonly string[]).includes(v);
}
/** Publication/activation error code of conversationStartScopeProblem. */
export const FLOW_MESSAGE_SCOPE_NOT_IMMEDIATE = "FLOW_MESSAGE_SCOPE_NOT_IMMEDIATE";
export const MESSAGE_SCOPE_NOT_IMMEDIATE_MSG =
  "خيار «بداية المحادثة» متاح فقط لحدث «العميل يرسل رسالة»، ويجب أن تكون أول خطوة بعده رسالة فورية بدون انتظار";
/**
 * Pure, raw-safe (works on a stored/unsanitized JSON document and on a
 * FlowDocument). True when the single trigger has its OWN messageScope
 * "conversation_start" and either
 *  (a) its triggerMode is not "message", or
 *  (b) the trigger's IMMEDIATE next step (its "next" edge(s), following goto
 *      jumps) is a delay node, or a message/question whose FIRST content
 *      block is a delay.
 * A delay later in the flow is allowed. Documents without that scope (or
 * without exactly one trigger) -> false: other validation owns them.
 * A hostile document that throws -> true (fail closed).
 */
export function conversationStartScopeProblem(raw: unknown): boolean {
  try {
    const rec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
    if (!rec(raw) || !Array.isArray(raw.nodes)) return false;
    const nodes = raw.nodes.filter(n => rec(n) && rec(n.data)) as Array<{ id?: unknown; data: Record<string, unknown> }>;
    const triggers = nodes.filter(n => n.data.kind === "trigger");
    if (triggers.length !== 1) return false;
    const trigger = triggers[0];
    if (!Object.prototype.hasOwnProperty.call(trigger.data, "messageScope") ||
        trigger.data.messageScope !== "conversation_start") return false;
    if (trigger.data.triggerMode !== "message") return true;
    const byId = new Map<unknown, Record<string, unknown>>();
    for (const n of nodes) if (typeof n.id === "string" && !byId.has(n.id)) byId.set(n.id, n.data);
    const edges = (Array.isArray(raw.edges) ? raw.edges : []).filter(rec) as Array<Record<string, unknown>>;
    const delayed = (d: Record<string, unknown>) => d.kind === "delay" ||
      ((d.kind === "message" || d.kind === "question") && Array.isArray(d.contentBlocks) &&
        d.contentBlocks.length > 0 && rec(d.contentBlocks[0]) && d.contentBlocks[0].type === "delay");
    const firstTargets = edges.filter(e => e.source === trigger.id && (e.sourceHandle ?? "next") === "next")
      .map(e => e.target);
    for (const first of firstTargets) {
      let id: unknown = first;
      const seen = new Set<unknown>();
      while (true) {
        const d = byId.get(id);
        if (!d) break;
        if (delayed(d)) return true;
        if (d.kind !== "goto" || seen.has(id) || seen.size > 100) break;
        seen.add(id);
        id = d.gotoNode;
      }
    }
    return false;
  } catch {
    return true;
  }
}
export type FlowNode = Node<FlowData, "flowNode">;
export type FlowEdge = Edge<Record<string, unknown> & { label?: string }, "flowEdge">;
export type FlowDocument = { version: 3; name: string; nodes: FlowNode[]; edges: FlowEdge[] };
export const SAVE_KEY = "social_flow_reactflow_v3";
export const LEGACY_KEY = "social_flow_visual_v2";
export const LABELS: Record<Kind, string> = {
  trigger: "بداية الأتمتة", message: "إرسال رسالة", question: "سؤال وجمع بيانات",
  condition: "شرط", delay: "انتظار ذكي", action: "إجراء",
  randomizer: "توزيع عشوائي", goto: "الانتقال لخطوة", request: "طلب خارجي", googleSheets: "Google Sheets", googleDrive: "Google Drive", end: "نهاية",
};
export const ACCENT: Record<Kind,string> = {
  trigger:"#3DD189", message:"#60A5FA", question:"#A78BFA", condition:"#E5B54B",
  delay:"#94A3B8", action:"#2DD4BF", randomizer:"#FB923C", goto:"#22D3EE",
  request:"#38BDF8", googleSheets:"#34A853", googleDrive:"#4285F4", end:"#F87171",
};
export const KIND_LIST = Object.keys(LABELS) as Kind[];
const id = () => uuid();
export const PUBLIC_REPLY_MAX=2200;
export function makeNode(kind: Kind, position: XYPosition, opts?: Partial<FlowData>): FlowNode {
  const node=makeNodeBase(kind,position,opts);
  const d=node.data;
  if(d.commentScope!=="specific")d.commentScope="all";
  if(typeof d.commentPostId!=="string")d.commentPostId="";
  if(typeof d.publicReplyText!=="string")d.publicReplyText="";
  if(d.commentMatchType!=="any"&&d.commentMatchType!=="keyword")d.commentMatchType=String(d.keywords||"").trim()?"keyword":"any";
  return node;
}
function makeNodeBase(kind: Kind, position: XYPosition, opts?: Partial<FlowData>): FlowNode {
  return {
    id: id(), position, type:"flowNode",
    data: {
      kind, title: LABELS[kind], text: kind==="message"?"أهلاً بيك! شلون نكدر نساعدك؟":kind==="question"?"اختار شتحتاج":"", image:"",
      options: kind==="question"?[{id:id(),label:"الأسعار"},{id:id(),label:"موظف"}]:kind==="randomizer"?[{id:id(),label:"A",weight:50},{id:id(),label:"B",weight:50}]:[],
      contentBlocks:[],platform:"instagram",keywords:"",triggerMode:"keyword",
      commentScope:"all",commentPostId:"",commentMatchType:undefined as unknown as "any",publicReplyText:"",inputMode:"buttons",inputField:"response",
      conditionField:"message",operator:"contains",conditionValue:"",
      delayValue:1,delayUnit:"minutes",actionType:"tag",actionValue:"",
      gotoNode:"",requestMethod:"GET",requestUrl:"",
      ...(kind==="googleSheets"?{google:emptyGoogleConfig("sheets")}:kind==="googleDrive"?{google:emptyGoogleConfig("drive")}:{}),...opts,
    }
  };
}
export function outputs(node: FlowNode): Choice[] {
  const d=node.data;
  if(d.kind==="end"||d.kind==="goto")return [];
  if(d.kind==="question")return d.inputMode==="buttons"?d.options.filter(o=>!o.action||o.action==="step"):[{id:"valid",label:"التالي"},{id:"invalid",label:"مسار قديم غير مستخدم"}];
  if(d.kind==="message")return [{id:"next",label:"التالي"},...d.options.filter(o=>!o.action||o.action==="step")];
  if(d.kind==="condition")return [{id:"yes",label:"نعم"},{id:"no",label:"لا"}];
  if(d.kind==="request"||d.kind==="googleSheets"||d.kind==="googleDrive")return [{id:"success",label:"نجاح"},{id:"error",label:"خطأ"}];
  if(d.kind==="randomizer")return d.options;
  return [{id:"next",label:"التالي"}];
}
export function edgeFor(connection: Connection, label=""): FlowEdge {
  return {id:id(),type:"flowEdge",source:connection.source,target:connection.target,
    sourceHandle:connection.sourceHandle||"next",targetHandle:connection.targetHandle||"in",data:{label}};
}
export function canConnect(c: Connection, doc: FlowDocument, ignoredEdgeId?: string): boolean {
  if(!c.source||!c.target||c.source===c.target||!c.sourceHandle)return false;
  const from=doc.nodes.find(n=>n.id===c.source),to=doc.nodes.find(n=>n.id===c.target);
  if(!from||!to||from.data.kind==="end"||from.data.kind==="goto"||to.data.kind==="trigger")return false;
  if(!outputs(from).some(p=>p.id===c.sourceHandle))return false;
  if(c.targetHandle&&c.targetHandle!=="in")return false;
  return !doc.edges.some(e=>e.id!==ignoredEdgeId&&e.source===c.source&&e.sourceHandle===c.sourceHandle&&e.target===c.target);
}
export function upsertConnection(doc: FlowDocument,c: Connection, ignoredEdgeId?:string): FlowDocument {
  if(!canConnect(c,doc,ignoredEdgeId))return doc;
  const from=doc.nodes.find(n=>n.id===c.source)!;
  const label=outputs(from).find(p=>p.id===c.sourceHandle)?.label || "";
  const next=doc.edges.filter(e=>e.id!==ignoredEdgeId&&!(e.source===c.source&&e.sourceHandle===c.sourceHandle));
  return {...doc,edges:[...next,edgeFor(c,label)]};
}
export function exampleFlow(): FlowDocument {
  const a=makeNode("trigger",{x:400,y:0},{title:"عند إرسال كلمة",keywords:"TOD, اشتراكات"});
  const b=makeNode("message",{x:400,y:250},{title:"الترحيب",text:"أهلاً بيك! اختار الخدمة التي تحتاجها."});
  const c=makeNode("question",{x:400,y:525},{title:"اختيار البلد",text:"اختار دولتك",options:[{id:id(),label:"العراق"},{id:id(),label:"عمان"},{id:id(),label:"الإمارات"}]});
  const ds=c.data.options.map((o,i)=>makeNode("message",{x:i*355-10,y:875},{title:"أسعار "+o.label,text:"تواصل ويانا لمعرفة الأسعار الحالية لخدمتك في "+o.label+"."}));
  const edges=[edgeFor({source:a.id,sourceHandle:"next",target:b.id,targetHandle:"in"}),edgeFor({source:b.id,sourceHandle:"next",target:c.id,targetHandle:"in"}),...ds.map((n,i)=>edgeFor({source:c.id,sourceHandle:c.data.options[i].id,target:n.id,targetHandle:"in"},c.data.options[i].label))];
  return {version:3,name:"تدفق ترحيبي",nodes:[a,b,c,...ds],edges};
}
/** Live durable engine rule for collected field names; returns an Arabic reason or "" when accepted. */
function liveFieldNameProblem(name:string):string{
  if(name.toLowerCase()==="message")return "الاسم «message» محجوز";
  if(name.startsWith("__"))return "لا يجوز أن يبدأ الاسم بـ __";
  if(name==="constructor"||name==="prototype")return "الاسم كلمة محجوزة";
  if(name.length>64)return "الاسم أطول من 64 حرفًا";
  if(!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name))return "استخدم أحرفًا إنجليزية وأرقامًا و_ فقط، ولا تبدأ برقم";
  return "";
}
const FLOW_MEDIA_PATH="/storage/v1/object/public/flow-media/";
const configuredSupabaseUrl=():string=>{
  try{return String(((import.meta as any).env??{}).VITE_SUPABASE_URL??"");}catch{return "";}
};
/** Publish-time image rule: https, no credentials, our flow-media public objects, no traversal. */
export function isAllowedImageUrl(raw:unknown,supabaseUrl?:string):boolean{
  if(typeof raw!=="string"||!raw||raw!==raw.trim())return false;
  let u:URL;
  try{u=new URL(raw);}catch{return false;}
  if(u.protocol!=="https:"||u.username||u.password)return false;
  const base=supabaseUrl===undefined?configuredSupabaseUrl():supabaseUrl;
  if(base){
    try{if(u.host!==new URL(base).host)return false;}catch{return false;}
  }
  if(!u.pathname.startsWith(FLOW_MEDIA_PATH)||u.pathname.length===FLOW_MEDIA_PATH.length)return false;
  let decoded=u.pathname;
  try{for(let i=0;i<3;i++)decoded=decodeURIComponent(decoded);}catch{return false;}
  if(/(^|[\\/])\.\.?([\\/]|$)/.test(decoded)||decoded.includes("\\")||/%2e|%2f|%5c/i.test(u.pathname))return false;
  return true;
}
const IMAGE_PUBLISH_MSG="رابط الصورة يجب أن يكون https وبعنوان مشروعنا قبل النشر";
export type ValidationIssue = { message: string; nodeId?: string; severity: "error" | "warning"; code?: string };
export type ValidationLibraryItem = { id: string; doc?: FlowDocument };
/** One issue per affected node/port. Existing v3 document fields remain unchanged. */
export function validateDocument(doc: FlowDocument, library?: readonly ValidationLibraryItem[]): ValidationIssue[] {
  const issues: ValidationIssue[]=[];
  const add=(message:string,nodeId?:string,severity:"error"|"warning"="error")=>issues.push(nodeId?{message,nodeId,severity}:{message,severity});
  if(!doc.nodes.length||doc.nodes.length>100)add("عدد الخطوات يجب أن يكون بين 1 و100.");
  if(doc.edges.length>250)add("التوصيلات تتجاوز الحد الأقصى.");
  const starts=doc.nodes.filter(n=>n.data.kind==="trigger");
  if(starts.length!==1)add("أضف خطوة بداية واحدة فقط.");
  const byId=new Map(doc.nodes.map(n=>[n.id,n]));
  if(byId.size!==doc.nodes.length)add("تكرار معرّفات الخطوات.");
  const unique=new Map<string,string>();
  const adjacency=new Map<string,string[]>();
  const externalExit=new Set<string>();
  for(const n of doc.nodes)adjacency.set(n.id,[]);

  for(const n of doc.nodes){
    const d=n.data;
    const error=(message:string)=>add(message+" — "+(d.title||n.id),n.id);
    if(["message","question"].includes(d.kind)&&!d.text.trim()&&!d.image&&!d.contentBlocks?.some(b=>b.type!=="delay"))
      error("محتوى الرسالة فارغ");
    if(d.kind==="trigger"&&!TRIGGER_OPTIONS[d.platform]?.some(t=>t.id===d.triggerMode))
      error("حدث البداية غير متاح للقناة المحددة");
    if(d.kind==="trigger"&&d.triggerMode==="keyword"){
      const problem=keywordListProblem(d.keywords||"");
      if(problem==="keyword_trigger_requires_keywords")error("أضف كلمة مفتاحية واحدة على الأقل لتشغيل هذا الحدث");
      else if(problem==="keyword_trigger_too_many_keywords")error("عدد الكلمات المفتاحية أكثر من 40؛ احذف بعضها / More than 40 keywords; remove some");
      else if(problem==="keyword_trigger_keyword_too_long")error("كلمة مفتاحية أطول من 120 حرفًا / A keyword is longer than 120 characters");
    }
    if(d.kind==="trigger"&&d.triggerMode==="keyword"&&keywordMatchMode(d.operator)===null)
      error("طريقة مطابقة الكلمات غير صالحة؛ اختر «مطابقة تامة» أو «يحتوي الكلمة»");
    if(d.kind==="trigger"&&d.triggerMode==="comment"){
      if(!String(d.publicReplyText||"").trim())error("اكتب الرد العام على التعليق");
      if(d.commentScope==="specific"&&!String(d.commentPostId||"").trim())error("أدخل معرّف المنشور المحدد");
      if(d.commentMatchType==="keyword"&&!d.keywords.trim())error("أضف كلمة مفتاحية واحدة على الأقل لتعليقات الكلمات");
    }
    if(d.kind==="question"&&d.inputMode!=="buttons"&&!d.inputField.trim())
      error("اسم حقل الإجابة مطلوب");
    if(d.kind==="question"&&d.inputMode!=="buttons"){
      const reason=d.inputField.trim()?liveFieldNameProblem(d.inputField):"";
      if(reason)add("تحذير للنشر المباشر: اسم حقل الإجابة غير مقبول — "+reason+" — "+(d.title||n.id),n.id,"warning");
      if(d.inputMode==="number")
        add("نمط الإجابة «رقم» غير مدعوم في المحرك المباشر (المدعوم: نص أو بريد أو هاتف) — "+(d.title||n.id),n.id,"warning");
    }
    for(const option of d.options){
      if(option.action==="website"){
        const problems=websiteButtonProblems(option.label,option.url);
        if(d.kind==="message"&&!d.text.trim())problems.push("الزر «"+option.label+"» يحتاج نص رسالة أساسيًا ليُرسل تحته");
        if(problems.length)problems.forEach(error);
        else externalExit.add(n.id);
      }
      if(option.action==="flow"){
        if(!option.targetFlowId)error("اختر التدفق المرتبط بالزر "+option.label);
        else if(library&&!library.some(flow=>flow.id===option.targetFlowId))error("التدفق المستهدف للزر "+option.label+" غير موجود");
        else externalExit.add(n.id);
      }
      if((!option.action||option.action==="step")&&
         ["message","question"].includes(d.kind)&&
         (d.kind==="message"||d.inputMode==="buttons")&&
         !doc.edges.some(e=>e.source===n.id&&e.sourceHandle===option.id))
        error("الخيار «"+option.label+"» بلا وجهة");
    }
    if(d.kind==="message"){
      const web=d.options.filter(o=>o.action==="website").length;
      if(web>WEBSITE_BUTTONS_MAX)error("الحد الأقصى لأزرار الروابط في رسالة واحدة هو "+WEBSITE_BUTTONS_MAX);
      if(web>0&&[...d.text.trim()].length>WEBSITE_BUTTON_TEXT_MAX)
        error("نص الرسالة التي تحتوي على أزرار روابط يجب ألا يتجاوز "+WEBSITE_BUTTON_TEXT_MAX+" حرفًا");
    }
    for(const block of d.contentBlocks||[]){
      if(block.type==="pdf"){error("مكوّن PDF لم يعد مدعومًا؛ احذفه قبل النشر");continue;}
      if(block.type==="image"&&!(/^https:\/\/\S+$/i.test(block.url||"")||
         /^data:image\/(?:webp|jpeg|png);base64,/i.test(block.url||"")))
        error("رابط الصورة غير صالح");
      else if(block.type==="image"&&!isAllowedImageUrl(block.url))error(IMAGE_PUBLISH_MSG);
    }
    if(d.image&&!/^https:\/\//i.test(d.image)&&!/^data:image\/(?:png|jpeg|webp);base64,/i.test(d.image))
      error("رابط صورة غير آمن");
    else if(d.image&&!isAllowedImageUrl(d.image))error(IMAGE_PUBLISH_MSG);
    if(d.kind==="question"&&d.inputMode==="buttons"&&d.options.length===0)error("أضف خيارًا للسؤال");
    if(d.kind==="randomizer"&&Math.abs(d.options.reduce((sum,o)=>sum+(o.weight||0),0)-100)>.01)
      error("مجموع نسب التوزيع يجب أن يساوي 100%");
    if(d.kind==="condition"&&!d.conditionField.trim())error("حقل الشرط مطلوب");
    if(d.kind==="condition"&&d.operator!=="exists"&&!d.conditionValue.trim())error("قيمة المقارنة مطلوبة");
    if(d.kind==="action"&&["tag","untag","set_field"].includes(d.actionType)&&!d.actionValue.trim())
      error("قيمة الإجراء مطلوبة");
    if(d.kind==="action"&&d.actionType==="set_field"&&!d.actionValue.includes("="))
      error("اكتب المتغير بالشكل field=value");
    if(d.kind==="googleSheets"||d.kind==="googleDrive"){
      const service=d.kind==="googleSheets"?"sheets":"drive";
      const problem=googleConfigProblem(service,sanitizeGoogleConfig(d.google,service));
      if(problem)error(problem);
    }
    if(d.kind==="request"&&!d.requestUrl.trim())error("رابط HTTPS مطلوب للطلب الخارجي");
    if(d.kind==="delay"&&d.delayValue<=0)error("حدد مدة انتظار موجبة");
    if(d.kind==="request"&&d.requestUrl&&!/^https:\/\//i.test(d.requestUrl))error("الطلب الخارجي يتطلب HTTPS");
    if(d.kind==="goto"){
      if(!byId.has(d.gotoNode))error("خطوة الانتقال غير موجودة");
      else adjacency.get(n.id)?.push(d.gotoNode);
    }
  }
  for(const edge of doc.edges){
    if(!byId.has(edge.source)||!byId.has(edge.target)){
      add("خط متصل بخطوة محذوفة",byId.has(edge.source)?edge.source:undefined);
      continue;
    }
    const signature=edge.source+":"+(edge.sourceHandle||"next");
    if(unique.has(signature))add("هناك أكثر من اتصال لنفس مخرج الخطوة — "+byId.get(edge.source)!.data.title,edge.source);
    unique.set(signature,edge.id);
    const from=byId.get(edge.source)!.data;
    if(from.kind==="question"&&from.inputMode!=="buttons"&&edge.sourceHandle==="invalid")
      add("مخرج «غير صالح» غير مدعوم في المحرك المباشر؛ استخدم مخرج «التالي» فقط — "+(from.title||edge.source),edge.source,"warning");
    if(!canConnect({source:edge.source,sourceHandle:edge.sourceHandle||"next",target:edge.target,targetHandle:edge.targetHandle||"in"},
      {...doc,edges:doc.edges.filter(e=>e.id!==edge.id)}))
      add("توصيل غير صالح — "+byId.get(edge.source)!.data.title,edge.source);
    adjacency.get(edge.source)?.push(edge.target);
  }
  for(const n of doc.nodes){
    if(n.data.kind==="end")continue;
    const paths=adjacency.get(n.id)||[];
    if(!paths.length&&!externalExit.has(n.id)){
      const terminal=["message","action"].includes(n.data.kind)||(n.data.kind==="question"&&n.data.inputMode!=="buttons");
      add(terminal
        ?"نهاية ضمنية: هذه الخطوة بلا مخرج، وسينتهي التدفق بعدها — "+(n.data.title||n.id)
        :"العقدة بلا مخرج — "+(n.data.title||n.id),n.id,terminal?"warning":"error");
    }
  }
  if(conversationStartScopeProblem(doc))
    issues.push(starts.length===1
      ?{message:MESSAGE_SCOPE_NOT_IMMEDIATE_MSG,nodeId:starts[0].id,severity:"error",code:FLOW_MESSAGE_SCOPE_NOT_IMMEDIATE}
      :{message:MESSAGE_SCOPE_NOT_IMMEDIATE_MSG,severity:"error",code:FLOW_MESSAGE_SCOPE_NOT_IMMEDIATE});
  if(starts.length===1){
    const seen=new Set<string>();
    const visit=(id:string)=>{
      if(seen.has(id))return;
      seen.add(id);
      for(const next of adjacency.get(id)||[])visit(next);
    };
    visit(starts[0].id);
    for(const n of doc.nodes)if(!seen.has(n.id))
      add("العقدة غير قابلة للوصول من البداية — "+(n.data.title||n.id)+" ("+n.id+")",n.id);
  }

  // Every reachable node must eventually lead to End or an external destination.
  // Cycles with an escape are legal. Cycles without one are not.
  const canFinish=new Set<string>([...externalExit,...doc.nodes.filter(n=>n.data.kind==="end"||
    ((["message","action"].includes(n.data.kind)||(n.data.kind==="question"&&n.data.inputMode!=="buttons"))&&(adjacency.get(n.id)||[]).length===0)).map(n=>n.id)]);
  let changed=true;
  while(changed){
    changed=false;
    for(const [id,targets] of adjacency){
      if(!canFinish.has(id)&&targets.some(target=>canFinish.has(target))){
        canFinish.add(id);changed=true;
      }
    }
  }
  // Flag each SCC cycle only once: independent cycles remain independently visible.
  const color=new Map<string,number>(),stack:string[]=[];
  const flagged=new Set<string>();
  const dfs=(id:string)=>{
    color.set(id,1);stack.push(id);
    for(const next of adjacency.get(id)||[]){
      if(!byId.has(next)||canFinish.has(id))continue;
      if(color.get(next)===1){
        const members=stack.slice(stack.indexOf(next));
        const signature=[...members].sort().join("|");
        if(!flagged.has(signature)){
          flagged.add(signature);
          add("دورة مغلقة بلا مسار خروج — "+members.map(x=>byId.get(x)?.data.title||x).join(" ← "),next);
        }
      }else if(!color.has(next))dfs(next);
    }
    stack.pop();color.set(id,2);
  };
  for(const n of doc.nodes)if(!color.has(n.id)&&!canFinish.has(n.id))dfs(n.id);
  return issues;
}
const safeString=(v:unknown,d="")=>typeof v==="string"?v:d;
/** = galleryQuestion.ts GALLERY_MAX_OPTIONS (10 cards x 3 buttons; equality pinned by a test, no import cycle). */
export const GALLERY_OPTIONS_IMPORT_MAX=30;
const kindOf=(v:unknown):Kind=>KIND_LIST.includes(v as Kind)?v as Kind:"message";
function cleanImported(raw:unknown): FlowDocument | null {
  if(!raw||typeof raw!=="object")return null;
  const val=raw as Record<string,unknown>;
  if(!Array.isArray(val.nodes)||!Array.isArray(val.edges)||val.nodes.length>100||val.edges.length>250||!val.nodes.length)return null;
  const nodes:FlowNode[]=[];
  for(const item of val.nodes){
    if(!item||typeof item!=="object")return null;
    const n=item as Record<string,unknown>, position=n.position as XYPosition|undefined;
    if(typeof n.id!=="string"||!position||!Number.isFinite(position.x)||!Number.isFinite(position.y)||Math.abs(position.x)>1e5||Math.abs(position.y)>1e5)return null;
    const d=n.data as Record<string,unknown>|undefined;if(!d||typeof d!=="object")return null;
    const kind=kindOf(d.kind);
    // Gallery questions (galleryQuestion.ts): options carrying a string cardId keep up to
    // GALLERY_OPTIONS_IMPORT_MAX buttons (10 cards x 3) and their cardId; card blocks keep an own
    // string subtitle. Every other document normalizes exactly as before (12 options, no new keys).
    const gallery=Array.isArray(d.options)&&d.options.some((x:unknown)=>!!x&&typeof x==="object"&&typeof (x as Record<string,unknown>).cardId==="string");
    const options:Array<Choice>=Array.isArray(d.options)?d.options.slice(0,gallery?GALLERY_OPTIONS_IMPORT_MAX:12).filter((x:unknown)=>!!x&&typeof x==="object").map((x:unknown)=>{const c=x as Record<string,unknown>;
      const action:ButtonAction=["step","flow","website","ai","actions","condition","randomizer"].includes(String(c.action))?c.action as ButtonAction:"step";
      const web=action==="website";
      const choice:Choice={id:safeString(c.id,id()),label:web?safeString(c.label).trim().slice(0,100):safeString(c.label).slice(0,100),weight:typeof c.weight==="number"?c.weight:undefined,
        buttonType:c.buttonType==="quick_reply"?"quick_reply":"button",action,
        targetFlowId:safeString(c.targetFlowId).slice(0,150),url:web?safeString(c.url).trim().slice(0,2000):safeString(c.url).slice(0,2000)};
      if(gallery&&typeof c.cardId==="string")choice.cardId=c.cardId.slice(0,128);
      return choice;
    }):[];
    const contentBlocks:ContentBlock[]=Array.isArray(d.contentBlocks)?d.contentBlocks.slice(0,24).filter((x:unknown)=>!!x&&typeof x==="object").map((x:unknown)=>{
      const b=x as Record<string,unknown>;
      const block:ContentBlock={id:safeString(b.id,id()),type:["text","image","pdf","delay","collection"].includes(String(b.type))?b.type as ContentBlock["type"]:"text",
        text:safeString(b.text).slice(0,2000),url:safeString(b.url).slice(0,1400000),seconds:typeof b.seconds==="number"&&Number.isFinite(b.seconds)?Math.max(1,Math.min(86400,b.seconds)):3,
        field:safeString(b.field,"response").slice(0,100),inputMode:["text","email","phone","number"].includes(String(b.inputMode))?b.inputMode as ContentBlock["inputMode"]:"text"};
      if(gallery&&typeof b.subtitle==="string")block.subtitle=b.subtitle.slice(0,200);
      return block;
    }):[];
    const clean=makeNode(kind,position,{title:safeString(d.title,LABELS[kind]).slice(0,120),text:safeString(d.text).slice(0,2000),image:safeString(d.image).slice(0,1500000),options,keywords:safeString(d.keywords).slice(0,d.triggerMode==="keyword"?KEYWORD_TRIGGER_RAW_MAX:500),
      platform:["instagram","messenger","whatsapp"].includes(String(d.platform))?d.platform as Platform:"instagram",contentBlocks,
      triggerMode:["keyword","message","comment","story","ad","live","referral"].includes(String(d.triggerMode))?d.triggerMode as FlowData["triggerMode"]:"keyword",
      commentScope:d.commentScope==="specific"?"specific":"all",commentPostId:safeString(d.commentPostId).trim().slice(0,100),
      publicReplyText:safeString(d.publicReplyText).slice(0,PUBLIC_REPLY_MAX),
      commentMatchType:d.commentMatchType==="keyword"||d.commentMatchType==="any"?d.commentMatchType as "any"|"keyword":(safeString(d.keywords).trim()?"keyword":"any"),
      inputMode:["buttons","text","email","phone","number"].includes(String(d.inputMode))?d.inputMode as FlowData["inputMode"]:"buttons",
      inputField:safeString(d.inputField,"response").slice(0,100),conditionField:safeString(d.conditionField,"message").slice(0,100),
      operator:["contains","equals","not_equals","exists"].includes(String(d.operator))||(kind==="trigger"&&d.operator==="exact")?d.operator as FlowData["operator"]:"contains",
      conditionValue:safeString(d.conditionValue).slice(0,250),delayValue:typeof d.delayValue==="number"?d.delayValue:1,
      delayUnit:["seconds","minutes","hours","days"].includes(String(d.delayUnit))?d.delayUnit as FlowData["delayUnit"]:"minutes",
      actionType:["tag","untag","set_field","handoff","notify","ai"].includes(String(d.actionType))?d.actionType as FlowData["actionType"]:"tag",
      actionValue:safeString(d.actionValue).slice(0,500),gotoNode:safeString(d.gotoNode),requestMethod:d.requestMethod==="POST"?"POST":"GET",requestUrl:safeString(d.requestUrl).slice(0,2048),
      ...(d.kind==="googleSheets"?{google:sanitizeGoogleConfig(d.google,"sheets")}:d.kind==="googleDrive"?{google:sanitizeGoogleConfig(d.google,"drive")}:{})});
    // messageScope: kept ONLY when it is an own, exactly valid value on a message-mode trigger.
    // Missing/invalid values are dropped (never defaulted, never promoted); the key is appended
    // last so documents without a valid scope serialize exactly as before.
    if(kind==="trigger"&&clean.data.triggerMode==="message"&&
       Object.prototype.hasOwnProperty.call(d,"messageScope")&&isMessageScope(d.messageScope))
      clean.data.messageScope=d.messageScope;
    clean.id=n.id;nodes.push(clean);
  }
  const ids=new Set(nodes.map(n=>n.id));if(ids.size!==nodes.length)return null;
  const edges:FlowEdge[]=[];
  for(const item of val.edges){
    if(!item||typeof item!=="object")return null;const e=item as Record<string,unknown>;
    if(typeof e.source!=="string"||typeof e.target!=="string"||!ids.has(e.source)||!ids.has(e.target))return null;
    edges.push({id:safeString(e.id,id()),source:e.source,target:e.target,sourceHandle:safeString(e.sourceHandle,"next"),targetHandle:"in",type:"flowEdge",data:{label:safeString((e.data as Record<string,unknown>|undefined)?.label).slice(0,100)}});
  }
  return {version:3,name:safeString(val.name,"تدفق جديد").slice(0,100),nodes,edges};
}
export function importFlow(raw:unknown):FlowDocument|null {
  if(!raw||typeof raw!=="object")return null;
  const v=raw as Record<string,unknown>;
  if(v.version===3)return cleanImported(v);
  // Compatibility with the current site (v2). Preserve the user's local draft.
  if(v.version===2&&Array.isArray(v.nodes)&&Array.isArray(v.edges)){
    const nodes:FlowNode[]=[];
    for(const item of v.nodes){
      if(!item||typeof item!=="object")return null;const n=item as Record<string,unknown>,kind=kindOf(n.type);
      const options:Array<Choice>=Array.isArray(n.choices)?n.choices.map((c:unknown)=>{const t=c as Record<string,unknown>;return {id:safeString(t.id,id()),label:safeString(t.text),weight:kind==="randomizer"?Number(t.text)||0:undefined};}):[];
      const node=makeNode(kind,{x:Number(n.x)||0,y:Number(n.y)||0},{title:safeString(n.title,LABELS[kind]),text:safeString(n.text),image:safeString(n.image),keywords:safeString(n.keyword),
        options,conditionValue:kind==="condition"?safeString(n.conditionValue,safeString(n.keyword)).slice(0,250):"",
        delayValue:typeof n.delay==="number"?n.delay:1,delayUnit:"seconds"});
      node.id=safeString(n.id,id());nodes.push(node);
    }
    const ids=new Set(nodes.map(n=>n.id));const edges:FlowEdge[]=v.edges.filter((e:unknown)=>!!e&&typeof e==="object").map((it:unknown)=>{const e=it as Record<string,unknown>;return {id:safeString(e.id,id()),source:safeString(e.from),sourceHandle:safeString(e.port,"next"),target:safeString(e.to),targetHandle:"in",type:"flowEdge" as const,data:{}};}).filter(e=>ids.has(e.source)&&ids.has(e.target));
    return {version:3,name:safeString(v.name,"تدفق سابق"),nodes,edges};
  }
  return null;
}
export function loadFlow():FlowDocument {
  try{const modern=localStorage.getItem(SAVE_KEY);if(modern){const d=importFlow(JSON.parse(modern));if(d)return d;}
    const old=localStorage.getItem(LEGACY_KEY);if(old){const d=importFlow(JSON.parse(old));if(d)return d;}
  }catch{/* Browser storage may be blocked or malformed. */}
  return exampleFlow();
}
