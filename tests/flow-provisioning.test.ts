import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {handleProvisioning,APPROVED_ORIGIN,type Deps} from "../supabase/functions/flow-provisioning/handler.ts";
import {parseRequest,deriveState,readSecret,parseStatusRows,type TenantRow} from "../supabase/functions/flow-provisioning/provisioning.ts";

const OP="aaaa0000-0000-4000-8000-000000000001", OTHER="aaaa0000-0000-4000-8000-000000000002";
const T="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", A="11111111-1111-4111-8111-111111111111", A2="22222222-2222-4222-8222-222222222222";
type Call={fn:string;args:Record<string,unknown>};
function harness(o:{user?:string|null;allow?:string|null;secret?:string;rpc?:(c:Call)=>{data:unknown;error:{code?:string}|null}|Error;userThrows?:boolean}={}){
 const calls:Call[]=[];
 const env:Record<string,string|undefined>={FLOW_OPERATOR_USER_IDS:o.allow===null?undefined:(o.allow??OP)};
 const deps:Deps={
  env:k=>env[k],
  canaryAccountId:o.secret,
  getUser:async()=>{if(o.userThrows)throw new Error("x");return o.user===null?null:{id:o.user??OP};},
  rpc:async(fn,args)=>{
   const c={fn,args};calls.push(c);
   const r=o.rpc?o.rpc(c):{data:{ok:true,outcome:"applied"},error:null};
   if(r instanceof Error)throw r;
   return r;
  },
 };
 const call=(body:unknown,init:{method?:string;origin?:string|null;auth?:string|null;raw?:string}={})=>{
  const h:Record<string,string>={"content-type":"application/json"};
  if(init.origin!==null)h.origin=init.origin??APPROVED_ORIGIN;
  if(init.auth!==null)h.authorization=init.auth??"Bearer jwt";
  return handleProvisioning(new Request("https://x.test/functions/v1/flow-provisioning",
   {method:init.method??"POST",headers:h,body:(init.method??"POST")==="GET"?undefined:(init.raw??JSON.stringify(body))}),deps);
 };
 return {calls,call};
}
const body=async(r:Response)=>await r.json() as any;
const PROVISION={action:"provision_tenant",tenantId:T,channelAccountId:A,platform:"instagram"};

// ------------------------------------------------------------------ auth
test("origin, method, bearer, body and JWT problems are refused before any database call",async()=>{
 const h=harness();
 assert.equal((await h.call(PROVISION,{origin:"https://evil.test"})).status,403);
 assert.equal((await h.call(PROVISION,{origin:null})).status,403);
 assert.equal((await h.call(PROVISION,{method:"GET"})).status,405);
 assert.equal((await h.call(PROVISION,{auth:null})).status,401);
 assert.equal((await h.call(PROVISION,{auth:"Basic abc"})).status,401);
 assert.equal((await h.call(null,{raw:"{not json"})).status,400);
 assert.equal((await h.call(null,{raw:"x".repeat(5000)})).status,413);
 assert.equal((await harness({user:null}).call(PROVISION)).status,401);
 assert.equal((await harness({userThrows:true}).call(PROVISION)).status,503);
 assert.equal((await h.call(PROVISION,{method:"OPTIONS"})).status,204);
 assert.deepEqual(h.calls,[]);
});

test("OPERATOR AUTH ENFORCED: a non-operator is refused on every action with zero rpc calls",async()=>{
 for(const body of [{action:"list_status"},PROVISION,{action:"approve_production",tenantId:T,confirmName:"x"},{action:"deprovision_tenant",tenantId:T,confirmName:"x"}]){
  const h=harness({user:OTHER});
  const r=await h.call(body);
  assert.equal(r.status,403);
  assert.equal((await r.json()).error,"Operator access required");
  assert.deepEqual(h.calls,[]);
 }
});

