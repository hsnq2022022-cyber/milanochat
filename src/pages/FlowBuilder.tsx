import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  ReactFlow, ReactFlowProvider, Background, BackgroundVariant, MiniMap, MarkerType,
  useReactFlow,
} from "@xyflow/react";
import type { Connection, Edge, XYPosition } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import "../flow/flowSkin.css";
import { ArrowRight, Plus, Play, Save, Upload, Download, Undo2, Redo2, LayoutGrid, Trash2, AlertTriangle, CheckCircle2, X, Copy, Send, Sparkles, MoreHorizontal, History, Cloud, Wand2, Unplug, Instagram, Facebook, MessageCircle } from "lucide-react";
import AutomationNode from "../flow/AutomationNode";
import AutomationEdge from "../flow/AutomationEdge";
import NodeEditor from "../flow/NodeEditor";
import FlowSimulator from "../flow/FlowSimulator";
import CloudDraftPanel from "../flow/CloudDraftPanel";
import FlowPublicationPanel from "../flow/FlowPublicationPanel";
import FlowSwitcher from "../flow/FlowSwitcher";
import WorkspaceTools from "../flow/WorkspaceTools";
import AiFlowAssistant from "../flow/AiFlowAssistant";
import { FlowIssuesContext, SKIN_COLOR, SKIN_ICON, skinHint } from "../flow/skin";
import type { NodeIssueSummary } from "../flow/skin";
import { SHEET_HALF } from "../flow/useBottomSheet";
import { KIND_LIST, LABELS, SAVE_KEY, canConnect, edgeFor, importFlow, makeNode, outputs } from "../flow/model";
import { useLayoutDirection } from "../flow/direction";
import { arrangeFlow, cardSize, findOpenPosition } from "../flow/layout";
import { useAddStepMenu } from "../flow/addMenu";
import type { FlowNode, FlowEdge, Kind, FlowDocument, FlowData } from "../flow/model";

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
import { CapabilityGateContext, UNAVAILABLE_BADGE, accountNotice, blockGate, type Gate } from "../flow/capabilityReasons";
import { commentTriggerProviderPlatform } from "../flow/serverPublicationValidation";
import type { ProviderPlatform } from "../flow/serverPublicationValidation";
import { triggerProviderPlatform } from "../flow/activationAccount";
import { explainPrompt, issueFix, issueText } from "../flow/issueActions";
import { staticUnsupportedReasons, unsupportedText, validateForRuntime } from "../flow/runtimeSupport";

