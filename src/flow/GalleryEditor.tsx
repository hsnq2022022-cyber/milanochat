import { useState } from "react";
import { Plus, Trash2, ArrowRight, ArrowLeft, Image as ImageIcon, AlertTriangle } from "lucide-react";
import type { FlowNode } from "./model";
import { useFlowStore } from "./store";
import { flowText } from "./uiLocale";
import type { FlowLanguage } from "./uiLocale";
import { uploadFlowImage } from "./flowImageUpload";
import FlowImagePreview from "./FlowImagePreview";
import type { FlowImageInfo } from "./imageSizing";
import { uuid } from "../lib/uuid.ts";
import { isGalleryQuestion, galleryCardViews, galleryProblem, galleryPlatformSupported, GALLERY_PROBLEM_TEXT,
  GALLERY_MIN_CARDS, GALLERY_MAX_CARDS, GALLERY_TITLE_MAX, GALLERY_SUBTITLE_MAX, GALLERY_MAX_BUTTONS_PER_CARD, GALLERY_BUTTON_TITLE_MAX } from "./galleryQuestion";
import { toGallery, fromGallery, addCard, removeCard, moveCard, patchCard, addButton, removeButton, patchButtonLabel } from "./galleryEdit";

const input="w-full rounded-xl border border-[#275443] bg-[#0F2E24] px-3 py-2.5 text-sm text-white outline-none focus:border-[#3DD189]";
const btn="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl border border-[#275443] px-3 py-2 text-xs hover:bg-[#173D30] disabled:cursor-not-allowed disabled:opacity-40";
const counter="mt-1 block text-[11px] text-[#8B9E96]";

