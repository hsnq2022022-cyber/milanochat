/**
 * Tenant-owned Google connection: status / start / callback / disconnect.
 * tenant ownership is checked against the authenticated user server-side (the browser's tenantId is only
 * a selector); in the callback the tenant comes ONLY from the signed single-use state. Tokens never leave.
 */
import {decryptToken,encryptToken,googleKeyConfigured,randomToken,sha256b64u} from "../_shared/google/crypto.ts";
import {buildAuthUrl,exchangeCode,fetchEmail,missingScopes,newPkce,revokeToken,signState,verifyState,OAUTH_STATE_TTL_SEC} from "../_shared/google/oauth.ts";

export type Conn={tenant_id:string;google_email:string|null;access_token_ct:string;refresh_token_ct:string;expires_at:string;scopes:string[];status:string};
export type Store={
 userFromToken(token:string):Promise<string|null>;
 ownsTenant(userId:string,tenantId:string):Promise<boolean>;
 getConnection(tenantId:string):Promise<Conn|null>;
 saveConnection(c:Conn):Promise<void>;
 deleteConnection(tenantId:string):Promise<void>;
 saveState(s:{nonce_hash:string;tenant_id:string;user_id:string;verifier_ct:string;expires_at:string}):Promise<void>;
 /** Atomically consume: returns the row only the first time, while unexpired. */
 consumeState(nonceHash:string,nowIso:string):Promise<{tenant_id:string;user_id:string;verifier_ct:string}|null>;
};
export type Deps={env:(k:string)=>string;store:Store;fetch:typeof fetch;now:()=>number};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const APP_ORIGIN="https://hsnq2022022-cyber.github.io";
const APP_SETTINGS=APP_ORIGIN+"/milanochat/#/settings";
const cors={"Access-Control-Allow-Origin":APP_ORIGIN,"Access-Control-Allow-Methods":"POST, OPTIONS",
 "Access-Control-Allow-Headers":"authorization,apikey,content-type",Vary:"Origin","Cache-Control":"no-store","Content-Type":"application/json; charset=utf-8"};
const json=(d:unknown,status=200)=>new Response(JSON.stringify(d),{status,headers:cors});
const back=(code:string)=>new Response(null,{status:302,headers:{location:`${APP_SETTINGS}?google=${code}`,"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
function config(env:Deps["env"]){
 const c={clientId:env("GOOGLE_CLIENT_ID"),clientSecret:env("GOOGLE_CLIENT_SECRET"),redirectUri:env("GOOGLE_REDIRECT_URI"),
  stateSecret:env("GOOGLE_STATE_SECRET"),key:env("GOOGLE_TOKEN_ENCRYPTION_KEY")};
 return c.clientId&&c.clientSecret&&/^https:\/\//.test(c.redirectUri)&&c.stateSecret.length>=32&&googleKeyConfigured(c.key)?c:null;
}
export async function handleGoogle(req:Request,d:Deps):Promise<Response>{
 const enabled=d.env("GOOGLE_WORKSPACE_ENABLED")==="true",url=new URL(req.url);
 if(req.method==="GET"){ // OAuth callback (browser redirect from Google)
  if(!enabled)return back("disabled");
  const c=config(d.env);if(!c)return back("unconfigured");
  const code=url.searchParams.get("code"),state=url.searchParams.get("state");
  if(url.searchParams.get("error"))return back("denied");
  if(!code||code.length>2048||!state)return back("invalid");
  const v=await verifyState(c.stateSecret,state,Math.floor(d.now()/1000));
  if(!v.ok)return back("invalid");
  const row=await d.store.consumeState(await sha256b64u(v.payload.n),new Date(d.now()).toISOString());
  if(!row||row.tenant_id!==v.payload.t||row.user_id!==v.payload.u)return back("invalid");
  if(!(await d.store.ownsTenant(row.user_id,row.tenant_id)))return back("forbidden");
  const t=await exchangeCode(d.fetch,{clientId:c.clientId,clientSecret:c.clientSecret,redirectUri:c.redirectUri,code,
   verifier:await decryptToken(row.verifier_ct,c.key,row.tenant_id)},d.now());
  if(!t.ok||!t.refreshToken)return back("exchange_failed");
  if(missingScopes(t.scopes).length){await revokeToken(d.fetch,t.refreshToken);return back("missing_scopes");}
  await d.store.saveConnection({tenant_id:row.tenant_id,google_email:await fetchEmail(d.fetch,t.accessToken),
   access_token_ct:await encryptToken(t.accessToken,c.key,row.tenant_id),refresh_token_ct:await encryptToken(t.refreshToken,c.key,row.tenant_id),
   expires_at:new Date(t.expiresAt).toISOString(),scopes:t.scopes,status:"active"});
  return back("connected");
 }
 if(req.headers.get("origin")!==APP_ORIGIN)return new Response('{"error":"Origin not permitted"}',{status:403,headers:{"content-type":"application/json",Vary:"Origin"}});
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
 if(req.method!=="POST")return json({error:"Method not allowed"},405);
 if(!enabled)return json({error:"Google integration disabled"},423);
 const bearer=req.headers.get("authorization")??"";
 if(!bearer.startsWith("Bearer ")||bearer.length>8192)return json({error:"Authentication required"},401);
 const text=await req.text();if(text.length>2048)return json({error:"Payload too large"},413);
 let body:any;try{body=JSON.parse(text);}catch{return json({error:"Invalid JSON"},400);}
 const tenantId=body?.tenantId,action=body?.action;
 if(typeof tenantId!=="string"||!UUID.test(tenantId))return json({error:"Invalid tenant"},400);
 if(!["status","start","disconnect"].includes(action))return json({error:"Invalid action"},400);
 const user=await d.store.userFromToken(bearer.slice(7));
 if(!user)return json({error:"Authentication required"},401);
 if(!(await d.store.ownsTenant(user,tenantId)))return json({error:"Not authorized"},403);
 if(action==="status"){const conn=await d.store.getConnection(tenantId);
  return json({connected:conn?.status==="active",status:conn?.status??"none",email:conn?.google_email??null});}
 const c=config(d.env);if(!c)return json({error:"Google integration is not configured"},503);
 if(action==="disconnect"){
  const conn=await d.store.getConnection(tenantId);
  if(conn){try{await revokeToken(d.fetch,await decryptToken(conn.refresh_token_ct,c.key,tenantId));}catch{/* still delete locally */}
   await d.store.deleteConnection(tenantId);}
  return json({connected:false,status:"none"});
 }
 const pkce=await newPkce(),nonce=randomToken(24),exp=Math.floor(d.now()/1000)+OAUTH_STATE_TTL_SEC;
 await d.store.saveState({nonce_hash:await sha256b64u(nonce),tenant_id:tenantId,user_id:user,
  verifier_ct:await encryptToken(pkce.verifier,c.key,tenantId),expires_at:new Date(exp*1000).toISOString()});
 return json({url:buildAuthUrl({clientId:c.clientId,redirectUri:c.redirectUri,challenge:pkce.challenge,
  state:await signState(c.stateSecret,{t:tenantId,u:user,n:nonce,exp})})});
}
