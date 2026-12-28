/**
 * PURE response helpers for the flow-publication `publish_live` action.
 * Customer fields carry only a stable reason code and a short Arabic sentence:
 * never engine names, internal error text, ids or readiness details. The ONLY
 * technical strings allowed are the stable ops_* reason CODES (never flag or secret
 * names: those are logged server-side via opsRequirementName() and shown to operators only).
 * The revision number is returned separately by the caller.
 */
import type {ActivationGateResult} from "./activationGates.ts";
import {REGISTRY_MISSING_CODE,REGISTRY_ANOTHER_ACCOUNT_CODE,REGISTRY_UNAVAILABLE_CODE} from "./registryGate.ts";

export type NotLiveReason=
 |"account_paused"|"not_enabled"|"unsupported_feature"|"settings_incomplete"
 |"switch_off"|"unavailable"|"not_live_unknown"
 |"registry_missing"|"registry_other_account"|"registry_unavailable"
 // Specific refinements of "not_enabled" (specificNotLiveReason): what exactly is unavailable.
 |"not_approved"|"channel_off"|"advanced_off"|"buttons_off"|"delay_off"|"internal_actions_off"
 |"media_off"|"ai_off"|"comments_off"|"channel_step_unsupported"|"channel_limits"
 // The operator requirement that is missing for advanced steps (first one missing; see capabilities.ts).
 |"ops_activation_off"|"ops_ingress_off"|"ops_registry_off"|"ops_release_off"|"ops_outbox_off"|"ops_atomic_off"|"ops_key_off";

export const NOT_LIVE_MESSAGES:Record<NotLiveReason,string>={
 account_paused:"تم حفظ التدفق، لكنه غير مفعّل لأن الحساب متوقف حالياً.",
 not_enabled:"تم حفظ التدفق، لكنه غير مفعّل لأن بعض ميزاته أو متطلبات تشغيله غير متاحة لحسابك بعد.",
 unsupported_feature:"تم حفظ التدفق، لكنه غير مفعّل لأنه يحتوي على خطوات غير مدعومة.",
 settings_incomplete:"تم حفظ التدفق، لكنه غير مفعّل لأن نطاق الرسائل في بدايته غير محدد.",
 switch_off:"تم حفظ التدفق، لكن التشغيل التلقائي متوقف حالياً لذلك لم يُفعّل.",
 unavailable:"تم حفظ التدفق، لكن تعذّر تفعيله الآن. حاول مرة أخرى لاحقاً.",
 not_live_unknown:"تم حفظ التدفق، لكنه غير مفعّل حالياً.",
 // Operator registry (publication/runtime agreement). Arabic only, no ids/env/SQL names.
 registry_missing:"تم حفظ التدفق، لكن حسابك غير مفعّل للمسارات المتقدمة بعد.",
 registry_other_account:"تم حفظ التدفق، لكن المسارات المتقدمة مفعّلة لحساب آخر لديك.",
 registry_unavailable:"تم حفظ التدفق، لكن تعذّر التحقق من تفعيل الحساب الآن.",
 // Specific "not_enabled" reasons (Arabic only, no ids/env/engine words, under 90 characters).
 not_approved:"تم حفظ التدفق، لكن الردود الآلية غير مفعّلة لحسابك بعد.",
 channel_off:"تم حفظ التدفق، لكن التدفقات غير مفعّلة على هذه القناة بعد.",
 advanced_off:"تم حفظ التدفق، لكن الخطوات المتقدمة غير مفعّلة لحسابك بعد.",
 buttons_off:"تم حفظ التدفق، لكنه غير مفعّل لأن الأزرار غير مفعّلة بعد.",
 delay_off:"تم حفظ التدفق، لكنه غير مفعّل لأن الانتظار بين الرسائل غير مفعّل بعد.",
 internal_actions_off:"تم حفظ التدفق، لكنه غير مفعّل لأن الوسوم وتنبيه الفريق غير مفعّلة بعد.",
 media_off:"تم حفظ التدفق، لكنه غير مفعّل لأن إرسال الصور غير مفعّل بعد.",
 ai_off:"تم حفظ التدفق، لكنه غير مفعّل لأن الرد الذكي داخل التدفق غير مفعّل بعد.",
 comments_off:"تم حفظ التدفق، لكنه غير مفعّل لأن الرد على التعليقات غير مفعّل بعد.",
 channel_step_unsupported:"تم حفظ التدفق، لكنه غير مفعّل لأن بعض خطواته لا تعمل على هذه القناة.",
 channel_limits:"تم حفظ التدفق، لكنه غير مفعّل لأن بعض خطواته لا تعمل بشكلها الحالي على هذه القناة.",
 // Operator requirements (names only; wrapped in bidi isolates).
 ops_activation_off:"تم حفظ التدفق، لكنه غير مفعّل: إعداد التفعيل لم يكتمل بعد (رمز للدعم الفني: \u2066ops_activation_not_ready\u2069).",
 ops_ingress_off:"تم حفظ التدفق، لكنه غير مفعّل: استقبال الرسائل للمسار المتقدم غير مفعّل بعد (رمز للدعم الفني: \u2066ops_ingress_off\u2069).",
 ops_registry_off:"تم حفظ التدفق، لكنه غير مفعّل: حسابك غير مسجّل لدى الإدارة للمسارات المتقدمة بعد (رمز للدعم الفني: \u2066ops_account_not_registered\u2069).",
 ops_release_off:"تم حفظ التدفق، لكنه غير مفعّل: إذن التشغيل لم يُعتمد بعد (رمز للدعم الفني: \u2066ops_release_missing\u2069).",
 ops_outbox_off:"تم حفظ التدفق، لكنه غير مفعّل: إرسال الردود المتقدمة غير مفعّل بعد (رمز للدعم الفني: \u2066ops_outbox_off\u2069).",
 ops_atomic_off:"تم حفظ التدفق، لكنه غير مفعّل: خصم الرصيد غير جاهز بعد (رمز للدعم الفني: \u2066ops_atomic_off\u2069).",
 ops_key_off:"تم حفظ التدفق، لكنه غير مفعّل: إعداد التشفير لم يكتمل بعد (رمز للدعم الفني: \u2066ops_key_missing\u2069)."
};

