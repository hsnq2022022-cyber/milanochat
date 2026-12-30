/** Google layer unit tests with a FAKE fetch: they verify our logic and request shapes, NOT the real Google APIs. */
import test from "node:test";
import assert from "node:assert/strict";
import {encryptToken,decryptToken,googleKeyConfigured} from "../supabase/functions/_shared/google/crypto.ts";
import {buildAuthUrl,exchangeCode,refreshAccessToken,signState,verifyState,newPkce,missingScopes,GOOGLE_SCOPES} from "../supabase/functions/_shared/google/oauth.ts";
import {executeGoogleOperation,makeApi,toVariables} from "../supabase/functions/_shared/google/ops.ts";
import {buildQuery} from "../supabase/functions/_shared/google/drive.ts";

const KEY=Buffer.alloc(32,7).toString("base64"),SHEET="s".repeat(30),FILE="f".repeat(20);
type Call={url:string;init?:RequestInit};
const fake=(handler:(u:string,i?:RequestInit)=>unknown,calls:Call[]=[])=>((u:any,i?:any)=>{calls.push({url:String(u),init:i});
 const r=handler(String(u),i);return Promise.resolve(r instanceof Response?r:new Response(JSON.stringify(r),{status:200}));}) as typeof fetch;
const api=(h:Parameters<typeof fake>[0],calls:Call[]=[])=>makeApi(fake(h,calls),"tok");

