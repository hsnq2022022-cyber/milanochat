/**
 * Executes queued Google effects. Separate from every Meta/WhatsApp delivery path: it reads only
 * google_effects and the tenant's OWN connection, and never sends a customer message.
 */
import {decryptToken,encryptToken} from "../_shared/google/crypto.ts";
import {refreshAccessToken} from "../_shared/google/oauth.ts";
import {executeGoogleOperation,makeApi,type GoogleOpSpec,type OpResult} from "../_shared/google/ops.ts";

export type Effect={id:string;tenant_id:string;idempotency_key:string;spec:GoogleOpSpec;result_prefix:string|null;attempts:number;lease_token:string};
export type WorkerStore={
 claim(limit:number):Promise<Effect[]>;
 connection(tenantId:string):Promise<{access_token_ct:string;refresh_token_ct:string;expires_at:string;status:string}|null>;
 saveAccess(tenantId:string,accessCt:string,expiresAtIso:string):Promise<void>;
 markRevoked(tenantId:string):Promise<void>;
 finish(e:Effect,status:"succeeded"|"failed"|"uncertain"|"pending",result:unknown,error:string|null,retrySeconds:number):Promise<boolean>;
};
export type WorkerDeps={env:(k:string)=>string;store:WorkerStore;fetch:typeof fetch;now:()=>number};
const unguardedAppend=(s:GoogleOpSpec)=>s.service==="sheets"&&s.op==="append"&&!s.dedupeColumn;

export async function runGoogleWorker(d:WorkerDeps,limit=5){
 const key=d.env("GOOGLE_TOKEN_ENCRYPTION_KEY"),clientId=d.env("GOOGLE_CLIENT_ID"),clientSecret=d.env("GOOGLE_CLIENT_SECRET");
 const out={claimed:0,succeeded:0,failed:0,retried:0,uncertain:0};
 if(!key||!clientId||!clientSecret)return out; // claim nothing when unconfigured
 for(const e of await d.store.claim(limit)){
  out.claimed++;
  const done=async(status:"succeeded"|"failed"|"uncertain"|"pending",result:unknown,error:string|null,retry=0)=>{
   await d.store.finish(e,status,result,error,retry);
   if(status==="pending")out.retried++;else out[status]++;
  };
  const retry=(kind:string)=>e.attempts>=5?done("failed",null,kind):done("pending",null,kind,Math.min(30*2**(e.attempts-1),900));
  try{
   const conn=await d.store.connection(e.tenant_id);
   if(!conn){await done("failed",null,"not_connected");continue;}
   if(conn.status!=="active"){await done("failed",null,"auth_revoked");continue;}
   let access:string;
   if(Date.parse(conn.expires_at)-d.now()<60_000){
    const t=await refreshAccessToken(d.fetch,{clientId,clientSecret,refreshToken:await decryptToken(conn.refresh_token_ct,key,e.tenant_id)},d.now());
    if(!t.ok){
     if(t.revoked){await d.store.markRevoked(e.tenant_id);await done("failed",null,"auth_revoked");}
     else await retry("token_refresh");
     continue;
    }
    access=t.accessToken;
    await d.store.saveAccess(e.tenant_id,await encryptToken(access,key,e.tenant_id),new Date(t.expiresAt).toISOString());
   }else access=await decryptToken(conn.access_token_ct,key,e.tenant_id);
   // The tenant is part of the key so two tenants can never collide inside a shared spreadsheet/drive.
   const r:OpResult=await executeGoogleOperation(e.spec,{api:makeApi(d.fetch,access),idempotencyKey:`${e.tenant_id}:${e.idempotency_key}`,resultPrefix:e.result_prefix??undefined});
   if(r.ok){await done("succeeded",{variables:r.variables},null);continue;}
   if(r.kind==="auth_revoked"){await d.store.markRevoked(e.tenant_id);await done("failed",null,r.kind);continue;}
   // A network/5xx failure on an unguarded append may already have written the row: never repeat it.
   if(unguardedAppend(e.spec)&&r.kind==="transient")await done("uncertain",null,r.kind);
   else if(r.retryable)await retry(r.kind);
   else await done("failed",null,r.kind);
  }catch{
   if(unguardedAppend(e.spec))await done("uncertain",null,"unexpected");else await retry("unexpected");
  }
 }
 return out;
}