/** Capability reason code (capabilities.ts) -> the specific publish_live reason. */
const CAPABILITY_NOT_LIVE:Record<string,NotLiveReason>={
 account_not_approved:"not_approved",channel_not_supported:"channel_off",advanced_not_enabled:"advanced_off",
 buttons_not_enabled:"buttons_off",delay_not_enabled:"delay_off",internal_actions_not_enabled:"internal_actions_off",
 media_not_enabled:"media_off",ai_not_enabled:"ai_off",comments_not_enabled:"comments_off",
 platform_step_not_supported:"channel_step_unsupported",
 ops_activation_not_ready:"ops_activation_off",ops_ingress_off:"ops_ingress_off",ops_account_not_registered:"ops_registry_off",
 ops_release_missing:"ops_release_off",ops_outbox_off:"ops_outbox_off",ops_atomic_off:"ops_atomic_off",ops_key_missing:"ops_key_off"
};

/**
 * Refines a generic "not_enabled" refusal with what is actually unavailable for
 * this account (deriveRequirements(document, platform, capabilities).unavailable,
 * the same report the editor shows). null = keep "not_enabled" (no report, or an
 * unknown reason code). Every required capability available although the gate
 * refused: a per-channel limit of a step (button count, text length, ...).
 */
export function specificNotLiveReason(
 unavailable:ReadonlyArray<{reason:string}>|null|undefined
):NotLiveReason|null{
 if(!Array.isArray(unavailable))return null;
 if(unavailable.length===0)return "channel_limits";
 return CAPABILITY_NOT_LIVE[unavailable[0].reason]??null;
}

/** Registry gate codes carried through publish_live (diagnostics), and their reasons. */
const REGISTRY_REASONS:Record<string,NotLiveReason>={
 [REGISTRY_MISSING_CODE]:"registry_missing",
 [REGISTRY_ANOTHER_ACCOUNT_CODE]:"registry_other_account",
 [REGISTRY_UNAVAILABLE_CODE]:"registry_unavailable"
};

/**
 * One gate failure (status/body from evaluateActivationGates) -> reason code.
 * `unsupported`: deriveRequirements reported unsupported_block (never runnable).
 * Unknown combinations -> "not_live_unknown".
 */
export function notLiveReason(gate:Exclude<ActivationGateResult,{ok:true}>|null,unsupported:boolean):NotLiveReason{
 if(unsupported)return "unsupported_feature";
 if(!gate)return "not_live_unknown";
 // Registry refusals keep their own reason whatever the HTTP status (409 / 503).
 const registry=typeof gate.body.code==="string"?REGISTRY_REASONS[gate.body.code]:undefined;
 if(registry)return registry;
 switch(gate.status){
  case 403:return "account_paused";        // Account is paused
  case 423:return "not_enabled";           // Publication activation is disabled
  case 503:return "unavailable";           // switches / lookup unavailable
  case 422:return typeof gate.body.code==="string"?"settings_incomplete": // messageScope rule
   "not_enabled";                          // a supported block this account cannot run yet
  default:return "not_live_unknown";
 }
}

/** The original registry code is echoed (registry reasons only) so diagnostics keep it; other shapes are unchanged. */
export const registryCodeOf=(gate:Exclude<ActivationGateResult,{ok:true}>|null):string|undefined=>
 gate&&typeof gate.body.code==="string"&&gate.body.code in REGISTRY_REASONS?gate.body.code:undefined;
export const savedNotLive=(revision:number,reason:NotLiveReason,code?:string)=>
 ({ok:true as const,status:"saved_not_live" as const,revision,reason,message:NOT_LIVE_MESSAGES[reason],
  ...(code!==undefined?{code}:{})});

/** SERVER LOG / operator channel only: the requirement behind an ops_* not-live reason. Never put this in a customer body. */
export function opsRequirementName(reason:string):string|null{
 return ({ops_activation_off:"FLOW_DURABLE_ACTIVATION_READY",ops_ingress_off:"FLOW_DURABLE_INGRESS_ENABLED",ops_release_off:"FLOW_WORKERS_OPERATOR_RELEASE",
  ops_outbox_off:"FLOW_OUTBOX_SEND_ENABLED",ops_atomic_off:"FLOW_ATOMIC_CONSUME_READY",ops_key_off:"FIELD_ENCRYPTION_KEY",
  ops_registry_off:"durable registry row (tenant, account, platform)"} as Record<string,string>)[reason]??null;
}
