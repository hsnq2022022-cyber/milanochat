// Button re-entry (ManyChat behaviour): every step button of a question the
// customer already received keeps working, repeatedly, after the run ended or
// moved on (flowDurableIngress.ts reenterButtonChoice). Runs the REAL
// attemptDurableInstagram against a small in-memory PostgREST/RPC model:
// flow_claim_begin_durable_run here emulates the SQL it calls (claim-first per
// provider event id, p_start must be the active document's trigger, every
// other active run of the conversation superseded, then the run row).
// Run: node --experimental-strip-types --test tests/flow-button-reentry.test.ts
import {test} from "node:test";
import assert from "node:assert/strict";
import {attemptDurableInstagram,choiceQuestionNode,REENTRY_MAX_PER_WINDOW}
 from "../supabase/functions/milan-api/flowDurableIngress.ts";

const T="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",T2="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ACC="11111111-1111-4111-8111-111111111111",ACC2="22222222-2222-4222-8222-222222222222";
const CONV="44444444-4444-4444-8444-444444444444",CONV2="55555555-5555-4555-8555-555555555555";
const INB="77777777-7777-4777-8777-777777777771";

const msg=(id:string,text:string)=>({id,data:{kind:"message",text,image:"",options:[],contentBlocks:[]}});
/** The owner's flow: keyword -> welcome -> "اختر دولتك" (3 buttons) -> prices per country -> end. */
const countryDoc={version:3,name:"countries",nodes:[
 {id:"start",data:{kind:"trigger",platform:"instagram",triggerMode:"keyword",keywords:"اسعار"}},
 msg("welcome","أهلاً بك"),
 {id:"country",data:{kind:"question",inputMode:"buttons",text:"اختر دولتك",image:"",contentBlocks:[],options:[
  {id:"iq",label:"العراق"},{id:"om",label:"عمان"},{id:"ae",label:"الإمارات"}]}},
 msg("p_iq","أسعار العراق"),msg("p_om","أسعار عمان"),msg("p_ae","أسعار الإمارات"),
 {id:"done",data:{kind:"end"}}
],edges:[
 {source:"start",target:"welcome",sourceHandle:"next"},{source:"welcome",target:"country",sourceHandle:"next"},
 {source:"country",target:"p_iq",sourceHandle:"iq"},{source:"country",target:"p_om",sourceHandle:"om"},
 {source:"country",target:"p_ae",sourceHandle:"ae"},
 {source:"p_iq",target:"done",sourceHandle:"next"},{source:"p_om",target:"done",sourceHandle:"next"},
 {source:"p_ae",target:"done",sourceHandle:"next"}
]};
/** Two questions in a row: country -> (om) -> size question (s/l) -> answer. */
const twoQuestionDoc={...countryDoc,nodes:[...countryDoc.nodes.filter(n=>n.id!=="p_om"),
 {id:"p_om",data:{kind:"question",inputMode:"buttons",text:"اختر الحجم",image:"",contentBlocks:[],options:[
  {id:"small",label:"صغير"},{id:"large",label:"كبير"}]}},
 msg("p_small","صغير جاهز"),msg("p_large","كبير جاهز")],
 edges:[...countryDoc.edges.filter(e=>e.source!=="p_om"),
  {source:"p_om",target:"p_small",sourceHandle:"small"},{source:"p_om",target:"p_large",sourceHandle:"large"},
  {source:"p_small",target:"done",sourceHandle:"next"},{source:"p_large",target:"done",sourceHandle:"next"}]};
/** Revision 2 without the "ae" option (the button was removed). */
const withoutAe={...countryDoc,nodes:countryDoc.nodes.filter(n=>n.id!=="p_ae").map(n=>n.id==="country"?
 {...n,data:{...n.data,options:(n.data as any).options.filter((o:any)=>o.id!=="ae")}}:n),
 edges:countryDoc.edges.filter(e=>e.target!=="p_ae"&&e.source!=="p_ae")};

