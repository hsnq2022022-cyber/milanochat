/**
 * PURE (no Deno globals, no IO). The ONE definition of the operator worker release gate.
 * FLOW_WORKERS_OPERATOR_RELEASE must be exactly "production-canary-approved"; anything else,
 * a missing value or a throwing reader means NOT released (fail closed).
 */
export const WORKER_RELEASE_VALUE="production-canary-approved";
export type EnvGet=(key:string)=>string|undefined;
export function workersReleased(get:EnvGet):boolean{
 try{return get("FLOW_WORKERS_OPERATOR_RELEASE")===WORKER_RELEASE_VALUE;}catch{return false;}
}