test("the operator allowlist fails closed: missing, empty or ONE malformed entry means nobody is an operator",async()=>{
 for(const allow of ["","not-a-uuid",`${OP},bad`,`${OP},`,"00000000-0000-0000-0000-000000000000"]){
  const h=harness({allow});
  assert.equal((await h.call({action:"list_status"})).status,403,allow);
  assert.deepEqual(h.calls,[]);
 }
 const absent=harness({allow:null}); // FLOW_OPERATOR_USER_IDS not set at all
 assert.equal((await absent.call({action:"list_status"})).status,403);
 assert.deepEqual(absent.calls,[]);
 assert.equal((await harness({allow:`${OTHER},${OP}`}).call({action:"list_status"})).status,200,"a fully valid list admits its members");
});

test("operator_status tells any authenticated user whether they are an operator, without touching the database",async()=>{
 const yes=harness({allow:`${OP.toUpperCase()},${OTHER}`}),no=harness({user:"aaaa0000-0000-4000-8000-0000000000ff"});
 assert.deepEqual(await body(await yes.call({action:"operator_status"})),{ok:true,operator:true},"case-insensitive uuid match");
 assert.deepEqual(await body(await no.call({action:"operator_status"})),{ok:true,operator:false});
 assert.deepEqual([...yes.calls,...no.calls],[]);
});

test("identity is the verified JWT user: operator ids smuggled in the body are ignored",async()=>{
 const h=harness({user:OP});
 await h.call({...PROVISION,operatorId:OTHER,operator_user_id:OTHER,p_operator:OTHER,userId:OTHER});
 assert.equal(h.calls.length,1);
 assert.equal(h.calls[0].args.p_operator,OP);
 assert.deepEqual(Object.keys(h.calls[0].args).sort(),["p_account","p_note","p_operator","p_platform","p_tenant"]);
 // DECOUPLED: provisioning can never carry (or be tricked into carrying) a production approval
 const h2=harness();
 await h2.call({...PROVISION,production_approved:true,productionApproved:true,test_only:false,testOnly:false,approve:true});
 assert.equal(h2.calls.length,1);
 assert.equal(h2.calls[0].fn,"flow_provision_tenant");
 assert.doesNotMatch(JSON.stringify(h2.calls[0].args),/approv|test_only|testOnly/i);
});

// ------------------------------------------------------------- validation
test("invalid input never reaches the database",async()=>{
 const bad=[{action:"nope"},{},[],null,"x",
  {...PROVISION,tenantId:"x"},{...PROVISION,channelAccountId:"x"},{...PROVISION,platform:"telegram"},{...PROVISION,platform:undefined},
  {...PROVISION,note:"n".repeat(501)},{...PROVISION,note:5},
  {action:"deprovision_tenant",tenantId:T},{action:"deprovision_tenant",tenantId:T,confirmName:"  "},
  {action:"deprovision_tenant",tenantId:"x",confirmName:"a"},
  {action:"approve_production",tenantId:T},{action:"approve_production",tenantId:T,confirmName:"  "},
  {action:"approve_production",tenantId:"x",confirmName:"a"},{action:"approve_production",tenantId:T,confirmName:"n".repeat(201)}];
 for(const b of bad){
  const h=harness();
  const r=await h.call(b);
  assert.equal(r.status,400,JSON.stringify(b));
  assert.deepEqual(h.calls,[]);
 }
 assert.equal(parseRequest({...PROVISION,note:"  hi  "}).ok&&(parseRequest({...PROVISION,note:"  hi  "}) as any).note,"hi");
});

// ------------------------------------------------------------ provisioning
test("provision makes exactly ONE atomic rpc and reports the secret ids still to add",async()=>{
 const h=harness({secret:A2,rpc:()=>({data:{ok:true,outcome:"applied"},error:null})});
 const r=await h.call({...PROVISION,note:" canary "});
 const j=await body(r);
 assert.equal(r.status,200);
 assert.deepEqual(h.calls.map(c=>c.fn),["flow_provision_tenant"]);
 assert.equal(h.calls[0].args.p_note,"canary");
 assert.deepEqual(j.secretActions,[{action:"add",channelAccountId:A,platform:"instagram"}]);
 assert.equal(j.outcome,"applied");
 // already in the secret => nothing to add; unreadable secret => still tells the operator to add it
 assert.deepEqual((await body(await harness({secret:`${A2},${A}`}).call(PROVISION))).secretActions,[]);
 assert.equal((await body(await harness({secret:undefined}).call(PROVISION))).secretActions.length,1);
 assert.equal((await body(await harness({secret:`${A},,`}).call(PROVISION))).secretActions.length,1,"malformed secret is unreadable");
});

