/**
 * Test double for the operator registry read (ADR-012): attemptDurableInstagram now asks
 * automation_flow_canary_accounts "is exactly (tenant, account, platform) registered?" before any other
 * database access. withRegistry answers that one table and delegates every other table (and rpc) to the
 * wrapped fake unchanged, so the registry read stays invisible to call recorders.
 */
export const REGISTRY_TABLE="automation_flow_canary_accounts";
export type RegistryMode="auto"|"registered"|"missing"|"another_account"|"error"|"throws";
export function withRegistry(db:any,event:{accountId:string},mode:RegistryMode="auto"):any{
 // "auto": these suites name the registered account through the fixture env value
 // FLOW_DURABLE_CANARY_ACCOUNT_ID (a test-fixture name kept from before ADR-012; production code no longer
 // reads it). The account listed there is the one the registry holds; any other account has no row.
 const fixtureRegistered=()=>{
  try{
   const raw=(globalThis as any).Deno?.env?.get?.("FLOW_DURABLE_CANARY_ACCOUNT_ID");
   return typeof raw==="string"&&raw.split(",").map(x=>x.trim()).includes(event.accountId);
  }catch{return false;}
 };
 const answer=()=>{
  if(mode==="auto")return fixtureRegistered()?{data:{channel_account_id:event.accountId},error:null}:{data:null,error:null};
  if(mode==="throws")throw Error("registry boom");
  if(mode==="error")return {data:null,error:{code:"XX000"}};
  if(mode==="missing")return {data:null,error:null};
  return {data:{channel_account_id:mode==="another_account"?"another-"+event.accountId:event.accountId},error:null};
 };
 const q:any={select:()=>q,eq:()=>q,maybeSingle:async()=>answer()};
 return {...db,from:(table:string)=>table===REGISTRY_TABLE?q:db.from(table)};
}
