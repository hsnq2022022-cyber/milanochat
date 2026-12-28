/**
 * Plain-language texts for capability reason codes (server `capabilities`
 * action and requirements.ts unsupported reasons). Customer-facing Arabic:
 * simple words, no technical terms (see tests/flow-capability-gating.test.ts
 * for the forbidden-word check). English is for operators/support only.
 * Also the PURE editor gating rules used by the palette and the node editor.
 */
import {createContext,useContext} from "react";
import {CAPABILITIES,nodeRequirements,type Availability,type Capability,type ProviderPlatform} from "./requirements.ts";
import {UNSUPPORTED_TEXT} from "./runtimeSupport.ts";

type Text={ar:string;en:string};
/** Customer text: a plain Arabic sentence plus the stable reason code (never a flag or secret name; those live in opsDiagnostics.ts, operator-only). */
const cd=(c:string)=>"\u2066"+c+"\u2069";
const OPS_HEAD="هذه الميزة غير متاحة لحسابك حاليًا. ";
export const REASON_TEXT:Record<string,Text>={
 ...UNSUPPORTED_TEXT, // structural reasons: one shared source (runtimeSupport.ts)
 account_paused:{ar:"حسابك أو الرد التلقائي متوقف حاليًا، لذلك لن تعمل هذه الخطوة حتى يُعاد تشغيله.",en:"The account or auto reply is paused."},
 account_not_approved:{ar:"الردود الآلية غير مفعّلة لحسابك بعد. يمكنك الاستمرار في تصميم التدفق وحفظه.",en:"Automation is not approved for this account yet."},
 channel_not_supported:{ar:"هذه الخطوة غير متاحة على هذه القناة حاليًا.",en:"Not available on this channel."},
 advanced_not_enabled:{ar:"هذه الميزة غير متاحة لحسابك حاليًا. يمكنك استخدام الرسائل النصية والشروط البسيطة.",en:"Advanced steps are not enabled for this account."},
 // Advanced steps are locked because ONE operator requirement is missing: the text names it (the first one missing).
 ops_activation_not_ready:{ar:OPS_HEAD+"إعداد التفعيل لم يكتمل بعد (رمز للدعم الفني: "+cd("ops_activation_not_ready")+").",en:"A platform requirement is not ready yet (reason code: "+cd("ops_activation_not_ready")+")."},
 ops_ingress_off:{ar:OPS_HEAD+"استقبال الرسائل للمسار المتقدم غير مفعّل بعد (رمز للدعم الفني: "+cd("ops_ingress_off")+").",en:"A platform requirement is not ready yet (reason code: "+cd("ops_ingress_off")+")."},
 ops_account_not_registered:{ar:OPS_HEAD+"حسابك غير مسجّل لدى الإدارة للمسارات المتقدمة بعد (رمز للدعم الفني: "+cd("ops_account_not_registered")+").",en:"A platform requirement is not ready yet (reason code: "+cd("ops_account_not_registered")+")."},
 ops_release_missing:{ar:OPS_HEAD+"إذن التشغيل لم يُعتمد بعد (رمز للدعم الفني: "+cd("ops_release_missing")+").",en:"A platform requirement is not ready yet (reason code: "+cd("ops_release_missing")+")."},
 ops_outbox_off:{ar:OPS_HEAD+"إرسال الردود المتقدمة غير مفعّل بعد (رمز للدعم الفني: "+cd("ops_outbox_off")+").",en:"A platform requirement is not ready yet (reason code: "+cd("ops_outbox_off")+")."},
 ops_atomic_off:{ar:OPS_HEAD+"خصم الرصيد غير جاهز بعد (رمز للدعم الفني: "+cd("ops_atomic_off")+").",en:"A platform requirement is not ready yet (reason code: "+cd("ops_atomic_off")+")."},
 ops_key_missing:{ar:OPS_HEAD+"إعداد التشفير لم يكتمل بعد (رمز للدعم الفني: "+cd("ops_key_missing")+").",en:"A platform requirement is not ready yet (reason code: "+cd("ops_key_missing")+")."},
 // Never silently swallowed: the server's answer was incomplete or malformed.
 unknown_reason:{ar:"تعذر تحديد سبب عدم توفر هذه الخطوة لحسابك حاليًا.",en:"The reason this step is unavailable could not be determined."},
 capability_missing:{ar:"لم يصل من الخادم حالة هذه الخطوة لحسابك، لذلك لا يمكن تأكيد توفرها.",en:"The server returned no status for this step."},
 buttons_not_enabled:{ar:"الأزرار غير متاحة لحسابك حاليًا.",en:"Buttons are not enabled."},
 delay_not_enabled:{ar:"الانتظار قبل الرسالة التالية غير متاح لحسابك حاليًا.",en:"Delays are not enabled."},
 internal_actions_not_enabled:{ar:"الوسوم وتنبيه الفريق وتحويل المحادثة لموظف غير متاحة لحسابك حاليًا.",en:"Tag/notify/handoff are not enabled."},
 media_not_enabled:{ar:"إرسال الصور غير متاح لحسابك حاليًا.",en:"Image sending is not enabled."},
 ai_not_enabled:{ar:"الرد بالذكاء الاصطناعي داخل التدفق غير متاح لحسابك حاليًا.",en:"The AI step is not enabled."},
 comments_not_enabled:{ar:"الرد على التعليقات غير متاح لحسابك حاليًا.",en:"Comment automation is not enabled."},
 // A real channel limit (not an account setting): no live sender for this step on WhatsApp / Messenger.
 platform_step_not_supported:{ar:"هذه الخطوة لا تعمل على واتساب وماسنجر، وتعمل على إنستغرام فقط.",en:"This step runs on Instagram only (not on WhatsApp or Messenger)."},
 not_supported:{ar:"هذه الخطوة غير مدعومة بعد، ولن تعمل بعد النشر.",en:"Not supported yet."},
 unavailable:{ar:"تعذر التحقق من الميزات المتاحة لحسابك الآن.",en:"Availability could not be checked."},
};
export function reasonText(code:string|null|undefined,en=false):string{
 const t=REASON_TEXT[code??""]??REASON_TEXT.unavailable;
 return en?t.en:t.ar;
}
/** Short visible badge text (not colour-only). */
export const UNAVAILABLE_BADGE:Text={ar:"غير متاح لحسابك",en:"Not available"};

