/**
 * Single entry point used by the Google worker: validates a persisted operation spec strictly, runs it,
 * and returns structured variables for the next flow nodes. No spec field is trusted; ids and column
 * names are validated; results are size-bounded and flattened to string variables.
 */
import {GoogleOpError,makeApi,type Api} from "./api.ts";
import {appendRow,readRows,searchRows,updateRow,validSpreadsheetId,validTab,type Cond} from "./sheets.ts";
import {createTextFile,getContent,getMetadata,listFolder,searchFiles,validFileId} from "./drive.ts";

export const SHEET_OPS=["read","search","append","update"] as const;
export const DRIVE_OPS=["search","list","metadata","content","create"] as const;
export type GoogleOpSpec={service:"sheets";op:typeof SHEET_OPS[number];spreadsheetId:string;sheet:string;
  conditions?:Cond[];values?:Record<string,string>;row?:number;dedupeColumn?:string;limit?:number}
 |{service:"drive";op:typeof DRIVE_OPS[number];query?:string;mimeType?:string;folderId?:string;fileId?:string;
  name?:string;content?:string;limit?:number};
export type OpResult={ok:true;data:unknown;variables:Record<string,string>}|{ok:false;kind:string;message:string;retryable:boolean};
const MAX_VAR=1000;

/** Flatten a result to string variables under `prefix` (default "google"): count, first match columns, json (bounded). */
export function toVariables(prefix:string,data:any):Record<string,string>{
 const v:Record<string,string>={};const P=/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(prefix)?prefix:"google";
 const put=(k:string,x:unknown)=>{if(x===null||x===undefined)return;const s=typeof x==="string"?x:JSON.stringify(x);v[`${P}_${k}`]=s.slice(0,MAX_VAR);};
 if(data&&typeof data==="object"){
  put("count",data.count??data.rows?.length??data.matches?.length??data.files?.length);
  put("row",data.row);put("duplicate",data.duplicate);put("updated",data.updated);put("appended",data.appended);
  const first=data.matches?.[0]?.values??data.rows?.[0]?.values;
  if(first)for(const [k,x] of Object.entries(first).slice(0,20))if(/^[A-Za-z_][A-Za-z0-9_ ]{0,40}$/.test(k))put(`col_${k.replace(/ /g,"_")}`,x);
  const f=data.files?.[0]??data.file??(data.id?data:null);
  if(f){put("file_id",f.id);put("file_name",f.name);put("file_url",f.webViewLink);}
  if(typeof data.content==="string")put("content",data.content);
 }
 return v;
}
export async function executeGoogleOperation(spec:GoogleOpSpec,ctx:{api:Api;idempotencyKey:string;resultPrefix?:string}):Promise<OpResult>{
 try{
  let data:any;
  if(spec.service==="sheets"){
   if(!validSpreadsheetId(spec.spreadsheetId)||!validTab(spec.sheet))throw new GoogleOpError("invalid","bad spreadsheet or sheet",false);
   if(!(SHEET_OPS as readonly string[]).includes(spec.op))throw new GoogleOpError("invalid","bad operation",false);
   const vals=spec.values??{};
   if(spec.op==="read")data=await readRows(ctx.api,spec.spreadsheetId,spec.sheet,spec.limit);
   else if(spec.op==="search")data=await searchRows(ctx.api,spec.spreadsheetId,spec.sheet,spec.conditions??[]);
   else if(spec.op==="append")data=await appendRow(ctx.api,spec.spreadsheetId,spec.sheet,vals,
     spec.dedupeColumn?{column:spec.dedupeColumn,key:ctx.idempotencyKey}:undefined);
   else data=await updateRow(ctx.api,spec.spreadsheetId,spec.sheet,vals,{row:spec.row,conds:spec.conditions});
  }else if(spec.service==="drive"){
   if(!(DRIVE_OPS as readonly string[]).includes(spec.op))throw new GoogleOpError("invalid","bad operation",false);
   if(spec.op==="search")data=await searchFiles(ctx.api,{nameContains:spec.query,mimeType:spec.mimeType,folderId:spec.folderId},spec.limit);
   else if(spec.op==="list"){if(!validFileId(spec.folderId))throw new GoogleOpError("invalid","bad folder id",false);data=await listFolder(ctx.api,spec.folderId,spec.limit);}
   else if(spec.op==="metadata")data=await getMetadata(ctx.api,spec.fileId as string);
   else if(spec.op==="content")data=await getContent(ctx.api,spec.fileId as string);
   else data=await createTextFile(ctx.api,{name:spec.name??"",content:spec.content??"",folderId:spec.folderId,key:ctx.idempotencyKey});
  }else throw new GoogleOpError("invalid","bad service",false);
  return {ok:true,data,variables:toVariables(ctx.resultPrefix??"google",data)};
 }catch(e){
  if(e instanceof GoogleOpError)return {ok:false,kind:e.kind,message:e.message,retryable:e.retryable};
  return {ok:false,kind:"transient",message:"unexpected error",retryable:true};
 }
}
export {makeApi};
