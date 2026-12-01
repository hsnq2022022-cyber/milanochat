import {useCallback,useEffect,useRef,useState} from "react";
import {unsupportedFindings,findingSentence} from "./runtimeSupport.ts";
import {classifyPublishLive,PUBLISH_LIVE_TEXT,savedNotLiveText,type PublishLiveResult} from "./publishLiveResult.ts";
import {classifyStopError,classifyStopReply,STOP_TEXT,type StopResult} from "./emergencyStop.ts";
import type {FlowDocument} from "./model.ts";
import type {FlowLanguage} from "./uiLocale.ts";
import { copyText } from "../lib/clipboard.ts";
import {AI_NOTE,accountCanActivate,accountDisplayName,activeRevisionOf,catalogActiveFlows,platformAccounts,readinessCandidateSummary,resolveServerFlowKey,
 type ActivationAccount,type CatalogActive} from "./activationAccount.ts";
import {commentTriggerProviderPlatform,type ProviderPlatform} from "./serverPublicationValidation.ts";
import {activationErrorMessage,invokeService,serviceErrorDetail} from "./useFlowActivation.ts";
import {activationConfirmText,classifyRevision,listedActive,listedRevisions,REASON_LABELS,REFUSAL_TEXT,
 selectionRefusal,STATUS_LABELS} from "./revisionSelection.ts";

type Account=ActivationAccount;
type Version={revision:number;created_at:string};
type Activation={revision:number;is_active:boolean}|null;
type PublishedFlow={flowKey:string;latestRevision:number};
type ReadinessChecks={
 // Comment-trigger reports replace the Instagram channel check with commentTrigger.
 instagram?:boolean;commentTrigger?:boolean;tenant:boolean;account:boolean;globalSwitch:boolean;
 tenantSwitch:boolean;credits:boolean;activeRevision:boolean;supportedCandidate:boolean;ingress:boolean;activation:boolean;
 canary:boolean;operatorRelease:boolean;outbox:boolean;atomicDebit:boolean;
 encryption:boolean;scheduler:boolean;buttons:boolean;internalActions?:boolean;media?:boolean;
};
type ServerText={ar:string;en:string};
// Server-provided (status, labels): rendered as sent, never derived in the browser.
type CommentReadiness={status:"supported"|"unsupported";label:ServerText;statusLabel:ServerText;detail?:ServerText};
type Readiness={checks:ReadinessChecks;candidateKind:"buttons"|"delay"|"mixed"|"text"|"comment"|"unsupported";
 commentTrigger?:CommentReadiness|null;checkLabels?:Record<string,ServerText>;
 // Additive server diagnostics (examined flow/revision, reasons); see readinessCandidateSummary.
 candidate?:unknown;
 buttonsConfigured:boolean;delayConfigured:boolean;
 // Absent on older servers; the per-kind fallbacks below preserve the old behaviour.
 configured?:boolean;needsButtons?:boolean;needsScheduler?:boolean;needsInternalActions?:boolean;needsMedia?:boolean};
const readinessNeeds=(r:Readiness)=>({
 buttons:typeof r.needsButtons==="boolean"?r.needsButtons:r.candidateKind==="buttons",
 scheduler:typeof r.needsScheduler==="boolean"?r.needsScheduler:r.candidateKind==="delay",
 // Absent on older servers = not needed (same default the server uses).
 internalActions:r.needsInternalActions===true,
 media:r.needsMedia===true
});
const readinessConfigured=(r:Readiness)=>typeof r.configured==="boolean"?r.configured:
 r.candidateKind==="buttons"?r.buttonsConfigured:r.candidateKind==="delay"?r.delayConfigured:false;
const readinessLabels:Record<keyof ReadinessChecks,{ar:string;en:string}>={
 instagram:{ar:"قناة Instagram",en:"Instagram channel"},
 commentTrigger:{ar:"مشغّل التعليقات",en:"Comment trigger"},
 tenant:{ar:"نشاط المتجر",en:"Active store"},
 account:{ar:"نشاط حساب القناة والرد التلقائي",en:"Active channel and auto reply"},
 globalSwitch:{ar:"مفتاح التشغيل العام",en:"Global automation switch"},
 tenantSwitch:{ar:"موافقة تشغيل المتجر",en:"Store production approval"},
 credits:{ar:"توفر رصيد الردود",en:"Reply credits available"},
 activeRevision:{ar:"وجود إصدار نشط لهذا التدفق",en:"Active revision for selected flow"},
 supportedCandidate:{ar:"الإصدار المحدد متوافق مع الأزرار أو التأخير",en:"Selected revision supports buttons or delay"},
 ingress:{ar:"استقبال التدفقات المتقدمة",en:"Durable ingress enabled"},
 activation:{ar:"موافقة تفعيل التدفقات المتقدمة",en:"Advanced activation approval"},
 canary:{ar:"حصر التجربة بهذا الحساب",en:"Canary scoped to account"},
 operatorRelease:{ar:"موافقة تشغيل العمال",en:"Worker operator approval"},
 outbox:{ar:"إرسال Outbox",en:"Outbox sender enabled"},
 atomicDebit:{ar:"الخصم المحمي",en:"Atomic debit enabled"},
 encryption:{ar:"تشفير الرسائل",en:"Message encryption configured"},
 scheduler:{ar:"جدولة التأخير",en:"Delay scheduler enabled"},
 buttons:{ar:"إرسال الأزرار التفاعلية",en:"Rich buttons enabled"},
 internalActions:{ar:"تفعيل الإجراءات الداخلية (وسم/إزالة وسم/إشعار/تحويل لموظف)",en:"Internal actions enabled (tag/untag/notify/handoff)"},
 media:{ar:"إرسال الصور (message:image وFLOW_MEDIA_SEND_ENABLED)",en:"Image sending enabled (message:image and FLOW_MEDIA_SEND_ENABLED)"}
};
const serverText=(t:unknown,en:boolean):string|null=>{
 const v=t&&typeof t==="object"?(t as Record<string,unknown>)[en?"en":"ar"]:undefined;
 return typeof v==="string"&&v.length>0?v:null;
};
type Reply={ok?:boolean;error?:string;accounts?:Account[];
 items?:Version[];activation?:Activation;revision?:number;
 flows?:PublishedFlow[];active?:unknown;activeFlows?:unknown;truncated?:boolean;document?:unknown;readiness?:Readiness;candidateRevision?:number|null};