/** Gallery mode of a question (Instagram/Messenger only). Every edit = one store.replace = one undo step. */
export default function GalleryEditor({node,language="ar"}:{node:FlowNode;language?:FlowLanguage}){
  const store=useFlowStore();
  const t=(key:Parameters<typeof flowText>[0])=>flowText(key,language);
  const lang=language==="en"?"en":"ar";
  const d=node.data;
  const on=isGalleryQuestion(d);
  const platform=store.doc.nodes.find(n=>n.data.kind==="trigger")?.data.platform;
  const supported=galleryPlatformSupported(platform);
  const cards=galleryCardViews(d);
  const [selected,setSelected]=useState("");
  const [uploading,setUploading]=useState(false);
  const [status,setStatus]=useState("");
  const [infos,setInfos]=useState<Record<string,FlowImageInfo>>({});
  const index=Math.max(0,cards.findIndex(c=>c.id===selected));
  const card=cards[index];
  const apply=(next:typeof store.doc)=>{if(next!==useFlowStore.getState().doc)store.replace(next);};
  const doc=()=>useFlowStore.getState().doc;
  const problem=on?galleryProblem(d):null;
  const toggle=()=>{
    if(!on){apply(toGallery(doc(),node.id,uuid));setSelected("");return;}
    const extra=cards.length>1||d.options.length>(card?.optionIds.length||0);
    if(extra&&!window.confirm(t("galOffConfirm")))return;
    apply(fromGallery(doc(),node.id));
  };
  const upload=async(file?:File)=>{
    if(!file||!card)return;
    setUploading(true);
    try{const r=await uploadFlowImage(file);if(r.url){apply(patchCard(doc(),node.id,card.id,{url:r.url}));if(r.info)setInfos(m=>({...m,[card.id]:r.info!}));}setStatus(r.status);}finally{setUploading(false);}
  };
  return <section className="mt-5 rounded-2xl border border-[#275443] bg-[#061A14]/50 p-3" dir={language==="ar"?"rtl":"ltr"} data-testid="gallery-editor">
    <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-bold">
      <input type="checkbox" data-testid="gallery-toggle" className="h-5 w-5 shrink-0 accent-[#3DD189]" checked={on}
        disabled={!on&&!supported} onChange={toggle}/>
      <span>{t("galMode")}</span>
    </label>
    {!on&&!supported&&<p role="note" data-testid="gallery-unsupported" className="mt-1 text-[11px] leading-5 text-[#F5D99C]">{GALLERY_PROBLEM_TEXT.gallery_platform_unsupported[lang]}</p>}
    {!on&&supported&&<p className="mt-1 text-[11px] leading-5 text-[#8B9E96]">{t("galHint")}</p>}
    {on&&<>
      {!supported&&<p role="alert" className="mt-2 flex gap-2 text-xs text-[#F5D99C]"><AlertTriangle size={16} className="shrink-0" aria-hidden="true"/>{GALLERY_PROBLEM_TEXT.gallery_platform_unsupported[lang]}</p>}
      {problem&&<p role="alert" data-testid="gallery-problem" className="mt-2 flex gap-2 text-xs leading-5 text-[#F5D99C]"><AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true"/>{GALLERY_PROBLEM_TEXT[problem][lang]}</p>}
      <div className="mt-3 flex items-center justify-between gap-2"><h3 className="text-sm font-bold">{t("galCards")}</h3>
        <span dir="ltr" className="text-[11px] text-[#8B9E96]">{cards.length} / {GALLERY_MAX_CARDS}</span></div>
      <div className="mt-2 flex gap-2 overflow-x-auto pb-2" role="tablist" aria-label={t("galCards")} data-testid="gallery-card-strip" style={{scrollSnapType:"x proximity"}}>
        {cards.map((c,i)=><button key={c.id} type="button" role="tab" aria-selected={i===index} data-testid={"gallery-card-tab-"+(i+1)}
          className={btn+" shrink-0 "+(i===index?"border-[#3DD189] bg-[#173D30]":"")} onClick={()=>setSelected(c.id)}>{t("galCard")} <bdi>{i+1}</bdi></button>)}
        <button type="button" data-testid="gallery-add-card" className={btn+" shrink-0 border-[#3DD189] text-[#3DD189]"} aria-label={t("galAddCard")}
          disabled={cards.length>=GALLERY_MAX_CARDS} onClick={()=>{
            const before=doc();apply(addCard(before,node.id,uuid));
            const all=galleryCardViews(doc().nodes.find(n=>n.id===node.id)?.data),added=all[all.length-1];if(added)setSelected(added.id);
          }}><Plus size={16}/> {t("galAddCard")}</button>
      </div>
      {card&&<div className="rounded-xl border border-[#275443] bg-[#0F2E24] p-3" role="tabpanel" data-testid="gallery-card-panel" key={card.id}>
        <div className="mb-3 flex items-center gap-2">
          <span className="flex-1 text-xs font-bold">{t("galCard")} <bdi>{index+1}</bdi></span>
          <button type="button" className={btn} aria-label={t("galEarlier")} title={t("galEarlier")} disabled={index===0}
            onClick={()=>{apply(moveCard(doc(),node.id,card.id,-1));}}>{language==="ar"?<ArrowRight size={16}/>:<ArrowLeft size={16}/>}</button>
          <button type="button" className={btn} aria-label={t("galLater")} title={t("galLater")} disabled={index===cards.length-1}
            onClick={()=>{apply(moveCard(doc(),node.id,card.id,1));}}>{language==="ar"?<ArrowLeft size={16}/>:<ArrowRight size={16}/>}</button>
          <button type="button" data-testid="gallery-remove-card" className={btn+" text-red-300"} aria-label={t("galRemoveCard")} title={t("galRemoveCard")}
            disabled={cards.length<=GALLERY_MIN_CARDS} onClick={()=>{
              if(!window.confirm(t("galRemoveCardConfirm")))return;
              apply(removeCard(doc(),node.id,card.id));setSelected("");
            }}><Trash2 size={16}/></button>
        </div>
        {!!card.imageUrl&&<FlowImagePreview src={card.imageUrl} info={infos[card.id]} language={language} alt={t("galCard")+" "+(index+1)}/>}
        <label className={btn+" w-full "+(uploading?"cursor-not-allowed opacity-60":"cursor-pointer")}><ImageIcon size={16}/> {uploading?t("galUploading"):t("galPickImage")}
          <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" disabled={uploading} data-testid="gallery-image-input"
            onChange={e=>{void upload(e.target.files?.[0]);e.target.value="";}}/></label>
        {!!status&&<p role="status" className="mt-1 text-[11px] text-[#3DD189]">{status}</p>}
        <label className="mb-1 mt-3 block text-xs font-semibold" htmlFor={"gal-title-"+card.id}>{t("galCardTitle")}</label>
        <input id={"gal-title-"+card.id} className={input+" min-h-11"} dir="auto" value={card.title} maxLength={GALLERY_TITLE_MAX}
          onChange={e=>apply(patchCard(doc(),node.id,card.id,{title:e.target.value}))}/>
        <span dir="ltr" className={counter}><bdi>{[...card.title].length}/{GALLERY_TITLE_MAX}</bdi></span>
        <label className="mb-1 mt-2 block text-xs font-semibold" htmlFor={"gal-sub-"+card.id}>{t("galSubtitle")}</label>
        <input id={"gal-sub-"+card.id} className={input+" min-h-11"} dir="auto" value={card.subtitle} maxLength={GALLERY_SUBTITLE_MAX}
          onChange={e=>apply(patchCard(doc(),node.id,card.id,{subtitle:e.target.value}))}/>
        <span dir="ltr" className={counter}><bdi>{[...card.subtitle].length}/{GALLERY_SUBTITLE_MAX}</bdi></span>
        <h4 className="mb-2 mt-3 text-xs font-bold">{t("galButtons")} <bdi dir="ltr" className="text-[#8B9E96]">{card.optionIds.length}/{GALLERY_MAX_BUTTONS_PER_CARD}</bdi></h4>
        <div className="space-y-2">
          {card.optionIds.map((oid,bi)=>{const o=d.options.find(x=>x.id===oid)!;return <div key={oid} className="flex items-start gap-2" data-testid={"gallery-button-"+oid}>
            <div className="min-w-0 flex-1">
              <input className={input+" min-h-11"} dir="auto" aria-label={t("galButtonLabel")+" "+(bi+1)} value={o.label} maxLength={GALLERY_BUTTON_TITLE_MAX}
                onChange={e=>apply(patchButtonLabel(doc(),node.id,oid,e.target.value))}/>
              <span dir="ltr" className={counter}><bdi>{[...o.label].length}/{GALLERY_BUTTON_TITLE_MAX}</bdi></span>
            </div>
            <button type="button" className={btn+" text-red-300"} aria-label={t("galRemoveButton")} title={t("galRemoveButton")}
              disabled={card.optionIds.length<=1} onClick={()=>apply(removeButton(doc(),node.id,oid))}><Trash2 size={16}/></button>
          </div>;})}
        </div>
        <button type="button" data-testid="gallery-add-button" className={btn+" mt-2"} disabled={card.optionIds.length>=GALLERY_MAX_BUTTONS_PER_CARD}
          onClick={()=>apply(addButton(doc(),node.id,card.id,uuid))}><Plus size={15}/> {t("galAddButton")}</button>
      </div>}
    </>}
  </section>;
}
