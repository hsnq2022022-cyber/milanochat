/**
 * Shared browser-independent checks for the authenticated flow publication API.
 * A valid publication is NOT an authorization to execute a flow.
 */
import {importFlow,isMessageScope,validateDocument,conversationStartScopeProblem,
 FLOW_MESSAGE_SCOPE_NOT_IMMEDIATE,MESSAGE_SCOPE_NOT_IMMEDIATE_MSG} from "./model.ts";
import type {FlowDocument,Platform} from "./model.ts";
import {auditFlowPublication} from "./publicationGate.ts";
import {unsupportedFindings,findingSentence,validateForRuntime} from "./runtimeSupport.ts";
import type {FlowCapability} from "./publicationGate.ts";

export type ProviderPlatform="instagram"|"facebook"|"whatsapp";
export const MAX_FLOW_PUBLICATION_BYTES=4*1024*1024;
export const VALID_FLOW_KEY=/^[A-Za-z0-9_-]{1,128}$/;
export const UUID_REGEX=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function providerPlatform(platform:Platform):ProviderPlatform {
 return platform==="messenger"?"facebook":platform;
}

/**
 * Runs on the JSON round-tripped RAW document, before importFlow: the sanitizer
 * drops an invalid messageScope, which would silently make the trigger a
 * catch-all. A trigger node carrying the key with anything other than an exact
 * allowed string (null, "", wrong case/padding, number, object...) is rejected.
 * Undefined-valued keys cannot survive JSON and count as absent. Oversized or
 * malformed node lists are left to importFlow, which rejects them.
 */
function hasInvalidMessageScope(raw:unknown):boolean{
 const nodes=(raw as {nodes?:unknown}).nodes;
 if(!Array.isArray(nodes)||nodes.length>100)return false;
 for(const item of nodes){
  if(!item||typeof item!=="object")continue;
  const data=(item as {data?:unknown}).data;
  if(!data||typeof data!=="object"||(data as {kind?:unknown}).kind!=="trigger")continue;
  if(Object.prototype.hasOwnProperty.call(data,"messageScope")&&
     !isMessageScope((data as {messageScope?:unknown}).messageScope))return true;
 }
 return false;
}

export const FLOW_MESSAGE_SCOPE_REQUIRED="FLOW_MESSAGE_SCOPE_REQUIRED";
export type MessageScopeProblem=typeof FLOW_MESSAGE_SCOPE_REQUIRED|typeof FLOW_MESSAGE_SCOPE_NOT_IMMEDIATE;
export {FLOW_MESSAGE_SCOPE_NOT_IMMEDIATE};
/** Arabic customer-facing text per problem code (flow-publication 422 body). */
export const MESSAGE_SCOPE_PROBLEM_MESSAGES:Record<MessageScopeProblem,string>={
 FLOW_MESSAGE_SCOPE_REQUIRED:"حدد نطاق الرسائل لحدث «العميل يرسل رسالة» (بداية المحادثة أو كل رسالة) ثم أعد النشر قبل التفعيل",
 FLOW_MESSAGE_SCOPE_NOT_IMMEDIATE:MESSAGE_SCOPE_NOT_IMMEDIATE_MSG
};
/**
 * PURE. messageScope problem of a (raw or stored) document, or null.
 *  - FLOW_MESSAGE_SCOPE_NOT_IMMEDIATE: "conversation_start" on a non-message
 *    trigger, or a trigger whose immediate next step (via goto) waits
 *    (model.ts conversationStartScopeProblem). Always enforced.
 *  - FLOW_MESSAGE_SCOPE_REQUIRED: only when `required` (server flag
 *    FLOW_MESSAGE_SCOPE_REQUIRED, default OFF): the single trigger is a
 *    "message" trigger without its OWN messageScope key.
 * Malformed documents -> null (other validation rejects them).
 */
export function messageScopeActivationProblem(doc:unknown,required:boolean):MessageScopeProblem|null{
 if(conversationStartScopeProblem(doc))return FLOW_MESSAGE_SCOPE_NOT_IMMEDIATE;
 if(required!==true)return null;
 try{
  const nodes=(doc as {nodes?:unknown})?.nodes;
  if(!Array.isArray(nodes))return null;
  const triggers=nodes.filter(n=>!!n&&typeof n==="object"&&
   !!(n as {data?:unknown}).data&&typeof (n as {data?:unknown}).data==="object"&&
   ((n as {data:{kind?:unknown}}).data.kind==="trigger")) as Array<{data:Record<string,unknown>}>;
  if(triggers.length!==1)return null;
  const t=triggers[0].data;
  if(t.triggerMode==="message"&&!Object.prototype.hasOwnProperty.call(t,"messageScope"))
   return FLOW_MESSAGE_SCOPE_REQUIRED;
  return null;
 }catch{return FLOW_MESSAGE_SCOPE_REQUIRED;}
}