const WORKERS_READY:Record<string,string>={FLOW_DURABLE_INGRESS_ENABLED:"true",
 FLOW_WORKERS_OPERATOR_RELEASE:"production-canary-approved",
 FLOW_OUTBOX_SEND_ENABLED:"true",FLOW_ATOMIC_CONSUME_READY:"true",FLOW_DURABLE_SCHEDULER_ENABLED:"true",
 FLOW_RICH_BUTTONS_ENABLED:"true",FLOW_INTERNAL_ACTIONS_ENABLED:"true",FIELD_ENCRYPTION_KEY:"test-only-field-key"};
async function withEnv<T>(extra:Record<string,string>,fn:()=>Promise<T>):Promise<T>{
 const old=(globalThis as any).Deno;
 const env={...WORKERS_READY,...extra};
 (globalThis as any).Deno={env:{get:(k:string)=>env[k]}};
 try{return await fn();}finally{(globalThis as any).Deno=old;}
}

type Row=Record<string,any>;
type WorldOpts={pubs?:Row[];acts?:Row[];runs?:Row[];outbox?:Row[];
 fail?:(table:string,filters:Record<string,unknown>)=>boolean;tenantSwitch?:Row};
let uuidN=0;
const uuid=()=>"88888888-8888-4888-8888-"+String(++uuidN).padStart(12,"0");
function world(o:WorldOpts={}){
 const tables:Record<string,Row[]>={
  automation_flow_canary_accounts:[{tenant_id:T,platform:"instagram",channel_account_id:ACC},
   {tenant_id:T2,platform:"instagram",channel_account_id:ACC2}],
  automation_flow_global_switch:[{singleton:true,enabled:true}],
  automation_flow_tenant_switches:[o.tenantSwitch??{tenant_id:T,enabled:true,test_only:false,production_approved:true},
   {tenant_id:T2,enabled:true,test_only:false,production_approved:true}],
  automation_flow_activations:o.acts??[{tenant_id:T,channel_account_id:ACC,platform:"instagram",
   flow_key:"countries",revision:1,is_active:true,activated_at:"2026-01-01T00:00:00Z"}],
  automation_flow_publications:o.pubs??[{tenant_id:T,channel_account_id:ACC,platform:"instagram",
   flow_key:"countries",revision:1,document:countryDoc}],
  automation_flow_runs:o.runs??[],
  automation_flow_outbox:o.outbox??[],
  automation_message_claims:[],
  messages:[]
 };
 const calls:Array<{name:string;args:any}>=[];
 const reads:Array<{table:string;filters:Record<string,unknown>}>=[];
 const sent:string[]=[];
 const logs:unknown[]=[];
 const query=(table:string)=>{
  const filters:Record<string,unknown>={};
  const preds:Array<(r:Row)=>boolean>=[];
  const run=(n:number)=>{
   reads.push({table,filters:{...filters}});
   if(o.fail?.(table,filters))return {data:null,error:{code:"XX000",message:"db down"}};
   return {data:(tables[table]??[]).filter(r=>preds.every(p=>p(r))).slice(0,n).map(r=>({...r})),error:null};
  };
  const q:any={
   select:()=>q,
   eq:(k:string,v:unknown)=>{filters[k]=v;preds.push(r=>r[k]===v||(typeof v==="number"&&Number(r[k])===v));return q;},
   in:(k:string,v:unknown[])=>{filters[k]=v;preds.push(r=>v.includes(r[k]));return q;},
   gt:(k:string,v:string)=>{filters["gt:"+k]=v;preds.push(r=>Date.parse(r[k])>Date.parse(v));return q;},
   lte:(k:string,v:string)=>{filters["lte:"+k]=v;preds.push(r=>Date.parse(r[k])<=Date.parse(v));return q;},
   limit:async(n:number)=>run(n),
   maybeSingle:async()=>{const r=run(2);return r.error?r:{data:r.data![0]??null,error:null};}
  };
  return q;
 };
 const commit=(run:Row,effects:any[])=>{
  for(const e of effects){
   tables.automation_flow_outbox.push({tenant_id:run.tenant_id,run_id:run.id,idempotency_key:e.idempotencyKey,
    effect_kind:e.kind,delivery_status:"settled",created_at:new Date().toISOString()});
   sent.push(e.payload.text);
  }
 };
 const claim=(a:any)=>{
  if(tables.automation_message_claims.some(c=>c.tenant_id===a.p_tenant_id&&c.provider_event_id===a.p_provider_event_id))
   return {data:[{acquired:false,route:"flow"}],error:null};
  tables.automation_message_claims.push({id:uuid(),tenant_id:a.p_tenant_id,channel_account_id:a.p_account_id,
   platform:a.p_platform,provider_event_id:a.p_provider_event_id});
  return {data:[{acquired:true,route:"flow"}],error:null};
 };
 const db={
  from:(table:string)=>query(table),
  rpc:async(name:string,a:any)=>{
   calls.push({name,args:a});
   if(name==="flow_claim_inbound_durable"||name==="flow_claim_inbound")return claim(a);
   if(name==="flow_claim_begin_durable_run"){
    if(tables.automation_message_claims.some(c=>c.tenant_id===a.p_tenant&&c.provider_event_id===a.p_event))
     return {data:[{acquired:false,run_id:null}],error:null};
    // SQL begin: activation of exactly (flow,revision) + p_start = the document trigger.
    const act=tables.automation_flow_activations.find(x=>x.tenant_id===a.p_tenant&&x.channel_account_id===a.p_account&&
     x.flow_key===a.p_flow&&Number(x.revision)===a.p_revision&&x.is_active);
    const pub=tables.automation_flow_publications.find(x=>x.tenant_id===a.p_tenant&&x.flow_key===a.p_flow&&
     Number(x.revision)===a.p_revision);
    const trig=pub?.document.nodes.find((n:any)=>n.data.kind==="trigger");
    if(!act||!trig||trig.id!==a.p_start||!(a.p_next_step>0))return {data:[],error:null};
    claim({p_tenant_id:a.p_tenant,p_account_id:a.p_account,p_platform:a.p_platform,p_provider_event_id:a.p_event});
    for(const r of tables.automation_flow_runs)
     if(r.tenant_id===a.p_tenant&&r.conversation_id===a.p_conversation&&
        ["ready","awaiting_input","sleeping"].includes(r.run_status)){
      r.run_status="blocked";r.ended_reason="superseded";r.updated_at=new Date().toISOString();
     }
    const run={id:uuid(),tenant_id:a.p_tenant,channel_account_id:a.p_account,platform:a.p_platform,
     conversation_id:a.p_conversation,provider_event_id:a.p_event,flow_key:a.p_flow,
     publication_revision:a.p_revision,current_node_id:a.p_next,run_status:a.p_status,
     step_count:a.p_next_step,variables:a.p_variables,wake_at:a.p_wake,updated_at:new Date().toISOString()};
    tables.automation_flow_runs.push(run);commit(run,a.p_effects);
    return {data:[{acquired:true,run_id:run.id}],error:null};
   }
   if(name==="flow_resume_button_run"){
    const run=tables.automation_flow_runs.find(r=>r.id===a.p_run&&r.tenant_id===a.p_tenant&&
     r.run_status==="awaiting_input"&&r.step_count===a.p_expect_step&&r.current_node_id===a.p_expect_node);
    if(!run)return {data:false,error:null};
    Object.assign(run,{current_node_id:a.p_next,step_count:a.p_next_step,run_status:a.p_status,
     variables:a.p_variables,updated_at:new Date().toISOString()});
    commit(run,a.p_effects);return {data:true,error:null};
   }
   if(name==="flow_cancel_run"){
    const run=tables.automation_flow_runs.find(r=>r.id===a.p_run&&r.tenant_id===a.p_tenant);
    if(!run||run.run_status!==a.p_expect_status)return {data:false,error:null};
    run.run_status="blocked";run.ended_reason=a.p_reason;return {data:true,error:null};
   }
   throw Error("Unexpected RPC "+name);
  }
 };
 return {db,tables,calls,reads,sent,logs};
}
let evN=0;
const ev=(over:Record<string,unknown>={})=>({tenantId:T,accountId:ACC,conversationId:CONV,inboundId:INB,
 eventId:"mid."+(++evN),platform:"instagram",providerEventIdGenuine:true,selectedChoiceId:null,text:null,...over}) as any;
