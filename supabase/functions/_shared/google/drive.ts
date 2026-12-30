/** Google Drive operations (REST v3). Content download is limited to small text; create is guarded by an appProperties key. */
import {GoogleOpError,getJson,ensureOk,type Api} from "./api.ts";
const BASE="https://www.googleapis.com/drive/v3/files",UPLOAD="https://www.googleapis.com/upload/drive/v3/files";
export const MAX_FILES=50,MAX_CONTENT_BYTES=262144,MAX_UPLOAD_BYTES=262144;
const FIELDS="id,name,mimeType,size,modifiedTime,parents,webViewLink,trashed";
const FID=/^[A-Za-z0-9_-]{10,128}$/;
export const validFileId=(s:unknown):s is string=>typeof s==="string"&&FID.test(s);
const esc=(s:string)=>s.replace(/\\/g,"\\\\").replace(/'/g,"\\'");
const clean=(f:any)=>({id:f.id,name:String(f.name??"").slice(0,300),mimeType:f.mimeType,size:f.size!==undefined?Number(f.size):null,
 modifiedTime:f.modifiedTime??null,parents:Array.isArray(f.parents)?f.parents:[],webViewLink:f.webViewLink??null});
export type SearchOpts={nameContains?:string;mimeType?:string;folderId?:string;foldersOnly?:boolean};
export function buildQuery(o:SearchOpts):string{
 const p=["trashed = false"];
 if(o.nameContains){if(o.nameContains.length>200)throw new GoogleOpError("invalid","name too long",false);p.push(`name contains '${esc(o.nameContains)}'`);}
 if(o.mimeType){if(!/^[a-z]+\/[a-z0-9.+-]+$/i.test(o.mimeType))throw new GoogleOpError("invalid","bad mime type",false);p.push(`mimeType = '${o.mimeType}'`);}
 if(o.foldersOnly)p.push("mimeType = 'application/vnd.google-apps.folder'");
 if(o.folderId){if(!validFileId(o.folderId))throw new GoogleOpError("invalid","bad folder id",false);p.push(`'${o.folderId}' in parents`);}
 return p.join(" and ");
}
export async function searchFiles(api:Api,o:SearchOpts,limit=20){
 const j=await getJson(api,`${BASE}?q=${encodeURIComponent(buildQuery(o))}&pageSize=${Math.min(Math.max(1,limit),MAX_FILES)}&fields=${encodeURIComponent(`files(${FIELDS})`)}&orderBy=modifiedTime%20desc`);
 const files=(Array.isArray(j.files)?j.files:[]).map(clean);
 return {files,count:files.length};
}
export const listFolder=(api:Api,folderId:string,limit=50)=>searchFiles(api,{folderId},limit);
export async function getMetadata(api:Api,id:string){
 if(!validFileId(id))throw new GoogleOpError("invalid","bad file id",false);
 return clean(await getJson(api,`${BASE}/${id}?fields=${encodeURIComponent(FIELDS)}`));
}
const EXPORTABLE:Record<string,string>={"application/vnd.google-apps.document":"text/plain","application/vnd.google-apps.spreadsheet":"text/csv"};
export async function getContent(api:Api,id:string){
 const meta=await getMetadata(api,id);
 const exp=EXPORTABLE[meta.mimeType];
 if(!exp&&!/^text\//.test(meta.mimeType)&&meta.mimeType!=="application/json")
  return {...meta,content:null,contentNote:"unsupported_type"};
 if(!exp&&meta.size!==null&&meta.size>MAX_CONTENT_BYTES)throw new GoogleOpError("too_large","file too large",false);
 const url=exp?`${BASE}/${id}/export?mimeType=${encodeURIComponent(exp)}`:`${BASE}/${id}?alt=media`;
 const r=await ensureOk(await api(url));
 const buf=new Uint8Array(await r.arrayBuffer());
 if(buf.length>MAX_CONTENT_BYTES)throw new GoogleOpError("too_large","file too large",false);
 return {...meta,content:new TextDecoder().decode(buf),contentNote:null};
}
/** Create a small text file. Retry-safe: the key is stored in appProperties and looked up before creating. */
export async function createTextFile(api:Api,o:{name:string;content:string;mimeType?:string;folderId?:string;key:string}){
 if(!o.name||o.name.length>200||/[\/\\]/.test(o.name))throw new GoogleOpError("invalid","bad file name",false);
 if(new TextEncoder().encode(o.content).length>MAX_UPLOAD_BYTES)throw new GoogleOpError("too_large","content too large",false);
 const mime=o.mimeType&&/^text\/[a-z0-9.+-]+$/i.test(o.mimeType)?o.mimeType:"text/plain";
 if(o.folderId&&!validFileId(o.folderId))throw new GoogleOpError("invalid","bad folder id",false);
 const prior=await getJson(api,`${BASE}?q=${encodeURIComponent(`appProperties has { key='milano_key' and value='${esc(o.key)}' } and trashed = false`)}&fields=${encodeURIComponent(`files(${FIELDS})`)}`);
 if(Array.isArray(prior.files)&&prior.files.length)return {created:false,duplicate:true,file:clean(prior.files[0])};
 const boundary="mlc"+Math.random().toString(36).slice(2);
 const meta=JSON.stringify({name:o.name,mimeType:mime,parents:o.folderId?[o.folderId]:undefined,appProperties:{milano_key:o.key}});
 const body=`--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\ncontent-type: ${mime}; charset=UTF-8\r\n\r\n${o.content}\r\n--${boundary}--`;
 const j=await getJson(api,`${UPLOAD}?uploadType=multipart&fields=${encodeURIComponent(FIELDS)}`,
  {method:"POST",headers:{"content-type":`multipart/related; boundary=${boundary}`},body});
 return {created:true,duplicate:false,file:clean(j)};
}
