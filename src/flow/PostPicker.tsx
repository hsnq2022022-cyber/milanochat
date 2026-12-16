/// <reference types="vite/client" />
// api.ts reads import.meta.env; tsconfig.flows.json (the Pages deploy typecheck) has no vite types, so declare them here.
import {useState} from "react";
import {api,type InstagramMediaItem} from "../lib/api";
import {getSupabase} from "../lib/supabase";
import {mediaDate,mediaErrorText,pickedPostId} from "./postPickerHelpers";

const btn="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-[#275443] px-3 py-2 text-xs text-white hover:bg-[#173D30] focus-visible:ring-2 focus-visible:ring-[#3DD189]";
/** Lists the connected Instagram account's recent posts (server: milan-api instagram_media); picking one fills the post id. */
export default function PostPicker({selectedId,onPick}:{selectedId:string;onPick:(id:string)=>void}){
  const [state,setState]=useState<"idle"|"loading"|"ready"|"error">("idle");
  const [items,setItems]=useState<InstagramMediaItem[]>([]);
  const [error,setError]=useState("");
  async function load(){
    setState("loading");setError("");
    try{
      const client=getSupabase();
      const token=client?(await client.auth.getSession()).data.session?.access_token??null:null;
      const r=await api.getInstagramMedia(token,12);
      setItems(r.items);setState("ready");
    }catch(e){
      setError(mediaErrorText(e instanceof Error?e.message:""));setState("error");
    }
  }
  return <div className="mt-3" data-testid="post-picker">
    <button type="button" className={btn} onClick={load} disabled={state==="loading"} aria-busy={state==="loading"}>
      {state==="loading"?"جارٍ تحميل منشوراتك…":state==="ready"?"تحديث قائمة المنشورات":"اختيار من منشورات حسابك"}
    </button>
    {state==="error"&&<p role="alert" data-testid="post-picker-error" className="mt-2 text-[11px] text-[#E5B54B]">{error}</p>}
    {state==="ready"&&items.length===0&&<p className="mt-2 text-[11px] text-[#8B9E96]">لا توجد منشورات — أدخل المعرّف يدويًا</p>}
    {state==="ready"&&items.length>0&&<ul className="mt-2 flex max-h-64 flex-col gap-2 overflow-y-auto p-0" aria-label="منشورات حسابك">
      {items.map(m=>{
        const id=pickedPostId(m.id);if(!id)return null;
        const on=selectedId===id;
        return <li key={id} className="list-none">
          <button type="button" data-testid="post-picker-item" aria-pressed={on} onClick={()=>onPick(id)}
            className={"flex min-h-11 w-full items-center gap-3 rounded-xl border bg-[#0F2E24] p-2 text-start text-xs text-white focus-visible:ring-2 focus-visible:ring-[#3DD189] "+(on?"border-[#3DD189]":"border-[#173D30]")}>
            {m.thumbnailUrl?<img src={m.thumbnailUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-12 w-12 shrink-0 rounded-lg object-cover"/>
              :<span className="h-12 w-12 shrink-0 rounded-lg bg-[#173D30]" aria-hidden="true"/>}
            <span className="min-w-0 flex-1">
              <span className="block truncate">{m.caption||"بدون نص"}</span>
              <span dir="ltr" className="block text-[11px] text-[#8B9E96]">{mediaDate(m.timestamp)}</span>
            </span>
          </button>
        </li>;
      })}
    </ul>}
  </div>;
}