export type CapabilityState=
 |{status:"idle"|"loading"|"failed";accountId:string|null;platform:null;capabilities:null}
 |{status:"ready";accountId:string;platform:ProviderPlatform;capabilities:Availability};
/**
 * Account-wide reasons are shown once (not per block) and never disable
 * drafting; "unavailable" means unknown, never a claim either way.
 */
const ACCOUNT_LEVEL=new Set(["account_paused","account_not_approved","channel_not_supported","unavailable"]);
export type Gate={reason:string;text:string;capability:Capability};

/**
 * Gate for one node's data (palette candidate or existing block), or null.
 * Only when capabilities are READY for exactly `accountId`: loading, failed,
 * demo (no backend) or another account's report never gate.
 */
export function blockGate(data:unknown,state:CapabilityState|null|undefined,accountId:string|null,en=false):Gate|null{
 if(!state||state.status!=="ready"||!accountId||state.accountId!==accountId)return null;
 const req=nodeRequirements(data,null);
 if(req.unsupported.length){
  const code=req.unsupported[0];
  return {reason:code,text:reasonText(code,en),capability:"unsupported_block"};
 }
 for(const c of req.capabilities){
  const a=state.capabilities[c];
  if(a&&a.available===true)continue;
  // An absent entry or a reason the parser could not read is shown as such (palette/editor display only);
  // it used to become "unavailable", which is skipped below, so the step looked allowed.
  const reason=!a?"capability_missing":typeof a.reason==="string"?a.reason:"unknown_reason";
  if(ACCOUNT_LEVEL.has(reason))continue;
  return {reason,text:reasonText(reason,en),capability:c};
 }
 return null;
}
/** One account-wide notice (account paused / not approved / channel), else null. */
export function accountNotice(state:CapabilityState|null|undefined,accountId:string|null,en=false):string|null{
 // A failed check is stated once (never a per-step lock or claim). loading stays silent: it is momentary.
 if(state&&state.status==="failed"&&accountId&&state.accountId===accountId)return reasonText("unavailable",en);
 if(!state||state.status!=="ready"||state.accountId!==accountId)return null;
 const r=state.capabilities.text?.reason;
 return r&&ACCOUNT_LEVEL.has(r)&&r!=="unavailable"?reasonText(r,en):null;
}

/* Server `capabilities` reply parsing. */
/** Validated report, or null (malformed = treated as a failure, fail closed). */
export function parseCapabilities(accountId:string,reply:{ok?:boolean;platform?:unknown;capabilities?:unknown}|null|undefined):CapabilityState|null{
 if(!reply||reply.ok!==true)return null;
 const p=reply.platform;
 if(p!=="instagram"&&p!=="facebook"&&p!=="whatsapp")return null;
 const raw=reply.capabilities;
 if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
 const caps:Availability={};
 for(const c of CAPABILITIES){
  const e=(raw as Record<string,unknown>)[c];
  if(!e||typeof e!=="object")continue;
  const {available,reason}=e as {available?:unknown;reason?:unknown};
  const ok=available===true;
  const readable=typeof reason==="string"&&/^[a-z_]{1,40}$/.test(reason);
  caps[c]={available:ok,reason:ok?(readable?reason:null):(readable?reason:"unknown_reason")};
 }
 return {status:"ready",accountId,platform:p as ProviderPlatform,capabilities:caps};
}

/** Node id -> gate, for the canvas badges (AutomationNode). */
export const CapabilityGateContext=createContext<ReadonlyMap<string,Gate>>(new Map());
export const useCapabilityGate=(id:string)=>useContext(CapabilityGateContext).get(id)??null;
