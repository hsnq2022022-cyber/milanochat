/** Editor fields for googleSheets / googleDrive steps (config only; execution is server-side). */
import { sanitizeGoogleConfig, SHEET_OP_LIST, DRIVE_OP_LIST, type GoogleNodeConfig } from "./googleNode";

const OP_LABEL:Record<string,string>={read:"قراءة الصفوف",search:"بحث",append:"إضافة صف",update:"تحديث صف",
 list:"محتويات مجلد",metadata:"معلومات ملف",content:"محتوى ملف نصي",create:"إنشاء ملف نصي"};
export default function GoogleNodeFields({service,value,onChange,labelClass,inputClass}:{service:"sheets"|"drive";value?:GoogleNodeConfig;
  onChange:(v:GoogleNodeConfig)=>void;labelClass:string;inputClass:string}){
 const c=sanitizeGoogleConfig(value,service),set=(p:Partial<GoogleNodeConfig>)=>onChange({...c,...p});
 const text=(k:keyof GoogleNodeConfig,label:string,placeholder="",ltr=false)=><>
  <label className={labelClass}>{label}</label>
  <input aria-label={label} className={inputClass} dir={ltr?"ltr":undefined} value={c[k]} placeholder={placeholder} onChange={e=>set({[k]:e.target.value})}/></>;
 const area=(k:keyof GoogleNodeConfig,label:string,placeholder:string)=><>
  <label className={labelClass}>{label}</label>
  <textarea aria-label={label} className={inputClass} rows={3} value={c[k]} placeholder={placeholder} onChange={e=>set({[k]:e.target.value})}/></>;
 const ops=service==="sheets"?SHEET_OP_LIST:DRIVE_OP_LIST;
 return <div data-testid="google-node-fields">
  <label className={labelClass}>العملية</label>
  <select aria-label="العملية" className={inputClass} value={c.op} onChange={e=>set({op:e.target.value})}>
   {ops.map(o=><option key={o} value={o}>{OP_LABEL[o]}</option>)}</select>
  {service==="sheets"?<>
   {text("target","رابط جدول Google أو معرّفه","https://docs.google.com/spreadsheets/d/...",true)}
   {text("sheet","اسم الورقة","Orders")}
   {(c.op==="search"||c.op==="update")&&area("match","شرط الصف (سطر لكل عمود)","phone={{phone}}")}
   {(c.op==="append"||c.op==="update")&&area("mapping","القيم (العمود=القيمة)","name={{name}}")}
   {c.op==="append"&&text("dedupeColumn","عمود منع التكرار (اختياري)","key")}
  </>:<>
   {c.op==="search"&&text("query","ابحث عن اسم يحتوي","{{order_id}}")}
   {c.op!=="search"&&text("target",c.op==="list"||c.op==="create"?"رابط المجلد":"رابط الملف","",true)}
   {c.op==="create"&&<>{text("name","اسم الملف","order.txt")}{area("content","المحتوى","{{name}}")}</>}
  </>}
  {text("resultPrefix","اسم متغير النتيجة","google",true)}
  <p className="mt-3 text-xs text-[#E5B54B]">يمكن إعداد الخطوة وحفظها، لكن لا يمكن نشر تدفق يحتويها بعد. اربط حساب Google من الإعدادات.</p>
 </div>;
}