export function preparePublishedDocument(raw:unknown,accountPlatform:ProviderPlatform):FlowDocument|null {
 try {
  if(raw===null||typeof raw!=="object"||Array.isArray(raw)||
     (raw as Record<string,unknown>).version!==3)return null;
  const serialized=JSON.stringify(raw);
  if(!serialized||new TextEncoder().encode(serialized).byteLength>MAX_FLOW_PUBLICATION_BYTES)
   return null;
  const parsed=JSON.parse(serialized) as unknown;
  if(hasInvalidMessageScope(parsed))return null;
  // Checked on the RAW document: importFlow drops a scope on a non-message
  // trigger, which would silently turn it into a catch-all.
  if(conversationStartScopeProblem(parsed))return null;
  const doc=importFlow(parsed);
  if(!doc||doc.version!==3||validateForRuntime(doc).some(x=>x.severity==="error"))
   return null;
  const starts=doc.nodes.filter(n=>n.data.kind==="trigger");
  if(starts.length!==1||providerPlatform(starts[0].data.platform)!==accountPlatform)
   return null;
  return doc;
 }catch{return null;}
}

export const FLOW_RUNTIME_UNSUPPORTED="FLOW_RUNTIME_UNSUPPORTED";
/** Most reasons quoted to the customer in one message (the rest stay in `reasons`). */
const MAX_QUOTED_REASONS=3;
/**
 * PURE. A raw document that contains steps NO live engine runs (story/ad/live/referral
 * triggers, HTTP request, number questions, unknown blocks, ...) -> the plain Arabic
 * rejection the server returns (HTTP 422, code FLOW_RUNTIME_UNSUPPORTED) BEFORE any
 * revision is created; otherwise null (other validation decides).
 * Same derivation as the editor check chip and the simulator (runtimeSupport.ts).
 * Arabic only, no ids, no engine names, no env names.
 */
export function runtimeUnsupportedRejection(raw:unknown):{code:string;message:string;reasons:string[]}|null{
 try{
  const doc=importFlow(JSON.parse(JSON.stringify(raw)));
  if(!doc)return null;
  const findings=unsupportedFindings(doc,{includeReported:true});
  if(findings.length===0)return null;
  // Titles only: an internal node id is never customer text.
  const quoted=findings.slice(0,MAX_QUOTED_REASONS).map(findingSentence).join(" ؛ ");
  const more=findings.length>MAX_QUOTED_REASONS?" (وخطوات أخرى)":"";
  return {code:FLOW_RUNTIME_UNSUPPORTED,
   message:"لا يمكن نشر هذا التدفق لأنه يحتوي على خطوات لا يدعمها التشغيل الفعلي: "+quoted+more,
   reasons:[...new Set(findings.map(f=>"FLOW_RUNTIME_UNSUPPORTED:"+f.reason))]};
 }catch{return null;}
}

/** Runtime capabilities are supplied by the SERVER, never by document JSON. */
export function publicationCanActivate(
 doc:FlowDocument,platform:ProviderPlatform,capabilities:ReadonlySet<FlowCapability>,
 serverCanaryEnabled:boolean
):boolean{
 if(!serverCanaryEnabled)return false;
 const verified=preparePublishedDocument(doc,platform);
 return Boolean(verified&&auditFlowPublication(verified,capabilities).canPublish);
}

/**
 * Activation needs a separately armed Edge Function environment AND matching
 * UUIDs. No user input or client feature flag can arm it.
 */
export function testCanaryArmed(
 enabled:string|undefined,
 configuredTenant:string|undefined,
 configuredAccount:string|undefined,
 verifiedTenant:string,
 verifiedAccount:string
):boolean{
 return enabled==="true" && UUID_REGEX.test(verifiedTenant) &&
  UUID_REGEX.test(verifiedAccount) &&
  configuredTenant===verifiedTenant && configuredAccount===verifiedAccount;
}

/**
 * Server-owned comment automation context for productionActivationAuthorized.
 * Populate ONLY from the Edge Function environment (and, for commentTrigger,
 * from the server-stored published document). Never from a browser request.
 */
