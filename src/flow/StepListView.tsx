/**
 * Phone-first vertical STEP LIST of the open flow: the same FlowDocument and store as the
 * graph, read through the pure derivation in stepList.ts. Presentation only:
 *  - tapping a card selects the node -> the existing NodeEditor bottom sheet opens;
 *  - "+" slots open the existing add-step menu with the same {source, port} intent the
 *    canvas "+" uses, so FlowBuilder.addNode inserts and re-links exactly as on the graph;
 *  - undo/redo, delete/duplicate (NodeEditor), autosave and validation are the existing ones.
 * Cards are memoized by node data, so typing in the editor re-renders only the edited card.
 */
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { AlertTriangle, ChevronDown, CornerDownLeft, List, Network, Plus } from "lucide-react";
import { LABELS } from "./model";
import type { FlowNode } from "./model";
import { useFlowStore } from "./store";
import { useAddStepMenu } from "./addMenu";
import { PLATFORM_COLOR, SKIN_COLOR, SKIN_ICON } from "./skin";
import type { NodeIssueSummary } from "./skin";
import type { Gate } from "./capabilityReasons";
import { UNAVAILABLE_BADGE } from "./capabilityReasons";
import { SHEET_HALF, useCompactViewport } from "./useBottomSheet";
import { buildStepTree, flattenStepTree, portLabel, stepSummary } from "./stepList";
import type { StepPort } from "./stepList";
import { flowKindLabel, flowText } from "./uiLocale";
import type { FlowLanguage, FlowUIText } from "./uiLocale";

export type FlowViewMode="list"|"graph";

/** Two-option view switch (قائمة / مخطط). Same buttons in the list toolbar and the graph's quick actions. */
export function ViewToggle({view,onChange,language,vertical=false}:{view:FlowViewMode;onChange:(view:FlowViewMode)=>void;language:FlowLanguage;vertical?:boolean}){
  const t=(k:FlowUIText)=>flowText(k,language);
  const option=(mode:FlowViewMode,Icon:typeof List,label:FlowUIText,long:FlowUIText)=>
    <button type="button" data-testid={"flow-view-"+mode} className="fs-view-opt" aria-pressed={view===mode}
      title={t(long)} onClick={()=>{if(view!==mode)onChange(mode);}}>
      <Icon size={vertical?15:16} aria-hidden="true"/><span>{t(label)}</span>
    </button>;
  return <div role="group" aria-label={t("viewMode")} data-testid="flow-view-toggle" className={"fs-view-toggle"+(vertical?" is-vertical":"")}>
    {option("list",List,"viewList","viewListLong")}
    {option("graph",Network,"viewGraph","viewGraphLong")}
  </div>;
}

/** Collapsed branch groups per flow, kept while the list unmounts (graph view) and remounts. */
const collapsedMemory=new Map<string,ReadonlySet<string>>();