type Props={flowKey:string;document:FlowDocument;language:FlowLanguage;onClose:()=>void;
 onImportRevision?:(document:unknown)=>boolean;onPreviewRevision?:(document:unknown)=>boolean;
 /**
  * From the server's `operator_status` (useOperatorStatus); default false = customer.
  * Customer mode: account, Publish (publish_live) and the emergency stop
  * (deactivate) only; no catalog/list/read/readiness/activate/rollback call and
  * no revision or technical text. The server stays authoritative: hiding is
  * not a security boundary.
  */
 operator?:boolean;
 /**
  * Provider platform of the flow's trigger (triggerProviderPlatform). Customer view:
  * only accounts of that channel are offered; exactly one is selected automatically,
  * several keep an explicit picker, none says "not connected" with a Channels link.
  * null/absent = every account (previous behaviour).
  */
 triggerPlatform?:ProviderPlatform|null};

// Visible server code (support diagnostics); never secrets.
const codeSuffix=(e:unknown,en:boolean)=>(en?" (code: ":" (رمز: ")+serviceErrorDetail(e)+")";
const style="min-h-11 rounded-lg border border-[#275443] bg-[#0F2E24] px-3 py-2 text-sm text-white disabled:opacity-40";
const CANARY_UI=(import.meta as ImportMeta & {env?:Record<string,string|undefined>})
 .env?.VITE_ENABLE_FLOW_CANARY_CONTROLS==="true";

