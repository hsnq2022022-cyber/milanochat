import {useCallback,useEffect,useState} from "react";
import {apiAuthFetch} from "../lib/api";

type StaffNotification={outbox_id:string;conversation_id:string|null;body:string|null;
 status:"queued"|"read";created_at:string|null};
type StaffInbox={items:StaffNotification[]};
type State="loading"|"ready"|"disabled"|"forbidden"|"error";
const statusNames:Record<StaffNotification["status"],string>={
 queued:"غير مقروء",read:"مقروء"
};
const fmt=(v:string|null)=>v?new Date(v).toLocaleString("ar-IQ"):"—";
/** Staff notifications inbox. Read state is stored only in status (queued/read). */
export default function StaffInboxPanel({token,tenantId}:{token:string|null;tenantId:string}){
 const [items,setItems]=useState<StaffNotification[]>([]);
 const [state,setState]=useState<State>("loading");
 const [marking,setMarking]=useState<string|null>(null);
 const [readError,setReadError]=useState<string|null>(null);
 const refresh=useCallback(async()=>{
  if(!token){setItems([]);setState("forbidden");return;}
  setState("loading");
  try{
   const r=await apiAuthFetch<StaffInbox>(token,"/api/dashboard/staff-inbox",{method:"POST",body:JSON.stringify({tenantId})});
   if(!r||!Array.isArray(r.items))throw new Error("bad shape");
   setItems(r.items);setState("ready");setReadError(null);
  }catch(e){
   const m=e instanceof Error?e.message:"";
   setItems([]);
   setState(m==="STAFF_INBOX_DISABLED"?"disabled":m==="STAFF_INBOX_FORBIDDEN"?"forbidden":"error");
  }
 },[token,tenantId]);
 useEffect(()=>{void refresh();},[refresh]);
 const markRead=async(n:StaffNotification)=>{
  if(!token||n.status!=="queued"||marking)return;
  setMarking(n.outbox_id);setReadError(null);
  try{
   const result=await apiAuthFetch<{ok:boolean;status:string}>(token,"/api/dashboard/staff-inbox",{
    method:"POST",body:JSON.stringify({tenantId,action:"mark_read",outboxId:n.outbox_id})
   });
   if(result?.ok!==true||result.status!=="read")throw new Error("bad response");
   setItems(current=>current.map(item=>item.outbox_id===n.outbox_id?{...item,status:"read"}:item));
  }catch{
   setReadError("تعذر تحديد الإشعار كمقروء. حاول مرة أخرى.");
  }finally{setMarking(null);}
 };
 const container="rounded-xl border border-emerald-700/40 bg-[#102A22] p-4";
 return <section dir="rtl" data-testid="staff-inbox-panel" className="min-w-0 space-y-3 text-white">
  <header className="flex flex-wrap items-center justify-between gap-3">
   <div>
    <h2 className="sr-only">إشعارات الموظفين</h2>
    <p className="mt-1 text-xs text-white/70">إشعارات أنشأتها إجراءات التدفقات الداخلية لك.</p>
   </div>
   <button type="button" onClick={()=>void refresh()} disabled={state==="loading"}
    className="rounded-lg border border-emerald-500 px-3 py-2 text-sm disabled:opacity-50">
    {state==="loading"?"جارٍ التحديث…":"تحديث الإشعارات"}
   </button>
  </header>
  {state==="disabled"&&<p data-testid="staff-inbox-disabled" role="status" className={container+" text-sm text-amber-100"}>صندوق إشعارات الموظفين غير مفعّل حاليًا.</p>}
  {state==="forbidden"&&<p data-testid="staff-inbox-forbidden" role="alert" className="rounded-lg border border-red-500/50 p-3 text-sm text-red-200">ليس لديك صلاحية عرض إشعارات الموظفين لهذا المتجر.</p>}
  {state==="error"&&<p data-testid="staff-inbox-error" role="alert" className="rounded-lg border border-red-500/50 p-3 text-sm text-red-200">تعذر تحميل إشعارات الموظفين. حاول مرة أخرى لاحقًا.</p>}
  {readError&&<p data-testid="staff-inbox-read-error" role="alert" className="rounded-lg border border-red-500/50 p-3 text-sm text-red-200">{readError}</p>}
  {state==="ready"&&items.length===0&&<p data-testid="staff-inbox-empty" className={container+" text-sm"}>لا توجد إشعارات للموظفين الآن.</p>}
  {state==="ready"&&items.length>0&&<ul aria-label="قائمة إشعارات الموظفين" className="space-y-2">
   {items.map(n=><li key={n.outbox_id} data-testid="staff-inbox-item" className={container}>
    <div className="flex flex-wrap items-center justify-between gap-2">
     <span className="rounded-md bg-sky-500/15 px-2 py-1 text-xs text-sky-100">إشعار للموظف</span>
     <span data-testid={`staff-inbox-status-${n.outbox_id}`} className="rounded-md bg-white/10 px-2 py-1 text-xs">{statusNames[n.status]}</span>
    </div>
    <p className="mt-2 whitespace-pre-wrap break-words text-sm">{n.body||"—"}</p>
    <p className="mt-1 text-xs text-white/65">الوقت: {fmt(n.created_at)}{n.conversation_id?" — المحادثة: "+n.conversation_id.slice(0,8):""}</p>
    {n.status==="queued"&&<button type="button" data-testid={`staff-inbox-mark-read-${n.outbox_id}`}
     onClick={()=>void markRead(n)} disabled={marking!==null}
     className="mt-3 rounded-lg border border-emerald-500 px-3 py-2 text-xs disabled:opacity-50">
     {marking===n.outbox_id?"جارٍ الحفظ…":"تحديد كمقروء"}
    </button>}
   </li>)}
  </ul>}
 </section>;
}