const tap=(id:string,over:Record<string,unknown>={})=>ev({selectedChoiceId:id,text:"label",...over});
const active=(w:ReturnType<typeof world>)=>w.tables.automation_flow_runs.filter(r=>
 ["ready","awaiting_input","sleeping"].includes(r.run_status));
const begins=(w:ReturnType<typeof world>)=>w.calls.filter(c=>c.name==="flow_claim_begin_durable_run");
/** A completed earlier run of the countries flow in this conversation (the customer saw the question). */
const completedRun=(over:Row={})=>({id:uuid(),tenant_id:T,channel_account_id:ACC,platform:"instagram",
 conversation_id:CONV,provider_event_id:"mid.old",flow_key:"countries",publication_revision:1,
 current_node_id:"p_om",run_status:"completed",step_count:4,variables:{},wake_at:null,
 updated_at:"2026-01-01T00:00:00Z",...over});
async function quiet<T>(fn:()=>Promise<T>):Promise<{value:T;warnings:string[]}>{
 const warn=console.warn;const warnings:string[]=[];
 console.warn=(...a:unknown[])=>{warnings.push(JSON.stringify(a));};
 try{return {value:await fn(),warnings};}finally{console.warn=warn;}
}

test("choiceQuestionNode: exactly one step-button node owns the id",()=>{
 assert.equal(choiceQuestionNode(countryDoc as any,"om"),"country");
 assert.equal(choiceQuestionNode(countryDoc as any,"nope"),null);
 assert.equal(choiceQuestionNode(countryDoc as any,"welcome"),null,"a node id is not an option id");
});