export default function FlowPublicationPanel({flowKey,document,language,onClose,onImportRevision,onPreviewRevision,triggerPlatform=null,operator=false}:Props){
 const en=language==="en";
 const [accounts,setAccounts]=useState<Account[]>([]);
 const [accountsLoaded,setAccountsLoaded]=useState(false);
 const [accountId,setAccountId]=useState("");
 const [managedFlowKey,setManagedFlowKey]=useState(flowKey);
 const [catalog,setCatalog]=useState<PublishedFlow[]>([]);
 // ALL active flows of the account, each with its own active revision (several may be active).
 const [activeServerFlows,setActiveServerFlows]=useState<CatalogActive[]>([]);
 const [catalogTruncated,setCatalogTruncated]=useState(false);
 const [versions,setVersions]=useState<Version[]>([]);
 const [activation,setActivation]=useState<Activation>(null);
 const [loaded,setLoaded]=useState(false);
 const [busy,setBusy]=useState(false);
 const [notice,setNotice]=useState("");
 const [readiness,setReadiness]=useState<Readiness|null>(null);
 const [checkedRevision,setCheckedRevision]=useState<number|null>(null);
 // Readiness reports per exact revision (server candidateRevision) and the explicit selection.
 const [reports,setReports]=useState<Record<number,Readiness>>({});
 const [selectedRevision,setSelectedRevision]=useState<number|null>(null);
 const [listTruncated,setListTruncated]=useState(false);
 const resetSelection=()=>{setReports({});setSelectedRevision(null);};
 const isEditingLocalFlow=managedFlowKey===flowKey;
 // Comment flows: the server's canActivateComments hint (Facebook Page comments
 // need server flags). Other managed server flows keep the old canActivate rule.
 const commentPlatform=isEditingLocalFlow?commentTriggerProviderPlatform(document):null;
 const productionReady=accounts.some(a=>a.id===accountId&&accountCanActivate(a,commentPlatform));
 const showActivationControls=CANARY_UI||productionReady;

 const call=useCallback(async(body:Record<string,unknown>):Promise<Reply>=>{
  // Same client as the editor toggle: keeps the server error code and HTTP status.
  return invokeService<Reply>(body);
 },[]);

 useEffect(()=>{
  let cancelled=false;
  void call({action:"accounts"}).then(r=>{
   if(cancelled)return;
   const list=r.accounts??[];
   setAccounts(list);setAccountsLoaded(true);
   // Customers with exactly one account of the flow's channel get it selected for them.
   const own=platformAccounts(list,triggerPlatform);
   if(!operator&&own.length===1)setAccountId(own[0].id);
  }).catch(e=>{
   if(!cancelled)setNotice(operator?(en?"Publication service unavailable.":"خدمة نشر التدفقات غير متاحة.")+codeSuffix(e,en)
    :(en?"Publishing is unavailable right now; please try again shortly.":"خدمة النشر غير متاحة الآن، حاول مرة أخرى بعد قليل."));
  });
  return()=>{cancelled=true;};
 },[call,en,operator,triggerPlatform]);

 // The editor ID is local; discover immutable publications for the
 // authenticated account instead of guessing the active server flow key.
 useEffect(()=>{
  // catalog is operator-only: never called in customer mode.
  if(!operator||!accountId){setCatalog([]);setActiveServerFlows([]);return;}
  let cancelled=false;
  void call({action:"catalog",accountId,flowKey}).then(r=>{
   if(cancelled)return;
   const actives=catalogActiveFlows(r);
   setCatalog(r.flows??[]);setActiveServerFlows(actives);
   setCatalogTruncated(r.truncated===true);
   // Same rule as the editor toggle: the local flow manages itself when it is a
   // server flow of this account; else the account's only active flow.
   const resolved=resolveServerFlowKey({localKey:flowKey,catalog:r.flows??[],activeFlows:actives});
   if(resolved!==flowKey){
    setManagedFlowKey(resolved);
    setLoaded(false);setVersions([]);setActivation(null);
   }
  }).catch(e=>{
   if(!cancelled)setNotice((en?"Unable to list published flows.":"تعذر عرض التدفقات المنشورة.")+codeSuffix(e,en));
  });
  return()=>{cancelled=true;};
 },[accountId,flowKey,call,en,operator]);

 // Read the immutable server revision without importing or writing to local storage.
 const previewRevision=async(revision:number)=>{
  if(!operator||!onPreviewRevision||busy||!accountId)return;
  setBusy(true);setNotice("");
  try{
   const r=await call({action:"read",accountId,flowKey:managedFlowKey,revision});
   if(!r.document||!onPreviewRevision(r.document))throw Error("Preview refused");
   onClose();
  }catch{
   setNotice(en?"Could not preview this revision; nothing was changed.":
    "تعذرت معاينة الإصدار؛ لم تتغير المسودة أو الرسائل المنشورة.");
  }finally{setBusy(false);}
 };

 const inspectReadiness=async(revision?:number)=>{
  if(!operator||!accountId||busy)return;
  setReadiness(null);setCheckedRevision(null);setBusy(true);setNotice("");
  try{
   const r=await call({action:"readiness",accountId,flowKey:managedFlowKey,...(revision?{revision}:{})});
   if(!r.readiness)throw Error("Missing readiness report");
   setReadiness(r.readiness);
   setCheckedRevision(r.candidateRevision??null);
   const examined=r.candidateRevision;
   if(typeof examined==="number"&&revision===examined)setReports(m=>({...m,[examined]:r.readiness!}));
  }catch(e){
   setNotice((en?"Unable to verify advanced flow configuration.":
    "تعذر التحقق من إعدادات التدفقات المتقدمة.")+codeSuffix(e,en));
  }finally{setBusy(false);}
 };

 const missingReadinessChecks=(report:Readiness)=>Object.entries(report.checks)
  .filter(([key,ready])=>ready!==true&&
   (key!=="scheduler"||readinessNeeds(report).scheduler)&&
   (key!=="buttons"||readinessNeeds(report).buttons)&&
   (key!=="internalActions"||readinessNeeds(report).internalActions)&&
   (key!=="media"||readinessNeeds(report).media));
 const copyReadiness=async()=>{
  if(!readiness)return;
  const missing=missingReadinessChecks(readiness).map(([key])=>key);
  const configured=readinessConfigured(readiness);
  // No token, account ID, customer identity, message or tenant information.
  const report={revision:checkedRevision,kind:readiness.candidateKind,configured,missing};
  // Additive: which flow/revision the server examined and why checks are missing
  // (flow key, revision numbers and reason codes only; absent on older servers).
  const examined=readinessCandidateSummary(readiness);
  if(examined)Object.assign(report,{flowKey:examined.flowKey,source:examined.source,found:examined.found,
   activeRevision:examined.activeRevision,engine:examined.engine,reasons:examined.reasons});
  try{
   await copyText(JSON.stringify(report,null,2));
   setNotice(en?"Readiness report copied.":"تم نسخ تقرير الجاهزية.");
  }catch{
   setNotice(en?"Could not copy the readiness report.":"تعذر نسخ تقرير الجاهزية.");
  }
 };

 const importRevision=async(revision:number)=>{
  if(!operator||!onImportRevision||busy||!accountId)return;
  if(!window.confirm(en
   ?"Import this published version as a NEW local copy, keeping your current flow?"
   :"استيراد الإصدار المنشور كنسخة محلية جديدة مع الحفاظ على التدفق المفتوح؟"))return;
  setBusy(true);setNotice("");
  try{
   const r=await call({action:"read",accountId,flowKey:managedFlowKey,revision});
   if(!r.document||!onImportRevision(r.document))throw Error("Import refused");
   onClose();
  }catch{
   setNotice(en?"Could not import; no existing flow was overwritten."
    :"تعذر الاستيراد؛ لم يتم استبدال أي تدفق موجود.");
  }finally{setBusy(false);}
 };

 const refresh=async(id:string,key:string=managedFlowKey)=>{
  if(!operator)return; // list is operator-only (customer publish shows the result notice only)
  const r=await call({action:"list",accountId:id,flowKey:key});
  setVersions(r.items??[]);
  setActivation(r.activation??null);
  setListTruncated(r.truncated===true);
  setLoaded(true);
 };
 const load=async()=>{
  if(!operator||!accountId||busy)return;
  setBusy(true);setNotice("");setLoaded(false);
  try{await refresh(accountId,managedFlowKey);}
  catch(e){setNotice((en?"Unable to load revisions.":"تعذر تحميل الإصدارات.")+codeSuffix(e,en));}
  finally{setBusy(false);}
 };
 const publishInFlight=useRef(false);
 const publish=async()=>{
  // Synchronous guard: a rapid second click must not send a second request.
  if(publishInFlight.current||!accountId||busy||!isEditingLocalFlow)return;
  // Steps no live engine runs are refused here too (the server refuses them with the same
  // reasons); nothing is confirmed, requested or saved.
  const unrunnable=unsupportedFindings(document,{includeReported:true});
  if(unrunnable.length>0){
   setNotice(en?"This flow has steps that cannot run yet. Fix the items in the check list, then publish again."
    :"لا يمكن نشر التدفق لأنه يحتوي على خطوات لا يدعمها التشغيل الفعلي: "+
      unrunnable.slice(0,3).map(findingSentence).join(" ؛ ")+(unrunnable.length>3?" (وخطوات أخرى)":""));
   return;
  }
  if(!window.confirm(en?PUBLISH_LIVE_TEXT.confirm.en:PUBLISH_LIVE_TEXT.confirm.ar))return;
  publishInFlight.current=true;
  setBusy(true);setNotice("");
  try{
   let result:PublishLiveResult;
   try{result=classifyPublishLive(await call({action:"publish_live",accountId,flowKey,document}));}
   catch{result={kind:"unexpected"};}
   // Customer text only: no codes, revisions or raw errors.
   setNotice(result.kind==="live"?(en?PUBLISH_LIVE_TEXT.live.en:PUBLISH_LIVE_TEXT.live.ar)
    :result.kind==="saved_not_live"?savedNotLiveText(result,en)
    :(en?PUBLISH_LIVE_TEXT.failed.en:PUBLISH_LIVE_TEXT.failed.ar));
   if(result.kind!=="unexpected"){try{await refresh(accountId,flowKey);}catch{/* result notice stands */}}
  }finally{publishInFlight.current=false;setBusy(false);}
 };
 const reasonText=(code:string)=>REASON_LABELS[code]?.[en?"en":"ar"]??
  readinessLabels[code as keyof ReadinessChecks]?.[en?"en":"ar"]??code;
 const change=async(action:"activate"|"rollback"|"deactivate",revision?:number)=>{
  if(!operator||!loaded||!accountId||busy)return;
  if(action==="deactivate"){
   if(!window.confirm((en?"Stop this automation?":"هل تريد إيقاف التدفق؟")+" ("+managedFlowKey+")"))return;
  }
  setBusy(true);setNotice("");
  try{
   if(action!=="deactivate"){
    // Exact revision only: re-read this flow's revisions and active state; a
    // missing/stale selection is refused (never another revision or flow).
    const loadedActive=activation?.is_active?activation.revision:null;
    const fresh=await call({action:"list",accountId,flowKey:managedFlowKey});
    const refusal=selectionRefusal({selected:revision,freshRevisions:listedRevisions(fresh.items),
     freshActive:listedActive(fresh.activation),loadedActive});
    if(refusal){
     if(refusal!=="already_active"){setVersions(fresh.items??[]);setActivation(fresh.activation??null);}
     setNotice(REFUSAL_TEXT[refusal][en?"en":"ar"]);return;
    }
    const row=classifyRevision({revision:revision!,activeRevision:loadedActive,report:reports[revision!],reportRevision:revision});
    if(!row.activatable){
     setNotice((en?"Revision v"+revision+" cannot be activated; nothing was changed: ":"لا يمكن تفعيل الإصدار v"+revision+"؛ لم يتم أي تغيير: ")+
      row.reasons.map(reasonText).join(", "));return;
    }
    if(!window.confirm((productionReady?"":(en?"Test-only activation; server approval is required.\n":"تفعيل تجريبي؛ يتطلب موافقة الخادم.\n"))+
     activationConfirmText(managedFlowKey,loadedActive,revision!)))return;
   }
   await call({action,accountId,flowKey:managedFlowKey,...(revision?{revision}:{})});
   await refresh(accountId,managedFlowKey);
   setNotice(en?"Server confirmed the change.":"أكد الخادم التغيير.");
  }catch(e){
   // Real server code (authorization, approval, readiness gates) stays visible.
   setNotice(activationErrorMessage(e,action==="deactivate"?"الإيقاف":action==="rollback"?"التحديث":"التفعيل",en));
  }
  finally{setBusy(false);}
 };
 // Customer emergency stop (owner action, server-scoped to the caller's own
 // tenant/account): exactly one deactivate for the selected account and the
 // LOCAL flow key (publish_live publishes under it). Plain feedback only; it
 // never claims the flow stopped without the server's confirmation.
 const stopInFlight=useRef(false);
 const stop=async()=>{
  if(stopInFlight.current||!accountId||busy)return;
  if(!window.confirm(en?STOP_TEXT.confirm.en:STOP_TEXT.confirm.ar))return;
  stopInFlight.current=true;
  setBusy(true);setNotice("");
  try{
   let result:StopResult;
   try{result=classifyStopReply(await call({action:"deactivate",accountId,flowKey}));}
   catch(e){result=classifyStopError(e);}
   setNotice(STOP_TEXT[result][en?"en":"ar"]);
  }finally{stopInFlight.current=false;setBusy(false);}
 };

 if(!operator){
  // Customer view: account by plain channel name, Publish and Stop. No revision
  // numbers, revision selection, activation/rollback, readiness or technical text.
  const channelName=(a:Account)=>{
   const base=a.platform==="instagram"?"Instagram":a.platform==="facebook"?"Facebook":a.platform==="whatsapp"?"WhatsApp":(en?"Channel":"قناة");
   const same=accounts.filter(x=>x.platform===a.platform);
   const name=accountDisplayName(a);
   return base+(same.length>1?" "+(same.indexOf(a)+1):"")+(name?" · "+name:"")+(a.is_active===false?(en?" (inactive)":" (غير نشط)"):"");
  };
  // Only the flow's own channel: the account is automatic; a picker only for several accounts of it.
  const choices=platformAccounts(accounts,triggerPlatform);
  // AI note follows the SELECTED account (server ai_enabled, read only); unknown = previous text.
  const aiNote=accounts.find(a=>a.id===accountId)?.ai_enabled===false?"off":"on";
  const channelLabel=triggerPlatform==="instagram"?"Instagram":triggerPlatform==="facebook"?"Messenger":triggerPlatform==="whatsapp"?"WhatsApp":null;
  return <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/70 p-3" dir={en?"ltr":"rtl"}>
   <section role="dialog" aria-modal="true" aria-label={en?"Publish flow":"نشر التدفق"} data-testid="flow-publish-panel"
    className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[#275443] bg-[#0B241C] text-white shadow-2xl">
    <header className="flex items-center justify-between border-b border-[#275443] p-4">
     <h2 className="font-bold">{en?"Publish flow":"نشر التدفق"}</h2>
     <button type="button" className={style} onClick={onClose} aria-label={en?"Close":"إغلاق"}>✕</button>
    </header>
    <div className="space-y-4 overflow-y-auto p-4 text-sm">
     <p className="text-xs leading-6 text-[#BED4C9]">{en
      ?"Publish the flow so it starts replying to messages. You can stop it at any time."
      :"انشر التدفق ليبدأ بالرد على الرسائل، ويمكنك إيقافه في أي وقت."}</p>
     {choices.length>1&&<label className="block space-y-1">
      <span>{en?"Channel account":"حساب القناة"}</span>
      <select data-testid="flow-publish-account" className={style+" w-full"} value={accountId} disabled={busy}
       onChange={e=>{setAccountId(e.target.value);setNotice("");}}>
       <option value="">{en?"Select an account":"اختر الحساب"}</option>
       {choices.map(a=><option key={a.id} value={a.id}>{channelName(a)}</option>)}
      </select>
     </label>}
     {choices.length===1&&<p data-testid="flow-publish-account-name" className="text-xs text-[#C9E8D9]">
      {(en?"Channel account: ":"حساب القناة: ")+channelName(choices[0])}</p>}
     {accountsLoaded&&choices.length===0&&<p data-testid="flow-publish-no-account" className="text-xs leading-6 text-[#F5D99C]">
      {accounts.length===0||!channelLabel
       ?(en?"No channel account is connected; connect one to publish.":"لا يوجد حساب قناة مرتبط؛ اربط حسابًا لتتمكن من النشر.")
       :(en?"No "+channelLabel+" account is connected for this flow; connect one to publish.":"لا يوجد حساب "+channelLabel+" مرتبط لهذا التدفق؛ اربط الحساب لتتمكن من النشر.")}
      {" "}<a href="#/dashboard?tab=channels" className="font-bold underline underline-offset-2">{en?"Open Channels":"فتح صفحة القنوات"}</a></p>}
     <div className="flex flex-wrap gap-2">
      <button type="button" className={style} disabled={!accountId||busy||!isEditingLocalFlow}
       data-testid="flow-publish" onClick={()=>void publish()}>{en?PUBLISH_LIVE_TEXT.button.en:PUBLISH_LIVE_TEXT.button.ar}</button>
      {choices.length>0&&<button type="button" className={style} disabled={!accountId||busy}
       data-testid="flow-stop" onClick={()=>void stop()}>{en?STOP_TEXT.button.en:STOP_TEXT.button.ar}</button>}
     </div>
     {notice&&<p role="status" className="rounded-lg border border-[#275443] p-3 text-xs">{notice}</p>}
     {/* Each flow is activated independently; a flow never switches the AI assistant on or off.
         Flow-only account (server ai_enabled === false): the assistant is off and flows own every reply. */}
     {aiNote==="off"
      ?<p data-testid="flow-chatbot-note" data-ai="off" className="text-xs leading-6 text-[#BED4C9]">{en
       ?AI_NOTE.off.en:AI_NOTE.off.ar}</p>
      :<p data-testid="flow-chatbot-note" data-ai="on" className="text-xs leading-6 text-[#BED4C9]"
       title={AI_NOTE.on.ar+" / "+AI_NOTE.on.en}>{en?AI_NOTE.on.en:AI_NOTE.on.ar}</p>}
    </div>
   </section>
  </div>;
 }

 return <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/70 p-3"
  dir={en?"ltr":"rtl"}>
  <section role="dialog" aria-modal="true" aria-label={en?"Flow publications":"الإصدارات المنشورة"}
   className="flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#275443] bg-[#0B241C] text-white shadow-2xl">
   <header className="flex items-center justify-between border-b border-[#275443] p-4">
    <h2 className="font-bold">{en?"Publish and revisions":"نشر وإدارة إصدارات التدفق"}</h2>
    <button type="button" className={style} onClick={onClose}
     aria-label={en?"Close":"إغلاق"}>✕</button>
   </header>
   <div className="space-y-4 overflow-y-auto p-4 text-sm">
    <p className="text-xs leading-6 text-[#BED4C9]">{en
     ?"Publishing an immutable revision does not enable messaging. Activating real automation requires explicit server and operator approval."
     :"نشر إصدار لا يفعّل الرسائل. تفعيل الأتمتة الفعلية يحتاج موافقة الخادم ومسؤول النظام."}</p>
    <label className="block space-y-1">
     <span>{en?"Channel account":"حساب القناة"}</span>
     <select className={style+" w-full"} value={accountId} disabled={busy}
      onChange={e=>{resetSelection();setAccountId(e.target.value);setManagedFlowKey(flowKey);setCatalog([]);setActiveServerFlows([]);setCatalogTruncated(false);setLoaded(false);setVersions([]);setActivation(null);setReadiness(null);setCheckedRevision(null);setNotice("");}}>
      <option value="">{en?"Select an account":"اختر الحساب"}</option>
      {accounts.map(a=><option key={a.id} value={a.id}>
       {a.platform+" · "+a.id.slice(0,8)+(a.is_active?"":" (غير نشط)")}
      </option>)}
     </select>
    </label>
    {accountId&&<label className="block space-y-1">
     <span>{en?"Published flow":"إدارة التدفقات المنشورة للحساب"}</span>
     <select className={style+" w-full"} value={managedFlowKey} disabled={busy}
      onChange={e=>{resetSelection();setManagedFlowKey(e.target.value);setLoaded(false);
       setVersions([]);setActivation(null);setReadiness(null);setCheckedRevision(null);setNotice("");}}>
      <option value={flowKey}>{(en?"Current local flow":"التدفق المحلي المفتوح")+
       (activeRevisionOf(activeServerFlows,flowKey)!==null?(en?" · Active v":" · نشط v")+activeRevisionOf(activeServerFlows,flowKey):"")}</option>
      {catalog.filter(item=>item.flowKey!==flowKey).map(item=>{
       // Each flow shows ITS OWN active revision (independent of the others).
       const live=activeRevisionOf(activeServerFlows,item.flowKey);
       return <option key={item.flowKey} value={item.flowKey}>
       {item.flowKey+" · "+(live!==null
        ?(en?"Active v"+live+" · Latest v"+item.latestRevision:
          "نشط v"+live+" · أحدث v"+item.latestRevision)
        :(en?"Latest v":"أحدث v")+item.latestRevision)}
      </option>;})}
     </select>
     {catalogTruncated&&<p className="text-xs text-[#E5B54B]">{en
      ?"Older flows may be omitted after 500 revisions."
      :"قد لا تظهر التدفقات الأقدم من أول 500 إصدار."}</p>}
     {!isEditingLocalFlow&&<p className="text-xs text-[#BED4C9]">{en
      ?"Managing a server flow: view, stop or import a revision. Publishing local edits to another flow is disabled."
      :"إدارة تدفق منشور: يمكنك عرض الإصدارات أو إيقافه أو استيراد نسخة، ولا يمكن نشر مسودة محلية مختلفة عليه مباشرة."}</p>}
    </label>}
    {accountId&&activeServerFlows.length>0&&<div data-testid="flow-active-server-status"
     role="status" className="rounded-lg border border-[#3DD189]/50 bg-[#14392C] p-3">
      <strong>{activeServerFlows.length>1
       ?(en?"Active published automations (each runs independently)":"التدفقات المنشورة النشطة (كل تدفق يعمل باستقلال)")
       :(en?"Active published automation":"التدفق المنشور النشط")}</strong>
      {activeServerFlows.map(activeServerFlow=><p key={activeServerFlow.flow_key}
       data-testid="flow-active-server-item" className="mt-1 break-all text-xs text-[#C9E8D9]">
       {activeServerFlow.flow_key+" · v"+activeServerFlow.revision}
      </p>)}
      <p className="mt-1 text-xs text-[#BED4C9]">{en
       ?"Select a flow and Load revisions to inspect or stop it. Other active flows are not affected. The AI chatbot keeps answering messages no active flow handles."
       :"اختر التدفق واضغط «عرض الإصدارات» لفحصه أو إيقافه، دون التأثير على التدفقات النشطة الأخرى. يستمر المساعد الذكي في الرد على الرسائل التي لا يتولاها تدفق نشط."}</p>
    </div>}
    <div className="flex flex-wrap gap-2">
     <button type="button" data-testid="flow-readiness-check"
      className={style} disabled={!accountId||busy}
      onClick={()=>void inspectReadiness()}>
      {en?"Check advanced readiness":"فحص جاهزية التدفقات المتقدمة"}
     </button>
     <button type="button" className={style} disabled={!accountId||busy}
      onClick={()=>void load()}>{en?"Load revisions":"عرض الإصدارات"}</button>
     <button type="button" className={style} disabled={!accountId||busy||!isEditingLocalFlow}
      data-testid="flow-publish" onClick={()=>void publish()}>{en?PUBLISH_LIVE_TEXT.button.en:PUBLISH_LIVE_TEXT.button.ar}</button>
     {activation?.is_active&&<button type="button" className={style}
      disabled={busy||!loaded} onClick={()=>void change("deactivate")}>
      {en?"Stop automation":"إيقاف التدفق"}</button>}
    </div>
    {readiness&&<div data-testid="flow-readiness-report" role="status"
     className="rounded-lg border border-[#275443] bg-[#0F2E24] p-3 text-xs">
      <p className="font-semibold">{en?"Advanced configuration check":"فحص إعدادات التدفقات المتقدمة"}{checkedRevision?" · v"+checkedRevision:""}</p>
      {readiness.candidateKind==="buttons"&&<p className="mt-2">
       {en?"Interactive buttons: ":"الأزرار التفاعلية: "}
       {readiness.buttonsConfigured?(en?"Configured":"الإعدادات مكتملة"):(en?"Not configured":"الإعدادات غير مكتملة")}</p>}
      {readiness.candidateKind==="delay"&&<p className="mt-2">
       {en?"Delayed messages: ":"الرسائل المؤجلة: "}
       {readiness.delayConfigured?(en?"Configured":"الإعدادات مكتملة"):(en?"Not configured":"الإعدادات غير مكتملة")}</p>}
      {readiness.candidateKind==="text"&&<p className="mt-2">
       {en?"Text / data-collection flow: ":"تدفق نصي / جمع بيانات: "}
       {readinessConfigured(readiness)?(en?"Configured":"الإعدادات مكتملة"):(en?"Not configured":"الإعدادات غير مكتملة")}</p>}
      {readiness.candidateKind==="mixed"&&<p className="mt-2">
       {en?"Mixed flow (buttons and delay): ":"تدفق مختلط (أزرار وتأخير): "}
       {readinessConfigured(readiness)?(en?"Configured":"الإعدادات مكتملة"):(en?"Not configured":"الإعدادات غير مكتملة")}</p>}
      {readiness.candidateKind==="comment"&&<p className="mt-2">
       {en?"Comment flow: ":"تدفق تعليقات: "}
       {readinessConfigured(readiness)?(en?"Configured":"الإعدادات مكتملة"):(en?"Not configured":"الإعدادات غير مكتملة")}</p>}
      {readiness.commentTrigger&&<div data-testid="flow-readiness-comment-trigger"
       data-status={readiness.commentTrigger.status}
       className={"mt-2 "+(readiness.commentTrigger.status==="supported"?"text-[#C9E8D9]":"text-[#F5D99C]")}>
       <p>{(serverText(readiness.commentTrigger.label,en)??"")+": "}
        <strong data-testid="flow-readiness-comment-status">{serverText(readiness.commentTrigger.statusLabel,en)}</strong></p>
       {serverText(readiness.commentTrigger.detail,en)&&<p className="mt-1">{serverText(readiness.commentTrigger.detail,en)}</p>}
      </div>}
      {(()=>{const c=readinessCandidateSummary(readiness);return c&&<p data-testid="flow-readiness-candidate"
       data-source={c.source} className="mt-2 break-all text-[#C9E8D9]">
       {(en?"Flow ":"التدفق ")+c.flowKey+" · "+(c.source==="none"?(en?"no revision examined":"لم يُفحص أي إصدار"):
        (en?"examined v":"الإصدار المفحوص v")+c.revision+(c.source==="requested"?(en?" (selected)":" (المحدد)"):(en?" (active)":" (النشط)")))+
        " · "+(c.activeRevision!==null?(en?"active v":"النشط v")+c.activeRevision:(en?"no active revision":"لا يوجد إصدار نشط"))}</p>;})()}
      {readinessCandidateSummary(readiness)?.source==="none"&&<p data-testid="flow-readiness-no-candidate" className="mt-2 text-[#F5D99C]">
       {en?"This flow has no active revision and no revision was selected, so no document was checked. Press Load revisions, then Check readiness on the exact revision.":
        "لا يوجد إصدار نشط لهذا التدفق ولم يُحدَّد إصدار، لذلك لم يُفحص أي مستند. اضغط «عرض الإصدارات» ثم «فحص جاهزية الإصدار» على الإصدار المطلوب."}</p>}
      {readinessCandidateSummary(readiness)?.reasons.supportedCandidate==="revision_not_found"&&<p className="mt-2 text-[#F5D99C]">
       {en?"The selected revision was not found for this flow and account; nothing was checked.":
        "الإصدار المحدد غير موجود لهذا التدفق والحساب؛ لم يُفحص شيء."}</p>}
      {readinessCandidateSummary(readiness)?.engine==="v2"&&<p data-testid="flow-readiness-v2" className="mt-2 text-[#C9E8D9]">
       {en?"This revision runs on the simple (V2) engine; the advanced (buttons/delay) checks do not apply to it.":
        "هذا الإصدار يعمل على المحرك البسيط (V2)؛ فحوص التدفقات المتقدمة (الأزرار/التأخير) لا تنطبق عليه."}</p>}
      {readiness.candidateKind==="unsupported"&&!readiness.commentTrigger&&
       (readinessCandidateSummary(readiness)?.found??true)&&readinessCandidateSummary(readiness)?.engine!=="v2"&&<p className="mt-2 text-[#F5D99C]">
       {en?"This revision is not an advanced buttons or delay candidate.":
        "هذا الإصدار ليس تدفق أزرار أو تأخير مدعومًا."}</p>}
      {readiness.needsInternalActions===true&&<p data-testid="flow-readiness-internal-actions"
       className={"mt-2 "+(readiness.checks.internalActions===true?"text-[#C9E8D9]":"text-[#F5D99C]")}>
       {readiness.checks.internalActions===true
        ?(en?"Internal actions (tag, untag, notify, handoff): feature enabled.":
          "الإجراءات الداخلية (وسم، إزالة وسم، إشعار، تحويل لموظف): الميزة مفعّلة.")
        :(en?"This flow contains internal actions (tag, untag, notify, handoff). They are NOT executed until the internal-actions feature is enabled on the server, and the flow is not ready.":
          "يحتوي هذا التدفق على إجراءات داخلية (وسم، إزالة وسم، إشعار، تحويل لموظف). لن تُنفَّذ هذه الإجراءات ما لم تُفعَّل ميزة الإجراءات الداخلية على الخادم، والتدفق غير جاهز حتى ذلك.")}</p>}
      <p className="mt-2 text-[#BED4C9]">{en
       ?"This verifies configuration only. It does not send messages, change live revisions, or prove delivery."
       :"هذا فحص للإعدادات فقط؛ لا يرسل رسائل أو يغيّر الإصدار المنشور، ولا يثبت وصول الرسائل."}</p>
      {missingReadinessChecks(readiness)
       .map(([key])=><p key={key} className="mt-1 text-[#F5D99C]">
        {"• "+(serverText(readiness.checkLabels?.[key],en)??readinessLabels[key as keyof ReadinessChecks]?.[en?"en":"ar"]??key)}
       </p>)}
      <button type="button" className={style+" mt-3"}
       data-testid="flow-copy-readiness" onClick={()=>void copyReadiness()}>
       {en?"Copy safe readiness report":"نسخ تقرير الجاهزية بدون معلومات سرية"}
      </button>
     </div>}
    {notice&&<p role="status" className="rounded-lg border border-[#275443] p-3 text-xs">{notice}</p>}
    {loaded&&isEditingLocalFlow&&<div data-testid="revision-draft" data-status="draft"
     className="rounded-lg border border-dashed border-[#275443] p-3 text-xs text-[#BED4C9]">
     <strong>{en?"Local draft":"المسودة المحلية"}</strong>{" · "+STATUS_LABELS.draft[en?"en":"ar"]}</div>}
    {loaded&&<div className="space-y-2">
     <p className="text-xs text-[#BED4C9]">{activation?.is_active
      ?(en?"Active revision: ":"الإصدار النشط: ")+activation.revision
      :(en?"Activation OFF":"التفعيل معطّل")}</p>
     {versions.map(v=><div key={v.revision}
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#275443] p-3">
      {(()=>{const row=classifyRevision({revision:v.revision,activeRevision:activation?.is_active?activation.revision:null,
        report:reports[v.revision],reportRevision:v.revision});
       return <div><strong>{(en?"Revision ":"الإصدار ")+v.revision}</strong>
       <p className="text-xs text-[#A8BDB2]">{v.created_at}</p>
       <p data-testid={"revision-status-"+v.revision} data-status={row.status}
        className={"text-xs "+(row.status==="active"||row.status==="candidate"?"text-[#C9E8D9]":row.status==="unchecked"?"text-[#BED4C9]":"text-[#F5D99C]")}>
        {STATUS_LABELS[row.status][en?"en":"ar"]+(selectedRevision===v.revision?(en?" · selected":" · محدد"):"")}</p>
       {row.reasons.length>0&&<p data-testid={"revision-reasons-"+v.revision} className="text-xs text-[#F5D99C]">
        {row.reasons.map(reasonText).join(" · ")}</p>}</div>;})()}
      <button type="button" data-testid={"select-published-revision-"+v.revision} aria-pressed={selectedRevision===v.revision}
       className={style} disabled={busy} onClick={()=>{setSelectedRevision(v.revision);void inspectReadiness(v.revision);}}>
       {en?"Select":"اختيار"}</button>
      <button type="button" data-testid={"readiness-published-revision-"+v.revision}
       className={style} disabled={busy} onClick={()=>void inspectReadiness(v.revision)}>
       {en?"Check readiness":"فحص جاهزية الإصدار"}
      </button>
      {onPreviewRevision&&<button type="button" className={style}
       data-testid={"preview-published-revision-"+v.revision}
       disabled={busy} onClick={()=>void previewRevision(v.revision)}>
       {en?"Preview without changing live flow":"معاينة دون تغيير التدفق المنشور"}</button>}
      {onImportRevision&&<button type="button" className={style}
       disabled={busy} onClick={()=>void importRevision(v.revision)}>
       {en?"Import as local copy":"استيراد كنسخة محلية"}</button>}
      {showActivationControls&&<button type="button" className={style}
       disabled={busy||(activation?.is_active===true&&activation.revision===v.revision)}
       onClick={()=>void change(activation?.is_active?"rollback":"activate",v.revision)}>
       {activation?.is_active?(en?"Rollback here":"الرجوع لهذا الإصدار"):
        (productionReady?(en?"Activate live":"تفعيل فعلي"):(en?"Activate test":"تفعيل تجريبي"))}</button>}
     </div>)}
     {listTruncated&&<p data-testid="revision-list-truncated" className="text-xs text-[#E5B54B]">{en
      ?"Only the newest 100 revisions are listed.":"تُعرض أحدث 100 إصدار فقط."}</p>}
     {!versions.length&&<p className="text-xs">{en?"No revisions yet.":"لا توجد إصدارات منشورة."}</p>}
    </div>}
   </div>
  </section>
 </div>;
}
