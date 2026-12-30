/** Edge entry, service-role bearer only, disabled unless GOOGLE_WORKER_ENABLED=true. NOT deployed, no cron. */
import {createClient} from "npm:@supabase/supabase-js@2";
import {acceptsFlowWorkerBearer} from "../flowWorkerAuth.ts";
import {runGoogleWorker,type WorkerStore} from "./worker.ts";
const env=(k:string)=>Deno.env.get(k)??"";
const json=(d:unknown,status=200)=>new Response(JSON.stringify(d),{status,headers:{"content-type":"application/json"}});
Deno.serve(async req=>{
 if(req.method!=="POST")return json({error:"Method not allowed"},405);
 const key=env("SUPABASE_SERVICE_ROLE_KEY");
 if(!key||!acceptsFlowWorkerBearer(req.headers.get("authorization"),key,""))return json({error:"Unauthorized"},401);
 if(env("GOOGLE_WORKER_ENABLED")!=="true")return json({disabled:true,claimed:0});
 const sb=createClient(env("SUPABASE_URL"),key,{auth:{persistSession:false,autoRefreshToken:false}});
 const must=<T>(r:{data:T;error:unknown}):T=>{if(r.error)throw new Error("database unavailable");return r.data;};
 const store:WorkerStore={
  async claim(limit){return (must(await sb.rpc("flow_google_claim",{p_limit:limit}))??[]) as any;},
  async connection(t){return must(await sb.from("google_connections").select("access_token_ct,refresh_token_ct,expires_at,status").eq("tenant_id",t).maybeSingle()) as any;},
  async saveAccess(t,ct,exp){must(await sb.from("google_connections").update({access_token_ct:ct,expires_at:exp,updated_at:new Date().toISOString()}).eq("tenant_id",t));},
  async markRevoked(t){must(await sb.from("google_connections").update({status:"revoked",updated_at:new Date().toISOString()}).eq("tenant_id",t));},
  async finish(e,status,result,error,retry){return !!must(await sb.rpc("flow_google_finish",{p_id:e.id,p_lease:e.lease_token,p_status:status,p_result:result,p_error:error,p_retry_seconds:retry}));},
 };
 try{return json(await runGoogleWorker({env,store,fetch,now:()=>Date.now()}));}catch{return json({error:"Worker unavailable"},503);}
});
