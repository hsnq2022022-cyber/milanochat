/** Pure gallery editing (src/flow/galleryEdit.ts): contentBlocks/options/cardId and edge cleanup. */
import {test} from "node:test";
import assert from "node:assert/strict";
import {makeNode,edgeFor,type FlowDocument} from "../src/flow/model.ts";
import {galleryProblem,isGalleryQuestion,galleryCardViews} from "../src/flow/galleryQuestion.ts";
import {toGallery,fromGallery,addCard,removeCard,moveCard,patchCard,addButton,removeButton,patchButtonLabel} from "../src/flow/galleryEdit.ts";

let n=0;const ids=()=>"id"+(++n);
function base(extra={}):{doc:FlowDocument;q:string}{
 const q=makeNode("question",{x:0,y:0},{inputMode:"buttons",text:"اختر",options:[],...extra});
 const t=makeNode("message",{x:0,y:300},{text:"x"});
 return {doc:{name:"t",nodes:[q,t],edges:[]} as unknown as FlowDocument,q:q.id};
}
const data=(d:FlowDocument,q:string)=>d.nodes.find(x=>x.id===q)!.data;
const connect=(d:FlowDocument,q:string,handle:string)=>({...d,edges:[...d.edges,edgeFor({source:q,sourceHandle:handle,target:d.nodes[1].id,targetHandle:"in"})]});

test("empty question -> gallery with 2 cards, each with a button carrying its cardId",()=>{
 const {doc,q}=base();const g=toGallery(doc,q,ids);const d=data(g,q);
 assert.ok(isGalleryQuestion(d));assert.equal(d.text,"");assert.equal(d.image,"");assert.equal(d.contentBlocks!.length,2);
 for(const c of d.contentBlocks!)assert.ok(d.options.some(o=>o.cardId===c.id));
 assert.equal(galleryProblem(d),"gallery_image_url");
});
test("image card question -> gallery keeps image, text becomes card 1 title, buttons move to card 1",()=>{
 const {doc,q}=base({contentBlocks:[{id:"c1",type:"image",url:"https://x.supabase.co/a.jpg",text:""}],options:[{id:"o1",label:"نعم"}]});
 const d=data(toGallery(doc,q,ids),q);
 assert.equal(d.contentBlocks![0].id,"c1");assert.equal(d.contentBlocks![0].text,"اختر");
 assert.equal(d.options.find(o=>o.id==="o1")!.cardId,"c1");
});
test("website/flow buttons are not carried into a gallery; their edges are dropped",()=>{
 const {doc,q}=base({options:[{id:"o1",label:"a",action:"website",url:"https://a.com"},{id:"o2",label:"b"}]});
 const g=toGallery(connect(connect(doc,q,"o1"),q,"o2"),q,ids);
 assert.ok(!data(g,q).options.some(o=>o.id==="o1"));
 assert.deepEqual(g.edges.map(e=>e.sourceHandle),["o2"]);
});
test("add card (max 10) / remove card (min 2) / buttons cap 3 / keep >=1 button",()=>{
 const {doc,q}=base();let g=toGallery(doc,q,ids);
 for(let i=0;i<20;i++)g=addCard(g,q,ids);
 assert.equal(data(g,q).contentBlocks!.length,10);
 const cardId=data(g,q).contentBlocks![0].id;
 for(let i=0;i<5;i++)g=addButton(g,q,cardId,ids);
 assert.equal(data(g,q).options.filter(o=>o.cardId===cardId).length,3);
 const only=data(g,q).contentBlocks![1].id,oid=data(g,q).options.find(o=>o.cardId===only)!.id;
 assert.equal(removeButton(g,q,oid),g);
 let h=toGallery(doc,q,ids);const c0=data(h,q).contentBlocks![0].id;
 assert.equal(removeCard(h,q,c0),h);
});
test("removing a card removes its options and edges; other branches stay",()=>{
 const {doc,q}=base();let g=addCard(toGallery(doc,q,ids),q,ids);
 const [a,b]=data(g,q).contentBlocks!.map(c=>c.id);
 const oa=data(g,q).options.find(o=>o.cardId===a)!.id,ob=data(g,q).options.find(o=>o.cardId===b)!.id;
 g=connect(connect(g,q,oa),q,ob);
 const r=removeCard(g,q,a);
 assert.ok(!data(r,q).options.some(o=>o.id===oa));assert.deepEqual(r.edges.map(e=>e.sourceHandle),[ob]);
});
test("removing a button removes its edge; label edit keeps cardId and edge; clamps to 20",()=>{
 const {doc,q}=base();let g=toGallery(doc,q,ids);
 const a=data(g,q).contentBlocks![0].id;g=addButton(g,q,a,ids);
 const [o1,o2]=data(g,q).options.filter(o=>o.cardId===a).map(o=>o.id);
 g=connect(connect(g,q,o1),q,o2);
 const p=patchButtonLabel(g,q,o1,"x".repeat(50));
 const po=data(p,q).options.find(o=>o.id===o1)!;
 assert.equal(po.cardId,a);assert.equal([...po.label].length,20);assert.equal(p.edges.length,2);
 const r=removeButton(g,q,o1);assert.deepEqual(r.edges.map(e=>e.sourceHandle),[o2]);
});
test("move card reorders blocks and keeps options/cardIds; patchCard clamps and drops empty subtitle",()=>{
 const {doc,q}=base();let g=toGallery(doc,q,ids);
 const [a,b]=data(g,q).contentBlocks!.map(c=>c.id);
 const m=moveCard(g,q,a,1);assert.deepEqual(data(m,q).contentBlocks!.map(c=>c.id),[b,a]);
 assert.equal(data(m,q).options.length,2);assert.equal(moveCard(g,q,a,-1),g);
 g=patchCard(g,q,a,{title:"t".repeat(120),subtitle:"s"});
 assert.equal([...galleryCardViews(data(g,q))[0].title].length,80);
 g=patchCard(g,q,a,{subtitle:""});assert.ok(!("subtitle" in data(g,q).contentBlocks![0]));
});
test("a complete gallery passes galleryProblem; off converts to a normal question without dangling edges",()=>{
 const {doc,q}=base();let g=toGallery(doc,q,ids);
 const url="https://abc.supabase.co/storage/v1/object/public/flow-media/u/1.jpg";
 for(const c of data(g,q).contentBlocks!)g=patchCard(g,q,c.id,{url,title:"عنوان"});
 assert.equal(galleryProblem(data(g,q)),null);
 const opts=data(g,q).options.map(o=>o.id);g=connect(connect(g,q,opts[0]),q,opts[1]);
 const off=fromGallery(g,q),d=data(off,q);
 assert.ok(!isGalleryQuestion(d));assert.equal(d.text,"عنوان");assert.equal(d.contentBlocks!.length,1);
 assert.equal(d.options.length,1);assert.ok(!("cardId" in d.options[0]));
 assert.deepEqual(off.edges.map(e=>e.sourceHandle),[opts[0]]);
});
