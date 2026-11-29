/**
 * PURE (no Deno globals, no IO): request validation and the read model for flow-provisioning.
 * Node-testable (`node --experimental-strip-types`). The atomic work lives in SQL
 * (flow_provision_tenant / flow_deprovision_tenant, migration 20261130090000).
 */
import {parseDurableAccountAllowlist} from "../_shared/durableAccounts.ts";

export const PLATFORMS=["instagram","whatsapp","facebook"] as const;
export type Platform=typeof PLATFORMS[number];
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid=(v:unknown):v is string=>typeof v==="string"&&UUID.test(v);
const isPlatform=(v:unknown):v is Platform=>typeof v==="string"&&(PLATFORMS as readonly string[]).includes(v);

export type ParsedRequest=
 |{ok:true;action:"operator_status"}
 |{ok:true;action:"list_status"}
 |{ok:true;action:"provision_tenant";tenantId:string;channelAccountId:string;platform:Platform;note:string|null}
 |{ok:true;action:"approve_production";tenantId:string;confirmName:string}
 |{ok:true;action:"deprovision_tenant";tenantId:string;confirmName:string}
 |{ok:false;error:string};

/** Strict allowlist parse: unknown actions and malformed fields are refused before any DB call. */
export function parseRequest(body:unknown):ParsedRequest{
 if(!body||typeof body!=="object"||Array.isArray(body))return {ok:false,error:"Invalid request"};
 const b=body as Record<string,unknown>;
 switch(b.action){
  case "operator_status":return {ok:true,action:"operator_status"};
  case "list_status":return {ok:true,action:"list_status"};
  case "provision_tenant":{
   if(!isUuid(b.tenantId))return {ok:false,error:"Invalid tenant"};
   if(!isUuid(b.channelAccountId))return {ok:false,error:"Invalid channel account"};
   if(!isPlatform(b.platform))return {ok:false,error:"Invalid platform"};
   let note:string|null=null;
   if(b.note!==undefined&&b.note!==null){
    if(typeof b.note!=="string"||b.note.length>500)return {ok:false,error:"Invalid note"};
    note=b.note.trim()||null;
   }
   return {ok:true,action:"provision_tenant",tenantId:b.tenantId,channelAccountId:b.channelAccountId,platform:b.platform,note};
  }
  case "approve_production":
  case "deprovision_tenant":{
   if(!isUuid(b.tenantId))return {ok:false,error:"Invalid tenant"};
   if(typeof b.confirmName!=="string"||b.confirmName.trim().length===0||b.confirmName.length>200)
    return {ok:false,error:"Tenant name confirmation required"};
   return {ok:true,action:b.action,tenantId:b.tenantId,confirmName:b.confirmName};
  }
  default:return {ok:false,error:"Unknown action"};
 }
}

/* ------------------------------------------------------------ read model */
export type AccountRef={channel_account_id:string;platform:string};
export type TenantRow={
 tenant_id:string;business_name:string;is_active:boolean;
 switch:{enabled:boolean;production_approved:boolean;test_only:boolean}|null;
 registry:AccountRef[];connected_accounts:AccountRef[];
};
export type SecretView={readable:boolean;ids:ReadonlySet<string>};
export type SecretAction={action:"add"|"remove";channelAccountId:string;platform:string};
export type TenantState="enabled"|"test"|"disabled"|"partial";
export type Issue="switch_off"|"registry_missing"|"secret_missing"|"secret_stale"|"secret_unreadable";

/** FLOW_DURABLE_CANARY_ACCOUNT_ID, read with the SAME fail-closed parser the runtime gates use. */
export function readSecret(raw:string|undefined):SecretView{
 const ids=parseDurableAccountAllowlist(raw);
 return ids?{readable:true,ids}:{readable:false,ids:new Set<string>()};
}

