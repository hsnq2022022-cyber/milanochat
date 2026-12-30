/** Authenticated Google REST helper + error classification. The access token never leaves this closure. */
export type GoogleFailureKind="auth_revoked"|"permission"|"not_found"|"rate_limited"|"transient"|"invalid"|"too_large";
export class GoogleOpError extends Error{
 kind:GoogleFailureKind;retryable:boolean;
 constructor(kind:GoogleFailureKind,message:string,retryable:boolean){super(message);this.kind=kind;this.retryable=retryable;}
}
export type Api=(path:string,init?:{method?:string;body?:BodyInit|null;headers?:Record<string,string>;raw?:boolean})=>Promise<Response>;
export function makeApi(f:typeof fetch,accessToken:string,timeoutMs=20000):Api{
 return async(url,init)=>{
  if(!/^https:\/\/(sheets|www|oauth2)\.googleapis\.com\//.test(url)&&!/^https:\/\/www\.googleapis\.com\//.test(url))
   throw new GoogleOpError("invalid","blocked host",false);
  const ctl=new AbortController(),t=setTimeout(()=>ctl.abort(),timeoutMs);
  try{
   return await f(url,{method:init?.method??"GET",body:init?.body??null,signal:ctl.signal,
    headers:{authorization:`Bearer ${accessToken}`,...(init?.headers??{})}});
  }catch{throw new GoogleOpError("transient","network error",true);}
  finally{clearTimeout(t);}
 };
}
export async function ensureOk(r:Response):Promise<Response>{
 if(r.ok)return r;
 let reason="";try{const j=await r.clone().json();reason=String(j?.error?.status??j?.error?.errors?.[0]?.reason??"");}catch{/* ignore */}
 if(r.status===401)throw new GoogleOpError("auth_revoked","authorization rejected",false);
 if(r.status===403&&/rateLimit|quota|userRateLimit/i.test(reason))throw new GoogleOpError("rate_limited","rate limited",true);
 if(r.status===403)throw new GoogleOpError("permission","permission denied",false);
 if(r.status===404)throw new GoogleOpError("not_found","not found",false);
 if(r.status===429)throw new GoogleOpError("rate_limited","rate limited",true);
 if(r.status>=500)throw new GoogleOpError("transient","google unavailable",true);
 throw new GoogleOpError("invalid",`request rejected (${r.status})`,false);
}
export async function getJson(api:Api,url:string,init?:Parameters<Api>[1]):Promise<any>{
 const r=await ensureOk(await api(url,init));try{return await r.json();}catch{throw new GoogleOpError("transient","bad response",true);}
}
