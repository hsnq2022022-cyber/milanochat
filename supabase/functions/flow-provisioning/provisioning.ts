/**
 * PURE (no Deno globals, no IO): request validation and the read model for flow-provisioning.
 * Node-testable (`node --experimental-strip-types`). The atomic work lives in SQL
 * (flow_provision_tenant / flow_deprovision_tenant, migration 20261130090000).
 */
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
export type TenantState="enabled"|"test"|"disabled"|"partial";
export type Issue="registry_missing";

/** Production = enabled AND production-approved AND not test-only. */
const productionOn=(s:TenantRow["switch"])=>!!s&&s.enabled&&s.production_approved&&!s.test_only;
/** Provisioned but NOT production-approved (the state provisioning leaves a tenant in). */
const testMode=(s:TenantRow["switch"])=>!!s&&s.enabled&&!productionOn(s);

/**
 * ADR-012: the operator registry is the only account gate; there is no secret step any more.
 * enabled  = production switch ON + a registry row.
 * test     = provisioned in TEST MODE (not production-approved) + a registry row.
 * disabled = switch not enabled (deprovision closes the switch and keeps the registry row for audit, which
 *            is fail-closed: every worker also needs the tenant switch).
 * partial  = switch ON without a registry row (registry_missing): the layers disagree.
 */
export function deriveState(row:TenantRow):{state:TenantState;issues:Issue[]}{
 const prod=productionOn(row.switch),on=prod||testMode(row.switch);
 const issues:Issue[]=[];
 if(!on){
  return {state:"disabled",issues};
 }
 if(row.registry.length===0)issues.push("registry_missing");
 return {state:issues.length>0?"partial":prod?"enabled":"test",issues};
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
