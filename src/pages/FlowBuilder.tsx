import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { Connection, XYPosition } from "@xyflow/react";
// CSS only (no JS): kept here, before the skin, so the skin's overrides keep winning.
import "@xyflow/react/dist/style.css";
import "../flow/flowSkin.css";
import { ArrowRight, Plus, Play, Save, Upload, Download, Undo2, Redo2, LayoutGrid, LayoutTemplate, Trash2, AlertTriangle, CheckCircle2, X, Copy, Send, Sparkles, MoreHorizontal, History, Cloud, Wand2, Unplug, Instagram, Facebook, MessageCircle } from "lucide-react";
import NodeEditor from "../flow/NodeEditor";
import StepListView, { ViewToggle } from "../flow/StepListView";
import type { FlowViewMode } from "../flow/StepListView";
import type { CanvasApi } from "../flow/FlowCanvas";
import FlowSimulator from "../flow/FlowSimulator";
import CloudDraftPanel from "../flow/CloudDraftPanel";
import FlowPublicationPanel from "../flow/FlowPublicationPanel";
import FlowSwitcher from "../flow/FlowSwitcher";
import TemplateGallery from "../flow/TemplateGallery";
import AiFlowAssistant from "../flow/AiFlowAssistant";
import { SKIN_COLOR, SKIN_ICON, skinHint } from "../flow/skin";
import type { NodeIssueSummary } from "../flow/skin";
import { KIND_LIST, LABELS, SAVE_KEY, canConnect, edgeFor, importFlow, makeNode, outputs } from "../flow/model";
import { useLayoutDirection } from "../flow/direction";
import { arrangeFlow, cardSize, findOpenPosition } from "../flow/layout";
import { useAddStepMenu } from "../flow/addMenu";
import type { FlowNode, Kind, FlowDocument, FlowData, ValidationIssue } from "../flow/model";

/* The Action node covers AI / tag / notify / handoff. These palette shortcuts create an Action node
   already set to that type (no new node kind, no model change), so the logic steps are listed by name. */
const ACTION_PRESETS:Array<{id:string;ar:string;en:string;hintAr:string;hintEn:string;preset:Partial<FlowData>}>=[
  {id:"ai",ar:"خطوة ذكاء اصطناعي",en:"AI step",hintAr:"معاينة فقط حاليًا",hintEn:"Preview only for now",preset:{actionType:"ai"}},
  {id:"tag",ar:"وسم العميل",en:"Tag customer",hintAr:"إجراء داخلي",hintEn:"Internal action",preset:{actionType:"tag"}},
  {id:"notify",ar:"إشعار الفريق",en:"Notify team",hintAr:"إجراء داخلي",hintEn:"Internal action",preset:{actionType:"notify"}},
  {id:"handoff",ar:"تحويل إلى موظف",en:"Hand off to agent",hintAr:"إجراء داخلي",hintEn:"Internal action",preset:{actionType:"handoff"}},
];
import { useFlowStore } from "../flow/store";
import { addBlockText, addNodeBlock, DUPLICATE_LIMIT_TEXT, DUPLICATE_OK_TEXT, hasUnsavedWork, LEAVE_CONFIRM_TEXT } from "../flow/builderGuards";
import { getLibraryRecoveryReport, saveLibrary, snapshotLibrary } from "../flow/library";
import { flowText, flowKindLabel } from "../flow/uiLocale";
import type { FlowLanguage } from "../flow/uiLocale";
import { uuid } from "../lib/uuid.ts";
import { useFlowActivation } from "../flow/useFlowActivation";
import { useOperatorStatus } from "../flow/useOperatorStatus";
import { useFlowCapabilities } from "../flow/useFlowCapabilities";
import { accountNotice, blockGate, type Gate } from "../flow/capabilityReasons";
import { commentTriggerProviderPlatform } from "../flow/serverPublicationValidation";
import type { ProviderPlatform } from "../flow/serverPublicationValidation";
import { triggerProviderPlatform } from "../flow/activationAccount";
import { explainIssue, issueFix, issueText } from "../flow/issueActions";
import { AI_FIX_CREDITS, FixError, applyFixPatch, fixRequestText, requestAiFix, type FixPatch } from "../flow/aiFix";
import { AI_EXPLAIN_CREDITS, ExplainError, explainRequestText, requestAiExplanation } from "../flow/aiExplain";
import { staticUnsupportedReasons, unsupportedText, validateForRuntime } from "../flow/runtimeSupport";

// لا تعرض أدوات الحفظ السحابي في الإنتاج قبل تجهيز الجدول والموافقة على النشر.
const CLOUD_DRAFT_UI_ENABLED=(import.meta as ImportMeta & {env?:Record<string,string|undefined>}).env?.VITE_ENABLE_CLOUD_FLOW_DRAFTS==="true";
// Publishing revisions is safe to expose: the API never activates messaging on publish.
// Keep the runtime activation controls independently disabled until the server is verified.
const PUBLICATION_UI_ENABLED=(import.meta as ImportMeta & {env?:Record<string,string|undefined>}).env?.VITE_ENABLE_FLOW_PUBLICATION_PREVIEW!=="false";
const btn="fs-btn fs-btn-ghost";
/**
 * View mode: the vertical step list (phones) or the xyflow graph (wider screens).
 * Same document, store and editor in both; only the presentation differs. An explicit
 * choice is remembered per browser; without one the viewport decides (list <= 767px,
 * the same breakpoint as the step sheet).
 */
const VIEW_KEY="flow_builder_view_v1";
const COMPACT_QUERY="(max-width: 767px)";
function storedView():FlowViewMode|null{
  try{const v=localStorage.getItem(VIEW_KEY);return v==="list"||v==="graph"?v:null;}catch{return null;}
}
// The graph canvas (and the whole @xyflow/react runtime) loads only when the graph is shown.
let canvasModule:ReturnType<typeof importCanvas>|null=null;
function importCanvas(){return import("../flow/FlowCanvas");}
const loadCanvas=()=>(canvasModule??=importCanvas());
const FlowCanvas=lazy(loadCanvas);
// Start fetching the canvas at once when it will be the first view (keeps desktop open time unchanged).
if(typeof window!=="undefined"&&(storedView()??(window.matchMedia?.(COMPACT_QUERY).matches?"list":"graph"))==="graph")void loadCanvas();
const PLATFORM_LABEL:Record<ProviderPlatform,string>={instagram:"Instagram",facebook:"Messenger",whatsapp:"WhatsApp"};
const PLATFORM_ICON:Record<ProviderPlatform,typeof Instagram>={instagram:Instagram,facebook:Facebook,whatsapp:MessageCircle};
type EdgeMenu={id:string;x:number;y:number}|null;

/** Steps no live engine runs: unavailable for EVERY account, whatever the capability report says. */
function structuralGate(data:FlowData,en:boolean):Gate|null{
  const reason=staticUnsupportedReasons(data)[0];
  return reason?{reason,text:unsupportedText(reason,en),capability:"unsupported_block"}:null;
}