test("ALL-OR-NOTHING at the API: an rpc failure is one 500, with no second call and no partial success",async()=>{
 for(const rpc of [()=>({data:null,error:{code:"XX000"}}),()=>new Error("network"),()=>({data:"nonsense",error:null}),()=>({data:null,error:null})]){
  const h=harness({rpc});
  const r=await h.call(PROVISION);
  const j=await body(r);
  assert.equal(r.status,500);
  assert.equal(j.ok,false);
  assert.match(j.error,/nothing was changed/);
  assert.equal(h.calls.length,1,"no compensating or follow-up writes");
  assert.doesNotMatch(JSON.stringify(j),/XX000|network/,"no internal detail leaks");
 }
});

test("SQL refusals map to precise statuses; rate limit is 429 with Retry-After",async()=>{
 const cases:Array<[string,number]>=[["tenant_not_found",404],["tenant_inactive",409],["no_connected_channel",409],["registry_conflict",409],["rate_limited",429],["invalid_arguments",400],["something_new",409]];
 for(const [code,status] of cases){
  const h=harness({rpc:()=>({data:{ok:false,code,retry_after_seconds:code==="rate_limited"?42:undefined},error:null})});
  const r=await h.call(PROVISION);
  assert.equal(r.status,status,code);
  const j=await body(r);
  assert.equal(j.ok,false);assert.equal(j.code,code);
  if(code==="rate_limited"){assert.equal(r.headers.get("retry-after"),"42");assert.equal(j.retryAfterSeconds,42);}
 }
});

test("idempotent noop is a success and still reports pending secret work",async()=>{
 const h=harness({rpc:()=>({data:{ok:true,outcome:"noop"},error:null})});
 const j=await body(await h.call(PROVISION));
 assert.deepEqual([j.ok,j.outcome],[true,"noop"]);
 assert.equal(j.secretActions.length,1);
});

// ------------------------------------------------------- approve production
test("APPROVE: exactly ONE rpc with the typed name; identity from the JWT; separate from provisioning",async()=>{
 const accounts=[{channel_account_id:A,platform:"instagram"},{channel_account_id:A2,platform:"whatsapp"}];
 const h=harness({secret:A2,rpc:()=>({data:{ok:true,outcome:"applied",accounts},error:null})});
 const r=await h.call({action:"approve_production",tenantId:T,confirmName:"Store",operatorId:OTHER,p_operator:OTHER,production_approved:false});
 const j=await body(r);
 assert.equal(r.status,200);
 assert.deepEqual(h.calls.map(c=>[c.fn,c.args]),[["flow_approve_production",{p_operator:OP,p_tenant:T,p_confirm_name:"Store"}]]);
 assert.equal(j.outcome,"applied");
 // only the registered accounts missing from the secret still have to be added
 assert.deepEqual(j.secretActions,[{action:"add",channelAccountId:A,platform:"instagram"}]);
 const inSecret=harness({secret:`${A},${A2}`,rpc:()=>({data:{ok:true,outcome:"noop",accounts},error:null})});
 assert.deepEqual((await body(await inSecret.call({action:"approve_production",tenantId:T,confirmName:"Store"}))).secretActions,[]);
 const unreadable=harness({secret:undefined,rpc:()=>({data:{ok:true,outcome:"applied",accounts},error:null})});
 assert.equal((await body(await unreadable.call({action:"approve_production",tenantId:T,confirmName:"Store"}))).secretActions.length,2);
});

