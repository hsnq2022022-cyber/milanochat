/**
 * flow-provisioning entry point. NOT deployed by this change (no deploy workflow or script lists it).
 * All logic is in handler.ts / provisioning.ts (Node-testable); this file only wires the Edge runtime.
 */
import {createClient} from "npm:@supabase/supabase-js@2";
import {handleProvisioning} from "./handler.ts";

export function serve(req:Request):Promise<Response>{
 const url=Deno.env.get("SUPABASE_URL")??"",key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"";
 if(!url||!key)return Promise.resolve(new Response(JSON.stringify({ok:false,error:"Service not configured"}),
  {status:503,headers:{"Content-Type":"application/json; charset=utf-8"}}));
 const sb=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 return handleProvisioning(req,{
  env:k=>Deno.env.get(k),
  canaryAccountId:Deno.env.get("FLOW_DURABLE_CANARY_ACCOUNT_ID"),
  getUser:async jwt=>{const {data,error}=await sb.auth.getUser(jwt);return error||!data.user?null:{id:data.user.id};},
  rpc:async(fn,args)=>{const {data,error}=await sb.rpc(fn,args);return {data,error:error?{code:error.code}:null};},
 });
}
if(import.meta.main)Deno.serve(serve);
