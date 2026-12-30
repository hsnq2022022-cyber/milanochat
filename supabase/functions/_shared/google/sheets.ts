/**
 * Google Sheets operations (REST v4). Row numbers are 1-based sheet rows; row 1 is the header.
 * Retry safety: read/search/update are idempotent. append is NOT, so it is guarded (see appendRow).
 * Writes use RAW input: values may come from customers, so a value like "=IMPORTXML(...)" stays plain text.
 */
import {GoogleOpError,getJson,type Api} from "./api.ts";
const BASE="https://sheets.googleapis.com/v4/spreadsheets";
export const MAX_READ_ROWS=500,MAX_SEARCH_ROWS=5000,MAX_MATCHES=100,MAX_COLUMNS=60,MAX_CELL=5000;
const ID=/^[A-Za-z0-9_-]{20,128}$/;
export const validSpreadsheetId=(s:unknown):s is string=>typeof s==="string"&&ID.test(s);
const TAB=/^[^\[\]*?:\\\/]{1,100}$/;
export const validTab=(s:unknown):s is string=>typeof s==="string"&&TAB.test(s)&&s.trim()===s;
export function colLetter(i:number):string{let s="";for(let n=i+1;n>0;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;}
const q=(tab:string)=>`'${tab.replace(/'/g,"''")}'`;
const clip=(v:unknown)=>String(v??"").slice(0,MAX_CELL);
const rangeUrl=(id:string,range:string,qs="")=>`${BASE}/${id}/values/${encodeURIComponent(range)}${qs}`;

export async function readRows(api:Api,id:string,tab:string,limit=MAX_READ_ROWS){
 const n=Math.min(Math.max(1,limit),MAX_READ_ROWS);
 const j=await getJson(api,rangeUrl(id,`${q(tab)}!A1:${colLetter(MAX_COLUMNS-1)}${n+1}`,"?majorDimension=ROWS"));
 const values:string[][]=Array.isArray(j.values)?j.values:[];
 const header=(values[0]??[]).map(clip);
 const rows=values.slice(1).map((r,i)=>({row:i+2,values:Object.fromEntries(header.map((h,c)=>[h,clip(r[c]??"")]).filter(([h])=>h))}));
 return {header,rows,count:rows.length};
}
export type Cond={column:string;op:"equals"|"contains"|"not_equals";value:string};
export function matches(v:string,c:Cond):boolean{
 const a=v.trim().toLowerCase(),b=c.value.trim().toLowerCase();
 return c.op==="equals"?a===b:c.op==="not_equals"?a!==b:a.includes(b);
}
export async function searchRows(api:Api,id:string,tab:string,conds:Cond[]){
 if(!conds.length)throw new GoogleOpError("invalid","at least one condition required",false);
 const {header,rows}=await readRows(api,id,tab,MAX_SEARCH_ROWS);
 for(const c of conds)if(!header.includes(c.column))throw new GoogleOpError("invalid",`unknown column ${c.column.slice(0,40)}`,false);
 const hit=rows.filter(r=>conds.every(c=>matches(r.values[c.column]??"",c)));
 return {header,matches:hit.slice(0,MAX_MATCHES),count:hit.length,truncated:hit.length>MAX_MATCHES};
}
function rowFromMap(header:string[],values:Record<string,string>):string[]{
 for(const k of Object.keys(values))if(!header.includes(k))throw new GoogleOpError("invalid",`unknown column ${k.slice(0,40)}`,false);
 return header.map(h=>clip(values[h]??""));
}
async function headerOf(api:Api,id:string,tab:string):Promise<string[]>{
 const j=await getJson(api,rangeUrl(id,`${q(tab)}!A1:${colLetter(MAX_COLUMNS-1)}1`));
 const h:string[]=(Array.isArray(j.values)&&Array.isArray(j.values[0])?j.values[0]:[]).map(clip);
 if(!h.some(Boolean))throw new GoogleOpError("invalid","header row (row 1) is empty",false);
 return h;
}
/**
 * Append one row mapped by header name.
 * Duplicate protection: append is not idempotent, so when `dedupe` is given (column + key) the row is first
 * looked up by that key and not appended again (a retry after an uncertain attempt is then safe). Without
 * `dedupe` the caller must treat an uncertain attempt as at-most-once (ops.ts never auto-retries it).
 */
export async function appendRow(api:Api,id:string,tab:string,values:Record<string,string>,dedupe?:{column:string;key:string}){
 const header=await headerOf(api,id,tab);
 const row=rowFromMap(header,values);
 if(dedupe){
  const ci=header.indexOf(dedupe.column);
  if(ci<0)throw new GoogleOpError("invalid","dedupe column not in header",false);
  const found=await readRows(api,id,tab,MAX_SEARCH_ROWS);
  const prior=found.rows.find(r=>r.values[dedupe.column]===dedupe.key);
  if(prior)return {appended:false,duplicate:true,row:prior.row};
  row[ci]=dedupe.key;
 }
 const j=await getJson(api,rangeUrl(id,`${q(tab)}!A1`,"?valueInputOption=RAW&insertDataOption=INSERT_ROWS"),
  {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({majorDimension:"ROWS",values:[row]})});
 const m=/!?[A-Z]+(\d+)(?::[A-Z]+(\d+))?$/.exec(String(j?.updates?.updatedRange??""));
 return {appended:true,duplicate:false,row:m?Number(m[2]??m[1]):null};
}
/** Update (idempotent): by explicit row number or by the first row matching the conditions. Only the given columns change. */
export async function updateRow(api:Api,id:string,tab:string,values:Record<string,string>,target:{row?:number;conds?:Cond[]}){
 const header=await headerOf(api,id,tab);
 let row=target.row;
 if(!row){
  if(!target.conds?.length)throw new GoogleOpError("invalid","row or conditions required",false);
  const s=await searchRows(api,id,tab,target.conds);
  if(s.count===0)return {updated:false,row:null,reason:"no_match"};
  if(s.count>1)throw new GoogleOpError("invalid","conditions match more than one row; refine them",false);
  row=s.matches[0].row;
 }
 if(!Number.isSafeInteger(row)||row<2||row>100000)throw new GoogleOpError("invalid","bad row number",false);
 for(const k of Object.keys(values))if(!header.includes(k))throw new GoogleOpError("invalid",`unknown column ${k.slice(0,40)}`,false);
 const data=Object.entries(values).map(([k,v])=>({range:`${q(tab)}!${colLetter(header.indexOf(k))}${row}`,values:[[clip(v)]]}));
 if(!data.length)throw new GoogleOpError("invalid","no values to update",false);
 await getJson(api,`${BASE}/${id}/values:batchUpdate`,{method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({valueInputOption:"RAW",data})});
 return {updated:true,row};
}