test("APPROVE: SQL refusals map to precise statuses (name mismatch, not provisioned, no channel, rate limit with Retry-After)",async()=>{
 const cases:Array<[string,number]>=[["name_mismatch",409],["not_provisioned",409],["no_connected_channel",409],["tenant_inactive",409],["tenant_not_found",404],["rate_limited",429],["invalid_arguments",400],["something_new",409]];
 for(const [code,status] of cases){
  const h=harness({rpc:()=>({data:{ok:false,code,retry_after_seconds:code==="rate_limited"?17:undefined},error:null})});
  const r=await h.call({action:"approve_production",tenantId:T,confirmName:"Store"});
  assert.equal(r.status,status,code);
  const j=await body(r);
  assert.equal(j.ok,false);assert.equal(j.code,code);
  if(code==="rate_limited"){assert.equal(r.headers.get("retry-after"),"17");assert.equal(j.retryAfterSeconds,17);}
 }
});

test("APPROVE ALL-OR-NOTHING at the API: an rpc failure is one 500 with no second call and no leak",async()=>{
 for(const rpc of [()=>({data:null,error:{code:"XX000"}}),()=>new Error("network"),()=>({data:"nonsense",error:null})]){
  const h=harness({rpc});
  const r=await h.call({action:"approve_production",tenantId:T,confirmName:"Store"});
  const j=await body(r);
  assert.equal(r.status,500);
  assert.match(j.error,/nothing was changed/);
  assert.equal(h.calls.length,1);
  assert.doesNotMatch(JSON.stringify(j),/XX000|network/);
 }
});

// ----------------------------------------------------------- deprovision
test("DEPROVISION cleanup: one rpc with the typed name, and only still-allowlisted ids are listed for removal",async()=>{
 const h=harness({secret:`${A},${A2}`,rpc:()=>({data:{ok:true,outcome:"applied",accounts:[
  {channel_account_id:A,platform:"instagram"},{channel_account_id:"33333333-3333-4333-8333-333333333333",platform:"whatsapp"}]},error:null})});
 const j=await body(await h.call({action:"deprovision_tenant",tenantId:T,confirmName:"Store"}));
 assert.deepEqual(h.calls.map(c=>[c.fn,c.args]),[["flow_deprovision_tenant",{p_operator:OP,p_tenant:T,p_confirm_name:"Store"}]]);
 assert.deepEqual(j.secretActions,[{action:"remove",channelAccountId:A,platform:"instagram"}]);
 const mismatch=harness({rpc:()=>({data:{ok:false,code:"name_mismatch"},error:null})});
 const r=await mismatch.call({action:"deprovision_tenant",tenantId:T,confirmName:"wrong"});
 assert.equal(r.status,409);assert.equal((await body(r)).code,"name_mismatch");
 const failing=harness({rpc:()=>({data:null,error:{code:"1"}})});
 assert.equal((await failing.call({action:"deprovision_tenant",tenantId:T,confirmName:"x"})).status,500);
 assert.equal(failing.calls.length,1);
});

// ------------------------------------------------------------ read model
const row=(o:Partial<TenantRow>={}):TenantRow=>({tenant_id:T,business_name:"Store",is_active:true,
 switch:{enabled:true,production_approved:true,test_only:false},registry:[{channel_account_id:A,platform:"instagram"}],connected_accounts:[],...o});