test("owner scenario: keyword start, tap عمان, then tap الإمارات -> two replies, each its own branch, one run per tap",async()=>{
 await withEnv({},async()=>{
  const w=world();
  assert.equal(await attemptDurableInstagram(w.db,ev({text:"اسعار"})),"handled");
  assert.deepEqual(w.sent,["أهلاً بك","اختر دولتك"]);
  assert.equal(await attemptDurableInstagram(w.db,tap("om")),"handled");
  assert.deepEqual(w.sent.slice(2),["أسعار عمان"],"normal resume of the waiting run");
  assert.equal(w.tables.automation_flow_runs.length,1);
  assert.equal(w.tables.automation_flow_runs[0].run_status,"completed");
  // The run ended; the customer taps another button of the SAME question still visible.
  assert.equal(await attemptDurableInstagram(w.db,tap("ae")),"handled");
  assert.deepEqual(w.sent.slice(3),["أسعار الإمارات"],"its own branch, no welcome/question again");
  assert.equal(w.tables.automation_flow_runs.length,2,"a new run for the tap");
  const b=begins(w)[1].args;
  assert.equal(b.p_start,"start","the SQL start node is the trigger");
  assert.equal(b.p_flow,"countries");assert.equal(b.p_revision,1);
  assert.equal(b.p_next,"done");assert.equal(b.p_status,"completed");assert.ok(b.p_next_step>=1);
  assert.equal(b.p_canary,true);
  assert.equal(b.p_effects.length,1);
  // Back to عمان: works again.
  assert.equal(await attemptDurableInstagram(w.db,tap("om")),"handled");
  assert.deepEqual(w.sent.slice(4),["أسعار عمان"]);
  assert.equal(w.tables.automation_flow_runs.length,3);
  assert.equal(active(w).length,0);
  assert.equal(w.calls.some(c=>c.name==="flow_cancel_run"),false);
 });
});

