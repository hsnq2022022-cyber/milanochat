import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { Plus, Trash2, Check, Copy, AlertTriangle, Sparkles, ChevronDown, ChevronUp } from "lucide-react";
import { isRuntimeTriggerMode, unsupportedText } from "./runtimeSupport";
import { LABELS, PUBLIC_REPLY_MAX, makeNode, outputs, canConnect, edgeFor, PLATFORM_LABELS, TRIGGER_OPTIONS, conversationStartScopeProblem, isMessageScope } from "./model";
import ButtonActionEditor from "./ButtonActionEditor";
import MessageBlocksEditor from "./MessageBlocksEditor";
import GalleryEditor from "./GalleryEditor";
import { isGalleryQuestion } from "./galleryQuestion";
import TriggerKeywordsEditor from "./TriggerKeywordsEditor";
import PostPicker from "./PostPicker";
import {KEYWORD_RULES_AR} from "./postPickerHelpers";
import type { FlowData, FlowNode, Choice, Platform } from "./model";
import { useFlowStore } from "./store";
import { safeDeleteNode } from "./safeDelete";
import { cardSize, findOpenPosition } from "./layout";
import { flowText, flowKindLabel } from "./uiLocale";
import type { FlowLanguage } from "./uiLocale";
import { SKIN_COLOR, SKIN_ICON } from "./skin";
import { SHEET_FULL, SHEET_HALF, useBottomSheet, useCompactViewport } from "./useBottomSheet";
import { uuid } from "../lib/uuid.ts";

const input="w-full rounded-xl border border-[#275443] bg-[#0F2E24] px-3 py-2.5 text-sm text-white outline-none focus:border-[#3DD189]";
const btn="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-[#275443] px-3 py-2 text-xs hover:bg-[#173D30]";
const section="mb-2 mt-4 block text-xs font-semibold text-[#B8D0C3]";
const units={seconds:"ثانية",minutes:"دقيقة",hours:"ساعة",days:"يوم"};
const operators={contains:"يحتوي",equals:"يساوي",not_equals:"لا يساوي",exists:"موجود"};
const actions={tag:"إضافة وسم",untag:"حذف وسم",set_field:"تعيين متغير",handoff:"تحويل إلى موظف",notify:"إشعار المسؤول",ai:"AI Step تجريبية"};
const modes={buttons:"أزرار سريعة",text:"نص",email:"بريد إلكتروني",phone:"هاتف",number:"رقم"};

