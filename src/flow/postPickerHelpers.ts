/** Pure helpers of the comment-trigger post picker (no React, no network). */
export const MEDIA_ERROR_TEXT:Record<string,string>={
 needs_reauth:"انتهت صلاحية ربط إنستغرام — أعد ربط الحساب ثم حاول مرة أخرى",
 no_account:"لا يوجد حساب إنستغرام مربوط — أدخل معرّف المنشور يدويًا",
 account_ambiguous:"يوجد أكثر من حساب إنستغرام — أدخل معرّف المنشور يدويًا",
 rate_limited:"طلبات كثيرة إلى إنستغرام — حاول بعد قليل",
 graph_error:"تعذر جلب المنشورات من إنستغرام — أدخل معرّف المنشور يدويًا",
};
const GENERIC="تعذر جلب المنشورات الآن — أدخل معرّف المنشور يدويًا";
/** Server error code (or anything thrown) -> short safe Arabic text; never echoes raw server text. */
export function mediaErrorText(code:unknown):string{
 return typeof code==="string"&&Object.prototype.hasOwnProperty.call(MEDIA_ERROR_TEXT,code)?MEDIA_ERROR_TEXT[code]:GENERIC;
}
/** Short Arabic date (day/month/year) or "" when absent/invalid. */
export function mediaDate(ts:string|null|undefined):string{
 if(!ts)return "";
 const t=Date.parse(ts);
 if(Number.isNaN(t))return "";
 return new Date(t).toISOString().slice(0,10);
}
/** Only the picked post's digits id is written into the trigger; anything else is refused. */
export function pickedPostId(id:unknown):string|null{
 return typeof id==="string"&&/^[0-9]{1,32}$/.test(id)?id:null;
}
/**
 * Keyword matching as implemented (supabase/functions/milan-api/commentTrigger.ts
 * commentMatches + normalizeCommentText): the comment CONTAINS at least one
 * keyword (substring, NOT whole word), after both are normalized.
 */
export const KEYWORD_RULES_AR:readonly string[]=[
 "لا فرق بين الأحرف الكبيرة والصغيرة (English)",
 "يُطابَق جزء من التعليق وليس الكلمة كاملة: «سعر» يطابق «كم السعر؟»",
 "تُهمل التشكيل والتطويل، وتُوحَّد الألف (أ إ آ ← ا) والياء (ى ← ي)",
 "الفاصلة (, أو ،) أو سطر جديد يفصل بين الكلمات؛ يكفي وجود كلمة واحدة",
];