test("the same button twice -> two replies (each tap is its own event)",async()=>{
 await withEnv({},async()=>{
  const w=world({runs:[completedRun()]});
  assert.equal(await attemptDurableInstagram(w.db,tap("ae")),"handled");
  assert.equal(await attemptDurableInstagram(w.db,tap("ae")),"handled");
  assert.deepEqual(w.sent,["أسعار الإمارات","أسعار الإمارات"]);
  assert.equal(begins(w).length,2);
  const keys=w.tables.automation_flow_outbox.map(r=>r.idempotency_key);
  assert.equal(new Set(keys).size,2,"distinct idempotency keys per event");
 });
});

test("duplicate / redelivered tap event never sends twice",async()=>{
 await withEnv({},async()=>{
  const w=world({runs:[completedRun()]});
  const e=tap("ae");
  assert.equal(await attemptDurableInstagram(w.db,e),"handled");
  assert.equal(await attemptDurableInstagram(w.db,{...e}),"handled");
  assert.deepEqual(w.sent,["أسعار الإمارات"]);
  assert.equal(begins(w).length,1,"second copy stops at priorDelivery (claimed)");
  // Two concurrent copies: claim-first inside the atomic RPC, one winner.
  const w2=world({runs:[completedRun()]});
  const c=tap("iq");
  assert.deepEqual(await Promise.all([attemptDurableInstagram(w2.db,c),attemptDurableInstagram(w2.db,{...c})]),
   ["handled","handled"]);
  assert.deepEqual(w2.sent,["أسعار العراق"]);
  assert.equal(w2.tables.automation_flow_runs.length,2,"old + exactly one new run");
 });
});

test("stale / unknown id -> silent, nothing claimed or started (no waiting run)",async()=>{
 await withEnv({},async()=>{
  const w=world({runs:[completedRun()]});
  for(const id of ["nope","country","start","om-old"]){
   assert.equal(await attemptDurableInstagram(w.db,tap(id)),"handled",id);
  }
  assert.deepEqual(w.calls,[],"no claim, begin, cancel or resume");
  assert.deepEqual(w.sent,[]);
 });
});

test("id of a removed option (new active revision) or a deactivated flow -> silent",async()=>{
 await withEnv({},async()=>{
  // Revision 2 is active and no longer has "ae"; the conversation ran revision 1.
  const w=world({runs:[completedRun()],
   acts:[{tenant_id:T,channel_account_id:ACC,platform:"instagram",flow_key:"countries",revision:2,is_active:true}],
   pubs:[{tenant_id:T,channel_account_id:ACC,platform:"instagram",flow_key:"countries",revision:1,document:countryDoc},
    {tenant_id:T,channel_account_id:ACC,platform:"instagram",flow_key:"countries",revision:2,document:withoutAe}]});
  assert.equal(await attemptDurableInstagram(w.db,tap("ae")),"handled");
  assert.deepEqual(w.calls,[]);assert.deepEqual(w.sent,[]);
  // A still-existing option of the new revision re-enters on revision 2 (any-revision evidence).
  assert.equal(await attemptDurableInstagram(w.db,tap("om")),"handled");
  assert.deepEqual(w.sent,["أسعار عمان"]);
  assert.equal(begins(w)[0].args.p_revision,2);
  // Flow deactivated: silent.
  const off=world({runs:[completedRun()],acts:[{tenant_id:T,channel_account_id:ACC,platform:"instagram",
   flow_key:"countries",revision:1,is_active:false}]});
  assert.equal(await attemptDurableInstagram(off.db,tap("om")),"handled");
  assert.deepEqual(off.calls,[]);assert.deepEqual(off.sent,[]);
 });
});

