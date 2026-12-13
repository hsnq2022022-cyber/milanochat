/**
 * SERVER ONLY. Read contract of the Inbox comment-activity view
 * (milan-api claim action "comment_activity").
 *
 * Source: public.inbound_comments (every stored inbound comment, matched or
 * not), joined logically with automation_comment_replies (same tenant,
 * account and comment id) for the public reply / DM status when a run exists.
 *
 * Request body: { tenantId, limit?: 1..100 (default 50), cursor?: string|null }
 * Response 200: {
 *   ok: true,
 *   items: [{ id, platform: 'instagram'|'facebook', accountName: string|null,
 *             postId, customerName,   // from_name, else from_id
 *             commentText, createdAt, commentedAt,
 *             automationStatus: 'unprocessed'|'matched'|'no_match'|'ambiguous'|'skipped'|'error',
 *             publicReplyStatus: 'pending'|'sent'|'failed'|null,
 *             publicReplyText: string,
 *             dmStatus: 'pending'|'sent'|'failed'|'skipped'|null }],
 *   nextCursor: string|null      // opaque; pass back as `cursor`
 * }
 * publicReplyStatus / dmStatus are null when no automation run exists.
 * Errors: { ok:false, error:<code> } with 400 (invalid_cursor / invalid_limit)
 * or 503 (unavailable). Never includes comment text, SQL messages or ids of
 * other tenants. Every query is keyed by the claim/JWT-verified tenant id; the
 * comment text is decrypted server-side only for that tenant's rows.
 */
import type {SupabaseClient} from "npm:@supabase/supabase-js@2";

type Db=Pick<SupabaseClient,"from">;
type Rec=Record<string,unknown>;
export const COMMENT_ACTIVITY_MAX=100;
export const COMMENT_ACTIVITY_DEFAULT=50;
export type AutomationStatus="unprocessed"|"matched"|"no_match"|"ambiguous"|"skipped"|"error";
export type CommentActivityItem={
 id:string;platform:"instagram"|"facebook";accountName:string|null;postId:string;
 customerName:string|null;commentText:string|null;createdAt:string;commentedAt:string|null;
 automationStatus:AutomationStatus;
 publicReplyStatus:"pending"|"sent"|"failed"|null;publicReplyText:string;
 dmStatus:"pending"|"sent"|"failed"|"skipped"|null;
};
export type CommentActivityResult=
 {ok:true;items:CommentActivityItem[];nextCursor:string|null}|
 {ok:false;error:"invalid_cursor"|"invalid_limit"|"unavailable";status:400|503};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
/** Internal states 'attempting'/'uncertain' are still pending for the Inbox. */
export const publicReplyStatusOf=(s:unknown):"pending"|"sent"|"failed"=>
 s==="sent"?"sent":s==="failed"?"failed":"pending";
const dmStatusOf=(s:unknown):"pending"|"sent"|"failed"|"skipped"=>
 s==="sent"||s==="failed"||s==="skipped"?s:"pending";
const STATUSES:readonly string[]=["unprocessed","matched","no_match","ambiguous","skipped","error"];
export const automationStatusOf=(s:unknown):AutomationStatus=>
 typeof s==="string"&&STATUSES.includes(s)?s as AutomationStatus:"unprocessed";
export const encodeCursor=(createdAt:string,id:string)=>
 btoa(JSON.stringify([createdAt,id])).replace(/=+$/,"");