/** Production = enabled AND production-approved AND not test-only. */
const productionOn=(s:TenantRow["switch"])=>!!s&&s.enabled&&s.production_approved&&!s.test_only;
/** Provisioned but NOT production-approved (the state provisioning leaves a tenant in). */
const testMode=(s:TenantRow["switch"])=>!!s&&s.enabled&&!productionOn(s);

/**
 * enabled  = production switch ON + registry row + every registered account is in the secret allowlist.
 * test     = provisioned in TEST MODE (not production-approved) + registry row + secret allowlist OK.
 * disabled = switch not enabled and none of the tenant's registered accounts is still allowlisted.
 * partial  = anything in between (the layers disagree); `issues` and `secretActions` say how to finish.
 */
export function deriveState(row:TenantRow,secret:SecretView):{state:TenantState;issues:Issue[];secretActions:SecretAction[]}{
 const prod=productionOn(row.switch),on=prod||testMode(row.switch),reg=row.registry;
 const listed=reg.filter(a=>secret.ids.has(a.channel_account_id));
 const actions:SecretAction[]=[];
 const issues:Issue[]=[];
 if(!on){
  if(secret.readable&&listed.length>0){
   issues.push("secret_stale");
   for(const a of listed)actions.push({action:"remove",channelAccountId:a.channel_account_id,platform:a.platform});
   return {state:"partial",issues,secretActions:actions};
  }
  return {state:"disabled",issues,secretActions:actions};
 }
 if(reg.length===0)issues.push("registry_missing");
 if(!secret.readable)issues.push("secret_unreadable");
 else{
  const missing=reg.filter(a=>!secret.ids.has(a.channel_account_id));
  if(missing.length>0){
   issues.push("secret_missing");
   for(const a of missing)actions.push({action:"add",channelAccountId:a.channel_account_id,platform:a.platform});
  }
 }
 return {state:issues.length>0?"partial":prod?"enabled":"test",issues,secretActions:actions};
}

/** After a provision: the account must be added to the secret unless it is already there. */
export function actionsAfterProvision(account:AccountRef,secret:SecretView):SecretAction[]{
 return secret.readable&&secret.ids.has(account.channel_account_id)?[]:
  [{action:"add",channelAccountId:account.channel_account_id,platform:account.platform}];
}
/** After an approval: every registered account missing from the secret still has to be added. */
export function actionsAfterApprove(accounts:AccountRef[],secret:SecretView):SecretAction[]{
 return accounts.filter(a=>!(secret.readable&&secret.ids.has(a.channel_account_id)))
  .map(a=>({action:"add" as const,channelAccountId:a.channel_account_id,platform:a.platform}));
}
/** After a deprovision: every registered account still in the secret must be removed. */
export function actionsAfterDeprovision(accounts:AccountRef[],secret:SecretView):SecretAction[]{
 return accounts.filter(a=>secret.ids.has(a.channel_account_id))
  .map(a=>({action:"remove" as const,channelAccountId:a.channel_account_id,platform:a.platform}));
}

/** Pure shape check of the SQL status read model (anything else is dropped, never trusted). */
export function parseStatusRows(data:unknown):TenantRow[]{
 if(!Array.isArray(data))return [];
 const refs=(v:unknown):AccountRef[]=>Array.isArray(v)?v.filter((x):x is AccountRef=>!!x&&typeof x==="object"&&
  isUuid((x as AccountRef).channel_account_id)&&typeof (x as AccountRef).platform==="string"):[];
 const out:TenantRow[]=[];
 for(const r of data){
  if(!r||typeof r!=="object")continue;
  const x=r as Record<string,unknown>;
  if(!isUuid(x.tenant_id)||typeof x.business_name!=="string")continue;
  const s=x.switch&&typeof x.switch==="object"?x.switch as Record<string,unknown>:null;
  out.push({tenant_id:x.tenant_id,business_name:x.business_name,is_active:x.is_active===true,
   switch:s?{enabled:s.enabled===true,production_approved:s.production_approved===true,test_only:s.test_only!==false}:null,
   registry:refs(x.registry),connected_accounts:refs(x.connected_accounts)});
 }
 return out;
}
