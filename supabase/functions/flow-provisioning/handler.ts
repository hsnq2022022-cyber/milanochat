/**
 * SERVER ONLY. flow-provisioning: operator-approved tenant provisioning (ADR-010, PROPOSED).
 * Actions: operator_status, list_status, provision_tenant, approve_production, deprovision_tenant.
 * provision_tenant leaves a tenant in TEST MODE only; production approval is the separate approve_production
 * action (exact tenant name required) and is never implied by provisioning.
 *
 * - Identity is ONLY the verified auth user id (never a body field), checked against
 *   FLOW_OPERATOR_USER_IDS on every request (same fail-closed rule as flow-publication).
 * - The client never writes to the database. Every mutation is exactly ONE rpc to an atomic,
 *   audited SECURITY DEFINER SQL function; this handler has no table access at all (Deps has no `from`).
 * - FLOW_DURABLE_CANARY_ACCOUNT_ID cannot be written from here (Edge env secret). The handler only
 *   READS it to report which ids the operator still has to add or remove ("partial" status).
 * - Cross-tenant by design: an operator names the tenant. This is a deliberate extension of
 *   flow-publication's "operator is never cross-tenant" rule and needs explicit owner approval.
 */
import {parseOperatorAllowlist,isOperator} from "../flow-publication/operatorAuth.ts";
import {parseRequest,readSecret,deriveState,parseStatusRows,actionsAfterProvision,actionsAfterApprove,actionsAfterDeprovision,
 type AccountRef} from "./provisioning.ts";

export const APPROVED_ORIGIN="https://hsnq2022022-cyber.github.io";
const headers:Record<string,string>={
 "Access-Control-Allow-Origin":APPROVED_ORIGIN,"Vary":"Origin",
 "Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info",
 "Access-Control-Allow-Methods":"OPTIONS, POST",
 "Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",
};
const respond=(body:unknown,status=200,extra:Record<string,string>={})=>
 new Response(JSON.stringify(body),{status,headers:{...headers,...extra}});
const fail=(message:string,status:number,extra?:Record<string,string>)=>respond({ok:false,error:message},status,extra);
const MAX_BODY=4096,MAX_BEARER=8192;

export type Deps={
 env:(key:string)=>string|undefined;
 /** Raw FLOW_DURABLE_CANARY_ACCOUNT_ID, handed to the shared fail-closed parser (read per request by index.ts). */
 canaryAccountId:string|undefined;
 /** Verified auth user for a JWT, or null. */
 getUser:(jwt:string)=>Promise<{id:string}|null>;
 /** The ONLY database access: a named SQL function. */
 rpc:(fn:string,args:Record<string,unknown>)=>Promise<{data:unknown;error:{code?:string}|null}>;
};

const SQL_CODE_STATUS:Record<string,number>={
 invalid_arguments:400,tenant_not_found:404,tenant_inactive:409,no_connected_channel:409,
 registry_conflict:409,name_mismatch:409,not_provisioned:409,rate_limited:429,
};
const CODE_TEXT:Record<string,string>={
 invalid_arguments:"Invalid arguments",tenant_not_found:"Tenant not found",tenant_inactive:"Tenant is not active",
 no_connected_channel:"Tenant has no connected channel account for this platform",
 registry_conflict:"Another channel account is already registered for this tenant and platform",
 name_mismatch:"Tenant name does not match",not_provisioned:"Tenant is not provisioned (provision it in test mode first)",rate_limited:"Provisioning is limited to one per minute per operator",
};