test("tokens are encrypted, tenant-bound and tamper-evident",async()=>{
 const c=await encryptToken("secret-refresh",KEY,"t1");
 assert.ok(!c.includes("secret-refresh"));
 assert.equal(await decryptToken(c,KEY,"t1"),"secret-refresh");
 await assert.rejects(decryptToken(c,KEY,"t2"));
 await assert.rejects(decryptToken(c,Buffer.alloc(32,9).toString("base64"),"t1"));
 await assert.rejects(decryptToken(c.slice(0,-2)+"xx",KEY,"t1"));
 assert.equal(googleKeyConfigured("short"),false);assert.equal(googleKeyConfigured(KEY),true);
});
test("state is signed, expiring; auth URL uses PKCE, offline and only the listed scopes",async()=>{
 const s=await signState("k",{t:"t1",u:"u1",n:"n1",exp:100});
 assert.equal((await verifyState("k",s,50)).ok,true);
 assert.equal((await verifyState("k",s,101)).ok,false);
 assert.equal((await verifyState("other",s,50)).ok,false);
 const {challenge}=await newPkce();
 const u=new URL(buildAuthUrl({clientId:"c",redirectUri:"https://x/cb",state:s,challenge}));
 assert.equal(u.searchParams.get("access_type"),"offline");assert.equal(u.searchParams.get("code_challenge_method"),"S256");
 assert.deepEqual(u.searchParams.get("scope")!.split(" "),[...GOOGLE_SCOPES]);
 assert.equal(missingScopes([...GOOGLE_SCOPES]).length,0);assert.equal(missingScopes([]).length,GOOGLE_SCOPES.length);
});
test("token exchange and refresh: revoked (invalid_grant) is first-class and not retried",async()=>{
 const ok=await exchangeCode(fake(()=>({access_token:"a",refresh_token:"r",expires_in:3600,scope:"x y"})),{clientId:"c",clientSecret:"s",redirectUri:"u",code:"k",verifier:"v"},0);
 assert.equal(ok.ok&&ok.expiresAt,3600000);
 const rv=await refreshAccessToken(fake(()=>new Response('{"error":"invalid_grant"}',{status:400})),{clientId:"c",clientSecret:"s",refreshToken:"r"},0);
 assert.deepEqual(rv.ok?null:[rv.revoked,rv.transient],[true,false]);
 const five=await refreshAccessToken(fake(()=>new Response("",{status:503})),{clientId:"c",clientSecret:"s",refreshToken:"r"},0);
 assert.deepEqual(five.ok?null:[five.revoked,five.transient],[false,true]);
});
test("sheets search maps header columns; results become variables for later nodes",async()=>{
 const r=await executeGoogleOperation({service:"sheets",op:"search",spreadsheetId:SHEET,sheet:"Orders",conditions:[{column:"phone",op:"equals",value:"07"}]},
  {api:api(()=>({values:[["phone","status"],["07","shipped"],["08","new"]]})),idempotencyKey:"k",resultPrefix:"order"});
 assert.equal(r.ok,true);if(r.ok){assert.equal(r.variables.order_count,"1");assert.equal(r.variables.order_col_status,"shipped");}
});
test("append with a dedupe column is not repeated on retry",async()=>{
 const rows=[["name","key"]],calls:Call[]=[];
 const h=(u:string,i?:RequestInit)=>{if(i?.method==="POST"){const row=JSON.parse(String(i.body)).values[0];rows.push(row);return {updates:{updatedRange:`'S'!A${rows.length}:B${rows.length}`}};}
  return {values:decodeURIComponent(u).includes("A1:BH1?")||u.endsWith("A1%3ABH1")?[rows[0]]:rows};};
 const spec={service:"sheets",op:"append",spreadsheetId:SHEET,sheet:"S",values:{name:"Ali"},dedupeColumn:"key"} as const;
 const a=await executeGoogleOperation(spec,{api:api(h,calls),idempotencyKey:"run1:n1"});
 const b=await executeGoogleOperation(spec,{api:api(h,calls),idempotencyKey:"run1:n1"});
 assert.equal(rows.length,2,"one data row only");assert.equal(a.ok&&(a.data as any).appended,true);assert.equal(b.ok&&(b.data as any).duplicate,true);
});
test("update refuses ambiguous matches and unknown columns",async()=>{
 const h=()=>({values:[["a","b"],["1","x"],["1","y"]]});
 const amb=await executeGoogleOperation({service:"sheets",op:"update",spreadsheetId:SHEET,sheet:"S",values:{b:"z"},conditions:[{column:"a",op:"equals",value:"1"}]},{api:api(h),idempotencyKey:"k"});
 assert.equal(amb.ok,false);
 const unk=await executeGoogleOperation({service:"sheets",op:"update",spreadsheetId:SHEET,sheet:"S",row:2,values:{nope:"z"}},{api:api(h),idempotencyKey:"k"});
 assert.equal(unk.ok,false);
});
test("drive: query escaping, unsupported binary content, create is deduplicated by key",async()=>{
 assert.ok(buildQuery({nameContains:"a' or name contains 'b"}).includes("a\\' or name contains \\'b"));
 const bin=await executeGoogleOperation({service:"drive",op:"content",fileId:FILE},{api:api(()=>({id:FILE,name:"x.pdf",mimeType:"application/pdf",size:"10"})),idempotencyKey:"k"});
 assert.equal(bin.ok&&(bin.data as any).contentNote,"unsupported_type");
 const calls:Call[]=[];
 const dup=await executeGoogleOperation({service:"drive",op:"create",name:"n.txt",content:"hi"},{api:api(()=>({files:[{id:FILE,name:"n.txt"}]}),calls),idempotencyKey:"k"});
 assert.equal(dup.ok&&(dup.data as any).duplicate,true);assert.equal(calls.length,1,"no upload");
});
test("errors are classified: 401 revoked, 403 permission, 429 retryable; bad input never calls Google",async()=>{
 for(const [status,kind,retry] of [[401,"auth_revoked",false],[403,"permission",false],[429,"rate_limited",true],[503,"transient",true]] as const){
  const r=await executeGoogleOperation({service:"drive",op:"metadata",fileId:FILE},{api:api(()=>new Response("{}",{status})),idempotencyKey:"k"});
  assert.deepEqual(r.ok?null:[r.kind,r.retryable],[kind,retry],String(status));
 }
 const calls:Call[]=[];
 const bad=await executeGoogleOperation({service:"sheets",op:"read",spreadsheetId:"../x",sheet:"S"},{api:api(()=>({}),calls),idempotencyKey:"k"});
 assert.equal(bad.ok,false);assert.equal(calls.length,0);
 assert.equal(toVariables("bad prefix!",{count:1}).google_count,"1");
});