export type CommentActivationContext={
 /** The flow is a comment-trigger flow (server-side check of the stored document). */
 commentTrigger:boolean;
 /** FLOW_COMMENT_AUTOMATION_ENABLED==="true" (default OFF). */
 commentAutomationEnabled:boolean;
 /** FLOW_MULTICHANNEL_ENABLED==="true" (default OFF; Facebook Page comment ingress). */
 multichannelEnabled:boolean;
};

/**
 * Live tenant approval is a separate, operator-owned database boundary.
 * Browser arguments, a published document, or a feature flag cannot approve it.
 * Text-only Instagram is the first supported live sending capability.
 *
 * Comment flows (optional `comment` context, server-populated only):
 * - instagram: unchanged (the same result with or without the context).
 * - facebook: authorized ONLY for a comment-trigger flow while BOTH
 *   FLOW_COMMENT_AUTOMATION_ENABLED and FLOW_MULTICHANNEL_ENABLED are on.
 *   Facebook DM (non-comment) flows stay NOT authorized.
 * - whatsapp: never. Meta's WhatsApp Cloud API has no comment surface, so a
 *   WhatsApp comment flow cannot exist; WhatsApp DM flows stay NOT authorized.
 * Absent context or any flag not exactly true: exactly the previous result.
 */
export function productionActivationAuthorized(
 platform:ProviderPlatform,
 globalEnabled:unknown,
 tenantEnabled:unknown,
 productionApproved:unknown,
 comment?:CommentActivationContext
):boolean {
 if(globalEnabled!==true||tenantEnabled!==true||productionApproved!==true)return false;
 if(platform==="instagram")return true;
 return platform==="facebook"&&comment?.commentTrigger===true&&
  comment.commentAutomationEnabled===true&&comment.multichannelEnabled===true;
}

/**
 * Production DM (non-comment) activation: the same operator-owned approval as
 * productionActivationAuthorized, with WhatsApp and Facebook Messenger DM
 * flows admitted ONLY while FLOW_MULTICHANNEL_ENABLED is on (`multichannelEnabled`,
 * server env, fail closed). This is the rule the live runtime already applies
 * (milan-api flowDurableIngress.ts durableIngressConfigured, the Outbox
 * productionGate.ts canDispatchOutbox and the SQL claim/commit functions of
 * 20261029230000). Instagram: exactly productionActivationAuthorized.
 * Anything not exactly true is NOT authorized.
 */
export function productionDmActivationAuthorized(
 platform:ProviderPlatform,
 globalEnabled:unknown,
 tenantEnabled:unknown,
 productionApproved:unknown,
 multichannelEnabled:unknown
):boolean {
 if(globalEnabled!==true||tenantEnabled!==true||productionApproved!==true)return false;
 if(platform==="instagram")return true;
 return (platform==="facebook"||platform==="whatsapp")&&multichannelEnabled===true;
}

/**
 * ADR-011 Q1 (P3): database test mode (ADR-010 `provision_tenant`) may activate
 * the BASIC flow set (text and condition, Instagram). Same inputs as the
 * transactional check in flow_activate_revision: global switch ON, tenant
 * switch enabled, test_only. A tenant that is production-approved is decided by
 * productionActivationAuthorized instead. Never durable/advanced/comment.
 * Anything not exactly true is NOT authorized (fail closed).
 */
export function testModeActivationAuthorized(
 platform:ProviderPlatform,
 globalEnabled:unknown,
 tenantEnabled:unknown,
 testOnly:unknown,
 productionApproved:unknown
):boolean {
 return platform==="instagram"&&globalEnabled===true&&tenantEnabled===true&&
  testOnly===true&&productionApproved!==true;
}

/**
 * Provider platform of a document's single comment trigger, else null.
 * A UI hint only (account selection / showing controls); never an
 * authorization: the server re-derives everything from the stored document.
 */
export function commentTriggerProviderPlatform(doc:unknown):ProviderPlatform|null{
 if(!doc||typeof doc!=="object"||Array.isArray(doc))return null;
 const nodes=(doc as {nodes?:unknown}).nodes;
 if(!Array.isArray(nodes))return null;
 const triggers=nodes.filter(n=>!!n&&typeof n==="object"&&
  (n as {data?:{kind?:unknown}}).data?.kind==="trigger") as Array<{data:Record<string,unknown>}>;
 if(triggers.length!==1||triggers[0].data.triggerMode!=="comment")return null;
 const p=triggers[0].data.platform;
 return p==="instagram"||p==="messenger"?providerPlatform(p):null;
}