export default function NodeEditor({node,onClose,language="ar",capabilityNotice=null,operatorDiagnostic=null}:{node:FlowNode|null;onClose:()=>void;language?:FlowLanguage;
  /** Plain-language reason this block is not available for the account (capabilityReasons.ts), null = none/unknown. */
  capabilityNotice?:string|null;
  /** Operator/dev-only requirement name for a locked step (never passed for customers). */
  operatorDiagnostic?:string|null}){
  const store=useFlowStore();
  const [status,setStatus]=useState("");
  const [collapsed,setCollapsed]=useState(false);
  const t=(key:Parameters<typeof flowText>[0])=>flowText(key,language);
  const compact=useCompactViewport();
  // Return keyboard focus to the step's card when the panel closes from inside it.
  const closePanel=()=>{
    const id=node?.id,inside=!!document.activeElement?.closest("[data-testid='step-settings-panel']");
    onClose();
    // Graph node, or the step-list card (StepListView) when the list view is shown.
    if(id&&inside)window.requestAnimationFrame(()=>(document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`)??
      document.querySelector<HTMLElement>(`[data-step-card="${CSS.escape(id)}"]`))?.focus({preventScroll:true}));
  };
  const sheet=useBottomSheet({enabled:compact&&!collapsed,onClose:closePanel});
  useEffect(()=>{if(!node)return;const dismiss=(e:KeyboardEvent)=>{if(e.key==="Escape"){e.stopPropagation();closePanel();}};window.addEventListener("keydown",dismiss);return()=>window.removeEventListener("keydown",dismiss);},[node?.id,onClose]);
  if(!node)return <aside dir={language==="ar"?"rtl":"ltr"} className="flex w-[min(40vw,370px)] min-w-[210px] shrink-0 flex-col border-r border-[#173D30] bg-[#0B241C] p-5 text-[#8B9E96]"><h2 className="font-semibold text-white">{t("panel")}</h2><p className="mt-3 text-sm">{t("noNode")}</p></aside>;
  const d=node.data;
  const edit=(part:Partial<FlowData>)=>store.changeNode(node.id,part);
  // Trigger edit that also drops `messageScope` (key removed, never undefined/"") unless the
  // resulting mode is "message" or the caller explicitly sets/removes it.
  const editTrigger=(part:Partial<FlowData>,scope?:"keep"|"remove"|string)=>{
    const current=useFlowStore.getState().doc;
    const mode=(part.triggerMode??d.triggerMode) as FlowData["triggerMode"];
    store.replace({...current,nodes:current.nodes.map(n=>{
      if(n.id!==node.id)return n;
      const data={...n.data,...part};
      if(scope==="remove"||mode!=="message")delete data.messageScope;
      else if(isMessageScope(scope))data.messageScope=scope;
      return {...n,data};
    })});
  };
  const saveOptions=(options:Choice[])=>{
    const validIds=new Set(options.map(c=>c.id));
    store.replace({...store.doc,nodes:store.doc.nodes.map(n=>n.id===node.id?{...n,data:{...n.data,options}}:n),
      edges:store.doc.edges.filter(e=>e.source!==node.id||e.sourceHandle==="next"||validIds.has(e.sourceHandle||""))});
  };
  const setQuestionRoute=(port:"valid",target:string)=>{
    const current=useFlowStore.getState().doc;
    const edges=current.edges.filter(e=>e.source!==node?.id||e.sourceHandle!==port);
    if(!target){store.replace({...current,edges});return;}
    const connection={source:node!.id,sourceHandle:port,target,targetHandle:"in"};
    if(!canConnect(connection,{...current,edges})){
      setStatus("تعذر توصيل مسار الإجابة: الخطوة غير صالحة.");return;
    }
    store.replace({...current,edges:[...edges,edgeFor(connection,"التالي")]});
    setStatus("");
  };
  const addOption=()=>{
    if(d.options.length>=10)return;
    saveOptions([...d.options,{id:uuid(),label:d.kind==="randomizer"?"فرع "+(d.options.length+1):"زر جديد",weight:d.kind==="randomizer"?0:undefined}]);
  };
  const duplicate=()=>{if(store.doc.nodes.length>=100)return;const preferred={x:node.position.x+cardSize(node).width+80,y:node.position.y+80};const n=makeNode(d.kind,preferred,{...d,options:d.options.map(o=>({...o,id:uuid()})),title:d.title+" (نسخة)"});store.addNode({...n,position:findOpenPosition(store.doc.nodes,n,preferred)});};
  const remove=()=>{
    const res=safeDeleteNode(store.doc,node.id);
    if(!res.ok){setStatus(res.message[language]);return;}
    store.replace(res.doc);
    setStatus("");
    onClose();
  };

  const KindIcon=SKIN_ICON[d.kind];
  return <aside ref={sheet.sheetRef} dir={language==="ar"?"rtl":"ltr"} data-testid="step-settings-panel" role="complementary" aria-label={t("stepProps")}
    data-kind={d.kind} data-snap={compact&&!collapsed?sheet.snap:undefined}
    style={{"--c":SKIN_COLOR[d.kind],"--fs-sheet-h":(sheet.snap==="full"?SHEET_FULL:SHEET_HALF)*100+"dvh"} as CSSProperties}
    className={"fs-inspector fixed inset-x-0 bottom-0 z-40 flex w-full shrink-0 flex-col overflow-hidden text-white md:relative md:inset-auto md:z-20 md:max-h-none md:w-[min(40vw,385px)] "+(collapsed?"is-collapsed max-h-20 md:w-[240px]":"max-h-[min(92dvh,100%)] md:max-h-none")}>
    {compact&&!collapsed&&<div className="fs-sheet-grab" {...sheet.handlers}>
      <button type="button" data-sheet-handle data-testid="step-sheet-handle" className="fs-sheet-handle"
        aria-label={sheet.snap==="full"?t("sheetShrink"):t("sheetExpand")} aria-expanded={sheet.snap==="full"}
        onClick={sheet.onHandleClick}><span aria-hidden="true"/></button>
    </div>}
    <div className="fs-insp-head sticky top-0 flex items-center justify-between gap-2" {...sheet.handlers}>
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="fs-node-ico" aria-hidden="true"><KindIcon size={19}/></span>
        <div className="min-w-0"><p className="fs-insp-cap">{t("stepProps")}</p><h2 className="fs-insp-title">{flowKindLabel(d.kind,language,LABELS[d.kind])}</h2></div>
      </div>
      <div className="flex items-center gap-1.5">
        <button type="button" aria-label={collapsed?t("expandStep"):t("collapseStep")} aria-expanded={!collapsed} className={btn} onClick={()=>setCollapsed(v=>!v)}>
          {collapsed?<ChevronDown size={16}/>:<ChevronUp size={16}/>} <span className="max-[380px]:sr-only">{collapsed?(language==="ar"?"إظهار":"Show"):(language==="ar"?"طي":"Collapse")}</span>
        </button>
        <button type="button" aria-label={t("close")} className={btn} onClick={closePanel}>{t("closeLabel")}</button>
      </div>
    </div>
    {!collapsed&&<div className="fs-insp-body min-h-0 flex-1 overflow-y-auto px-4 pb-6">
      {capabilityNotice&&<p role="note" data-testid="step-capability-notice"
        className="mt-3 rounded-lg border border-[#E5B54B]/60 bg-[#3A2F12] p-3 text-xs leading-6 text-[#F5D99C]">
        <strong>{language==="ar"?"سبب القفل: ":"Why it is locked: "}</strong>{capabilityNotice}</p>}
      {capabilityNotice&&operatorDiagnostic&&<p role="note" data-testid="step-operator-diagnostic" dir="ltr"
        className="mt-2 rounded-lg border border-[#6B7A99]/60 bg-[#1B2233] p-2 text-[11px] leading-5 text-[#B9C4DD]">Operator: {operatorDiagnostic}</p>}
      {d.kind!=="trigger"&&<><label className={section}>{t("title")}</label><input className={input} value={d.title} maxLength={90} onChange={e=>edit({title:e.target.value})}/></>}
      {d.kind==="trigger"&&<>
        <label className={section}>{t("channel")}</label>
        <select className={input} aria-label="قناة بدء الأتمتة" value={d.platform} onChange={e=>{
          const platform=e.target.value as Platform;
          const first=TRIGGER_OPTIONS[platform][0].id;
          editTrigger({platform,triggerMode:first});
        }}>
          {Object.entries(PLATFORM_LABELS).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select>
        <label className={section}>{t("event")}</label>
        <select className={input} aria-label={t("event")} value={d.triggerMode} onChange={e=>editTrigger({triggerMode:e.target.value as FlowData["triggerMode"]})}>
          {TRIGGER_OPTIONS[d.platform].map(event=>{const ok=isRuntimeTriggerMode(event.id);return <option key={event.id} value={event.id} disabled={!ok}>{event.label+(ok?"":" — غير مدعوم بعد")}</option>;})}
        </select>
        {!isRuntimeTriggerMode(d.triggerMode)&&<p data-testid="trigger-unsupported-note" className="mt-1 text-xs text-[#F5D99C]">{unsupportedText("trigger_not_supported")}</p>}
        {d.triggerMode==="comment"?<CommentTriggerForm d={d} edit={edit} t={t} nodeId={node.id}/>
          :<TriggerKeywordsEditor key={node.id+":"+d.triggerMode} mode={d.triggerMode} value={d.keywords} onChange={keywords=>edit({keywords})}/>}
        {d.triggerMode==="message"&&<>
          <label className={section} htmlFor={"msg-scope-"+node.id}>متى يعمل هذا المشغّل؟</label>
          <select id={"msg-scope-"+node.id} data-testid="trigger-message-scope" dir="rtl" className={input+" transition-colors"}
            value={isMessageScope(d.messageScope)?d.messageScope:""} onChange={e=>editTrigger({},e.target.value||"remove")}>
            <option value="">غير محدد (يُعامل ككل رسالة)</option>
            <option value="every_message">كل رسالة</option>
            <option value="conversation_start">بداية المحادثة فقط</option>
          </select>
          {d.messageScope==="conversation_start"&&<div data-testid="trigger-message-scope-note" role="note" className="mt-2 flex gap-2 rounded-xl border border-[#E5B54B]/40 bg-[#E5B54B]/10 p-3 text-xs leading-5 text-[#E5B54B]">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true"/>
            <div className="min-w-0">
              <p>يعمل مع أول رسالة خاصة فقط؛ التعليقات لا تُحتسب، ولا يبدأ بانتظار</p>
              {conversationStartScopeProblem(store.doc)&&<p data-testid="trigger-message-scope-delay-warning" className="mt-1 font-semibold">أول خطوة بعد البداية هي انتظار، وسيرفض الخادم نشر هذا التدفق. ضع رسالة فورية أولًا، ثم أضف الانتظار بعدها.</p>}
            </div>
          </div>}
        </>}
        {d.triggerMode==="keyword"&&<>
          {/* Keyword match mode (stored in the trigger's operator; legacy values = contains). */}
          <label className={section} htmlFor={"kw-mode-"+node.id}>{language==="en"?"Keyword matching":"طريقة مطابقة الكلمات"}</label>
          <select id={"kw-mode-"+node.id} data-testid="trigger-keyword-match-mode" className={input}
            value={d.operator==="exact"?"exact":"contains"} onChange={e=>edit({operator:e.target.value==="exact"?"exact":"contains"})}>
            <option value="contains">{language==="en"?"Contains the word / يحتوي الكلمة":"يحتوي الكلمة / Contains the word"}</option>
            <option value="exact">{language==="en"?"Exact match / مطابقة تامة":"مطابقة تامة / Exact"}</option>
          </select>
          <p className="mt-1 text-[11px] leading-5 text-[#8B9E96]">{d.operator==="exact"
            ?(language==="en"?"The whole message must equal one keyword or phrase.":"يجب أن تساوي الرسالة كاملةً إحدى الكلمات أو العبارات.")
            :(language==="en"?"Matches the whole word or phrase anywhere in the message, never part of a longer word. Add other word forms as extra keywords.":"تطابق الكلمة أو العبارة كاملةً في أي موضع من الرسالة، وليس جزءًا من كلمة أخرى. أضف صيغ الكلمة الأخرى (مثل «ال») ككلمات إضافية.")}</p>
        </>}
        <p className="mt-2 text-[11px] leading-5 text-[#E5B54B]">هذه إعدادات التدفق فقط. اختيار WhatsApp أو Instagram أو Messenger لا يُنشئ ربط حساب جديدًا، ولا يمنح صلاحيات Meta تلقائيًا. الأحداث المسموح بها فعليًا تعتمد على القناة وحالة ربطها.</p>
        {d.platform!=="instagram"&&<p className="mt-2 text-[11px] leading-5 text-[#E5B54B]">{t("multichannelNote")}</p>}
      </>}
      {["message","question"].includes(d.kind)&&<>
        {d.kind==="question"&&<>
          <label className={section}>{t("answer")}</label>
          <select className={input} aria-label={t("answer")} value={d.inputMode} disabled={isGalleryQuestion(d)} onChange={e=>{
            const inputMode=e.target.value as FlowData["inputMode"];
            const current=useFlowStore.getState().doc;
            const allowed=inputMode==="buttons"?new Set(d.options.map(o=>o.id)):new Set(["valid","invalid"]);
            store.replace({...current,nodes:current.nodes.map(n=>n.id===node.id?{...n,data:{...n.data,inputMode}}:n),
              edges:current.edges.filter(edge=>edge.source!==node.id||allowed.has(edge.sourceHandle||""))});
          }}>
            {Object.entries(modes).map(([v,label])=><option key={v} value={v}>{label}</option>)}
          </select>
          <label className={section}>اسم الحقل الذي يستقبل الإجابة</label>
          <input className={input} value={d.inputField} maxLength={100} onChange={e=>edit({inputField:e.target.value})}/>
          {d.inputMode!=="buttons"&&<section className="mt-4 rounded-xl border border-[#275443] bg-[#061A14]/60 p-3" data-testid="question-text-routes">
            <p className="mb-2 text-xs font-semibold text-[#B8D0C3]">بعد استلام إجابة صحيحة</p>
            <label className="mb-2 block text-xs">الخطوة التالية (اختياري)</label>
            <select className={input} aria-label={t("next")}
              value={store.doc.edges.find(e=>e.source===node.id&&e.sourceHandle==="valid")?.target||""}
              onChange={e=>setQuestionRoute("valid",e.target.value)}>
              <option value="">إنهاء التدفق بعد حفظ الإجابة</option>
              {store.doc.nodes.filter(n=>n.id!==node.id&&n.data.kind!=="trigger").map(n=>
                <option key={n.id} value={n.id}>{n.data.title}</option>)}
            </select>
            <p className="mt-2 text-[11px] leading-5 text-[#8B9E96]">عند إدخال بريد أو هاتف أو رقم غير صحيح، سيُطلب من العميل تصحيحه تلقائيًا، دون الحاجة لمسار منفصل.</p>
          </section>}
        </>}
        {d.kind==="question"&&d.inputMode==="buttons"&&<GalleryEditor node={node} language={language}/>}
        {!(d.kind==="question"&&isGalleryQuestion(d))&&<MessageBlocksEditor node={node}/>}
        {(d.kind==="message"||d.inputMode==="buttons")&&<ButtonActionEditor node={node}/>}
      </>}
      {d.kind==="condition"&&<>
        <label className={section}>الحقل</label><input className={input} value={d.conditionField} onChange={e=>edit({conditionField:e.target.value})} placeholder="message"/>
        <label className={section}>المقارنة</label><select className={input} value={d.operator} onChange={e=>edit({operator:e.target.value as FlowData["operator"]})}>{Object.entries(operators).map(([v,t])=><option value={v} key={v}>{t}</option>)}</select>
        <label className={section}>القيمة</label><input className={input} value={d.conditionValue} onChange={e=>edit({conditionValue:e.target.value})}/>
      </>}
      {d.kind==="delay"&&<>
        <label className={section}>مدة الانتظار</label>
        <div className="flex gap-2"><input type="number" min={1} className={input} value={d.delayValue} onChange={e=>edit({delayValue:Math.min(365,Math.max(1,Number(e.target.value)||1))})}/>
          <select className={input} value={d.delayUnit} onChange={e=>edit({delayUnit:e.target.value as FlowData["delayUnit"]})}>{Object.entries(units).map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></div>
        <p className="mt-3 flex gap-2 rounded-xl border border-[#E5B54B]/40 bg-[#E5B54B]/10 p-3 text-xs text-[#E5B54B]"><AlertTriangle size={18} className="shrink-0"/>الانتظار لا يتجاوز نافذة مراسلة Meta المسموح بها. المحاكاة تتجاوز الوقت، ولا تُرسل أي رسائل فعلية.</p>
      </>}
      {d.kind==="action"&&<>
        <label className={section}>نوع الإجراء</label><select className={input} value={d.actionType} onChange={e=>edit({actionType:e.target.value as FlowData["actionType"]})}>{Object.entries(actions).map(([v,t])=><option key={v} value={v}>{t}</option>)}</select>
        {d.actionType==="ai"&&<>
          <div data-testid="ai-node-note" className="mt-3 flex gap-2 rounded-xl border border-[#173D30] bg-[#0F2E24] p-3 text-sm leading-6 text-[#8B9E96]">
            <Sparkles size={18} className="mt-0.5 shrink-0 text-[#3DD189]" aria-hidden="true"/>
            <div className="min-w-0">
              <p>سيُنشئ الذكاء الاصطناعي الرد تلقائيًا من قاعدة المعرفة ورسالة النظام وآخر رسالة من العميل — لا حاجة لكتابة نص هنا.</p>
              <p className="mt-1 text-xs opacity-80">يعمل مع العملاء الحقيقيين فقط عندما يفعّل المسؤول ميزة الذكاء الاصطناعي على الخادم (FLOW_AI_STEP_ENABLED و FLOW_RAG_ENABLED)؛ وإلا يعمل في المعاينة فقط.</p>
            </div>
          </div>
          {!!d.actionValue.trim()&&<div data-testid="ai-node-legacy-text" role="alert" className="mt-3 rounded-xl border border-[#E5B54B]/40 bg-[#E5B54B]/10 p-3 text-sm leading-6 text-[#E5B54B]">
            <p className="flex gap-2"><AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden="true"/>هذه الخطوة تحتوي على نص ثابت قديم. يتم تجاهله ويمنع تشغيلها مع العملاء الحقيقيين.</p>
            <button type="button" aria-label="مسح النص" className="mt-2 inline-flex min-h-11 items-center rounded-xl border border-[#E5B54B]/60 px-4 text-sm font-semibold hover:bg-[#E5B54B]/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#3DD189]" onClick={()=>edit({actionValue:""})}>مسح النص</button>
          </div>}
        </>}
        {d.actionType==="ai"?null
        :d.actionType==="handoff"
          ?<p data-testid="handoff-hint" className="mt-2 text-[11px] text-[#8B9E96]">يُفضّل إضافة رسالة قبل تحويل المحادثة إلى موظف</p>
          :<><label className={section}>القيمة / اسم الوسم</label><input className={input} value={d.actionValue} onChange={e=>edit({actionValue:e.target.value})}/></>}
        {["tag","untag","notify","handoff"].includes(d.actionType)
          ?<div data-testid="internal-actions-flag-note" className="mt-2 text-[11px] leading-5 text-[#8B9E96]">
            <p>هذا الإجراء يعمل مع العملاء الحقيقيين فقط عندما يفعّل المسؤول ميزة الإجراءات الداخلية على الخادم؛ وإلا يعمل في المعاينة فقط ولا يُرسل أي شيء.</p>
            <p dir="ltr" className="mt-1 text-[10px] opacity-70" title="FLOW_INTERNAL_ACTIONS_ENABLED">FLOW_INTERNAL_ACTIONS_ENABLED</p>
          </div>
          :d.actionType==="ai"?null:<p data-testid="action-preview-only-note" className="mt-2 text-[11px] leading-5 text-[#8B9E96]">هذا الإجراء يعمل في المعاينة فقط ولا يُرسل أي شيء للعملاء.</p>}
      </>}
      {d.kind==="randomizer"&&<>
        <label className={section}>نسب التوزيع (المجموع 100%)</label>
        {d.options.map((o,i)=><div key={o.id} className="mb-2 flex gap-2">
          <input aria-label={"اسم المسار "+(i+1)} className={input} value={o.label} onChange={e=>saveOptions(d.options.map(x=>x.id===o.id?{...x,label:e.target.value}:x))}/>
          <input aria-label={"النسبة "+(i+1)} type="number" min={0} max={100} className={input+" !w-20"} value={o.weight??0} onChange={e=>saveOptions(d.options.map(x=>x.id===o.id?{...x,weight:Math.max(0,Math.min(100,Number(e.target.value)||0))}:x))}/>
          <button className={btn} onClick={()=>saveOptions(d.options.filter(x=>x.id!==o.id))} aria-label="حذف المسار"><Trash2 size={14}/></button>
        </div>)}
        <div className="flex gap-2"><button className={btn} onClick={addOption} disabled={d.options.length>=10}><Plus size={15}/> مسار</button>
          <button className={btn} onClick={()=>{const base=Math.floor(100/d.options.length);saveOptions(d.options.map((o,i)=>({...o,weight:i===d.options.length-1?100-base*(d.options.length-1):base})));}}>توزيع متساوٍ</button></div>
      </>}
      {d.kind==="goto"&&<>
        <label className={section}>الانتقال إلى خطوة في هذا التدفق</label><select className={input} value={d.gotoNode} onChange={e=>edit({gotoNode:e.target.value})}><option value="">اختر خطوة</option>{store.doc.nodes.filter(n=>n.id!==node.id&&n.data.kind!=="trigger").map(n=><option key={n.id} value={n.id}>{n.data.title}</option>)}</select>
      </>}
      {d.kind==="request"&&<>
        <label className={section}>طريقة طلب HTTP</label><select className={input} value={d.requestMethod} onChange={e=>edit({requestMethod:e.target.value as FlowData["requestMethod"]})}><option>GET</option><option>POST</option></select>
        <label className={section}>عنوان HTTPS</label><input dir="ltr" className={input} value={d.requestUrl} onChange={e=>edit({requestUrl:e.target.value})} placeholder="https://api.example.com/..."/>
        <p className="mt-3 text-xs text-[#E5B54B]">لأسباب أمنية، لا ينفّذ المحرر طلبات خارجية من المتصفح. تحتاج هذه الميزة خادمًا آمنًا.</p>
      </>}
      {d.kind==="end"&&<p className="mt-4 text-sm text-[#8B9E96]">هذه الخطوة تنهي المسار ولا تحتاج إلى اتصال خارج منها.</p>}
      {!!status&&<p role="status" className="mt-3 text-xs text-[#3DD189]">{status}</p>}
      <div className="mt-5 border-t border-[#173D30] pt-4">
        <h3 className="mb-2 text-xs font-semibold">التوصيلات الخارجة</h3>
        {store.doc.edges.filter(e=>e.source===node.id).map(e=><div className="mb-2 flex items-center justify-between gap-2 text-xs" key={e.id}><span className="min-w-0 truncate">{outputs(node).find(x=>x.id===e.sourceHandle)?.label||"التالي"} ← {store.doc.nodes.find(n=>n.id===e.target)?.data.title}</span><button className={btn} onClick={()=>store.deleteEdge(e.id)} aria-label="حذف الخط"><Trash2 size={14}/></button></div>)}
      </div>
      <div className="mt-5 flex flex-wrap gap-2"><button className={btn} onClick={duplicate}><Copy size={14}/> نسخ</button><button className={btn+" text-red-300"} data-testid="step-delete-btn" onClick={remove}><Trash2 size={14}/> حذف الخطوة</button>
      <button className={btn} data-testid="step-delete-rewire-btn" onClick={remove} disabled={store.doc.edges.filter(e=>e.source===node.id).length!==1||store.doc.edges.filter(e=>e.target===node.id).length!==1}>حذف مع إعادة التوصيل</button></div>
    </div>}
    {!collapsed&&<div className="fs-insp-foot sticky bottom-0 p-3"><button className="fs-btn fs-btn-primary w-full" onClick={closePanel}><Check size={16}/> {t("done")}</button></div>}
  </aside>;
}

const radioRow="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border border-[#173D30] bg-[#0F2E24] px-3 text-sm text-white focus-within:ring-2 focus-within:ring-[#3DD189]";
function RadioGroup<V extends string>({legend,name,value,options,onChange}:{legend:string;name:string;value:V;options:{id:V;label:string}[];onChange:(v:V)=>void}){
  return <fieldset className="mt-4 min-w-0 border-0 p-0">
    <legend className="mb-2 text-xs font-semibold text-[#B8D0C3]">{legend}</legend>
    <div className="flex flex-col gap-2" role="radiogroup" aria-label={legend}>
      {options.map(o=><label key={o.id} className={radioRow+(value===o.id?" border-[#3DD189]":"")}>
        <input type="radio" name={name} value={o.id} checked={value===o.id} onChange={()=>onChange(o.id)} className="h-4 w-4 shrink-0 accent-[#3DD189]"/>
        <span>{o.label}</span>
      </label>)}
    </div>
  </fieldset>;
}
function CommentTriggerForm({d,edit,t,nodeId}:{d:FlowData;edit:(part:Partial<FlowData>)=>void;t:(key:Parameters<typeof flowText>[0])=>string;nodeId:string}){
  const reply=String(d.publicReplyText||"");
  const specific=d.commentScope==="specific";
  const keyword=d.commentMatchType==="keyword";
  const postMissing=specific&&!String(d.commentPostId||"").trim();
  return <div data-testid="comment-trigger-form">
    <RadioGroup legend={t("commentScopeLabel")} name={"scope-"+nodeId} value={d.commentScope} onChange={commentScope=>edit({commentScope})}
      options={[{id:"all",label:t("commentScopeAll")},{id:"specific",label:t("commentScopeSpecific")}]}/>
    <p data-testid="comment-rules-help" className="mt-2 text-[11px] leading-5 text-[#8B9E96]">{t("commentRulesHelp")}</p>
    {specific&&<PostPicker selectedId={String(d.commentPostId||"")} onPick={commentPostId=>edit({commentPostId})}/>}
    {specific&&<div className="mt-3">
      <label htmlFor={"post-"+nodeId} className="mb-2 block text-xs font-semibold text-[#B8D0C3]">{t("commentPostId")}</label>
      <input id={"post-"+nodeId} dir="ltr" inputMode="numeric" required aria-required="true" aria-invalid={postMissing} className={input+" min-h-11 text-left"} value={String(d.commentPostId||"")} maxLength={100}
        onChange={e=>edit({commentPostId:e.target.value.trim()})}/>
      {postMissing&&<p role="alert" className="mt-1 text-[11px] text-[#E5B54B]">{t("commentPostIdRequired")}</p>}
    </div>}
    <RadioGroup legend={t("commentMatchLabel")} name={"match-"+nodeId} value={d.commentMatchType} onChange={commentMatchType=>edit(commentMatchType==="any"?{commentMatchType,keywords:""}:{commentMatchType})}
      options={[{id:"any",label:t("commentMatchAny")},{id:"keyword",label:t("commentMatchKeyword")}]}/>
    {keyword&&<TriggerKeywordsEditor key={nodeId+":comment-keywords"} mode="keyword" value={d.keywords} onChange={keywords=>edit({keywords})}/>}
    {keyword&&<ul data-testid="comment-keyword-rules" className="mt-2 list-disc space-y-1 pe-0 ps-0 text-[11px] leading-5 text-[#8B9E96] [&>li]:ms-4">{KEYWORD_RULES_AR.map(x=><li key={x}>{x}</li>)}</ul>}
    <div className="mt-4">
      <label htmlFor={"reply-"+nodeId} className="mb-2 block text-xs font-semibold text-[#B8D0C3]">{t("publicReplyLabel")} <span className="text-[#E5B54B]" aria-hidden="true">*</span></label>
      <textarea id={"reply-"+nodeId} data-testid="public-reply-text" required aria-required="true" aria-invalid={!reply.trim()} aria-describedby={"reply-meta-"+nodeId}
        rows={4} maxLength={PUBLIC_REPLY_MAX} value={reply} placeholder={t("publicReplyPlaceholder")} className={input+" min-h-24 resize-y leading-6"}
        onChange={e=>edit({publicReplyText:e.target.value.slice(0,PUBLIC_REPLY_MAX)})}/>
      <div id={"reply-meta-"+nodeId} className="mt-1 flex items-start justify-between gap-2">
        {!reply.trim()?<p role="alert" data-testid="public-reply-error" className="text-[11px] text-[#E5B54B]">{t("publicReplyRequired")}</p>:<span/>}
        <span dir="ltr" data-testid="public-reply-counter" className="shrink-0 text-[11px] text-[#8B9E96]">{reply.length}/{PUBLIC_REPLY_MAX}</span>
      </div>
      <p data-testid="comment-private-optional-help" className="mt-2 text-[11px] leading-5 text-[#8B9E96]">{t("commentPrivateOptionalHelp")}</p>
    </div>
  </div>;
}