export async function handleProvisioning(req:Request,deps:Deps):Promise<Response>{
 if(req.headers.get("origin")!==APPROVED_ORIGIN)
  return new Response(JSON.stringify({ok:false,error:"Origin not allowed"}),
   {status:403,headers:{"Content-Type":"application/json; charset=utf-8","Vary":"Origin"}});
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 if(req.method!=="POST")return fail("Method not allowed",405);

 const bearer=req.headers.get("authorization")??"";
 if(!bearer.startsWith("Bearer ")||bearer.length>MAX_BEARER)return fail("Not authenticated",401);
 let payload:unknown;
 try{
  const text=await req.text();
  if(text.length>MAX_BODY)return fail("Request too large",413);
  payload=JSON.parse(text);
 }catch{return fail("Invalid JSON payload",400);}

 let user:{id:string}|null=null;
 try{user=await deps.getUser(bearer.slice(7));}catch{return fail("Authentication unavailable",503);}
 if(!user||typeof user.id!=="string")return fail("Not authenticated",401);

 const parsed=parseRequest(payload);
 if(!parsed.ok)return fail(parsed.error,400);
 const operator=isOperator(user.id,parseOperatorAllowlist(deps.env("FLOW_OPERATOR_USER_IDS")));
 if(parsed.action==="operator_status")return respond({ok:true,operator});
 if(!operator)return fail("Operator access required",403);

 const secret=readSecret(deps.canaryAccountId);
 const call=async(fn:string,args:Record<string,unknown>)=>{
  try{
   const r=await deps.rpc(fn,args);
   if(r.error){console.error("[flow-provisioning] rpc failed",{fn,code:r.error.code??"unknown"});return null;}
   return r.data;
  }catch{console.error("[flow-provisioning] rpc threw",{fn});return null;}
 };
 const sqlResult=(data:unknown):Record<string,unknown>|null=>
  data&&typeof data==="object"&&!Array.isArray(data)?data as Record<string,unknown>:null;

 if(parsed.action==="list_status"){
  const data=await call("flow_provisioning_status",{});
  if(data===null)return fail("Status unavailable",503);
  const tenants=parseStatusRows(data).map(row=>({...row,...deriveState(row,secret)}));
  return respond({ok:true,secretReadable:secret.readable,tenants});
 }

 if(parsed.action==="provision_tenant"){
  // ONE atomic call; the operator id comes from the verified JWT, never from the body.
  const r=sqlResult(await call("flow_provision_tenant",{
   p_operator:user.id,p_tenant:parsed.tenantId,p_account:parsed.channelAccountId,
   p_platform:parsed.platform,p_note:parsed.note}));
  if(!r)return fail("Provisioning failed; nothing was changed",500);
  if(r.ok!==true){
   const code=typeof r.code==="string"?r.code:"invalid_arguments";
   const retry=typeof r.retry_after_seconds==="number"?r.retry_after_seconds:undefined;
   return respond({ok:false,error:CODE_TEXT[code]??"Provisioning refused",code,
    ...(retry!==undefined?{retryAfterSeconds:retry}:{})},SQL_CODE_STATUS[code]??409,
    retry!==undefined?{"Retry-After":String(retry)}:{});
  }
  const account:AccountRef={channel_account_id:parsed.channelAccountId,platform:parsed.platform};
  return respond({ok:true,outcome:r.outcome,tenantId:parsed.tenantId,channelAccountId:parsed.channelAccountId,
   platform:parsed.platform,secretActions:actionsAfterProvision(account,secret)});
 }

 if(parsed.action==="approve_production"){
  const r=sqlResult(await call("flow_approve_production",{
   p_operator:user.id,p_tenant:parsed.tenantId,p_confirm_name:parsed.confirmName}));
  if(!r)return fail("Approval failed; nothing was changed",500);
  if(r.ok!==true){
   const code=typeof r.code==="string"?r.code:"invalid_arguments";
   const retry=typeof r.retry_after_seconds==="number"?r.retry_after_seconds:undefined;
   return respond({ok:false,error:CODE_TEXT[code]??"Approval refused",code,
    ...(retry!==undefined?{retryAfterSeconds:retry}:{})},SQL_CODE_STATUS[code]??409,
    retry!==undefined?{"Retry-After":String(retry)}:{});
  }
  const accounts=Array.isArray(r.accounts)?(r.accounts as AccountRef[]).filter(a=>a&&typeof a.channel_account_id==="string"):[];
  return respond({ok:true,outcome:r.outcome,tenantId:parsed.tenantId,secretActions:actionsAfterApprove(accounts,secret)});
 }

 // deprovision_tenant
 const r=sqlResult(await call("flow_deprovision_tenant",{
  p_operator:user.id,p_tenant:parsed.tenantId,p_confirm_name:parsed.confirmName}));
 if(!r)return fail("Deprovisioning failed; nothing was changed",500);
 if(r.ok!==true){
  const code=typeof r.code==="string"?r.code:"invalid_arguments";
  return respond({ok:false,error:CODE_TEXT[code]??"Deprovisioning refused",code},SQL_CODE_STATUS[code]??409);
 }
 const accounts=Array.isArray(r.accounts)?(r.accounts as AccountRef[]).filter(a=>a&&typeof a.channel_account_id==="string"):[];
 return respond({ok:true,outcome:r.outcome,tenantId:parsed.tenantId,secretActions:actionsAfterDeprovision(accounts,secret)});
}
