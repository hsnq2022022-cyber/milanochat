/**
 * The xyflow graph canvas of the Flow Builder, split out of FlowBuilder.tsx so it can be
 * lazy-loaded: the phone-first step list (StepListView) never downloads or parses the
 * @xyflow/react runtime. Same document, same store, same handlers as before the split.
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { ReactNode } from "react";
import {
  ReactFlow, ReactFlowProvider, Background, BackgroundVariant, MiniMap, MarkerType, useReactFlow,
  applyNodeChanges, applyEdgeChanges, reconnectEdge,
} from "@xyflow/react";
import type { Connection, Edge, XYPosition, FitViewOptions } from "@xyflow/react";
import AutomationNode from "./AutomationNode";
import AutomationEdge from "./AutomationEdge";
import WorkspaceTools from "./WorkspaceTools";
import { FlowIssuesContext, SKIN_COLOR } from "./skin";
import type { NodeIssueSummary } from "./skin";
import { CapabilityGateContext } from "./capabilityReasons";
import type { Gate } from "./capabilityReasons";
import { SHEET_HALF } from "./useBottomSheet";
import { canConnect } from "./model";
import type { FlowEdge, FlowNode } from "./model";
import { registerCanvasAppliers, useFlowStore } from "./store";
import { useAddStepMenu } from "./addMenu";
import type { FlowLanguage } from "./uiLocale";

// Only this module emits React Flow node/edge changes, so the store gets the helpers here.
registerCanvasAppliers({applyNodeChanges,applyEdgeChanges,reconnectEdge});

/** Viewport calls the builder shell makes on the graph (absent while the list view is shown). */
export type CanvasApi={
  fitView:(options?:FitViewOptions<FlowNode>)=>void;
  screenToFlowPosition:(point:XYPosition)=>XYPosition;
  setCenter:(x:number,y:number,options?:{zoom?:number;duration?:number})=>void;
};
const nodeTypes={flowNode:AutomationNode};
const edgeTypes={flowEdge:AutomationEdge};

type Props={
  trail:string[];
  isCompact:boolean;
  language:FlowLanguage;
  nodeIssues:ReadonlyMap<string,NodeIssueSummary>;
  capabilityGates:ReadonlyMap<string,Gate>;
  onReady:(api:CanvasApi|null)=>void;
  onPaneClick:()=>void;
  onEdgeContextMenu:(id:string,x:number,y:number)=>void;
  /** Canvas overlays (quick actions, add button): rendered once the canvas is mounted. */
  children?:ReactNode;
};

function Canvas({trail,isCompact,language,nodeIssues,capabilityGates,onReady,onPaneClick,onEdgeContextMenu,children}:Props){
  const doc=useFlowStore(s=>s.doc),selectedId=useFlowStore(s=>s.selectedId);
  const nodesChanged=useFlowStore(s=>s.nodesChanged),edgesChanged=useFlowStore(s=>s.edgesChanged);
  const store=useFlowStore.getState;
  const openAdd=useAddStepMenu(s=>s.open);
  const instance=useReactFlow<FlowNode,FlowEdge>();
  const reconnectOk=useRef(true),justReconnected=useRef(false);
  useEffect(()=>{
    onReady({
      fitView:options=>{void instance.fitView(options);},
      screenToFlowPosition:point=>instance.screenToFlowPosition(point),
      setCenter:(x,y,options)=>{void instance.setCenter(x,y,options);},
    });
    return()=>onReady(null);
  },[instance,onReady]);
  const validConnection=useCallback((c:Connection|Edge)=>canConnect(c as Connection,useFlowStore.getState().doc),[]);
  const reconnect=useCallback((old:FlowEdge,c:Connection)=>{
    if(!canConnect(c,useFlowStore.getState().doc,old.id)){reconnectOk.current=false;return;}
    useFlowStore.getState().reconnect(old,c);reconnectOk.current=true;
  },[]);
  const renderedNodes=useMemo(()=>doc.nodes.map(n=>({...n,className:trail.includes(n.id)?"flow-visited":""})),[doc.nodes,trail]);
  const renderedEdges=useMemo(()=>doc.edges.map(e=>({...e,animated:trail.includes(e.source)&&trail.includes(e.target)})),[doc.edges,trail]);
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

  return <>
    <CapabilityGateContext.Provider value={capabilityGates}>
    <FlowIssuesContext.Provider value={nodeIssues}>
    <ReactFlow<FlowNode,FlowEdge>
      nodes={renderedNodes} edges={renderedEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
      onNodesChange={nodesChanged} onEdgesChange={edgesChanged}
      onNodeClick={(_,n)=>store().setSelected(n.id)}
      onPaneClick={onPaneClick}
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
      onEdgeContextMenu={(e,edge)=>{e.preventDefault();onEdgeContextMenu(edge.id,e.clientX,e.clientY);}}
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
    {children}
  </>;
}

export default function FlowCanvas(props:Props){
  return <ReactFlowProvider><Canvas {...props}/></ReactFlowProvider>;
}