function Editor(){
  const doc=useFlowStore(s=>s.doc),selectedId=useFlowStore(s=>s.selectedId);
  const activeFlowId=useFlowStore(s=>s.activeFlowId),flows=useFlowStore(s=>s.flows);
  const store=useFlowStore.getState;
  const selected=doc.nodes.find(n=>n.id===selectedId)||null;
  const [showSimulator,setShowSimulator]=useState(false),[trail,setTrail]=useState<string[]>([]);
  const [publishedPreview,setPublishedPreview]=useState<FlowDocument|null>(null);
  const [showCloudDrafts,setShowCloudDrafts]=useState(false);
  // "publish": the one-step customer Publish panel (everyone); "advanced": the operator revisions panel.
  const [showPublications,setShowPublications]=useState<false|"publish"|"advanced">(false);
  const [showMore,setShowMore]=useState(false),[showAdvanced,setShowAdvanced]=useState(false);
  const moreRoot=useRef<HTMLDivElement>(null),moreButton=useRef<HTMLButtonElement>(null);
  const [showTemplates,setShowTemplates]=useState(false);
  const [showAi,setShowAi]=useState(false),[aiPrompt,setAiPrompt]=useState<string|undefined>(undefined),[publishBlocked,setPublishBlocked]=useState(false);
  // Comment flows may target a Facebook Page account (server decides; UI hint only).
  // The local document describes the server flow only when serverKey===activeFlowId;
  // the hook applies this platform to canActivate only in that case.
  const localCommentPlatform=useMemo(()=>commentTriggerProviderPlatform(doc),[doc]);
  // The flow's own channel (messenger -> facebook): the account is picked automatically from it.
  const triggerPlatform=useMemo(()=>triggerProviderPlatform(doc),[doc]);
  // Server-decided (operator_status): operator controls render ONLY for "operator";
  // "loading" and every failure hide them. The server refuses operator actions
  // for everyone else, so this is UI hiding only, never the security boundary.
  const operatorStatus=useOperatorStatus();
  const isOperator=operatorStatus==="operator";
  // Requirement names live in a separate chunk loaded ONLY for an operator (or a dev build): never in the main bundle.
  const [diagnose,setDiagnose]=useState<((r:string|null|undefined)=>string|null)|null>(null);
  useEffect(()=>{if(!(isOperator||import.meta.env.DEV))return;let live=true;
    import("../flow/opsDiagnostics").then(m=>{if(live)setDiagnose(()=>m.operatorDiagnostic);},()=>{});return()=>{live=false;};},[isOperator]);
  // activeFlowId is the LOCAL editor id; the hook resolves the real server flow_key
  // (operator only; customers get the account from `accounts` alone).
  const {state:activation,toggle:toggleActivation,stopOwn,updateToLatest,activateRevision}=useFlowActivation(activeFlowId,showPublications,localCommentPlatform,operatorStatus,triggerPlatform);
  // Explicit revision choice (never defaults to latest); cleared when the managed server flow changes.
  const [explainOpen,setExplainOpen]=useState<number|null>(null);
  const [aiExplain,setAiExplain]=useState<{state:"idle"|"loading"|"done"|"error";text:string}>({state:"idle",text:""});
  useEffect(()=>{setAiExplain({state:"idle",text:""});},[explainOpen]);
  type AiFix={state:"idle"}|{state:"loading"}|{state:"error";message:string}|{state:"done";nodeId:string;before:{title:string;text:string};patch:FixPatch;summary:string};
  const [aiFix,setAiFix]=useState<AiFix>({state:"idle"});
  const aiFixRun=useRef(0);// ignores a reply that arrives after the panel moved to another issue
  useEffect(()=>{aiFixRun.current++;setAiFix({state:"idle"});},[explainOpen]);
  const askAiFix=(issue:ValidationIssue)=>{
    const current=useFlowStore.getState().doc,node=current.nodes.find(n=>n.id===issue.nodeId);
    if(!node)return;
    const run=++aiFixRun.current,before={title:String(node.data.title??""),text:String(node.data.text??"")};
    setAiFix({state:"loading"});
    void requestAiFix(fixRequestText(issue,current)).then(
      r=>{if(run===aiFixRun.current)setAiFix({state:"done",nodeId:node.id,before,patch:r.patch,summary:r.summary});},
      e=>{if(run===aiFixRun.current)setAiFix({state:"error",message:e instanceof FixError?e.message:"تعذر الإصلاح الآن، لم يُخصم رصيد."});});
  };
  const confirmAiFix=()=>{
    if(aiFix.state!=="done")return;
    const current=useFlowStore.getState().doc,node=current.nodes.find(n=>n.id===aiFix.nodeId);
    const same=node&&String(node.data.title??"")===aiFix.before.title&&String(node.data.text??"")===aiFix.before.text;
    const next=same?applyFixPatch(current,aiFix.nodeId,aiFix.patch):null;
    if(!next){setAiFix({state:"error",message:same?"الاقتراح لا يصلح للتطبيق على هذه الخطوة، لم يتغير شيء.":"تغيرت الخطوة بعد الاقتراح، اطلبه من جديد."});return;}
    store().replace(next);setExplainOpen(null);
  };
  const askAiExplain=(issue:ValidationIssue)=>{
    setAiExplain({state:"loading",text:""});
    void requestAiExplanation(explainRequestText(issue,doc)).then(
      text=>setAiExplain({state:"done",text}),
      e=>setAiExplain({state:"error",text:e instanceof ExplainError?e.message:"تعذر الشرح الآن، لم يُخصم رصيد."}));
  };
  const [selectedRevision,setSelectedRevision]=useState<number|null>(null);
  useEffect(()=>{setSelectedRevision(null);},[activation.serverKey]);
  const selectionStale=selectedRevision!==null&&activation.phase==="ready"&&!activation.revisions.includes(selectedRevision);
  // Editor gating from the server's per-account capabilities (UI only; the server
  // decides at publish/activation). Not loaded / failed / demo -> nothing gated.
  const capabilityState=useFlowCapabilities(activation.accountId,activeFlowId);
  // Local draft findings only gate activating the draft's own published flow.
  const editingOwnServerFlow=activation.serverKey===activeFlowId;
  const activeEnabled=activation.phase==="ready"&&activation.active;
  // Real live state per local flow (own account, read-only) for the flow list.
  const liveFlows=useMemo(()=>activation.liveKeys===null?undefined:Object.fromEntries(flows.map(f=>[f.id,activation.liveKeys!.includes(f.id)])),[activation.liveKeys,flows]);
  const activationLocked=activation.phase!=="ready"||activation.busy||(!activation.active&&!activation.canActivate);
  const [language,setLanguage]=useState<FlowLanguage>("ar");
  const t=(key:Parameters<typeof flowText>[0])=>flowText(key,language);
  const [isCompact,setIsCompact]=useState(()=>typeof window!=="undefined"&&window.innerWidth<768);
  useEffect(()=>{const media=window.matchMedia(COMPACT_QUERY);const update=()=>setIsCompact(media.matches);update();media.addEventListener("change",update);return()=>media.removeEventListener("change",update);},[]);
  const [viewChoice,setViewChoice]=useState<FlowViewMode|null>(storedView);
  const view:FlowViewMode=viewChoice??(isCompact?"list":"graph");
  // Viewport calls on the graph; null while the list is shown (or the canvas is still loading).
  const canvas=useRef<CanvasApi|null>(null);
  const onCanvasReady=useCallback((api:CanvasApi|null)=>{canvas.current=api;},[]);
  const fitCanvas=(options:Parameters<CanvasApi["fitView"]>[0],delay:number)=>{window.setTimeout(()=>canvas.current?.fitView(options),delay);};
  const [notice,setNotice]=useState(""),[edgeMenu,setEdgeMenu]=useState<EdgeMenu>(null),[showIssues,setShowIssues]=useState(false);
  const addRequest=useAddStepMenu(s=>s.request),openAdd=useAddStepMenu(s=>s.open),closeAdd=useAddStepMenu(s=>s.close);
  const autoLayoutPast=useRef<unknown>(null); // the automatic first-open arrangement is not a user edit
  const input=useRef<HTMLInputElement>(null),clipboard=useRef<FlowNode|null>(null);
  const chooseView=(next:FlowViewMode)=>{
    setViewChoice(next);setEdgeMenu(null);closeAdd();
    try{localStorage.setItem(VIEW_KEY,next);}catch{/* storage blocked: the choice lasts for this visit */}
  };
  const issues=useMemo(()=>validateForRuntime(doc,flows),[doc,flows]);
  const errors=useMemo(()=>issues.filter(issue=>issue.severity==="error"),[issues]);
  const warnings=useMemo(()=>issues.filter(issue=>issue.severity==="warning"),[issues]);
  const recovery=useMemo(()=>getLibraryRecoveryReport(),[]);
  useEffect(()=>{
    if(!showMore)return;
    const outside=(e:PointerEvent)=>{if(!moreRoot.current?.contains(e.target as Node))setShowMore(false);};
    document.addEventListener("pointerdown",outside);
    return()=>document.removeEventListener("pointerdown",outside);
  },[showMore]);
  const [protectStoredLibrary,setProtectStoredLibrary]=useState(recovery.messages.length>0);

  useEffect(()=>{
    const timer=window.setTimeout(()=>{if(protectStoredLibrary)return;try{localStorage.setItem(SAVE_KEY,JSON.stringify(doc));saveLibrary(snapshotLibrary(activeFlowId,doc,flows));}catch{setNotice("مساحة تخزين المتصفح غير كافية؛ استخدم تصدير لحفظ التدفق.");}},700);
    return()=>window.clearTimeout(timer);
  },[doc,activeFlowId,flows,protectStoredLibrary]);
  const addNode=(kind:Kind,point?:XYPosition,connectFrom?:{source:string;port:string},preset?:Partial<FlowData>)=>{
    const current=useFlowStore.getState().doc;
    const blocked=addNodeBlock(current.nodes,kind);
    if(blocked){setNotice(addBlockText(blocked,language==="en"));return;}
    const source=connectFrom?current.nodes.find(n=>n.id===connectFrom.source):null;
    const pos=point||(source
      ? (useLayoutDirection.getState().direction==="LR"
        ?{x:source.position.x+cardSize(source).width+150,y:source.position.y}
        :{x:source.position.x,y:source.position.y+cardSize(source).height+150})
      :canvas.current?.screenToFlowPosition({x:Math.round(window.innerWidth*.48),y:Math.round(window.innerHeight*.5)})
        // List view (no canvas): place the unconnected step under the lowest card; findOpenPosition avoids overlaps.
        ??{x:current.nodes[0]?.position.x??0,y:current.nodes.reduce((y,n)=>Math.max(y,n.position.y+cardSize(n).height),0)+150});
    const candidateNode=makeNode(kind,pos,preset);
    const node={...candidateNode,position:findOpenPosition(current.nodes,candidateNode,pos)};
    if(source&&connectFrom){
      const c:Connection={source:source.id,sourceHandle:connectFrom.port,target:node.id,targetHandle:"in"};
      const candidate={...current,nodes:[...current.nodes,node]};
      if(canConnect(c,candidate)){
        const previous=candidate.edges.find(e=>e.source===source.id&&e.sourceHandle===connectFrom.port);
        const nextPort=outputs(node).find(p=>p.id==="next");
        if(previous&&!nextPort){
          // Never silently orphan a previously connected step.
          store().addNode(node);
          setNotice("المخرج مرتبط بخطوة أخرى؛ أُضيفت العقدة منفصلة حفاظًا على الاتصال القديم. يمكنك إعادة توصيلها.");
        }else{
          const label=outputs(source).find(p=>p.id===connectFrom.port)?.label||"";
          const edges=[...candidate.edges.filter(e=>e.source!==source.id||e.sourceHandle!==connectFrom.port),edgeFor(c,label)];
          if(previous&&nextPort){
            edges.push(edgeFor({source:node.id,sourceHandle:nextPort.id,target:previous.target,targetHandle:previous.targetHandle||"in"},nextPort.label));
          }
          store().replace(arrangeFlow({...candidate,edges},useLayoutDirection.getState().direction));
          fitCanvas({padding:.20,maxZoom:1,duration:300},80);
        }
      }else{store().addNode(node);setNotice("أُضيفت الخطوة، لكن هذا الاتصال غير مسموح.");}
    }else{store().addNode(node);}
    store().setSelected(node.id);
    closeAdd();
  };
  useEffect(()=>{
    // Arrange each flow independently, preserving user data and retaining the original positions in undo history.
    try{
      const key="social_flow_dagre_arranged_v2_"+activeFlowId;
      if(!localStorage.getItem(key)){
        store().replace(arrangeFlow(store().doc,useLayoutDirection.getState().direction));
        autoLayoutPast.current=store().past;
        localStorage.setItem(key,"1");
        fitCanvas({padding:.20,maxZoom:.85,duration:0},350);
      }
    }catch{/* Browser may disable localStorage; manual layout stays available. */}
  },[activeFlowId]);
  const exportFile=()=>{
    const blob=new Blob([JSON.stringify(doc,null,2)],{type:"application/json"});
    const url=URL.createObjectURL(blob),anchor=document.createElement("a");
    anchor.href=url;anchor.download="social-flow-v3.json";anchor.click();URL.revokeObjectURL(url);
  };
  const importFile=async(file?:File)=>{
    if(!file)return;
    if(file.size>4*1024*1024){setNotice("الملف كبير جدًا؛ الحد الأقصى 4MB.");return;}
    try{
      const value:unknown=JSON.parse(await file.text()),parsed=importFlow(value);
      if(!parsed)throw Error("invalid");
      if(!window.confirm("استيراد التدفق سيستبدل التدفق المفتوح، ويمكنك التراجع. هل تريد المتابعة؟"))return;
      store().replace(parsed);setNotice("تم استيراد التدفق بنجاح.");
      fitCanvas({padding:.24,duration:350},60);
    }catch{setNotice("الملف غير صالح أو لا يتوافق مع صيغة المحرر.");}
  };
  // Previewing an immutable version never calls createFlow/replace/saveLibrary,
  // nor any production activate, deactivate or publish endpoint.
  const previewPublishedRevision=(raw:unknown):boolean=>{
    const parsed=importFlow(raw);
    if(!parsed)return false;
    setPublishedPreview(parsed);
    setShowSimulator(true);
    return true;
  };
  const importPublishedRevision=(raw:unknown):boolean=>{
    if(protectStoredLibrary){
      setNotice("الحفظ المحلي متوقف لحماية بيانات المكتبة. صدّر نسخة احتياطية وأصلح بيانات التخزين قبل الاستيراد.");
      return false;
    }
    const parsed=importFlow(raw);
    if(!parsed)return false;
    const newId=store().createFlow(parsed.name,true);
    if(!newId){setNotice("وصلت إلى الحد الأقصى للتدفقات المحلية (30).");return false;}
    store().replace(parsed);
    setNotice("تم استيراد الإصدار المنشور كنسخة محلية جديدة دون تغيير التدفق الأصلي.");
    fitCanvas({padding:.24,duration:350},60);
    return true;
  };
  const onKeyboard=useCallback((e:KeyboardEvent)=>{
    const target=e.target as HTMLElement|null;
    if(target?.closest("input,textarea,select,[contenteditable='true']"))return;
    if(!(e.ctrlKey||e.metaKey))return;
    const key=e.key.toLowerCase(),s=useFlowStore.getState();
    if(key==="z"){e.preventDefault();if(e.shiftKey)s.redo();else s.undo();}
    if(key==="y"){e.preventDefault();s.redo();}
    if(key==="c"&&s.selectedId){const n=s.doc.nodes.find(n=>n.id===s.selectedId);if(n){e.preventDefault();clipboard.current=n;setNotice("تم نسخ العقدة.");}}
    // Paste and duplicate go through the SAME guard as the add-step palette (100-step cap, one start step).
    const copyNode=(n:FlowNode,done?:string)=>{
      const blocked=addNodeBlock(s.doc.nodes,n.data.kind);
      if(blocked){setNotice(addBlockText(blocked,language==="en"));return;}
      const draft=makeNode(n.data.kind,{x:n.position.x+cardSize(n).width+85,y:n.position.y+85},{...n.data,options:n.data.options.map(o=>({...o,id:uuid()}))});
      s.addNode({...draft,position:findOpenPosition(s.doc.nodes,draft,draft.position)});
      if(done)setNotice(done);
    };
    if(key==="v"&&clipboard.current){e.preventDefault();copyNode(clipboard.current,"تم لصق العقدة.");}
    if(key==="d"&&s.selectedId){e.preventDefault();const n=s.doc.nodes.find(n=>n.id===s.selectedId);if(n)copyNode(n);}
  },[language]);
  useEffect(()=>{window.addEventListener("keydown",onKeyboard);return()=>window.removeEventListener("keydown",onKeyboard);},[onKeyboard]);
  const arrange=()=>{
    store().replace(arrangeFlow(useFlowStore.getState().doc,useLayoutDirection.getState().direction));
    fitCanvas({padding:.22,maxZoom:1,duration:350},75);
    setNotice("تم ترتيب التدفق هرميًا، مع الحفاظ على جميع محتوياته.");
  };
  const insertOnEdge=(id:string)=>{
    const old=doc.edges.find(e=>e.id===id);
    if(!old)return;
    const a=doc.nodes.find(n=>n.id===old.source),b=doc.nodes.find(n=>n.id===old.target);
    if(!a||!b)return;
    const preferred={x:(a.position.x+b.position.x)/2+50,y:(a.position.y+b.position.y)/2+80};
    const draft=makeNode("message",preferred,{title:"خطوة جديدة",text:"اكتب رسالتك"});
    const fresh={...draft,position:findOpenPosition(doc.nodes,draft,preferred)};
    store().replace({...doc,nodes:[...doc.nodes,fresh],edges:[
      ...doc.edges.filter(e=>e.id!==id),
      {...old,id:uuid(),target:fresh.id,targetHandle:"in"},
      {id:uuid(),type:"flowEdge",source:fresh.id,sourceHandle:"next",target:old.target,targetHandle:old.targetHandle||"in",data:{label:"التالي"}}
    ]});
    setEdgeMenu(null);
  };
  // Skin-only: per-node summary of the existing validation findings (badges on cards).
  const nodeIssues=useMemo(()=>{
    const map=new Map<string,NodeIssueSummary>();
    for(const issue of issues){
      if(!issue.nodeId)continue;
      const current=map.get(issue.nodeId)||{errors:0,warnings:0,first:""};
      if(issue.severity==="error"){if(!current.errors)current.first=issue.message;current.errors++;}
      else{if(!current.first)current.first=issue.message;current.warnings++;}
      map.set(issue.nodeId,current);
    }
    return map;
  },[issues]);
  const capabilityGates=useMemo(()=>{
    const map=new Map<string,Gate>();
    for(const n of doc.nodes){const g=blockGate(n.data,capabilityState,activation.accountId,language==="en");if(g)map.set(n.id,g);}
    return map;
  },[doc.nodes,capabilityState,activation.accountId,language]);
  const capabilityNotice=accountNotice(capabilityState,activation.accountId,language==="en");
  // Skin-only save indicator: observes the existing 700ms browser autosave without changing it.
  const [saveState,setSaveState]=useState<"saved"|"saving"|"paused"|"failed">("saving");
  useEffect(()=>{
    if(protectStoredLibrary){setSaveState("paused");return;}
    setSaveState("saving");
    const timer=window.setTimeout(()=>{
      try{setSaveState(localStorage.getItem(SAVE_KEY)===JSON.stringify(doc)?"saved":"failed");}catch{setSaveState("failed");}
    },820);
    return()=>window.clearTimeout(timer);
  },[doc,protectStoredLibrary]);
  // Unsaved work: edits whose browser autosave has not completed (pending, failed or paused), or a
  // loaded cloud draft the local flow has diverged from. Guards reload/close and the back link.
  // Edits = undo-history changes (add/change/delete/connect/drag/undo...). React Flow's own
  // measurement/selection updates rewrite `doc` without touching history, so they never count.
  const history=useFlowStore(s=>s.past);
  const [edited,setEdited]=useState(false),[cloudDirty,setCloudDirty]=useState(false),seenHistory=useRef(history);
  useEffect(()=>{
    if(history===seenHistory.current)return; // first render, and StrictMode's repeated effect run
    seenHistory.current=history;
    if(history===autoLayoutPast.current)return;
    setEdited(true);
  },[history]);
  const unsaved=hasUnsavedWork({edited,saveState,cloudDirty});
  useEffect(()=>{
    if(!unsaved)return;
    const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue="";};
    window.addEventListener("beforeunload",warn);
    return()=>window.removeEventListener("beforeunload",warn);
  },[unsaved]);
  const switchTo=(id:string)=>{
    store().switchFlow(id);closeAdd();setNotice("تم فتح التدفق المحدد.");
    fitCanvas({padding:.2,duration:200},90);
  };
  const createNewFlow=()=>{
    if(flows.length>=30){setNotice("الحد الأقصى 30 تدفقًا محليًا.");return;}
    const created=store().createFlow();if(!created){setNotice("تعذّر إنشاء التدفق: وصلت إلى الحد الأقصى (30).");return;}
    closeAdd();setNotice("أُنشئ تدفق جديد. اربط الأزرار من لوحة الخطوة.");
    fitCanvas({padding:.25},120);
  };
  const createBlankFlow=()=>{
    if(flows.length>=30){setNotice("الحد الأقصى 30 تدفقًا محليًا.");return;}
    const created=store().createFlow("تدفق فارغ "+(flows.length+1),true);
    if(!created){setNotice("تعذّر إنشاء التدفق: وصلت إلى الحد الأقصى (30).");return;}
    closeAdd();setNotice("تم إنشاء تدفق فارغ يحتوي على نقطة البداية فقط. التدفق القديم محفوظ.");
    fitCanvas({padding:.25},120);
  };
  const saveLabel=language==="ar"
    ?{saved:"محفوظ في المتصفح",saving:"جارٍ الحفظ…",paused:"الحفظ التلقائي متوقف",failed:"تعذّر الحفظ — استخدم التصدير"}[saveState]
    :{saved:"Saved in browser",saving:"Saving…",paused:"Autosave paused",failed:"Save failed — use Export"}[saveState];
  const paletteAnchored=!!addRequest&&!addRequest.source;
  // Leaving the builder (back link, channels link) asks first when work is not saved yet.
  const confirmLeave=(e:{preventDefault:()=>void})=>{if(unsaved&&!window.confirm(LEAVE_CONFIRM_TEXT[language]))e.preventDefault();};
  const issueCount=errors.length||warnings.length;
  const issueTone=errors.length?"is-error":warnings.length?"is-warning":"is-ok";
  const PlatformIcon=triggerPlatform?PLATFORM_ICON[triggerPlatform]:null;
  const platformName=triggerPlatform?PLATFORM_LABEL[triggerPlatform]:"";
  const connection=activation.accountId?"connected":activation.noAccount?"disconnected":activation.phase==="loading"?"loading":"unknown";
  const runMenu=(fn:()=>void)=>()=>{setShowMore(false);fn();};
  const createFromMenu=runMenu(createNewFlow),blankFromMenu=runMenu(createBlankFlow);
  const duplicateFlow=runMenu(()=>{
    // duplicateFlow returns null at the 30-flow cap: never report success then.
    const copy=store().duplicateFlow();
    setNotice((copy?DUPLICATE_OK_TEXT:DUPLICATE_LIMIT_TEXT)[language]);
  });
  const deleteFlow=runMenu(()=>{
    if(!window.confirm("سيُحذف هذا التدفق المحلي. قد تكون أزرار في تدفقات أخرى مرتبطة به. هل تريد المتابعة؟"))return;
    store().deleteFlow(activeFlowId);setNotice("حُذف التدفق المحلي.");
  });
  const saveNow=runMenu(()=>{
    if(protectStoredLibrary&&!window.confirm("المكتبة المحلية تحتوي بيانات تالفـة أو غير قابلة للاسترجاع. الحفظ الآن سيستبدل الأصل؛ يُنصح بأخذ نسخة احتياطية أولًا. هل تريد المتابعة؟"))return;
    try{
      localStorage.setItem(SAVE_KEY,JSON.stringify(doc));
      saveLibrary(snapshotLibrary(activeFlowId,doc,flows));
      setProtectStoredLibrary(false);setNotice("حُفظت المسودة ومكتبة التدفقات في متصفحك.");
    }catch{setNotice("تعذر الحفظ؛ استخدم التصدير.");}
  });

  // AI, preview, undo/redo: the same buttons (and store actions) in the graph's quick actions and the list toolbar.
  const quickActions=<>
    <button type="button" data-testid="ai-flow-fab" className="fs-cbtn is-ai" aria-haspopup="dialog" aria-label={t("aiAssistant")} title={t("aiAssistant")} onClick={()=>{setAiPrompt(undefined);setShowAi(true);}}>
      <Sparkles size={19} aria-hidden="true"/></button>
    <button type="button" data-testid="flow-test" className="fs-cbtn" aria-label={t("preview")} title={t("preview")} onClick={()=>setShowSimulator(true)}><Play size={18} aria-hidden="true"/></button>
    <span className="fs-cbtn-sep" aria-hidden="true"/>
    <button type="button" className="fs-cbtn" aria-label={t("undoShort")} title={t("undo")} onClick={()=>store().undo()}><Undo2 size={18} aria-hidden="true"/></button>
    <button type="button" className="fs-cbtn" aria-label={t("redoShort")} title={t("redo")} onClick={()=>store().redo()}><Redo2 size={18} aria-hidden="true"/></button>
  </>;
  const onPaneClick=useCallback(()=>{useFlowStore.getState().setSelected(null);setEdgeMenu(null);closeAdd();setShowIssues(false);},[closeAdd]);
  const onEdgeContextMenu=useCallback((id:string,x:number,y:number)=>setEdgeMenu({id,x,y}),[]);

  return <div dir={language==="ar"?"rtl":"ltr"} className="flow-skin flex h-[100dvh] flex-col">
    <header className="fs-topbar" data-testid="flow-header" data-save-state={saveState}>
      <div className="fs-tb-main" data-testid="flow-header-row">
        <a className="fs-ibtn" href="#/dashboard" aria-label={t("back")} onClick={confirmLeave}><ArrowRight size={20}/></a>
        <div className="fs-tb-name">
          <input className="fs-name-input" aria-label={t("name")} maxLength={100} value={doc.name} onChange={e=>store().rename(e.target.value)}/>
          {PlatformIcon&&(connection==="disconnected"
            ?<a href="#/dashboard?tab=channels" data-testid="flow-channel-badge" data-state="disconnected" className="fs-ch-badge is-off"
              title={t("connectChannel")} onClick={confirmLeave}>
              <Unplug size={13} aria-hidden="true"/><span className="truncate">{platformName+" · "+t("notConnected")}</span></a>
            :<span data-testid="flow-channel-badge" data-state={connection} className={"fs-ch-badge is-"+connection}
              title={connection==="unknown"?(activation.reason||t("channelUnknown")):connection==="loading"?t("channelChecking"):undefined}>
              <PlatformIcon size={13} aria-hidden="true"/><span className="truncate">{platformName+(connection==="connected"&&activation.accountName?" · "+activation.accountName:"")}</span>
              {connection==="loading"&&<span className="sr-only">{t("channelChecking")}</span>}
            </span>)}
        </div>
        <FlowSwitcher live={liveFlows} flows={flows} activeFlowId={activeFlowId} activeName={doc.name} liveDoc={doc} language={language} onSwitch={switchTo} onCreate={createNewFlow} onBlank={createBlankFlow}/>
        <button type="button" data-testid="flow-issues" className={"fs-ibtn fs-issues-btn "+issueTone} title={t("check")}
          aria-label={t("check")+" — "+(language==="en"?errors.length+" errors, "+warnings.length+" warnings":errors.length+" أخطاء، "+warnings.length+" تحذيرات")}
          aria-expanded={showIssues} onClick={()=>{setShowIssues(v=>!v);setPublishBlocked(false);}}>
          {errors.length?<AlertTriangle size={18}/>:<CheckCircle2 size={18}/>}
          {issueCount>0&&<span className="fs-count" aria-hidden="true">{issueCount>99?"99+":issueCount}</span>}
        </button>
        {PUBLICATION_UI_ENABLED&&activation.phase==="ready"&&activation.accountId&&<button type="button" data-testid="flow-live-toggle" className="fs-btn" aria-pressed={activation.active} disabled={activation.busy}
          title={activation.active?"إلغاء تفعيل التدفق":"تفعيل التدفق بالنشر"}
          onClick={()=>{if(activation.active){void (isOperator?toggleActivation():stopOwn()).then(r=>setNotice(r.message));return;}setShowMore(false);if(errors.length>0){setPublishBlocked(true);setShowIssues(true);return;}setShowPublications("publish");}}>
          <span>{activation.active?"إلغاء التفعيل":"تفعيل"}</span></button>}
        {PUBLICATION_UI_ENABLED&&<button type="button" data-testid="flow-publications" className="fs-btn fs-btn-primary fs-publish" onClick={()=>{setShowMore(false);if(errors.length>0){setPublishBlocked(true);setShowIssues(true);return;}setShowPublications("publish");}}>
          <Send size={16} aria-hidden="true"/><span>{t("publish")}</span></button>}
        <div className="fs-more" ref={moreRoot} onKeyDown={e=>{if(e.key==="Escape"&&showMore){e.stopPropagation();setShowMore(false);moreButton.current?.focus();}}}>
          <button ref={moreButton} type="button" data-testid="flow-more-menu" className="fs-ibtn fs-more-btn" aria-label={t("more")} title={t("more")}
            aria-haspopup="dialog" aria-expanded={showMore} onClick={()=>setShowMore(v=>!v)}><MoreHorizontal size={20}/></button>
          {showMore&&<div role="dialog" aria-label={t("more")} data-testid="flow-more-list" className="fs-more-pop">
            <div className="fs-more-sec">
              <label className="fs-more-label" htmlFor="flow-ui-language">{t("language")}</label>
              <select id="flow-ui-language" data-testid="flow-ui-language" dir="ltr" className="fs-select w-full"
                value={language} onChange={e=>setLanguage(e.target.value as FlowLanguage)}>
                <option value="ar">العربية</option><option value="en">English</option>
              </select>
            </div>
            <div className="fs-more-sec" data-testid="flow-toolbar-actions">
              <span className="fs-more-label">{t("flowsSection")}</span>
              <select className="fs-select w-full" aria-label={t("select")} value={activeFlowId} onChange={e=>{setShowMore(false);switchTo(e.target.value);}}>
                {flows.map(f=><option key={f.id} value={f.id}>{f.id===activeFlowId?doc.name:f.doc.name}</option>)}
              </select>
              <button type="button" className="fs-more-item" onClick={createFromMenu}><Plus size={17} aria-hidden="true"/>{t("create")}</button>
              <button type="button" data-testid="flow-templates" className="fs-more-item" onClick={runMenu(()=>setShowTemplates(true))}><LayoutTemplate size={17} aria-hidden="true"/>{language==="ar"?"معرض القوالب":"Templates"}</button>
              <button type="button" className="fs-more-item" onClick={blankFromMenu}><LayoutGrid size={17} aria-hidden="true"/>{t("blank")}</button>
              <button type="button" className="fs-more-item" onClick={duplicateFlow}><Copy size={17} aria-hidden="true"/>{t("duplicate")}</button>
              <button type="button" className="fs-more-item is-danger" disabled={flows.length<2} onClick={deleteFlow}><Trash2 size={17} aria-hidden="true"/>{t("delete")}</button>
            </div>
            <div className="fs-more-sec">
              <span className="fs-more-label">{t("fileSection")}</span>
              <button type="button" className="fs-more-item" onClick={saveNow}><Save size={17} aria-hidden="true"/>{t("save")}</button>
              <button type="button" className="fs-more-item" onClick={runMenu(exportFile)}><Download size={17} aria-hidden="true"/>{t("export")}</button>
              <button type="button" className="fs-more-item" onClick={runMenu(()=>input.current?.click())}><Upload size={17} aria-hidden="true"/>{t("import")}</button>
              {CLOUD_DRAFT_UI_ENABLED&&<button type="button" data-testid="flow-cloud-drafts" className="fs-more-item" onClick={runMenu(()=>setShowCloudDrafts(true))}><Cloud size={17} aria-hidden="true"/>{t("cloudDrafts")}</button>}
              <button type="button" className="fs-more-item" title={t("arrange")} onClick={runMenu(arrange)}><Wand2 size={17} aria-hidden="true"/>{t("arrange")}</button>
            </div>
            {/* Operators only (server-decided); the server still refuses operator actions for everyone else. */}
            {isOperator&&PUBLICATION_UI_ENABLED&&<div className="fs-more-sec">
              <button type="button" data-testid="flow-advanced-versions" className="fs-more-item" onClick={runMenu(()=>setShowAdvanced(true))}><History size={17} aria-hidden="true"/>{t("advancedVersions")}</button>
            </div>}
          </div>}
        </div>
      </div>
    </header>
    <input ref={input} className="hidden" type="file" accept=".json,application/json" onChange={e=>{void importFile(e.target.files?.[0]);e.target.value="";}}/>
    {saveState==="failed"&&<p role="alert" data-testid="flow-save-warning" className="fs-status is-failed fs-save-warn"><i className="fs-dot" aria-hidden="true"/>{saveLabel}</p>}
    {isOperator&&showAdvanced&&<div className="fs-adv-overlay" onClick={()=>setShowAdvanced(false)}>
      <section role="dialog" aria-modal="true" aria-label={t("advancedVersions")} data-testid="flow-advanced-panel" className="fs-popover fs-adv"
        dir={language==="ar"?"rtl":"ltr"} onClick={e=>e.stopPropagation()} onKeyDown={e=>{if(e.key==="Escape"){e.stopPropagation();setShowAdvanced(false);}}}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="fs-display text-lg">{t("advancedVersions")}</h2>
          <button type="button" autoFocus className="fs-ibtn fs-ibtn-sm" aria-label={t("closeLabel")} onClick={()=>setShowAdvanced(false)}><X size={18}/></button>
        </div>
        <div className="fs-adv-row" data-testid="flow-toolbar-secondary">
        {/* Operator-only live controls (revisions, activation); customers publish/stop from the Publish panel. */}
        {isOperator&&<>
        <button data-testid="flow-enabled-toggle" type="button" aria-label={t("activate")} aria-pressed={activeEnabled}
          aria-busy={activation.phase==="loading"||activation.busy} disabled={activationLocked}
          title={activation.reason||undefined}
          className={"fs-toggle disabled:cursor-not-allowed disabled:opacity-50"+(activeEnabled?" is-on":"")+(activation.phase==="loading"?" animate-pulse":"")}
          onClick={()=>{
            if(!activeEnabled&&editingOwnServerFlow&&errors.length>0){setShowIssues(true);setNotice("راجع الأخطاء قبل تفعيل التدفق.");return;}
            void toggleActivation().then(r=>setNotice(r.message));
          }}>
          <span className="fs-toggle-track"><span className="fs-toggle-thumb"/></span>
          {activation.phase==="loading"?(language==="en"?"Checking…":"جارٍ التحقق…"):activation.busy?(language==="en"?"Working…":"جارٍ التنفيذ…"):activeEnabled?t("enabled"):t("disabled")}
        </button>
        {activation.phase==="ready"&&(activation.activeRevision!==null||activation.latestRevision!==null)&&
          <span data-testid="flow-live-revision" data-flow-key={activation.serverKey} title={activation.serverKey} className="shrink-0 whitespace-nowrap text-xs text-[#BED4C9]">
            {(language==="en"?"Live: ":"الإصدار المباشر: ")+(activation.activeRevision!==null?"v"+activation.activeRevision:"—")+
             (language==="en"?" · Latest published: ":" · أحدث منشور: ")+(activation.latestRevision!==null?"v"+activation.latestRevision:"—")}
          </span>}
        {activation.canUpdate&&<button type="button" data-testid="flow-update-latest" className={btn}
          disabled={activation.busy||activation.phase!=="ready"||!activation.canActivate}
          onClick={()=>{
            if(editingOwnServerFlow&&errors.length>0){setShowIssues(true);setNotice("راجع الأخطاء قبل تفعيل التدفق.");return;}
            void updateToLatest().then(r=>setNotice(r.message));
          }}>
          {language==="en"?"Update to latest":"تحديث إلى أحدث إصدار"}
        </button>}
        {activation.phase==="ready"&&activation.revisions.length>0&&<>
          <select data-testid="flow-revision-select" className={btn} aria-label={language==="en"?"Revision to activate":"الإصدار المطلوب تفعيله"}
            value={selectedRevision??""} disabled={activation.busy}
            onChange={e=>setSelectedRevision(e.target.value?Number(e.target.value):null)}>
            <option value="">{language==="en"?"Choose revision…":"اختر الإصدار…"}</option>
            {selectionStale&&<option value={selectedRevision!}>{"v"+selectedRevision+(language==="en"?" · stale":" · قديم")}</option>}
            {activation.revisions.map(r=><option key={r} value={r}>{"v"+r+(r===activation.activeRevision?(language==="en"?" · active":" · نشط"):"")}</option>)}
          </select>
          <button type="button" data-testid="flow-activate-selected" className={btn}
            disabled={activation.busy||selectedRevision===null||selectionStale||selectedRevision===activation.activeRevision||!activation.canActivate}
            onClick={()=>{
              if(editingOwnServerFlow&&errors.length>0){setShowIssues(true);setNotice("راجع الأخطاء قبل تفعيل التدفق.");return;}
              void activateRevision(selectedRevision).then(r=>setNotice(r.message));
            }}>
            {language==="en"?"Activate selected revision":"تفعيل الإصدار المحدد"}
          </button>
          {selectionStale&&<span data-testid="flow-revision-stale" className="text-xs text-[#E5B54B]">
            {language==="en"?"Stale selection: v"+selectedRevision+" is no longer published. Choose again.":"اختيار قديم: الإصدار v"+selectedRevision+" لم يعد منشورًا. اختر من جديد."}</span>}
        </>}
        </>}
        </div>
        {activation.reason&&<p data-testid="flow-activation-reason" className="text-xs leading-5 text-[#E5B54B]">{activation.reason}</p>}
        <button type="button" data-testid="flow-publications-operator" className={btn+" w-full"} onClick={()=>{setShowAdvanced(false);setShowPublications("advanced");}}>
          <History size={16} aria-hidden="true"/> {t("manageRevisions")}</button>
      </section>
    </div>}
    {CLOUD_DRAFT_UI_ENABLED&&showCloudDrafts&&<CloudDraftPanel language={language} onClose={()=>setShowCloudDrafts(false)} onDirtyChange={setCloudDirty}/>}
    {PUBLICATION_UI_ENABLED&&showPublications&&<FlowPublicationPanel key={activeFlowId+":"+operatorStatus+":"+showPublications} operator={isOperator&&showPublications==="advanced"} triggerPlatform={triggerPlatform} flowKey={activeFlowId} document={doc} language={language} onImportRevision={importPublishedRevision} onPreviewRevision={previewPublishedRevision} onClose={()=>setShowPublications(false)}/>}
    {recovery.messages.length>0&&<div role="alert" className="fs-recovery">
      <strong>تقرير استعادة التدفقات: </strong>{recovery.messages.join(" ")} تم استرجاع {recovery.recovered} وتجاهل {recovery.skipped}.
      {protectStoredLibrary&&<span className="mr-2 font-bold">الحفظ التلقائي متوقف لحماية بيانات المكتبة الأصلية؛ استخدم «تصدير» قبل تأكيد الحفظ اليدوي.</span>}
    </div>}
    <div className="relative flex min-h-0 flex-1 overflow-hidden">
      <section className="fs-stage relative min-w-0 flex-1" aria-label="مساحة التدفقات" data-touch-pan={isCompact} onClick={()=>{if(edgeMenu)setEdgeMenu(null);}}>
        {view==="list"
          ?<StepListView language={language} nodeIssues={nodeIssues} capabilityGates={capabilityGates}
            toolbar={<div className="fs-sl-bar" role="toolbar" aria-label={t("canvasActions")}>
              <ViewToggle view={view} onChange={chooseView} language={language}/>
              <span className="fs-sl-bar-actions">{quickActions}</span>
            </div>}/>
          :<Suspense fallback={<div className="fs-canvas-loading" role="status" aria-busy="true"><span className="sr-only">{t("viewGraph")}</span></div>}>
            <FlowCanvas trail={trail} isCompact={isCompact} language={language} nodeIssues={nodeIssues} capabilityGates={capabilityGates}
              onReady={onCanvasReady} onPaneClick={onPaneClick} onEdgeContextMenu={onEdgeContextMenu}>
              <div className="fs-canvas-actions nodrag nopan" role="toolbar" aria-label={t("canvasActions")}>
                <ViewToggle view={view} onChange={chooseView} language={language} vertical/>
                <span className="fs-cbtn-sep" aria-hidden="true"/>
                {quickActions}
              </div>
              <button className="fs-fab nodrag" title={t("add")} aria-label={t("openAdd")} aria-expanded={paletteAnchored} onClick={e=>{if(paletteAnchored){closeAdd();return;}openAdd({x:e.clientX,y:e.clientY});}}><Plus size={28}/></button>
            </FlowCanvas>
          </Suspense>}
        {showIssues&&<div className="fs-popover fs-issues" data-testid="flow-issues-panel" dir={language==="ar"?"rtl":"ltr"}>
          <div className="flex items-center justify-between gap-2"><h3 className="fs-display text-lg">{t("flowIssues")}</h3><button className="fs-ibtn fs-ibtn-sm" onClick={()=>setShowIssues(false)} aria-label={language==="ar"?"إغلاق الفحص":"Close validation"}><X size={18}/></button></div>
          {publishBlocked&&errors.length>0&&<p role="alert" data-testid="flow-publish-blocked" className="mt-2 rounded-lg border border-[#F45B69]/50 bg-[#F45B69]/10 p-2 text-sm font-bold text-[#FDA4AE]">{t("publishBlocked")}</p>}
          {issues.length?<div className="mt-3 max-h-[60dvh] space-y-2 overflow-y-auto text-xs">{issues.slice(0,30).map((issue,i)=>{
            const goTo=()=>{
              if(issue.nodeId){
                const node=doc.nodes.find(n=>n.id===issue.nodeId);
                if(node){store().setSelected(node.id);canvas.current?.setCenter(node.position.x+140,node.position.y+90,{zoom:1,duration:350});}
              }
              setShowIssues(false);setPublishBlocked(false);
            };
            const fix=issueFix(issue,doc);
            return <div key={i} data-testid="flow-issue-row" data-severity={issue.severity} className="rounded-xl border border-[var(--fs-line)] p-1">
              <button type="button" className={"fs-issue "+(issue.severity==="warning"?"is-warning":"is-error")} onClick={goTo}>{issue.severity==="warning"?"⚠ "+(language==="en"?"Warning: ":"تحذير: "):"● "+(language==="en"?"Error: ":"خطأ: ")}{issueText(issue,doc,language)}</button>
              <div className="flex flex-wrap gap-1.5 px-1 pb-1">
                {issue.nodeId&&<button type="button" data-testid="flow-issue-goto" className="fs-btn fs-btn-ghost min-h-11" onClick={goTo}>{t("issueGoTo")}</button>}
                {fix&&<button type="button" data-testid="flow-issue-fix" className="fs-btn fs-btn-primary min-h-11" onClick={()=>{store().replace(fix.apply(useFlowStore.getState().doc));}}>{t("issueFix")}</button>}
                <button type="button" data-testid="flow-issue-explain" aria-haspopup="dialog" className="fs-btn fs-btn-ghost min-h-11" onClick={()=>setExplainOpen(i)}><Sparkles size={14} aria-hidden="true"/>{t("issueExplain")}</button>
              </div>
            </div>;})}</div>:<p className="mt-3 flex items-center gap-2 text-sm text-[#3DD189]"><CheckCircle2 size={18}/> {language==="en"?"No structural problems found.":"لا توجد أخطاء بنيوية مكتشفة."}</p>}
        </div>}
        {explainOpen!==null&&issues[explainOpen]&&(()=>{
          const issue=issues[explainOpen],ex=explainIssue(issue,doc,language),fix=issueFix(issue,doc);
          const goTo=()=>{
            const node=issue.nodeId?doc.nodes.find(n=>n.id===issue.nodeId):undefined;
            setExplainOpen(null);setShowIssues(false);setPublishBlocked(false);
            if(node){store().setSelected(node.id);canvas.current?.setCenter(node.position.x+140,node.position.y+90,{zoom:1,duration:350});}
          };
          return <div className="fixed inset-0 z-[60] grid place-items-center bg-black/55 p-4" onMouseDown={e=>{if(e.target===e.currentTarget)setExplainOpen(null);}}
            onKeyDown={e=>{if(e.key==="Escape"){e.stopPropagation();setExplainOpen(null);}}}>
            <div role="dialog" aria-modal="true" aria-label={t("issueExplain")} data-testid="flow-issue-explanation" tabIndex={-1} ref={el=>el?.focus()}
              className="fs-popover max-h-[85vh] w-full max-w-md space-y-3 overflow-y-auto rounded-2xl p-4 text-sm leading-7 shadow-2xl focus:outline-none">
              <div className="flex items-start justify-between gap-3">
                <h3 className="flex items-center gap-2 font-bold"><Sparkles size={16} aria-hidden="true"/>{t("issueExplain")}</h3>
                <button type="button" aria-label={language==="en"?"Close":"إغلاق"} className="fs-btn fs-btn-ghost min-h-11" onClick={()=>setExplainOpen(null)}><X size={16}/></button>
              </div>
              <p><b>{language==="en"?"What it means: ":"ما المشكلة: "}</b>{ex.what}</p>
              <p><b>{language==="en"?"Where: ":"أين: "}</b>{ex.where}</p>
              <p><b>{language==="en"?"How to fix: ":"كيف تصلحها: "}</b>{ex.how}</p>
              {aiExplain.state==="done"&&<p data-testid="flow-explain-ai-text" className="whitespace-pre-line rounded-lg border border-[var(--fs-line)] p-2 text-xs leading-6">{aiExplain.text}</p>}
              {aiExplain.state==="error"&&<p role="alert" data-testid="flow-explain-ai-error" className="text-xs text-[#FDA4AE]">{aiExplain.text}</p>}
              {aiFix.state==="error"&&<p role="alert" data-testid="flow-ai-fix-error" className="text-xs text-[#FDA4AE]">{aiFix.message}</p>}
              {aiFix.state==="done"&&<div data-testid="flow-ai-fix-preview" className="space-y-2 rounded-lg border border-[var(--fs-line)] p-2 text-xs leading-6">
                <p>{aiFix.summary}</p>
                {(["title","text"] as const).map(key=>aiFix.patch[key]!==undefined&&<div key={key} className="space-y-1">
                  <b>{key==="title"?"عنوان الخطوة":"نص الخطوة"}</b>
                  <p className="whitespace-pre-line break-words opacity-70"><b>قبل: </b>{aiFix.before[key]||"(فارغ)"}</p>
                  <p className="whitespace-pre-line break-words"><b>بعد: </b>{aiFix.patch[key]||"(فارغ)"}</p>
                </div>)}
                {aiFix.patch.title===undefined&&aiFix.patch.text===undefined
                  ?<p>لا يمكن إصلاحها بتعديل النص، ولم يُخصم رصيد.</p>
                  :<div className="flex justify-end gap-2">
                    <button type="button" data-testid="flow-ai-fix-cancel" className="fs-btn fs-btn-ghost min-h-11" onClick={()=>setAiFix({state:"idle"})}>إلغاء</button>
                    <button type="button" data-testid="flow-ai-fix-apply" className="fs-btn fs-btn-primary min-h-11" onClick={confirmAiFix}>تطبيق التعديل</button>
                  </div>}
              </div>}
              <div className="flex flex-wrap justify-end gap-2">
                {issue.nodeId&&aiFix.state!=="done"&&<button type="button" data-testid="flow-ai-fix" disabled={aiFix.state==="loading"} aria-busy={aiFix.state==="loading"} className="fs-btn fs-btn-ghost min-h-11" onClick={()=>askAiFix(issue)}><Sparkles size={14} aria-hidden="true"/>{aiFix.state==="loading"?"جارٍ الإصلاح…":"أصلحه لي ("+AI_FIX_CREDITS+" رصيد)"}</button>}
                {aiExplain.state!=="done"&&<button type="button" data-testid="flow-explain-ai" disabled={aiExplain.state==="loading"} aria-busy={aiExplain.state==="loading"} className="fs-btn fs-btn-ghost min-h-11" onClick={()=>askAiExplain(issue)}><Sparkles size={14} aria-hidden="true"/>{aiExplain.state==="loading"?"جارٍ الشرح…":aiExplain.state==="error"?"إعادة المحاولة":"اشرح بالذكاء الاصطناعي ("+AI_EXPLAIN_CREDITS+" رصيد)"}</button>}
                {issue.nodeId&&<button type="button" data-testid="flow-explain-goto" className="fs-btn fs-btn-ghost min-h-11" onClick={goTo}>{t("issueGoTo")}</button>}
                {fix&&<button type="button" data-testid="flow-explain-fix" className="fs-btn fs-btn-primary min-h-11" onClick={()=>{store().replace(fix.apply(useFlowStore.getState().doc));setExplainOpen(null);}}>{t("issueFix")}</button>}
              </div>
            </div>
          </div>;
        })()}
        {edgeMenu&&<div className="fs-popover fixed z-50 min-w-40 p-2" style={{left:Math.min(window.innerWidth-180,edgeMenu.x),top:Math.min(window.innerHeight-150,edgeMenu.y)}} onClick={e=>e.stopPropagation()}>
          <button className={btn+" mb-2 w-full"} onClick={()=>insertOnEdge(edgeMenu.id)}><Plus size={15}/> إدراج خطوة</button>
          <button className={btn+" fs-btn-danger w-full"} onClick={()=>{store().deleteEdge(edgeMenu.id);setEdgeMenu(null);}}><Trash2 size={15}/> حذف الاتصال</button>
        </div>}

        {addRequest&&<div role="dialog" aria-label="إضافة خطوة" data-testid="add-step-menu"
          className={"fs-palette"+(paletteAnchored?" is-anchored":"")}
          style={paletteAnchored?undefined:{left:Math.max(8,Math.min(window.innerWidth-300,addRequest.x-24)),
            // List view: keep the whole menu (max-height min(460px,75vh)) on screen above the phone's bottom edge.
            top:Math.max(55,Math.min(window.innerHeight-(view==="list"?Math.min(460,window.innerHeight*.75)+8:355),addRequest.y+8))}}
          onClick={e=>e.stopPropagation()}>
          <div className="mb-3 flex items-center justify-between gap-2"><h3 className="fs-display text-lg">{addRequest.source?t("addAfter"):t("addNew")}</h3>
            <button className="fs-ibtn fs-ibtn-sm" aria-label={t("menuClose")} onClick={closeAdd}><X size={17}/></button></div>
          {addRequest.source&&!addRequest.port?
            <><p className="mb-2 text-xs text-[var(--fs-muted)]">اختر أي فرع تريد توصيل الخطوة الجديدة به:</p>
              <div className="space-y-1.5">{outputs(doc.nodes.find(n=>n.id===addRequest.source)!).map(port=>
                <button key={port.id} className={btn+" w-full justify-between"} onClick={()=>openAdd({...addRequest,port:port.id})}>{port.label}<ArrowRight size={15}/></button>)}</div></>:
            <div className="fs-pal-grid">
              {KIND_LIST.filter(k=>k!=="trigger"||(!addRequest.source&&!doc.nodes.some(n=>n.data.kind==="trigger"))).map(kind=>{
                const KindIcon=SKIN_ICON[kind],name=flowKindLabel(kind,language,LABELS[kind]);
                // Unavailable for this account: shown disabled with a plain reason, never hidden.
                const gate=structuralGate(makeNode(kind,{x:0,y:0}).data,language==="en")??blockGate(makeNode(kind,{x:0,y:0}).data,capabilityState,activation.accountId,language==="en");
                return <button key={kind} type="button" aria-label={name+(gate?" — "+gate.text:"")} className="fs-pal-item"
                  data-testid={"pal-kind-"+kind} aria-disabled={gate?true:undefined} data-gated={gate?"true":undefined}
                  style={{"--c":SKIN_COLOR[kind],...(gate?{opacity:.55,cursor:"not-allowed"}:{})} as CSSProperties}
                  onClick={()=>{if(gate){setNotice(gate.text);return;}addNode(kind,addRequest.position,addRequest.source&&addRequest.port?{source:addRequest.source,port:addRequest.port}:undefined);}}>
                  <span className="fs-node-ico" aria-hidden="true"><KindIcon size={17}/></span>
                  <span className="min-w-0"><b>{name}</b><small aria-hidden="true">{skinHint(kind,language)}</small>
                    {gate&&<small data-testid={"pal-gate-"+kind} className="block text-[11px] leading-5 text-[#F5D99C]">{gate.text}</small>}</span>
                </button>;})}
              {ACTION_PRESETS.map(p=>{
                const ActIcon=SKIN_ICON.action,name=language==="ar"?p.ar:p.en;
                const gate=structuralGate(makeNode("action",{x:0,y:0},p.preset).data,language==="en")??blockGate(makeNode("action",{x:0,y:0},p.preset).data,capabilityState,activation.accountId,language==="en");
                return <button key={p.id} type="button" aria-label={name+(gate?" — "+gate.text:"")} data-testid={"pal-preset-"+p.id} className="fs-pal-item"
                  aria-disabled={gate?true:undefined} data-gated={gate?"true":undefined}
                  style={{"--c":SKIN_COLOR.action,...(gate?{opacity:.55,cursor:"not-allowed"}:{})} as CSSProperties}
                  onClick={()=>{if(gate){setNotice(gate.text);return;}addNode("action",addRequest.position,addRequest.source&&addRequest.port?{source:addRequest.source,port:addRequest.port}:undefined,p.preset);}}>
                  <span className="fs-node-ico" aria-hidden="true"><ActIcon size={17}/></span>
                  <span className="min-w-0"><b>{name}</b><small aria-hidden="true">{language==="ar"?p.hintAr:p.hintEn}</small>
                    {gate&&<small data-testid={"pal-gate-"+p.id} className="block text-[11px] leading-5 text-[#F5D99C]">{gate.text}</small>}</span>
                </button>;})}
            </div>}
          {capabilityNotice&&<p data-testid="capability-account-notice" className="mt-3 text-[11px] leading-5 text-[#F5D99C]">{capabilityNotice}</p>}
          <p className="mt-3 text-[11px] leading-5 text-[var(--fs-muted)]">بعد الإضافة يمكنك تحريك العقدة بحرية وإعادة ترتيب المخطط.</p>
        </div>}
      </section>
      {selected&&<NodeEditor node={selected} language={language} capabilityNotice={capabilityGates.get(selected.id)?.text??null}
        operatorDiagnostic={(isOperator||import.meta.env.DEV)&&diagnose?diagnose(capabilityGates.get(selected.id)?.reason):null} onClose={()=>store().setSelected(null)}/>}
    </div>
    {showTemplates&&<TemplateGallery language={language} platform={doc.nodes.find(n=>n.data.kind==="trigger")?.data.platform} onClose={()=>setShowTemplates(false)} onSelect={tplDoc=>{const id=store().createFlow(tplDoc.name,true);if(!id){setNotice(language==="ar"?"وصلت إلى الحد الأقصى لعدد التدفقات المحلية.":"Local flow limit reached.");return;}store().replace(tplDoc);setNotice(language==="ar"?"تم إنشاء مسودة جديدة من القالب دون استبدال تدفقاتك الحالية.":"Created a new draft from template without overwriting existing flows.");fitCanvas({padding:.2,maxZoom:1,duration:0},80);}}/>}
    {showAi&&<AiFlowAssistant key={aiPrompt??""} initialPrompt={aiPrompt} onClose={()=>setShowAi(false)} onApplied={message=>{setNotice(message);fitCanvas({padding:.2,maxZoom:1,duration:window.matchMedia?.("(prefers-reduced-motion: reduce)").matches?0:300},80);}}/>}
    {notice&&<div role="status" className="fs-toast" onClick={()=>setNotice("")}>{notice} ×</div>}
    <div className="fs-local-hint pointer-events-none hidden sm:block">{t("localOnly")}</div>
    {showSimulator&&<FlowSimulator language={language} doc={publishedPreview??doc} flowId={publishedPreview?"published-preview":activeFlowId} flows={publishedPreview?[{id:"published-preview",doc:publishedPreview,enabled:false}]:snapshotLibrary(activeFlowId,doc,flows).flows} onVisited={publishedPreview?undefined:setTrail} onClose={()=>{setShowSimulator(false);setPublishedPreview(null);}}/>}
  </div>;
}
export default function FlowBuilder(){
  return <Editor/>;
}