test("status derivation: enabled / disabled / partial and the exact secret actions",()=>{
 const s=(raw?:string)=>readSecret(raw);
 assert.deepEqual(deriveState(row(),s(A)),{state:"enabled",issues:[],secretActions:[]});
 assert.deepEqual(deriveState(row(),s(`${A},${A2}`)).state,"enabled");
 assert.deepEqual(deriveState(row(),s(A2)),{state:"partial",issues:["secret_missing"],secretActions:[{action:"add",channelAccountId:A,platform:"instagram"}]});
 assert.deepEqual(deriveState(row(),s(undefined)).issues,["secret_unreadable"]);
 assert.deepEqual(deriveState(row({registry:[]}),s(A)).issues,["registry_missing"]);
 // never provisioned, or test-only, or deprovisioned and cleaned up
 assert.equal(deriveState(row({switch:null,registry:[]}),s(A2)).state,"disabled");
 // provisioned in TEST MODE (not production-approved): its own state, with the same registry/secret checks
 const TEST={enabled:true,production_approved:false,test_only:true};
 assert.deepEqual(deriveState(row({switch:TEST}),s(A)),{state:"test",issues:[],secretActions:[]});
 assert.deepEqual(deriveState(row({switch:TEST}),s(A2)),{state:"partial",issues:["secret_missing"],secretActions:[{action:"add",channelAccountId:A,platform:"instagram"}]});
 assert.deepEqual(deriveState(row({switch:TEST,registry:[]}),s(A)).issues,["registry_missing"]);
 assert.deepEqual(deriveState(row({switch:TEST}),s(undefined)).issues,["secret_unreadable"]);
 assert.equal(deriveState(row({switch:{enabled:true,production_approved:true,test_only:true}}),s(A)).state,"test","approved but still test_only is NOT production");
 assert.equal(deriveState(row({switch:{enabled:true,production_approved:false,test_only:false}}),s(A)).state,"test","enabled without approval is NOT production");
 assert.equal(deriveState(row({switch:{enabled:false,production_approved:false,test_only:true}}),s(A2)).state,"disabled");
 assert.equal(deriveState(row({switch:{enabled:false,production_approved:true,test_only:false}}),s(A2)).state,"disabled");
 // deprovisioned but the id is still in the secret => partial: remove it
 assert.deepEqual(deriveState(row({switch:{enabled:false,production_approved:true,test_only:false}}),s(A)),
  {state:"partial",issues:["secret_stale"],secretActions:[{action:"remove",channelAccountId:A,platform:"instagram"}]});
 // an unreadable secret cannot be "stale"-checked: a disabled tenant stays disabled
 assert.equal(deriveState(row({switch:null,registry:[]}),s(undefined)).state,"disabled");
});

test("list_status shapes the SQL read model, derives state per tenant and never echoes the secret",async()=>{
 const rows=[row(),row({tenant_id:T.replace(/a/g,"b"),business_name:"B",switch:null,registry:[]}),{bogus:true},null];
 const h=harness({secret:`${A},${A2}`,rpc:()=>({data:rows,error:null})});
 const r=await h.call({action:"list_status"});
 const j=await body(r);
 assert.equal(r.status,200);
 assert.deepEqual(h.calls.map(c=>c.fn),["flow_provisioning_status"]);
 assert.equal(j.secretReadable,true);
 assert.deepEqual(j.tenants.map((t:any)=>[t.business_name,t.state]),[["Store","enabled"],["B","disabled"]]);
 assert.doesNotMatch(JSON.stringify(j),new RegExp(A2),"the allowlist itself is never returned");
 assert.equal((await harness({rpc:()=>({data:null,error:{code:"x"}})}).call({action:"list_status"})).status,503);
 assert.deepEqual(parseStatusRows("junk"),[]);
});

// ------------------------------------------------------------- static
test("the handler has NO table access: Deps exposes only rpc, and the source never calls .from(",()=>{
 const src=readFileSync("supabase/functions/flow-provisioning/handler.ts","utf8");
 assert.doesNotMatch(src.replace(/\/\*[\s\S]*?\*\//g,"").replace(/\/\/.*$/gm,""),/\.from\(/);
 assert.match(src,/rpc:\(fn:string,args:Record<string,unknown>\)/);
 const idx=readFileSync("supabase/functions/flow-provisioning/index.ts","utf8");
 assert.doesNotMatch(idx,/\.from\(/);
});

test("parseRequest: approve_production needs a UUID tenant and a confirmation name, like deprovision",()=>{
 assert.deepEqual(parseRequest({action:"approve_production",tenantId:T,confirmName:"Store"}),{ok:true,action:"approve_production",tenantId:T,confirmName:"Store"});
 assert.equal(parseRequest({action:"approve_production",tenantId:T}).ok,false);
 assert.equal(parseRequest({action:"approve_production",tenantId:"x",confirmName:"a"}).ok,false);
 // production fields on a provision request are not part of the parsed shape at all
 const p=parseRequest({...PROVISION,production_approved:true,test_only:false}) as any;
 assert.deepEqual(Object.keys(p).sort(),["action","channelAccountId","note","ok","platform","tenantId"]);
});