type CardProps={
  node:FlowNode;number:number;depth:number;selected:boolean;language:FlowLanguage;
  errors:number;warnings:number;firstIssue:string;gate:string;gotoTarget:FlowNode|undefined;
  onOpen:(id:string)=>void;
};
const StepCard=memo(function StepCard({node,number,depth,selected,language,errors,warnings,firstIssue,gate,gotoTarget,onOpen}:CardProps){
  const d=node.data,t=(k:FlowUIText)=>flowText(k,language);
  const summary=useMemo(()=>stepSummary(node,{version:3,name:"",nodes:gotoTarget?[gotoTarget]:[],edges:[]},language),
    [d,gotoTarget?.data,language]); // by data: positions change on every arrange, data does not
  const Icon=SKIN_ICON[d.kind];
  const color=d.kind==="trigger"?(PLATFORM_COLOR[d.platform]||SKIN_COLOR.trigger):SKIN_COLOR[d.kind];
  const kind=flowKindLabel(d.kind,language,LABELS[d.kind]);
  const title=d.title||kind;
  const issue=errors?t("slErrors")+": "+errors:warnings?t("slWarnings")+": "+warnings:"";
  return <div className="fs-sl-row" style={{"--d":Math.min(depth,6)} as CSSProperties}>
    <button type="button" data-step-card={node.id} data-kind={d.kind} data-testid="step-card"
      className={"fs-sl-card"+(selected?" is-selected":"")+(errors?" has-error":warnings?" has-warning":"")}
      style={{"--c":color} as CSSProperties} aria-current={selected?"step":undefined}
      aria-label={t("slStep")+" "+number+": "+title+" — "+kind+(issue?" — "+issue:"")}
      onClick={()=>onOpen(node.id)}>
      <span className="fs-sl-num" aria-hidden="true"><bdi>{number}</bdi></span>
      <span className="fs-node-ico" aria-hidden="true"><Icon size={18}/></span>
      <span className="fs-sl-body">
        <span className="fs-sl-head">
          <span className="fs-sl-title" dir="auto">{title}</span>
          {(errors>0||warnings>0)&&<span data-testid="step-card-issue" className={"fs-sl-issue "+(errors?"is-error":"is-warning")} title={firstIssue}>
            <AlertTriangle size={12} strokeWidth={2.6} aria-hidden="true"/><bdi>{errors||warnings}</bdi></span>}
        </span>
        <span className="fs-sl-kind">{kind}{summary.meta&&<> · <bdi>{summary.meta}</bdi></>}</span>
        {summary.parts?.length
          // Keywords: each isolated, so a Latin first keyword does not flip the line's direction.
          ?<span className="fs-sl-sum">{summary.parts.map((w,i)=><Fragment key={i}>{i?"، ":""}<bdi>{w}</bdi></Fragment>)}</span>
          :summary.text&&<span className="fs-sl-sum" dir="auto">{summary.text}</span>}
        {gate&&<span data-testid="step-card-gate" className="fs-sl-gate" title={gate}><AlertTriangle size={11} aria-hidden="true"/>{UNAVAILABLE_BADGE[language]}</span>}
      </span>
    </button>
  </div>;
},(a,b)=>a.node.id===b.node.id&&a.node.data===b.node.data&&a.number===b.number&&a.depth===b.depth&&a.selected===b.selected&&
  a.language===b.language&&a.errors===b.errors&&a.warnings===b.warnings&&a.firstIssue===b.firstIssue&&a.gate===b.gate&&
  a.gotoTarget?.data===b.gotoTarget?.data&&a.onOpen===b.onOpen);

const SlotRow=memo(function SlotRow({source,port,place,depth,language,label}:{source:string|null;port:string|null;place:"between"|"end"|"empty";depth:number;language:FlowLanguage;label:string}){
  const openAdd=useAddStepMenu(s=>s.open);
  const t=(k:FlowUIText)=>flowText(k,language);
  const open=(e:MouseEvent<HTMLButtonElement>)=>{
    e.stopPropagation();
    // Anchor the menu to the button (keyboard clicks carry no pointer position).
    const r=e.currentTarget.getBoundingClientRect();
    openAdd(source?{source,port:port??undefined,x:r.left+r.width/2,y:r.bottom}:{x:r.left+r.width/2,y:r.bottom});
  };
  const wide=place==="empty"||!source;
  const name=wide?(source?t("slAddHere"):t("slAddStart")):place==="between"?t("slInsert"):t("slAddAfter")+" "+label;
  return <div className={"fs-sl-row fs-sl-slot is-"+place} style={{"--d":Math.min(depth,6)} as CSSProperties}>
    <button type="button" data-testid={"step-slot-"+place} className={wide?"fs-sl-add-wide":"fs-sl-add"} aria-label={name} title={name} onClick={open}>
      <Plus size={wide?17:18} aria-hidden="true"/>{wide&&<span>{name}</span>}
    </button>
  </div>;
});

