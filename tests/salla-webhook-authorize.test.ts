/**
 * salla-webhook app.store.authorize (ADR-011 P2, Q5 approved): an unmatched merchant is IGNORED.
 * No hardcoded fallback tenant, nothing stored, and a later unmatched merchant can never overwrite the
 * credentials of a tenant that is already linked.
 */
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {authorizeStore} from "../supabase/functions/salla-webhook/authorize.ts";

const TENANT_A="11111111-1111-4111-8111-111111111111";
const TENANT_B="22222222-2222-4222-8222-222222222222";
const LEGACY_FALLBACK="e4318f83-ce13-4996-98e0-de53d8e5a04f"; // the removed hardcoded tenant

type Row={tenant_id:string;channel:string;external_id:string;access_token_encrypted:string};

/** Fake client: tenants by email, plus a channel_accounts table keyed by (tenant_id, channel) like the real upsert. */
function fake(opts:{tenants?:Record<string,string[]>;failTenantsQuery?:boolean}={}){
 const tenants=opts.tenants??{"a@example.com":[TENANT_A],"b@example.com":[TENANT_B]};
 const accounts=new Map<string,Row>();
 const writes:Array<{table:string;row:unknown}>=[];
 const sb={from:(table:string)=>{
  if(table==="tenants")return {select:()=>({eq:(_c:string,email:string)=>({maybeSingle:async()=>{
   if(opts.failTenantsQuery)return {data:null,error:{message:"boom"}};
   const ids=tenants[email]??[];
   if(ids.length>1)return {data:null,error:{message:"multiple rows"}}; // maybeSingle on duplicates
   return {data:ids.length===1?{id:ids[0]}:null,error:null};
  }})})};
  if(table==="channel_accounts")return {upsert:async(row:Row,o:{onConflict:string})=>{
   assert.equal(o.onConflict,"tenant_id, channel");
   writes.push({table,row});
   accounts.set(row.tenant_id+"|"+row.channel,row);
   return {error:null};
  }};
  throw new Error("unexpected table "+table);
 }};
 return {sb,accounts,writes};
}
const silent={warn:()=>{},error:()=>{},info:()=>{}};
function enc(){const calls:string[]=[];return {calls,fn:async(p:string)=>{calls.push(p);return "enc:"+p;}};}

test("matched merchant: stored on its own tenant, encrypted",async()=>{
 const f=fake(),e=enc();
 const r=await authorizeStore(f.sb,{merchantId:"M1",merchantEmail:"a@example.com",accessToken:"tok1"},e.fn,silent);
 assert.equal(r,"stored");
 assert.deepEqual([...f.accounts.values()].map(x=>[x.tenant_id,x.external_id,x.access_token_encrypted]),[[TENANT_A,"M1","enc:tok1"]]);
});

test("unmatched merchant is ignored: no write, no encryption, never the legacy fallback tenant",async()=>{
 for(const [name,input,opts] of [
  ["unknown email",{merchantId:"M2",merchantEmail:"nobody@example.com",accessToken:"tok2"},{}],
  ["no email",{merchantId:"M2",merchantEmail:undefined,accessToken:"tok2"},{}],
  ["blank email",{merchantId:"M2",merchantEmail:"   ",accessToken:"tok2"},{}],
  ["non-string email",{merchantId:"M2",merchantEmail:{x:1},accessToken:"tok2"},{}],
  ["tenant query error",{merchantId:"M2",merchantEmail:"a@example.com",accessToken:"tok2"},{failTenantsQuery:true}],
  ["two tenants share the email",{merchantId:"M2",merchantEmail:"dup@example.com",accessToken:"tok2"},{tenants:{"dup@example.com":[TENANT_A,TENANT_B]}}],
 ] as const){
  const f=fake(opts as any),e=enc();
  const r=await authorizeStore(f.sb,input as any,e.fn,silent);
  assert.equal(r,"ignored_unmatched",name);
  assert.deepEqual(f.writes,[],name+": nothing written");
  assert.deepEqual(e.calls,[],name+": token never encrypted");
  assert.equal(f.accounts.has(LEGACY_FALLBACK+"|salla"),false,name);
 }
});

test("an unmatched merchant never overwrites the credentials of a linked tenant",async()=>{
 const f=fake(),e=enc();
 await authorizeStore(f.sb,{merchantId:"M1",merchantEmail:"a@example.com",accessToken:"tok1"},e.fn,silent);
 const before=JSON.stringify([...f.accounts.entries()]);
 // The old behaviour put every unmatched merchant on one tenant and replaced its token and external_id.
 await authorizeStore(f.sb,{merchantId:"M9",merchantEmail:"stranger@example.com",accessToken:"tokX"},e.fn,silent);
 assert.equal(JSON.stringify([...f.accounts.entries()]),before);
 assert.equal(f.writes.length,1);
 // A second, MATCHED merchant only touches its own tenant.
 await authorizeStore(f.sb,{merchantId:"M2",merchantEmail:"b@example.com",accessToken:"tok2"},e.fn,silent);
 assert.equal(f.accounts.get(TENANT_A+"|salla")!.access_token_encrypted,"enc:tok1");
 assert.equal(f.accounts.get(TENANT_B+"|salla")!.access_token_encrypted,"enc:tok2");
});

test("the ignored path logs no identifier",async()=>{
 const f=fake(),e=enc(),lines:string[]=[];
 await authorizeStore(f.sb,{merchantId:"MERCHANT-77",merchantEmail:"stranger@example.com",accessToken:"tokX"},e.fn,
  {warn:m=>lines.push(m),error:m=>lines.push(m),info:m=>lines.push(m)});
 assert.equal(lines.length,1);
 assert.doesNotMatch(lines[0],/MERCHANT-77|stranger|example\.com|tokX/);
});

test("source pin: no hardcoded tenant id in the Salla webhook, and index.ts delegates to authorizeStore",()=>{
 const uuid=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
 for(const f of ["index.ts","authorize.ts"]){
  const src=readFileSync("supabase/functions/salla-webhook/"+f,"utf8");
  assert.doesNotMatch(src,uuid,f);
  assert.doesNotMatch(src,/finalTenantId|fallback tenant|احتياطي/i,f);
 }
 const idx=readFileSync("supabase/functions/salla-webhook/index.ts","utf8");
 assert.match(idx,/await authorizeStore\(sb, \{ merchantId, merchantEmail, accessToken \}, encryptField\);/);
 assert.doesNotMatch(idx,/\.upsert\(/);
});
