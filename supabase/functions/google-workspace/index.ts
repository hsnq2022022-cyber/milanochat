/** Edge entry. verify_jwt must be false (Google's redirect carries no JWT); POST actions authenticate themselves. NOT deployed. */
import {createClient} from "npm:@supabase/supabase-js@2";
import {handleGoogle,type Store} from "./handler.ts";
const env=(k:string)=>Deno.env.get(k)??"";
function store():Store{
 const sb=createClient(env("SUPABASE_URL"),env("SUPABASE_SERVICE_ROLE_KEY"),{auth:{persistSession:false,autoRefreshToken:false}});
 const must=<T>(r:{data:T;error:unknown}):T=>{if(r.error)throw new Error("database unavailable");return r.data;};
 return {
  async userFromToken(t){const {data,error}=await sb.auth.getUser(t);return error?null:data.user?.id??null;},
  async ownsTenant(u,t){return !!must(await sb.from("tenants").select("id").eq("id",t).eq("user_id",u).maybeSingle());},
  async getConnection(t){return must(await sb.from("google_connections").select("*").eq("tenant_id",t).maybeSingle()) as any;},
  async saveConnection(c){must(await sb.from("google_connections").upsert({...c,updated_at:new Date().toISOString()},{onConflict:"tenant_id"}));},
  async deleteConnection(t){must(await sb.from("google_connections").delete().eq("tenant_id",t));},
  async saveState(s){must(await sb.from("google_oauth_states").insert(s));},
  async consumeState(h,now){return must(await sb.from("google_oauth_states").update({consumed_at:now}).eq("nonce_hash",h)
   .is("consumed_at",null).gt("expires_at",now).select("tenant_id,user_id,verifier_ct").maybeSingle()) as any;},
 };
}
Deno.serve(async req=>{
 try{return await handleGoogle(req,{env,store:store(),fetch,now:()=>Date.now()});}
 catch{return new Response('{"error":"Service unavailable"}',{status:503,headers:{"content-type":"application/json"}});}
});