// لا تعرض أدوات الحفظ السحابي في الإنتاج قبل تجهيز الجدول والموافقة على النشر.
const CLOUD_DRAFT_UI_ENABLED=(import.meta as ImportMeta & {env?:Record<string,string|undefined>}).env?.VITE_ENABLE_CLOUD_FLOW_DRAFTS==="true";
// Publishing revisions is safe to expose: the API never activates messaging on publish.
// Keep the runtime activation controls independently disabled until the server is verified.
const PUBLICATION_UI_ENABLED=(import.meta as ImportMeta & {env?:Record<string,string|undefined>}).env?.VITE_ENABLE_FLOW_PUBLICATION_PREVIEW!=="false";
const nodeTypes={flowNode:AutomationNode};
const edgeTypes={flowEdge:AutomationEdge};
const btn="fs-btn fs-btn-ghost";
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
  const nodesChanged=useFlowStore(s=>s.nodesChanged),edgesChanged=useFlowStore(s=>s.edgesChanged);
  const selected=doc.nodes.find(n=>n.id===selectedId)||null;
  const [showSimulator,setShowSimulator]=useState(false),[trail,setTrail]=useState<string[]>([]);
  const [publishedPreview,setPublishedPreview]=useState<FlowDocument|null>(null);
  const [showCloudDrafts,setShowCloudDrafts]=useState(false);
  // "publish": the one-step customer Publish panel (everyone); "advanced": the operator revisions panel.
  const [showPublications,setShowPublications]=useState<false|"publish"|"advanced">(false);
  const [showMore,setShowMore]=useState(false),[showAdvanced,setShowAdvanced]=useState(false);
  const moreRoot=useRef<HTMLDivElement>(null),moreButton=useRef<HTMLButtonElement>(null);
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
  // activeFlowId is the LOCAL editor id; the hook resolves the real server flow_key
  // (operator only; customers get the account from `accounts` alone).
  const {state:activation,toggle:toggleActivation,updateToLatest,activateRevision}=useFlowActivation(activeFlowId,showPublications,localCommentPlatform,operatorStatus,triggerPlatform);
  // Explicit revision choice (never defaults to latest); cleared when the managed server flow changes.
  const [selectedRevision,setSelectedRevision]=useState<number|null>(null);
  useEffect(()=>{setSelectedRevision(null);},[activation.serverKey]);
  const selectionStale=selectedRevision!==null&&activation.phase==="ready"&&!activation.revisions.includes(selectedRevision);
  // Editor gating from the server's per-account capabilities (UI only; the server
  // decides at publish/activation). Not loaded / failed / demo -> nothing gated.
  const capabilityState=useFlowCapabilities(activation.accountId,activeFlowId);
  // Local draft findings only gate activating the draft's own published flow.
  const editingOwnServerFlow=activation.serverKey===activeFlowId;
  const activeEnabled=activation.phase==="ready"&&activation.active;
  const activationLocked=activation.phase!=="ready"||activation.busy||(!activation.active&&!activation.canActivate);
  const [language,setLanguage]=useState<FlowLanguage>("ar");
  const t=(key:Parameters<typeof flowText>[0])=>flowText(key,language);
  const [isCompact,setIsCompact]=useState(()=>typeof window!=="undefined"&&window.innerWidth<768);
  useEffect(()=>{const media=window.matchMedia("(max-width: 767px)");const update=()=>setIsCompact(media.matches);update();media.addEventListener("change",update);return()=>media.removeEventListener("change",update);},[]);
  const [notice,setNotice]=useState(""),[edgeMenu,setEdgeMenu]=useState<EdgeMenu>(null),[showIssues,setShowIssues]=useState(false);
  const addRequest=useAddStepMenu(s=>s.request),openAdd=useAddStepMenu(s=>s.open),closeAdd=useAddStepMenu(s=>s.close);
  const autoLayoutPast=useRef<unknown>(null); // the automatic first-open arrangement is not a user edit
  const input=useRef<HTMLInputElement>(null),clipboard=useRef<FlowNode|null>(null),reconnectOk=useRef(true),justReconnected=useRef(false);
  const instance=useReactFlow<FlowNode,FlowEdge>();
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
      :instance.screenToFlowPosition({x:Math.round(window.innerWidth*.48),y:Math.round(window.innerHeight*.5)}));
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
          window.setTimeout(()=>instance.fitView({padding:.20,maxZoom:1,duration:300}),80);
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
        window.setTimeout(()=>instance.fitView({padding:.20,maxZoom:.85,duration:0}),350);
      }
    }catch{/* Browser may disable localStorage; manual layout stays available. */}
  },[activeFlowId,instance]);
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
      window.setTimeout(()=>instance.fitView({padding:.24,duration:350}),60);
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
    window.setTimeout(()=>instance.fitView({padding:.24,duration:350}),60);
    return true;
  };
  const validConnection=useCallback((c:Connection|Edge)=>canConnect(c as Connection,useFlowStore.getState().doc),[]);
  const reconnect=useCallback((old:FlowEdge,c:Connection)=>{
    if(!canConnect(c,useFlowStore.getState().doc,old.id)){reconnectOk.current=false;return;}
    useFlowStore.getState().reconnect(old,c);reconnectOk.current=true;
  },[]);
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
    window.setTimeout(()=>instance.fitView({padding:.22,maxZoom:1,duration:350}),75);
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
  const renderedNodes=useMemo(()=>doc.nodes.map(n=>({...n,className:trail.includes(n.id)?"flow-visited":""})),[doc.nodes,trail]);
  const renderedEdges=useMemo(()=>doc.edges.map(e=>({...e,animated:trail.includes(e.source)&&trail.includes(e.target)})),[doc.edges,trail]);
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
  // Phones: keep the selected card visible above the half-height step sheet (viewport pan only).
  useEffect(()=>{
    if(!isCompact||!selectedId)return;
    const timer=window.setTimeout(()=>{
      const node=instance.getInternalNode(selectedId),pane=document.querySelector(".flow-skin .react-flow")?.getBoundingClientRect();
      if(!node||!pane)return;
      const {x:vx,y:vy,zoom}=instance.getViewport(),abs=node.internals.positionAbsolute;
      const w=(node.measured.width??280)*zoom,h=(node.measured.height??160)*zoom;
      const sx=abs.x*zoom+vx,sy=abs.y*zoom+vy;
      const top=72,bottom=Math.min(pane.height,window.innerHeight*(1-SHEET_HALF)-pane.top)-16; // 72: below the workspace tools pill
      if(bottom-top<60)return;
      const fitsY=sy>=top&&sy+h<=bottom,fitsX=sx>=8&&sx+w<=pane.width-8;
      if(fitsY&&fitsX)return;
      const ty=fitsY?sy:(h>bottom-top?top:top+(bottom-top-h)/2),tx=fitsX?sx:(pane.width-w)/2;
      const reduce=window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      void instance.setViewport({x:vx+(tx-sx),y:vy+(ty-sy),zoom},{duration:reduce?0:320});
    },60);
    return()=>window.clearTimeout(timer);
  },[isCompact,selectedId,instance]);
  const switchTo=(id:string)=>{
    store().switchFlow(id);closeAdd();setNotice("تم فتح التدفق المحدد.");
    window.setTimeout(()=>instance.fitView({padding:.2,duration:200}),90);
  };
  const createNewFlow=()=>{
    if(flows.length>=30){setNotice("الحد الأقصى 30 تدفقًا محليًا.");return;}
    const created=store().createFlow();if(!created){setNotice("تعذّر إنشاء التدفق: وصلت إلى الحد الأقصى (30).");return;}
    closeAdd();setNotice("أُنشئ تدفق جديد. اربط الأزرار من لوحة الخطوة.");
    window.setTimeout(()=>instance.fitView({padding:.25}),120);
  };
  const createBlankFlow=()=>{
    if(flows.length>=30){setNotice("الحد الأقصى 30 تدفقًا محليًا.");return;}
    const created=store().createFlow("تدفق فارغ "+(flows.length+1),true);
    if(!created){setNotice("تعذّر إنشاء التدفق: وصلت إلى الحد الأقصى (30).");return;}
    closeAdd();setNotice("تم إنشاء تدفق فارغ يحتوي على نقطة البداية فقط. التدفق القديم محفوظ.");
    window.setTimeout(()=>instance.fitView({padding:.25}),120);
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
        <FlowSwitcher flows={flows} activeFlowId={activeFlowId} activeName={doc.name} liveDoc={doc} language={language} onSwitch={switchTo} onCreate={createNewFlow} onBlank={createBlankFlow}/>
        <button type="button" data-testid="flow-issues" className={"fs-ibtn fs-issues-btn "+issueTone} title={t("check")}
          aria-label={t("check")+" — "+(language==="en"?errors.length+" errors, "+warnings.length+" warnings":errors.length+" أخطاء، "+warnings.length+" تحذيرات")}
          aria-expanded={showIssues} onClick={()=>{setShowIssues(v=>!v);setPublishBlocked(false);}}>
          {errors.length?<AlertTriangle size={18}/>:<CheckCircle2 size={18}/>}
          {issueCount>0&&<span className="fs-count" aria-hidden="true">{issueCount>99?"99+":issueCount}</span>}
        </button>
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
        <CapabilityGateContext.Provider value={capabilityGates}>
        <FlowIssuesContext.Provider value={nodeIssues}>
        <ReactFlow<FlowNode,FlowEdge>
          nodes={renderedNodes} edges={renderedEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
          onNodesChange={nodesChanged} onEdgesChange={edgesChanged}
          onNodeClick={(_,n)=>store().setSelected(n.id)}
          onPaneClick={()=>{store().setSelected(null);setEdgeMenu(null);closeAdd();setShowIssues(false);}}
          onNodeDragStart={()=>store().pushHistory()}
          onConnect={c=>store().connect(c)}
          isValidConnection={validConnection}
          edgesReconnectable
          connectionRadius={40}
          reconnectRadius={16}
          onReconnectStart={()=>{reconnectOk.current=false;justReconnected.current=true;}}
          onReconnect={reconnect}
          onReconnectEnd={(_,edge,__,connectionState)=>{
            if(!reconnectOk.current&&connectionState.toHandle===null)store().deleteEdge(edge.id);
            reconnectOk.current=true;
            window.setTimeout(()=>{justReconnected.current=false;},60);
          }}
          onBeforeDelete={async({nodes,edges})=>{
             if(nodes.some(n=>n.data.kind==="trigger")&&!window.confirm("حذف البداية سيجعل التدفق بلا Trigger. هل تريد المتابعة؟"))return false;
             const deletedNodes=new Set(nodes.map(n=>n.id)),deletedEdges=new Set(edges.map(e=>e.id));
             const state=useFlowStore.getState(),current=state.doc;
             const nextNodes=current.nodes.filter(n=>!deletedNodes.has(n.id));
             const nextEdges=current.edges.filter(e=>!deletedEdges.has(e.id)&&!deletedNodes.has(e.source)&&!deletedNodes.has(e.target));
             if(nextNodes.length!==current.nodes.length||nextEdges.length!==current.edges.length)
               state.replace({...current,nodes:nextNodes,edges:nextEdges});
             // React Flow's separate node/edge remove events would create two undo entries.
             // We applied the complete deletion atomically and cancel the default change events.
             return false;
           }}
          onEdgeContextMenu={(e,edge)=>{e.preventDefault();setEdgeMenu({id:edge.id,x:e.clientX,y:e.clientY});}}
          onConnectEnd={(e,state)=>{
            if(justReconnected.current||state.isValid||!state.fromNode||!state.fromHandle||state.toHandle)return;
            if(!("clientX" in e))return;
            const pos=instance.screenToFlowPosition({x:e.clientX,y:e.clientY});
            openAdd({source:state.fromNode.id,port:state.fromHandle.id||"next",position:pos,x:e.clientX,y:e.clientY});
          }}
          deleteKeyCode={["Delete","Backspace"]}
          defaultEdgeOptions={{type:"flowEdge",interactionWidth:24,markerEnd:{type:MarkerType.ArrowClosed,width:17,height:17,color:"#87A39A"}}}
          minZoom={.2} maxZoom={2} fitView fitViewOptions={{padding:.28,maxZoom:.8}}
          onInit={api=>{window.setTimeout(()=>{void api.fitView({padding:.20,maxZoom:.85,duration:0});},470);}}
          snapToGrid snapGrid={[20,20]}
          selectionOnDrag={!isCompact} panOnDrag={isCompact?true:[1,2]} multiSelectionKeyCode={["Shift","Control","Meta"]}
          colorMode="dark" connectionLineStyle={{stroke:"#3DD189",strokeWidth:2.4,strokeDasharray:"6 6"}}
          proOptions={{hideAttribution:true}}
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1.6} color="#173D30"/>
          <MiniMap nodeColor={n=>SKIN_COLOR[(n.data as FlowNode["data"]).kind]||"#3DD189"} nodeBorderRadius={8} className="fs-minimap !hidden md:!block" maskColor="rgba(2,12,8,.7)" pannable zoomable />
        </ReactFlow>
        </FlowIssuesContext.Provider>
        </CapabilityGateContext.Provider>
        <WorkspaceTools language={language}/>
        <div className="fs-canvas-actions nodrag nopan" role="toolbar" aria-label={t("canvasActions")}>
          <button type="button" data-testid="ai-flow-fab" className="fs-cbtn is-ai" aria-haspopup="dialog" aria-label={t("aiAssistant")} title={t("aiAssistant")} onClick={()=>{setAiPrompt(undefined);setShowAi(true);}}>
            <Sparkles size={19} aria-hidden="true"/></button>
          <button type="button" data-testid="flow-test" className="fs-cbtn" aria-label={t("preview")} title={t("preview")} onClick={()=>setShowSimulator(true)}><Play size={18} aria-hidden="true"/></button>
          <span className="fs-cbtn-sep" aria-hidden="true"/>
          <button type="button" className="fs-cbtn" aria-label={t("undoShort")} title={t("undo")} onClick={()=>store().undo()}><Undo2 size={18} aria-hidden="true"/></button>
          <button type="button" className="fs-cbtn" aria-label={t("redoShort")} title={t("redo")} onClick={()=>store().redo()}><Redo2 size={18} aria-hidden="true"/></button>
        </div>

        <button className="fs-fab nodrag" title={t("add")} aria-label={t("openAdd")} aria-expanded={paletteAnchored} onClick={e=>{if(paletteAnchored){closeAdd();return;}openAdd({x:e.clientX,y:e.clientY});}}><Plus size={28}/></button>
        {showIssues&&<div className="fs-popover fs-issues" data-testid="flow-issues-panel" dir={language==="ar"?"rtl":"ltr"}>
          <div className="flex items-center justify-between gap-2"><h3 className="fs-display text-lg">{t("flowIssues")}</h3><button className="fs-ibtn fs-ibtn-sm" onClick={()=>setShowIssues(false)} aria-label={language==="ar"?"إغلاق الفحص":"Close validation"}><X size={18}/></button></div>
          {publishBlocked&&errors.length>0&&<p role="alert" data-testid="flow-publish-blocked" className="mt-2 rounded-lg border border-[#F45B69]/50 bg-[#F45B69]/10 p-2 text-sm font-bold text-[#FDA4AE]">{t("publishBlocked")}</p>}
          {issues.length?<div className="mt-3 max-h-[60dvh] space-y-2 overflow-y-auto text-xs">{issues.slice(0,30).map((issue,i)=>{
            const goTo=()=>{
              if(issue.nodeId){
                const node=doc.nodes.find(n=>n.id===issue.nodeId);
                if(node){store().setSelected(node.id);void instance.setCenter(node.position.x+140,node.position.y+90,{zoom:1,duration:350});}
              }
              setShowIssues(false);setPublishBlocked(false);
            };
            const fix=issueFix(issue,doc);
            return <div key={i} data-testid="flow-issue-row" data-severity={issue.severity} className="rounded-xl border border-[var(--fs-line)] p-1">
              <button type="button" className={"fs-issue "+(issue.severity==="warning"?"is-warning":"is-error")} onClick={goTo}>{issue.severity==="warning"?"⚠ "+(language==="en"?"Warning: ":"تحذير: "):"● "+(language==="en"?"Error: ":"خطأ: ")}{issueText(issue,doc,language)}</button>
              <div className="flex flex-wrap gap-1.5 px-1 pb-1">
                {issue.nodeId&&<button type="button" data-testid="flow-issue-goto" className="fs-btn fs-btn-ghost min-h-11" onClick={goTo}>{t("issueGoTo")}</button>}
                {fix&&<button type="button" data-testid="flow-issue-fix" className="fs-btn fs-btn-primary min-h-11" onClick={()=>{store().replace(fix.apply(useFlowStore.getState().doc));}}>{t("issueFix")}</button>}
                <button type="button" data-testid="flow-issue-explain" className="fs-btn fs-btn-ghost min-h-11" onClick={()=>{setAiPrompt(explainPrompt(issue,doc,language));setShowIssues(false);setPublishBlocked(false);setShowAi(true);}}><Sparkles size={14} aria-hidden="true"/>{t("issueExplain")}</button>
              </div>
            </div>;})}</div>:<p className="mt-3 flex items-center gap-2 text-sm text-[#3DD189]"><CheckCircle2 size={18}/> {language==="en"?"No structural problems found.":"لا توجد أخطاء بنيوية مكتشفة."}</p>}
        </div>}
        {edgeMenu&&<div className="fs-popover fixed z-50 min-w-40 p-2" style={{left:Math.min(window.innerWidth-180,edgeMenu.x),top:Math.min(window.innerHeight-150,edgeMenu.y)}} onClick={e=>e.stopPropagation()}>
          <button className={btn+" mb-2 w-full"} onClick={()=>insertOnEdge(edgeMenu.id)}><Plus size={15}/> إدراج خطوة</button>
          <button className={btn+" fs-btn-danger w-full"} onClick={()=>{store().deleteEdge(edgeMenu.id);setEdgeMenu(null);}}><Trash2 size={15}/> حذف الاتصال</button>
        </div>}

        {addRequest&&<div role="dialog" aria-label="إضافة خطوة" data-testid="add-step-menu"
          className={"fs-palette"+(paletteAnchored?" is-anchored":"")}
          style={paletteAnchored?undefined:{left:Math.max(8,Math.min(window.innerWidth-300,addRequest.x-24)),top:Math.max(55,Math.min(window.innerHeight-355,addRequest.y+8))}}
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
      {selected&&<NodeEditor node={selected} language={language} capabilityNotice={capabilityGates.get(selected.id)?.text??null} onClose={()=>store().setSelected(null)}/>}
    </div>
    {showAi&&<AiFlowAssistant key={aiPrompt??""} initialPrompt={aiPrompt} onClose={()=>setShowAi(false)} onApplied={message=>{setNotice(message);window.setTimeout(()=>void instance.fitView({padding:.2,maxZoom:1,duration:window.matchMedia?.("(prefers-reduced-motion: reduce)").matches?0:300}),80);}}/>}
    {notice&&<div role="status" className="fs-toast" onClick={()=>setNotice("")}>{notice} ×</div>}
    <div className="fs-local-hint pointer-events-none hidden sm:block">{t("localOnly")}</div>
    {showSimulator&&<FlowSimulator language={language} doc={publishedPreview??doc} flowId={publishedPreview?"published-preview":activeFlowId} flows={publishedPreview?[{id:"published-preview",doc:publishedPreview,enabled:false}]:snapshotLibrary(activeFlowId,doc,flows).flows} onVisited={publishedPreview?undefined:setTrail} onClose={()=>{setShowSimulator(false);setPublishedPreview(null);}}/>}
  </div>;
}
export default function FlowBuilder(){
  return <ReactFlowProvider><Editor/></ReactFlowProvider>;
}
