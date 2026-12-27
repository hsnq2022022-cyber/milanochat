/**
 * PURE per-account capability availability for the `capabilities` action.
 * Inputs are the SAME gates the activate action evaluates (index.ts:
 * productionActivationAuthorized, the durable operator gates, the per-node
 * flags, the comment path); this module only re-expresses them per capability.
 * Output: booleans + stable reason codes. Never env names/values or ids.
 * Fail closed: anything not exactly true is OFF.
 */
import {productionActivationAuthorized,productionDmActivationAuthorized,testModeActivationAuthorized,type ProviderPlatform} from "../../../src/flow/serverPublicationValidation.ts";
import {CAPABILITIES,type Capability,type AvailabilityEntry} from "../../../src/flow/requirements.ts";

export type CapabilityReason=
 |"account_paused"|"account_not_approved"|"channel_not_supported"|"advanced_not_enabled"
 |"buttons_not_enabled"|"delay_not_enabled"|"internal_actions_not_enabled"|"media_not_enabled"
 |"ai_not_enabled"|"comments_not_enabled"|"not_supported"|"unavailable"
 /** Which operator requirement is missing when `ops` fails (labels only: `available` is unchanged). */
 |"ops_activation_not_ready"|"ops_ingress_off"|"ops_account_not_registered"|"ops_release_missing"
 |"ops_outbox_off"|"ops_atomic_off"|"ops_key_missing"
 /** A real platform limit (WhatsApp / Facebook Messenger): this step kind has no live sender there. */
 |"platform_step_not_supported";
export type CapabilityInputs={
 platform:ProviderPlatform;
 tenantActive:boolean;accountActive:boolean;agentEnabled:boolean;autoReply:boolean;
 globalEnabled:boolean;tenantEnabled:boolean;productionApproved:boolean;
 /** automation_flow_tenant_switches.test_only (ADR-011 Q1: test mode activates the basic set). Optional: absent = false. */
 testOnly?:boolean;
 /** FLOW_DURABLE_ACTIVATION_READY / INGRESS / canary account match / operator release / outbox / atomic debit / encryption key. */
 activationReady:boolean;durableIngress:boolean;canaryMatched:boolean;operatorReleased:boolean;
 outboxEnabled:boolean;atomicDebitReady:boolean;encryptionConfigured:boolean;
 richButtons:boolean;scheduler:boolean;internalActions:boolean;
 /** mediaActivationAllowed(FLOW_ACTIVATION_CAPABILITIES, FLOW_MEDIA_SEND_ENABLED). */
 mediaAllowed:boolean;
 /** FLOW_AI_STEP_ENABLED AND FLOW_RAG_ENABLED (aiStep.ts aiStepEnabled). */
 aiStep:boolean;
 commentAutomation:boolean;multichannel:boolean;
};
export type CapabilityReport={
 capabilities:Record<Capability,AvailabilityEntry>;
 /** Which kind of flow could be activated at all (API only, never displayed). */
 canPublish:{basic:boolean;advanced:boolean;comments:boolean};
};

const BASIC:Capability[]=["trigger_message","keyword_trigger","message_scope","text","conditions"];
const ADVANCED_FLAG:Partial<Record<Capability,keyof CapabilityInputs>>={
 buttons:"richButtons",website_buttons:"richButtons",delay:"scheduler",
 internal_actions:"internalActions",media_image:"mediaAllowed",ai_step:"aiStep"};
const FLAG_REASON:Partial<Record<Capability,CapabilityReason>>={
 buttons:"buttons_not_enabled",website_buttons:"buttons_not_enabled",delay:"delay_not_enabled",
 internal_actions:"internal_actions_not_enabled",media_image:"media_not_enabled",ai_step:"ai_not_enabled"};
const COMMENT:Capability[]=["comment_trigger","public_reply","private_reply"];
/**
 * Step kinds the live runtime cannot run on WhatsApp / Facebook Messenger
 * (milan-api flowDurableIngress.ts MULTICHANNEL_NODE_KINDS / durablePorts and
 * flowPlatformCapabilities.ts): delays (the wake worker resumes Instagram runs
 * only), tag/untag/notify/handoff (the internal worker is Instagram only), the
 * AI step (Instagram only) and typed (text/email/phone) questions (the
 * WhatsApp/Messenger senders have no plain-question path). Images, step and
 * question buttons, website buttons, conditions, variables, randomizer and
 * goto ARE supported there (multichannelSend.ts) under FLOW_MULTICHANNEL_ENABLED.
 */
