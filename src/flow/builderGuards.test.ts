import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addNodeBlock, addBlockText, cloudSaveFailureText, cloudDraftDirty, hasUnsavedWork,
  DUPLICATE_LIMIT_TEXT, MAX_FLOW_NODES, MAX_LOCAL_FLOWS, RESTORE_LIMIT_TEXT,
} from "./builderGuards.ts";
import type { DraftComparison } from "./cloudDraft.ts";

const node=(kind:string)=>({data:{kind}});
const many=(n:number)=>Array.from({length:n},()=>node("message"));

test("add guard: 100-step cap blocks every kind, the 100th node is still allowed",()=>{
  assert.equal(addNodeBlock(many(MAX_FLOW_NODES-1),"message"),null);
  assert.equal(addNodeBlock(many(MAX_FLOW_NODES),"message"),"max_nodes");
  assert.equal(addNodeBlock(many(MAX_FLOW_NODES),"trigger"),"max_nodes");
});

test("add guard: only one trigger; other kinds are unaffected",()=>{
  const withTrigger=[node("trigger"),node("message")];
  assert.equal(addNodeBlock(withTrigger,"trigger"),"single_trigger");
  assert.equal(addNodeBlock(withTrigger,"message"),null);
  assert.equal(addNodeBlock([node("message")],"trigger"),null);
});

test("add guard texts exist in both languages and match the palette wording",()=>{
  assert.equal(addBlockText("max_nodes",false),"الحد الأقصى 100 خطوة.");
  assert.equal(addBlockText("single_trigger",false),"توجد بداية واحدة بالفعل.");
  assert.match(addBlockText("max_nodes",true),/100/);
});

test("duplicate-at-cap text names the 30-flow limit in both languages",()=>{
  assert.equal(MAX_LOCAL_FLOWS,30);
  assert.match(DUPLICATE_LIMIT_TEXT.en,/Cannot duplicate: flow limit reached \(30\)/);
  assert.match(DUPLICATE_LIMIT_TEXT.ar,/30/);
  assert.match(RESTORE_LIMIT_TEXT.en,/30/);
  assert.match(RESTORE_LIMIT_TEXT.ar,/30/);
});

test("cloud save failures map to human text and never expose raw codes",()=>{
  const results=[
    {status:"not_provisioned"as const},{status:"permission_denied"as const},{status:"error"as const,code:"XX000"},
  ];
  for(const r of results)for(const en of [true,false]){
    const text=cloudSaveFailureText(r,en);
    assert.ok(text.length>10);
    assert.doesNotMatch(text,/not_provisioned|permission_denied|XX000|PGRST/i);
  }
  assert.notEqual(cloudSaveFailureText(results[0],true),cloudSaveFailureText(results[1],true));
});

const cmp=(status:"identical"|"different"|"local_only"|"cloud_only"):DraftComparison=>({
  items:[{flowKey:"f1",status,cloudRevision:1,localEnabled:false},{flowKey:"other",status:"different",cloudRevision:1,localEnabled:false}],
  skippedCloudRows:0,requiresReview:true,
});
test("cloud dirty only when the OPEN flow differs from its loaded cloud draft",()=>{
  assert.equal(cloudDraftDirty(null,"f1"),false);
  assert.equal(cloudDraftDirty(cmp("different"),"f1"),true);
  // another flow differing ("other") never counts for the open flow
  for(const s of ["identical","local_only","cloud_only"] as const)assert.equal(cloudDraftDirty(cmp(s),"f1"),false);
});

test("unsaved work: untouched pages never warn; failed/paused/pending autosave after an edit does; cloud divergence does",()=>{
  const base={edited:false,saveState:"saving" as const,cloudDirty:false};
  assert.equal(hasUnsavedWork(base),false);
  assert.equal(hasUnsavedWork({...base,saveState:"paused"}),false);
  assert.equal(hasUnsavedWork({...base,edited:true,saveState:"saved"}),false);
  for(const s of ["saving","paused","failed"] as const)assert.equal(hasUnsavedWork({...base,edited:true,saveState:s}),true);
  assert.equal(hasUnsavedWork({...base,edited:true,saveState:"saved",cloudDirty:true}),true);
});
