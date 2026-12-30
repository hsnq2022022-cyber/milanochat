/** Handler + worker with in-memory stores and a FAKE Google. Tenant isolation, secrecy, retry safety. */
import test from "node:test";
import assert from "node:assert/strict";
import {handleGoogle,APP_ORIGIN,type Store,type Conn} from "../supabase/functions/google-workspace/handler.ts";
import {runGoogleWorker,type WorkerStore,type Effect} from "../supabase/functions/google-worker/worker.ts";
import {encryptToken} from "../supabase/functions/_shared/google/crypto.ts";
import {GOOGLE_SCOPES} from "../supabase/functions/_shared/google/oauth.ts";

const KEY=Buffer.alloc(32,1).toString("base64"),T1="11111111-1111-4111-8111-111111111111",T2="22222222-2222-4222-8222-222222222222";
const ENV:Record<string,string>={GOOGLE_WORKSPACE_ENABLED:"true",GOOGLE_CLIENT_ID:"cid",GOOGLE_CLIENT_SECRET:"csec",
 GOOGLE_REDIRECT_URI:"https://p.example/functions/v1/google-workspace",GOOGLE_STATE_SECRET:"s".repeat(40),GOOGLE_TOKEN_ENCRYPTION_KEY:KEY};
function memory(){
 const conns=new Map<string,Conn>(),states=new Map<string,any>();
 const store:Store={
  async userFromToken(t){return t==="u1"?"u1":t==="u2"?"u2":null;},
  async ownsTenant(u,t){return (u==="u1"&&t===T1)||(u==="u2"&&t===T2);},
  async getConnection(t){return conns.get(t)??null;},async saveConnection(c){conns.set(c.tenant_id,c);},async deleteConnection(t){conns.delete(t);},
  async saveState(s){states.set(s.nonce_hash,{...s,used:false});},
  async consumeState(h,now){const s=states.get(h);if(!s||s.used||s.expires_at<=now)return null;s.used=true;return s;}};
 return {store,conns};
}
const google=(scope=GOOGLE_SCOPES.join(" "))=>(async(u:any)=>new Response(JSON.stringify(String(u).includes("/token")?
 {access_token:"ACCESS-PLAIN",refresh_token:"REFRESH-PLAIN",expires_in:3600,scope}:{email:"owner@example.com"}))) as unknown as typeof fetch;
const post=(token:string,tenantId:string,action:string)=>new Request("https://x/google-workspace",{method:"POST",headers:{origin:APP_ORIGIN,authorization:"Bearer "+token},body:JSON.stringify({tenantId,action})});

test("disabled by default; another tenant's owner is refused; tokens never appear in any response",async()=>{
 const {store,conns}=memory(),d={env:(k:string)=>ENV[k]??"",store,fetch:google(),now:()=>Date.now()};
 assert.equal((await handleGoogle(post("u1",T1,"start"),{...d,env:()=>""})).status,423);
 assert.equal((await handleGoogle(post("u2",T1,"start"),d)).status,403);
 assert.equal((await handleGoogle(post("bad",T1,"status"),d)).status,401);
 const {url}=await (await handleGoogle(post("u1",T1,"start"),d)).json();
 const state=new URL(url).searchParams.get("state")!;
 const cb=()=>handleGoogle(new Request("https://x/google-workspace?code=abc&state="+encodeURIComponent(state)),d);
 assert.match((await cb()).headers.get("location")!,/google=connected$/);
 assert.match((await cb()).headers.get("location")!,/google=invalid$/,"state is single use");
 assert.ok(!JSON.stringify([...conns.values()]).includes("-PLAIN"),"stored encrypted");
 const status=await (await handleGoogle(post("u1",T1,"status"),d)).text();
 assert.ok(status.includes('"connected":true')&&!status.includes("PLAIN")&&!status.includes("_ct"));
 assert.equal((await (await handleGoogle(post("u2",T2,"status"),d)).json()).connected,false);
 assert.match((await handleGoogle(new Request("https://x/google-workspace?code=abc&state=forged.sig"),d)).headers.get("location")!,/google=invalid$/);
});
test("partial consent is rejected and nothing is stored",async()=>{
 const {store,conns}=memory(),d={env:(k:string)=>ENV[k]??"",store,fetch:google("email"),now:()=>Date.now()};
 const {url}=await (await handleGoogle(post("u1",T1,"start"),d)).json();
 const res=await handleGoogle(new Request("https://x/g?code=c&state="+encodeURIComponent(new URL(url).searchParams.get("state")!)),d);
 assert.match(res.headers.get("location")!,/missing_scopes$/);assert.equal(conns.size,0);
});

async function workerCase(spec:Effect["spec"],reply:(u:string)=>Response,over:Partial<{status:string;expired:boolean;attempts:number;tenant:string}>={}){
 const finished:any[]=[];let revoked=false;
 const conn={access_token_ct:await encryptToken("a",KEY,T1),refresh_token_ct:await encryptToken("r",KEY,T1),
  expires_at:new Date(Date.now()+(over.expired?-1:3_600_000)).toISOString(),status:over.status??"active"};
 const store:WorkerStore={
  async claim(){return [{id:"e1",tenant_id:over.tenant??T1,idempotency_key:"run:n",spec,result_prefix:"g",attempts:over.attempts??1,lease_token:"l"}];},
  async connection(t){return t===T1?conn:null;},async saveAccess(){},async markRevoked(){revoked=true;},
  async finish(_e,status,result,error,retry){finished.push({status,result,error,retry});return true;}};
 await runGoogleWorker({env:k=>ENV[k]??"",store,fetch:(async(u:any)=>reply(String(u))) as typeof fetch,now:()=>Date.now()});
 return {f:finished[0],revoked};
}
const read={service:"drive",op:"search",query:"x"} as const;
const append={service:"sheets",op:"append",spreadsheetId:"s".repeat(30),sheet:"S",values:{a:"1"}} as const;
const sheetReply=(post:number)=>(u:string)=>u.includes("insertDataOption")?new Response("{}",{status:post}):new Response(JSON.stringify({values:[["a"]]}));

test("worker: success stores variables; a tenant without its own connection gets nothing",async()=>{
 const ok=await workerCase(read,()=>new Response(JSON.stringify({files:[{id:"f".repeat(20),name:"n"}]})));
 assert.equal(ok.f.status,"succeeded");assert.equal(ok.f.result.variables.g_file_name,"n");
 assert.deepEqual([(await workerCase(read,()=>new Response("{}"),{tenant:T2})).f.error],["not_connected"]);
});
test("worker: revoked access is terminal and marks the connection; transient reads retry with backoff, then fail",async()=>{
 const rv=await workerCase(read,()=>new Response('{"error":"invalid_grant"}',{status:400}),{expired:true});
 assert.deepEqual([rv.f.status,rv.f.error,rv.revoked],["failed","auth_revoked",true]);
 const t=await workerCase(read,()=>new Response("",{status:503}));
 assert.deepEqual([t.f.status,t.f.retry],["pending",30]);
 assert.equal((await workerCase(read,()=>new Response("",{status:503}),{attempts:5})).f.status,"failed");
});
test("worker: an unguarded append is never repeated after an uncertain outcome; a guarded one retries",async()=>{
 assert.equal((await workerCase(append,sheetReply(503))).f.status,"uncertain");
 assert.equal((await workerCase({...append,dedupeColumn:"a"},sheetReply(503))).f.status,"pending");
 assert.equal((await workerCase(append,sheetReply(429))).f.status,"pending","429 means not executed");
});