const BranchRow=memo(function BranchRow({id,port,color,collapsed,steps,empty,depth,language,onToggle}:{id:string;port:StepPort;color:string;collapsed:boolean;steps:number;empty:boolean;depth:number;language:FlowLanguage;onToggle:(key:string)=>void}){
  const t=(k:FlowUIText)=>flowText(k,language);
  const label=portLabel(port,language);
  const negative=port.kind==="no"||port.kind==="error"||port.kind==="invalid"||port.kind==="extra";
  return <div className="fs-sl-row" style={{"--d":Math.min(depth,6)} as CSSProperties}>
    <button type="button" data-testid="step-branch" data-port-kind={port.kind} className={"fs-sl-branch"+(negative?" is-negative":"")}
      style={{"--c":color} as CSSProperties} aria-expanded={!collapsed}
      aria-label={(collapsed?t("slExpand"):t("slCollapse"))+": "+label+(steps?" ("+steps+" "+t("slSteps")+")":"")}
      onClick={()=>onToggle(id)}>
      <ChevronDown size={17} aria-hidden="true" className="fs-sl-chev"/>
      <span className="fs-sl-branch-label" dir="auto">{label}</span>
      <span className="fs-sl-branch-count" aria-hidden="true">{empty?"—":<><bdi>{steps}</bdi> {t("slSteps")}</>}</span>
    </button>
  </div>;
});

const LinkRow=memo(function LinkRow({nodeId,number,title,via,depth,language,onJump}:{nodeId:string;number:number;title:string;via:"edge"|"goto";depth:number;language:FlowLanguage;onJump:(id:string)=>void}){
  const t=(k:FlowUIText)=>flowText(k,language);
  const text=(via==="goto"?t("slJumps"):t("slContinues"))+" "+number;
  return <div className="fs-sl-row" style={{"--d":Math.min(depth,6)} as CSSProperties}>
    <button type="button" data-testid="step-link" className="fs-sl-link" aria-label={text+": "+title} onClick={()=>onJump(nodeId)}>
      <CornerDownLeft size={16} aria-hidden="true"/>
      <span>{t(via==="goto"?"slJumps":"slContinues")} <bdi>{number}</bdi></span>
      <span className="fs-sl-link-title" dir="auto">{title}</span>
    </button>
  </div>;
});

type Props={
  language:FlowLanguage;
  nodeIssues:ReadonlyMap<string,NodeIssueSummary>;
  capabilityGates:ReadonlyMap<string,Gate>;
  /** Toolbar row (view switch, AI, preview, undo/redo) shown above the list. */
  toolbar?:ReactNode;
};