test("id of another tenant/account's flow -> silent (scope never leaves the verified tenant/account)",async()=>{
 await withEnv({},async()=>{
  // Only tenant B / account 2 has the countries flow (and a run of it).
  const w=world({acts:[{tenant_id:T2,channel_account_id:ACC2,platform:"instagram",flow_key:"countries",revision:1,is_active:true}],
   pubs:[{tenant_id:T2,channel_account_id:ACC2,platform:"instagram",flow_key:"countries",revision:1,document:countryDoc}],
   runs:[completedRun({tenant_id:T2,channel_account_id:ACC2})]});
  assert.equal(await attemptDurableInstagram(w.db,tap("om")),"handled");
  assert.deepEqual(w.calls,[]);assert.deepEqual(w.sent,[]);
  for(const r of w.reads.filter(r=>r.table.startsWith("automation_flow_")&&r.table!=="automation_flow_global_switch"))
   assert.equal(r.filters.tenant_id,T,"every flow read is tenant-scoped: "+r.table);
  // Same tenant's flow, but the evidence run belongs to another account / conversation: silent.
  const x=world({runs:[completedRun({channel_account_id:ACC2}),completedRun({conversation_id:CONV2})]});
  assert.equal(await attemptDurableInstagram(x.db,tap("om")),"handled");
  assert.deepEqual(x.calls,[]);assert.deepEqual(x.sent,[]);
 });
});

test("conversation that never ran that flow -> silent (crafted payload)",async()=>{
 await withEnv({},async()=>{
  const w=world({runs:[completedRun({flow_key:"other-flow"})]});
  assert.equal(await attemptDurableInstagram(w.db,tap("om")),"handled");
  assert.deepEqual(w.calls,[]);assert.deepEqual(w.sent,[]);
  const none=world();
  assert.equal(await attemptDurableInstagram(none.db,tap("om")),"handled");
  assert.deepEqual(none.calls,[]);
 });
});

test("waiting run at another question + tap on an older button -> old run superseded, new run started, one active run",async()=>{
 await withEnv({},async()=>{
  const w=world({pubs:[{tenant_id:T,channel_account_id:ACC,platform:"instagram",flow_key:"countries",revision:1,document:twoQuestionDoc}]});
  assert.equal(await attemptDurableInstagram(w.db,ev({text:"اسعار"})),"handled");
  assert.equal(await attemptDurableInstagram(w.db,tap("om")),"handled");
  assert.deepEqual(w.sent,["أهلاً بك","اختر دولتك","اختر الحجم"]);
  const first=w.tables.automation_flow_runs[0];
  assert.equal(first.run_status,"awaiting_input");assert.equal(first.current_node_id,"p_om");
  // Older button (country question) while the run waits at the size question.
  assert.equal(await attemptDurableInstagram(w.db,tap("iq")),"handled");
  assert.deepEqual(w.sent.slice(3),["أسعار العراق"]);
  assert.equal(first.run_status,"blocked");assert.equal(first.ended_reason,"superseded");
  assert.equal(w.calls.some(c=>c.name==="flow_cancel_run"),false,"no free_text cancel / V2 fallback");
  assert.ok(active(w).length<=1);
  // Older button that leads to a question: the new run waits there, the previous one is ended.
  assert.equal(await attemptDurableInstagram(w.db,tap("om")),"handled");
  assert.deepEqual(w.sent.slice(4),["اختر الحجم"]);
  assert.equal(active(w).length,1);
  // ...and the current question still resumes that run normally.
  assert.equal(await attemptDurableInstagram(w.db,tap("large")),"handled");
  assert.deepEqual(w.sent.slice(5),["كبير جاهز"]);
  assert.equal(active(w).length,0);
 });
});

test("waiting run + unknown id: unchanged (cancel as free text, V2 path)",async()=>{
 await withEnv({},async()=>{
  const w=world({pubs:[{tenant_id:T,channel_account_id:ACC,platform:"instagram",flow_key:"countries",revision:1,document:twoQuestionDoc}],
   runs:[completedRun({current_node_id:"p_om",run_status:"awaiting_input",step_count:3})]});
  assert.equal(await attemptDurableInstagram(w.db,tap("unknown")),"fallback");
  assert.deepEqual(w.calls.map(c=>c.name),["flow_cancel_run"]);
  assert.equal(w.calls[0].args.p_reason,"free_text");
 });
});

