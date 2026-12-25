import dagre from "@dagrejs/dagre";
import type { FlowDocument } from "./model";
import { cardSize } from "./place.ts";
import type { LayoutDirection } from "./place.ts";

export { cardSize, findOpenPosition } from "./place.ts";
export type { LayoutDirection } from "./place.ts";

export function arrangeFlow(doc:FlowDocument,direction:LayoutDirection="TB"):FlowDocument{
  if(!doc.nodes.length)return doc;
  const graph=new dagre.graphlib.Graph({multigraph:true});
  graph.setDefaultEdgeLabel(()=>({}));
  graph.setGraph({rankdir:direction,nodesep:110,ranksep:140,marginx:65,marginy:65,ranker:"network-simplex"});
  for(const node of doc.nodes)graph.setNode(node.id,cardSize(node));
  for(const edge of doc.edges){
    if(graph.hasNode(edge.source)&&graph.hasNode(edge.target)&&edge.source!==edge.target)
      graph.setEdge(edge.source,edge.target,{},edge.id);
  }
  dagre.layout(graph);
  return {...doc,nodes:doc.nodes.map(node=>{
    const p=graph.node(node.id);
    if(!p||!Number.isFinite(p.x)||!Number.isFinite(p.y))return node;
    const size=cardSize(node);
    return {...node,position:{x:Math.round(p.x-size.width/2),y:Math.round(p.y-size.height/2)}};
  })};
}