export default function StepListView({language,nodeIssues,capabilityGates,toolbar}:Props){
  const doc=useFlowStore(s=>s.doc),selectedId=useFlowStore(s=>s.selectedId),flowId=useFlowStore(s=>s.activeFlowId);
  const compact=useCompactViewport();
  const t=(k:FlowUIText)=>flowText(k,language);
  const scroller=useRef<HTMLDivElement>(null);
  const [collapsed,setCollapsedState]=useState<ReadonlySet<string>>(()=>collapsedMemory.get(flowId)??new Set());
  const [reveal,setReveal]=useState<{id:string;focus:boolean}|null>(null);
  useEffect(()=>{setCollapsedState(collapsedMemory.get(flowId)??new Set());},[flowId]);
  const setCollapsed=useCallback((update:(prev:ReadonlySet<string>)=>ReadonlySet<string>)=>{
    setCollapsedState(prev=>{const next=update(prev);collapsedMemory.set(useFlowStore.getState().activeFlowId,next);return next;});
  },[]);
  const tree=useMemo(()=>buildStepTree(doc),[doc]);
  const rows=useMemo(()=>flattenStepTree(tree,collapsed),[tree,collapsed]);
  const byId=useMemo(()=>new Map(doc.nodes.map(n=>[n.id,n])),[doc.nodes]);
  const onOpen=useCallback((id:string)=>useFlowStore.getState().setSelected(id),[]);
  const onToggle=useCallback((key:string)=>setCollapsed(prev=>{
    const next=new Set(prev);if(next.has(key))next.delete(key);else next.add(key);return next;
  }),[setCollapsed]);
  const onJump=useCallback((id:string)=>setReveal({id,focus:true}),[]);

  // Reveal the selected card (e.g. "go to step" from the issues list) above the half-height sheet.
  useEffect(()=>{if(selectedId)setReveal({id:selectedId,focus:false});},[selectedId]);
  useEffect(()=>{
    if(!reveal)return;
    const hidden=(tree.ancestors.get(reveal.id)||[]).filter(k=>collapsed.has(k));
    if(hidden.length){setCollapsed(prev=>{const next=new Set(prev);hidden.forEach(k=>next.delete(k));return next;});return;}
    const frame=window.requestAnimationFrame(()=>{
      setReveal(null);
      const box=scroller.current,card=box?.querySelector<HTMLElement>(`[data-step-card="${CSS.escape(reveal.id)}"]`);
      if(!box||!card)return;
      const area=box.getBoundingClientRect(),r=card.getBoundingClientRect();
      const top=area.top+8,bottom=Math.min(area.bottom,compact&&useFlowStore.getState().selectedId?window.innerHeight*(1-SHEET_HALF):area.bottom)-8;
      const delta=r.top<top?r.top-top:r.bottom>bottom?Math.min(r.bottom-bottom,r.top-top):0;
      if(delta)box.scrollBy({top:delta,behavior:window.matchMedia?.("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"});
      if(reveal.focus){
        card.focus({preventScroll:true});
        card.setAttribute("data-flash","true");
        window.setTimeout(()=>card.removeAttribute("data-flash"),1300);
      }
    });
    return()=>window.cancelAnimationFrame(frame);
  },[reveal,collapsed,tree,compact,setCollapsed]);

  const large=tree.cardCount>40;
  return <div className="fs-sl-wrap" data-testid="step-list-view">
    {toolbar}
    <div ref={scroller} role="region" aria-label={t("stepList")} data-testid="step-list"
      className={"fs-sl"+(large?" is-large":"")+(compact&&selectedId?" has-sheet":"")}>
      <div className="fs-sl-col">
        {!tree.rootId&&<p className="fs-sl-note">{t("slNoStart")}</p>}
        {rows.map(row=>{
          switch(row.type){
            case "step":{
              const node=byId.get(row.nodeId);if(!node)return null;
              const issue=nodeIssues.get(row.nodeId);
              const target=node.data.kind==="goto"?byId.get(node.data.gotoNode):undefined;
              return <StepCard key={row.key} node={node} number={row.number} depth={row.depth} selected={row.nodeId===selectedId}
                language={language} errors={issue?.errors||0} warnings={issue?.warnings||0} firstIssue={issue?.first||""}
                gate={capabilityGates.get(row.nodeId)?.text||""} gotoTarget={target} onOpen={onOpen}/>;
            }
            case "slot":{
              const source=row.source?byId.get(row.source):undefined;
              return <SlotRow key={row.key} source={row.source} port={row.port} place={row.place} depth={row.depth} language={language}
                label={source?(source.data.title||LABELS[source.data.kind]):""}/>;
            }
            case "branch":{
              const source=byId.get(row.source);
              return <BranchRow key={row.key} id={row.key} port={row.port} color={source?SKIN_COLOR[source.data.kind]:SKIN_COLOR.question}
                collapsed={row.collapsed} steps={row.steps} empty={row.empty} depth={row.depth} language={language} onToggle={onToggle}/>;
            }
            case "link":{
              const target=byId.get(row.nodeId);
              return <LinkRow key={row.key} nodeId={row.nodeId} number={row.number} via={row.via} depth={row.depth} language={language}
                title={target?(target.data.title||LABELS[target.data.kind]):""} onJump={onJump}/>;
            }
            case "section":
              return <div key={row.key} className="fs-sl-section" data-testid="step-list-unconnected">
                <h3 className="fs-display">{t("slUnconnected")} (<bdi>{row.count}</bdi>)</h3>
                <p>{t("slUnconnectedHint")}</p>
              </div>;
          }
        })}
      </div>
    </div>
  </div>;
}

