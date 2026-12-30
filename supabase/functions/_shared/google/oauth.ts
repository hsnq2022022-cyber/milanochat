/**
 * Google OAuth (authorization code + PKCE, offline access). Pure functions: every network call goes
 * through the injected fetch so tests never touch Google and no secret is read from the environment here.
 */
import {hmacSign,hmacVerify,randomToken,sha256b64u,b64u,unb64u} from "./crypto.ts";

/** Minimum scopes: Sheets read/write, Drive read of existing files, Drive file creation by this app, account email. */
export const GOOGLE_SCOPES=[
 "https://www.googleapis.com/auth/spreadsheets",
 "https://www.googleapis.com/auth/drive.readonly",
 "https://www.googleapis.com/auth/drive.file",
 "https://www.googleapis.com/auth/userinfo.email"] as const;
export const OAUTH_STATE_TTL_SEC=600;
const AUTH_URL="https://accounts.google.com/o/oauth2/v2/auth",TOKEN_URL="https://oauth2.googleapis.com/token",
 USERINFO_URL="https://openidconnect.googleapis.com/v1/userinfo",REVOKE_URL="https://oauth2.googleapis.com/revoke";
type F=typeof fetch;
export type StatePayload={t:string;u:string;n:string;exp:number};
/** The state binds tenant + authenticated user + single-use nonce; it is signed, short lived, and never carries a token. */
export async function signState(secret:string,p:StatePayload):Promise<string>{
 const body=b64u(new TextEncoder().encode(JSON.stringify(p)));return `${body}.${await hmacSign(secret,body)}`;}
export async function verifyState(secret:string,state:string,nowSec:number):Promise<{ok:true;payload:StatePayload}|{ok:false;reason:string}>{
 if(typeof state!=="string"||state.length>1024)return {ok:false,reason:"malformed"};
 const [body,sig,...rest]=state.split(".");if(!body||!sig||rest.length)return {ok:false,reason:"malformed"};
 if(!(await hmacVerify(secret,body,sig)))return {ok:false,reason:"bad_signature"};
 let p:StatePayload;try{p=JSON.parse(new TextDecoder().decode(unb64u(body)));}catch{return {ok:false,reason:"malformed"};}
 if(!p||typeof p.t!=="string"||typeof p.u!=="string"||typeof p.n!=="string"||!Number.isFinite(p.exp))return {ok:false,reason:"malformed"};
 if(p.exp<nowSec)return {ok:false,reason:"expired"};
 return {ok:true,payload:p};
}
export async function newPkce(){const verifier=randomToken(48);return {verifier,challenge:await sha256b64u(verifier)};}
export function buildAuthUrl(o:{clientId:string;redirectUri:string;state:string;challenge:string;loginHint?:string}):string{
 const u=new URL(AUTH_URL);
 u.searchParams.set("client_id",o.clientId);u.searchParams.set("redirect_uri",o.redirectUri);
 u.searchParams.set("response_type","code");u.searchParams.set("scope",GOOGLE_SCOPES.join(" "));
 u.searchParams.set("access_type","offline");u.searchParams.set("prompt","consent");
 u.searchParams.set("include_granted_scopes","false");u.searchParams.set("state",o.state);
 u.searchParams.set("code_challenge",o.challenge);u.searchParams.set("code_challenge_method","S256");
 if(o.loginHint)u.searchParams.set("login_hint",o.loginHint);
 return u.toString();
}
export type TokenOk={ok:true;accessToken:string;refreshToken?:string;expiresAt:number;scopes:string[]};
export type TokenFail={ok:false;revoked:boolean;transient:boolean;error:string};
async function tokenCall(f:F,body:Record<string,string>,nowMs:number):Promise<TokenOk|TokenFail>{
 let r:Response;
 try{r=await f(TOKEN_URL,{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams(body).toString()});}
 catch{return {ok:false,revoked:false,transient:true,error:"network"};}
 let j:any=null;try{j=await r.json();}catch{/* non-JSON */}
 if(!r.ok||!j||typeof j.access_token!=="string"){
  const code=typeof j?.error==="string"?j.error:`http_${r.status}`;
  // invalid_grant on refresh = the user revoked access / the token expired: a first-class, non-retryable state.
  return {ok:false,revoked:code==="invalid_grant",transient:r.status>=500||r.status===429,error:code};
 }
 const exp=Number(j.expires_in);
 return {ok:true,accessToken:j.access_token,refreshToken:typeof j.refresh_token==="string"?j.refresh_token:undefined,
  expiresAt:nowMs+(Number.isFinite(exp)&&exp>0?exp:3600)*1000,scopes:typeof j.scope==="string"?j.scope.split(" "):[]};
}
export const exchangeCode=(f:F,o:{clientId:string;clientSecret:string;redirectUri:string;code:string;verifier:string},nowMs:number)=>
 tokenCall(f,{grant_type:"authorization_code",code:o.code,client_id:o.clientId,client_secret:o.clientSecret,
  redirect_uri:o.redirectUri,code_verifier:o.verifier},nowMs);
export const refreshAccessToken=(f:F,o:{clientId:string;clientSecret:string;refreshToken:string},nowMs:number)=>
 tokenCall(f,{grant_type:"refresh_token",refresh_token:o.refreshToken,client_id:o.clientId,client_secret:o.clientSecret},nowMs);
export async function fetchEmail(f:F,accessToken:string):Promise<string|null>{
 try{const r=await f(USERINFO_URL,{headers:{authorization:`Bearer ${accessToken}`}});
  if(!r.ok)return null;const j=await r.json();return typeof j.email==="string"&&j.email.length<=320?j.email:null;}catch{return null;}}
export async function revokeToken(f:F,token:string):Promise<boolean>{
 try{const r=await f(REVOKE_URL,{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({token}).toString()});return r.ok;}catch{return false;}}
/** All required scopes must have been granted (the user can untick boxes on the consent screen). */
export const missingScopes=(granted:string[])=>GOOGLE_SCOPES.filter(s=>!granted.includes(s));
