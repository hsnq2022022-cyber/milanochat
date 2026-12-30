/**
 * Pure Google Sheets / Drive node config: defaults, validation and the operation spec the planner emits.
 * No network and no Google import here. File ids are taken ONLY from the flow author's config (never from
 * customer variables); values, search text and file content may use {{variable}} placeholders.
 */
export const SHEET_OP_LIST=["read","search","append","update"] as const;
export const DRIVE_OP_LIST=["search","list","metadata","content","create"] as const;
export type GoogleNodeConfig={op:string;target:string;sheet:string;match:string;mapping:string;query:string;
 name:string;content:string;dedupeColumn:string;resultPrefix:string};
export const emptyGoogleConfig=(service:"sheets"|"drive"):GoogleNodeConfig=>({op:service==="sheets"?"search":"search",target:"",sheet:"",
 match:"",mapping:"",query:"",name:"",content:"",dedupeColumn:"",resultPrefix:"google"});
export function sanitizeGoogleConfig(raw:unknown,service:"sheets"|"drive"):GoogleNodeConfig{
 const r=(raw&&typeof raw==="object"?raw:{}) as Record<string,unknown>,out=emptyGoogleConfig(service);
 const max:Record<keyof GoogleNodeConfig,number>={op:16,target:500,sheet:100,match:2000,mapping:4000,query:300,name:200,content:4000,dedupeColumn:100,resultPrefix:32};
 for(const k of Object.keys(out) as (keyof GoogleNodeConfig)[])if(typeof r[k]==="string")out[k]=(r[k] as string).slice(0,max[k]);
 return out;
}
/** Accepts a raw id or a docs.google.com / drive.google.com URL. */
export function googleIdFrom(input:string):string{
 const s=input.trim();
 const m=/\/(?:spreadsheets\/d|file\/d|document\/d|drive\/(?:u\/\d+\/)?folders)\/([A-Za-z0-9_-]+)/.exec(s);
 return m?m[1]:/^[A-Za-z0-9_-]+$/.test(s)?s:"";
}
/** "column=value" per line. */
export function parsePairs(text:string):{column:string;value:string}[]|null{
 const out:{column:string;value:string}[]=[];
 for(const line of text.split("\n").map(l=>l.trim()).filter(Boolean)){
  const i=line.indexOf("=");if(i<1)return null;
  out.push({column:line.slice(0,i).trim(),value:line.slice(i+1).trim()});
 }
 return out.length<=30?out:null;
}
export const fill=(t:string,vars:Record<string,string>)=>t.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g,(_,k)=>Object.prototype.hasOwnProperty.call(vars,k)?vars[k]:"");
export function googleConfigProblem(service:"sheets"|"drive",c:GoogleNodeConfig):string|null{
 if(!/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(c.resultPrefix))return "اسم متغير النتيجة غير صالح (حروف إنجليزية وأرقام)";
 const match=parsePairs(c.match),map=parsePairs(c.mapping);
 if(!match||!map)return "اكتب كل سطر بصيغة: اسم العمود=القيمة";
 if(service==="sheets"){
  if(!(SHEET_OP_LIST as readonly string[]).includes(c.op))return "اختر عملية Sheets";
  if(!googleIdFrom(c.target))return "ألصق رابط أو معرّف جدول Google";
  if(!c.sheet.trim())return "اسم الورقة مطلوب";
  if(c.op==="search"&&!match.length)return "أضف شرط بحث واحدًا على الأقل";
  if((c.op==="append"||c.op==="update")&&!map.length)return "أضف قيمة واحدة على الأقل للأعمدة";
  if(c.op==="update"&&!match.length)return "حدد شرط الصف المطلوب تحديثه";
 }else{
  if(!(DRIVE_OP_LIST as readonly string[]).includes(c.op))return "اختر عملية Drive";
  if((c.op==="list"||c.op==="metadata"||c.op==="content")&&!googleIdFrom(c.target))return "ألصق رابط أو معرّف الملف أو المجلد";
  if(c.op==="search"&&!c.query.trim())return "نص البحث مطلوب";
  if(c.op==="create"&&!c.name.trim())return "اسم الملف مطلوب";
 }
 return null;
}
export function toGoogleSpec(service:"sheets"|"drive",c:GoogleNodeConfig,vars:Record<string,string>){
 if(googleConfigProblem(service,c))return null;
 const id=googleIdFrom(c.target);
 if(service==="sheets"){
  const conditions=parsePairs(c.match)!.map(p=>({column:p.column,op:"equals" as const,value:fill(p.value,vars)}));
  const values=Object.fromEntries(parsePairs(c.mapping)!.map(p=>[p.column,fill(p.value,vars)]));
  // An empty filled condition must never match "any empty cell".
  if(conditions.some(x=>!x.value.trim()))return null;
  return {service,op:c.op as typeof SHEET_OP_LIST[number],spreadsheetId:id,sheet:c.sheet.trim(),
   ...(conditions.length&&(c.op==="search"||c.op==="update")?{conditions}:{}),
   ...(c.op==="append"||c.op==="update"?{values}:{}),...(c.op==="append"&&c.dedupeColumn.trim()?{dedupeColumn:c.dedupeColumn.trim()}:{})};
 }
 const query=fill(c.query,vars).trim();
 if(c.op==="search"&&!query)return null;
 return {service,op:c.op as typeof DRIVE_OP_LIST[number],...(c.op==="search"?{query}:{}),
  ...(c.op==="list"?{folderId:id}:{}),...(c.op==="metadata"||c.op==="content"?{fileId:id}:{}),
  ...(c.op==="create"?{name:fill(c.name,vars),content:fill(c.content,vars),...(id?{folderId:id}:{})}:{})};
}