test("per-window cap: over the cap stays silent with a fixed log code",async()=>{
 await withEnv({},async()=>{
  const now=new Date().toISOString();
  const recent=Array.from({length:REENTRY_MAX_PER_WINDOW},()=>completedRun({updated_at:now}));
  const w=world({runs:recent});
  const {value,warnings}=await quiet(()=>attemptDurableInstagram(w.db,tap("om")));
  assert.equal(value,"handled");
  assert.deepEqual(w.calls,[]);assert.deepEqual(w.sent,[]);
  assert.ok(warnings.some(x=>x.includes("reentry_cap")));
  assert.ok(warnings.every(x=>!x.includes("om")&&!x.includes(CONV)&&!x.includes("mid.")),"codes only, no ids/payload");
  // Old rows (outside the window) do not count.
  const old=world({runs:Array.from({length:REENTRY_MAX_PER_WINDOW+5},()=>completedRun())});
  assert.equal(await attemptDurableInstagram(old.db,tap("om")),"handled");
  assert.deepEqual(old.sent,["أسعار عمان"]);
  // One below the cap still works.
  const under=world({runs:recent.slice(1)});
  assert.equal(await attemptDurableInstagram(under.db,tap("om")),"handled");
  assert.deepEqual(under.sent,["أسعار عمان"]);
 });
});

test("kill switch FLOW_BUTTON_REENTRY_DISABLED=true restores the old behaviour",async()=>{
 await withEnv({FLOW_BUTTON_REENTRY_DISABLED:"true"},async()=>{
  const w=world({runs:[completedRun()]});
  assert.equal(await attemptDurableInstagram(w.db,tap("om")),"handled");
  assert.deepEqual(w.calls,[]);assert.deepEqual(w.sent,[]);
  assert.equal(w.reads.some(r=>r.table==="automation_flow_activations"),false,"no re-entry reads at all");
  // Waiting run + older button: cancelled as free text, exactly as before.
  const x=world({pubs:[{tenant_id:T,channel_account_id:ACC,platform:"instagram",flow_key:"countries",revision:1,document:twoQuestionDoc}],
   runs:[completedRun({current_node_id:"p_om",run_status:"awaiting_input",step_count:3})]});
  assert.equal(await attemptDurableInstagram(x.db,tap("iq")),"fallback");
  assert.deepEqual(x.calls.map(c=>c.name),["flow_cancel_run"]);
 });
 for(const v of ["TRUE","1","false",""]){
  await withEnv({FLOW_BUTTON_REENTRY_DISABLED:v},async()=>{
   const w=world({runs:[completedRun()]});
   assert.equal(await attemptDurableInstagram(w.db,tap("om")),"handled");
   assert.deepEqual(w.sent,["أسعار عمان"],"only exactly \"true\" disables: "+v);
  });
 }
});

test("read errors fail closed: retry, nothing claimed or started",async()=>{
 await withEnv({},async()=>{
  const cases:Array<[string,(t:string,f:Record<string,unknown>)=>boolean]>=[
   ["activations",t=>t==="automation_flow_activations"],
   ["publications",t=>t==="automation_flow_publications"],
   ["evidence",(t,f)=>t==="automation_flow_runs"&&"flow_key" in f],
   ["cap",(t,f)=>t==="automation_flow_runs"&&"gt:updated_at" in f],
   ["handoff",(t,f)=>t==="automation_flow_outbox"&&f.effect_kind==="handoff"],
   ["stall",(t,f)=>t==="automation_flow_runs"&&f.run_status==="sleeping"]
  ];
  for(const [label,fail] of cases){
   const w=world({runs:[completedRun()],fail});
   assert.equal(await attemptDurableInstagram(w.db,tap("om")),"retry",label);
   assert.deepEqual(w.calls,[],label);assert.deepEqual(w.sent,[],label);
  }
 });
});

