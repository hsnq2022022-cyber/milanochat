/**
 * Google token protection. AES-256-GCM with a DEDICATED key (GOOGLE_TOKEN_ENCRYPTION_KEY,
 * base64 of 32 random bytes, server secret only). The tenant id is bound as additional
 * authenticated data, so a ciphertext copied to another tenant's row never decrypts.
 * HMAC helpers sign/verify the short-lived OAuth state. Nothing here logs a secret.
 */
const enc=new TextEncoder(),dec=new TextDecoder();
const b64u=(b:ArrayBuffer|Uint8Array)=>{let s="";for(const c of new Uint8Array(b))s+=String.fromCharCode(c);
 return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");};
const unb64u=(s:string)=>{const p=s.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-s.length%4)%4);
 const r=atob(p),o=new Uint8Array(r.length);for(let i=0;i<r.length;i++)o[i]=r.charCodeAt(i);return o;};
export {b64u,unb64u};
async function aesKey(keyB64:string):Promise<CryptoKey>{
 let raw:Uint8Array;
 try{raw=Uint8Array.from(atob(keyB64.trim()),c=>c.charCodeAt(0));}catch{throw new Error("encryption key invalid");}
 if(raw.length!==32)throw new Error("encryption key invalid");
 return crypto.subtle.importKey("raw",raw,"AES-GCM",false,["encrypt","decrypt"]);
}
export const googleKeyConfigured=(k:string|undefined|null)=>{
 if(!k)return false;try{return Uint8Array.from(atob(k.trim()),c=>c.charCodeAt(0)).length===32;}catch{return false;}};
export async function encryptToken(plain:string,keyB64:string,tenantId:string):Promise<string>{
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const ct=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:enc.encode(tenantId)},await aesKey(keyB64),enc.encode(plain));
 return `g1.${b64u(iv)}.${b64u(ct)}`;
}
export async function decryptToken(value:string,keyB64:string,tenantId:string):Promise<string>{
 const [v,iv,ct,...rest]=value.split(".");
 if(v!=="g1"||!iv||!ct||rest.length)throw new Error("ciphertext invalid");
 try{
  const pt=await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64u(iv),additionalData:enc.encode(tenantId)},await aesKey(keyB64),unb64u(ct));
  return dec.decode(pt);
 }catch{throw new Error("ciphertext invalid");}
}
async function hmacKey(secret:string,usage:"sign"|"verify"){return crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,[usage]);}
export async function hmacSign(secret:string,data:string):Promise<string>{return b64u(await crypto.subtle.sign("HMAC",await hmacKey(secret,"sign"),enc.encode(data)));}
export async function hmacVerify(secret:string,data:string,sig:string):Promise<boolean>{
 try{return await crypto.subtle.verify("HMAC",await hmacKey(secret,"verify"),unb64u(sig),enc.encode(data));}catch{return false;}}
export async function sha256b64u(s:string){return b64u(await crypto.subtle.digest("SHA-256",enc.encode(s)));}
export const randomToken=(bytes=32)=>b64u(crypto.getRandomValues(new Uint8Array(bytes)));