/** Strict cursor decode: only [ISO timestamp, uuid]; anything else is refused. */
export function decodeCursor(raw:unknown):{createdAt:string;id:string}|null|"invalid"{
 if(raw===undefined||raw===null||raw==="")return null;
 if(typeof raw!=="string"||raw.length>200||!/^[A-Za-z0-9+/]+$/.test(raw))return "invalid";
 try{
  const v=JSON.parse(atob(raw+"=".repeat((4-raw.length%4)%4)));
  if(Array.isArray(v)&&v.length===2&&typeof v[0]==="string"&&ISO.test(v[0])&&
     typeof v[1]==="string"&&UUID.test(v[1]))return {createdAt:v[0],id:v[1]};
 }catch{/* invalid */}
 return "invalid";
}
export async function readCommentActivity(db:Db,tenantId:string,
 input:{limit?:unknown;cursor?:unknown},decrypt:(enc:string)=>Promise<string>):Promise<CommentActivityResult>{
 if(!UUID.test(tenantId))return {ok:false,error:"unavailable",status:503};
 const limit=input.limit===undefined||input.limit===null?COMMENT_ACTIVITY_DEFAULT:input.limit;
 if(typeof limit!=="number"||!Number.isSafeInteger(limit)||limit<1||limit>COMMENT_ACTIVITY_MAX)
  return {ok:false,error:"invalid_limit",status:400};
 const cursor=decodeCursor(input.cursor);
 if(cursor==="invalid")return {ok:false,error:"invalid_cursor",status:400};
 let q=db.from("inbound_comments")
  .select("id,tenant_id,channel_account_id,platform,comment_id,post_id,from_id,from_name,comment_text_encrypted,commented_at,automation_status,created_at")
  .eq("tenant_id",tenantId);
 // Validated values only (ISO timestamp + uuid): no filter injection.
 if(cursor)q=q.or(`created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})`);
 const {data,error}=await q.order("created_at",{ascending:false}).order("id",{ascending:false}).limit(limit+1);
 if(error||!Array.isArray(data)){
  console.error("[comment_activity] read failed",{code:error?.code??"shape"});
  return {ok:false,error:"unavailable",status:503};
 }
 const rows=(data as Rec[]).filter(r=>r&&r.tenant_id===tenantId);
 const page=rows.slice(0,limit);
 // Optional enrichment (tenant-scoped); a failure degrades to "no run info", never to an error.
 const replies=new Map<string,Rec>();
 const accounts=new Map<string,string|null>();
 const commentIds=[...new Set(page.map(r=>String(r.comment_id)))];
 const accountIds=[...new Set(page.map(r=>String(r.channel_account_id)))];
 if(page.length){
  try{
   const rr=await db.from("automation_comment_replies")
    .select("tenant_id,channel_account_id,comment_id,reply_status,public_reply_text,dm_status")
    .eq("tenant_id",tenantId).in("comment_id",commentIds);
   if(rr.error)console.error("[comment_activity] replies read failed",{code:rr.error.code??"db"});
   else for(const x of (Array.isArray(rr.data)?rr.data:[]) as Rec[])
    if(x&&x.tenant_id===tenantId)replies.set(`${x.channel_account_id}:${x.comment_id}`,x);
  }catch{console.error("[comment_activity] replies read failed",{code:"throw"});}
  try{
   const ar=await db.from("channel_accounts").select("id,tenant_id,display_name")
    .eq("tenant_id",tenantId).in("id",accountIds);
   if(ar.error)console.error("[comment_activity] accounts read failed",{code:ar.error.code??"db"});
   else for(const x of (Array.isArray(ar.data)?ar.data:[]) as Rec[])
    if(x&&x.tenant_id===tenantId&&typeof x.id==="string")
     accounts.set(x.id,typeof x.display_name==="string"&&x.display_name?x.display_name:null);
  }catch{console.error("[comment_activity] accounts read failed",{code:"throw"});}
 }
 const items:CommentActivityItem[]=[];
 for(const r of page){
  let commentText:string|null=null;
  try{
   commentText=typeof r.comment_text_encrypted==="string"?await decrypt(r.comment_text_encrypted):null;
  }catch{commentText=null;}
  const run=replies.get(`${r.channel_account_id}:${r.comment_id}`);
  items.push({id:String(r.id),platform:r.platform==="facebook"?"facebook":"instagram",
   accountName:accounts.get(String(r.channel_account_id))??null,postId:String(r.post_id??""),
   customerName:typeof r.from_name==="string"&&r.from_name?r.from_name:typeof r.from_id==="string"?r.from_id:null,
   commentText,createdAt:String(r.created_at),commentedAt:typeof r.commented_at==="string"?r.commented_at:null,
   automationStatus:automationStatusOf(r.automation_status),
   publicReplyStatus:run?publicReplyStatusOf(run.reply_status):null,
   publicReplyText:run&&typeof run.public_reply_text==="string"?run.public_reply_text:"",
   dmStatus:run?dmStatusOf(run.dm_status):null});
 }
 const last=page[page.length-1];
 return {ok:true,items,nextCursor:rows.length>limit&&last?encodeCursor(String(last.created_at),String(last.id)):null};
}