test("refusals after an owner flow is found stay silent (never V2/AI): pending handoff, worker gates, stalled workers, SQL refusal",async()=>{
 // Pending committed handoff for this conversation.
 await withEnv({},async()=>{
  const prior=completedRun();
  const w=world({runs:[prior],outbox:[{tenant_id:T,run_id:prior.id,effect_kind:"handoff",delivery_status:"pending",
   created_at:new Date().toISOString()}]});
  assert.equal(await attemptDurableInstagram(w.db,tap("om")),"handled");
  assert.deepEqual(w.calls,[]);
 });
 // Worker gate closed.
 await withEnv({FLOW_OUTBOX_SEND_ENABLED:"false"},async()=>{
  const w=world({runs:[completedRun()]});
  const {value}=await quiet(()=>attemptDurableInstagram(w.db,tap("om")));
  assert.equal(value,"handled");assert.deepEqual(w.calls,[]);
 });
 // Stalled workers (sleeping run long overdue on this account).
 await withEnv({},async()=>{
  const w=world({runs:[completedRun(),completedRun({id:uuid(),flow_key:"x",run_status:"sleeping",
   wake_at:"2026-01-01T00:00:00Z",conversation_id:CONV2})]});
  const {value}=await quiet(()=>attemptDurableInstagram(w.db,tap("om")));
  assert.equal(value,"handled");assert.deepEqual(w.calls,[]);
 });
 // SQL refuses the start (no row twice): silent, never "fallback".
 await withEnv({},async()=>{
  const w=world({runs:[completedRun()]});
  const rpc=w.db.rpc;
  (w.db as any).rpc=async(n:string,a:any)=>n==="flow_claim_begin_durable_run"?(w.calls.push({name:n,args:a}),{data:[],error:null}):rpc(n,a);
  const {value}=await quiet(()=>attemptDurableInstagram(w.db,tap("om")));
  assert.equal(value,"handled");assert.deepEqual(w.sent,[]);
 });
});

test("two active flows owning the same id: only the one this conversation ran re-enters; both ran -> silent",async()=>{
 await withEnv({},async()=>{
  const acts=[{tenant_id:T,channel_account_id:ACC,platform:"instagram",flow_key:"countries",revision:1,is_active:true},
   {tenant_id:T,channel_account_id:ACC,platform:"instagram",flow_key:"copy",revision:1,is_active:true}];
  const copyDoc={...countryDoc,nodes:countryDoc.nodes.map(n=>n.id==="start"?{...n,data:{...n.data,keywords:"نسخة"}}:
   n.id==="p_om"?msg("p_om","نسخة عمان"):n)};
  const pubs=[{tenant_id:T,channel_account_id:ACC,platform:"instagram",flow_key:"countries",revision:1,document:countryDoc},
   {tenant_id:T,channel_account_id:ACC,platform:"instagram",flow_key:"copy",revision:1,document:copyDoc}];
  const w=world({acts,pubs,runs:[completedRun({flow_key:"copy"})]});
  assert.equal(await attemptDurableInstagram(w.db,tap("om")),"handled");
  assert.deepEqual(w.sent,["نسخة عمان"]);assert.equal(begins(w)[0].args.p_flow,"copy");
  const both=world({acts,pubs,runs:[completedRun({flow_key:"copy"}),completedRun()]});
  const {value,warnings}=await quiet(()=>attemptDurableInstagram(both.db,tap("om")));
  assert.equal(value,"handled");assert.deepEqual(both.calls,[]);
  assert.ok(warnings.some(x=>x.includes("reentry_ambiguous")));
 });
});

test("waiting typed question + tap: unchanged (run keeps waiting, V2 answers)",async()=>{
 await withEnv({},async()=>{
  const typedDoc={...countryDoc,nodes:[...countryDoc.nodes.filter(n=>n.id!=="p_iq"),
   {id:"p_iq",data:{kind:"question",inputMode:"email",inputField:"email",text:"بريدك؟",image:"",contentBlocks:[],options:[]}}]};
  const w=world({pubs:[{tenant_id:T,channel_account_id:ACC,platform:"instagram",flow_key:"countries",revision:1,document:typedDoc}],
   runs:[completedRun({current_node_id:"p_iq",run_status:"awaiting_input",step_count:3})]});
  assert.equal(await attemptDurableInstagram(w.db,tap("om")),"fallback");
  assert.deepEqual(w.calls,[]);assert.equal(active(w).length,1);
 });
});