const MULTICHANNEL_UNSUPPORTED:Capability[]=["delay","internal_actions","ai_step","typed_question"];

/**
 * The FIRST missing `ops` requirement, in the order `ops` is evaluated. A label only:
 * `ops` (and so every `available` / `canPublish` value) is computed exactly as before.
 * "advanced_not_enabled" is unreachable here (ops false => one of these fails); kept as a guard.
 */
const OPS_ORDER:ReadonlyArray<readonly [keyof CapabilityInputs,CapabilityReason]>=[
 ["activationReady","ops_activation_not_ready"],["durableIngress","ops_ingress_off"],
 ["canaryMatched","ops_account_not_registered"],["operatorReleased","ops_release_missing"],
 ["outboxEnabled","ops_outbox_off"],["atomicDebitReady","ops_atomic_off"],["encryptionConfigured","ops_key_missing"]];
export function missingOpsReason(i:CapabilityInputs):CapabilityReason{
 for(const [k,r] of OPS_ORDER)if(i[k]!==true)return r;
 return "advanced_not_enabled";
}

export function capabilityAvailability(i:CapabilityInputs):CapabilityReport{
 const t=(v:unknown)=>v===true;
 const accountReady=t(i.tenantActive)&&t(i.accountActive)&&t(i.agentEnabled)&&t(i.autoReply);
 // DM production approval: Instagram, or WhatsApp / Facebook while FLOW_MULTICHANNEL_ENABLED
 // is on (the activate action's rule, activationGates.ts).
 const production=productionDmActivationAuthorized(i.platform,i.globalEnabled,i.tenantEnabled,i.productionApproved,t(i.multichannel));
 const multichannelPlatform=i.platform==="whatsapp"||i.platform==="facebook";
 const testMode=testModeActivationAuthorized(i.platform,i.globalEnabled,i.tenantEnabled,i.testOnly,i.productionApproved);
 const approved=(t(i.globalEnabled)&&t(i.tenantEnabled)&&t(i.productionApproved))||
  (t(i.globalEnabled)&&t(i.tenantEnabled)&&t(i.testOnly));
 const commentAuthorized=productionActivationAuthorized(i.platform,i.globalEnabled,i.tenantEnabled,i.productionApproved,
  {commentTrigger:true,commentAutomationEnabled:t(i.commentAutomation),multichannelEnabled:t(i.multichannel)});
 const ops=t(i.activationReady)&&t(i.durableIngress)&&t(i.canaryMatched)&&t(i.operatorReleased)&&
  t(i.outboxEnabled)&&t(i.atomicDebitReady)&&t(i.encryptionConfigured);
 const account:CapabilityReason|null=!accountReady?"account_paused":!approved?"account_not_approved":null;
 const entry=(reason:CapabilityReason|null):AvailabilityEntry=>({available:reason===null,reason});
 const out={} as Record<Capability,AvailabilityEntry>;
 for(const c of CAPABILITIES){
  let reason:CapabilityReason|null;
  if(c==="unsupported_block")reason="not_supported";
  else if(account)reason=account;
  else if(BASIC.includes(c))reason=production||testMode?null:"channel_not_supported";
  else if(COMMENT.includes(c))
   reason=i.platform==="whatsapp"?"channel_not_supported":
    !t(i.commentAutomation)||!commentAuthorized?"comments_not_enabled":!ops?missingOpsReason(i):null;
  else{
   // Durable-only blocks: the activate action's `durable` gate (Instagram;
   // WhatsApp / Facebook under FLOW_MULTICHANNEL_ENABLED with their own limits).
   const flag=ADVANCED_FLAG[c];
   reason=!production?"channel_not_supported":
    multichannelPlatform&&MULTICHANNEL_UNSUPPORTED.includes(c)?"platform_step_not_supported":
    !ops?missingOpsReason(i):flag&&!t(i[flag])?FLAG_REASON[c]!:null;
  }
  out[c]=entry(reason);
 }
 return {capabilities:out,canPublish:{basic:out.text.available,
  advanced:account===null&&production&&ops,
  comments:out.comment_trigger.available}};
}

/** Every capability unavailable with one reason (read errors, unknown state). */
export function capabilitiesUnavailable(reason:CapabilityReason="unavailable"):CapabilityReport{
 const out={} as Record<Capability,AvailabilityEntry>;
 for(const c of CAPABILITIES)out[c]={available:false,reason:c==="unsupported_block"?"not_supported":reason};
 return {capabilities:out,canPublish:{basic:false,advanced:false,comments:false}};
}
