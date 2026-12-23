import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { uuid } from "../lib/uuid.ts";
import { useFlowStore } from "./store";
import { useLayoutDirection } from "./direction";
import { AI_EDIT_CREDITS, EditError, requestAiEdit } from "./aiEdit.ts";
import { applyEditOps, buildEditContext, flowFingerprint } from "./aiEditApply.ts";
import type { EditChange, EditOp, EditRefs } from "./aiEditApply.ts";

/** Edit tab of the AI assistant: describe a change, preview it, apply on confirm (one undo entry). */
const INSTRUCTION_MAX = 1500;
const CHANGED = "تغيّر التدفق بعد إعداد الاقتراح، لذلك لم يُطبَّق. اطلب التعديل من جديد.";
type Proposal = { ops: EditOp[]; refs: EditRefs; summary: string; cached: boolean; changes: EditChange[];
  flowId: string; fingerprint: string };
type Props = { onClose: () => void; onApplied: (message: string) => void; onBusy: (busy: boolean) => void;
  ring: string; primary: string; secondary: string };

function ChangeRow({ c }: { c: EditChange }) {
  const port = (p: string) => p && p !== "التالي" ? " (" + p + ")" : "";
  if (c.type === "add") return <>
    <b className="text-[#3DD189]">خطوة جديدة: {c.title}</b> — بعد «{c.after}»{port(c.port)}
    <p className="whitespace-pre-wrap break-words text-white">{c.text}</p>
    {c.options.length > 0 && <p className="text-[#8B9E96]">الأزرار: {c.options.join(" · ")}</p>}
  </>;
  if (c.type === "update") return <>
    <b className="text-[#E5B54B]">تعديل {c.field === "title" ? "عنوان" : "نص"} «{c.step}»</b>
    <p className="whitespace-pre-wrap break-words text-[#8B9E96]">قبل: {c.before || "(فارغ)"}</p>
    <p className="whitespace-pre-wrap break-words text-white">بعد: {c.after}</p>
  </>;
  return <><b className="text-[#60A5FA]">توصيل:</b> «{c.from}»{port(c.port)} ينتقل إلى «{c.to}»{c.was ? <span className="text-[#8B9E96]"> بدلاً من «{c.was}»</span> : null}</>;
}

export default function AiFlowEdit({ onClose, onApplied, onBusy, ring, primary, secondary }: Props) {
  const [instruction, setInstruction] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [nothing, setNothing] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const idRef = useRef<{ id: string; key: string } | null>(null); // reused only after a network failure

  useEffect(() => () => { abortRef.current?.abort(); }, []);
  useEffect(() => { onBusy(loading); }, [loading, onBusy]);

  const ask = async () => {
    const text = instruction.trim();
    if (!text) { setError("اكتب التعديل الذي تريده."); return; }
    const state = useFlowStore.getState();
    const built = buildEditContext(state.doc);
    if (!built) { setError("تدفقك أكبر من الحد الذي يستطيع المساعد تعديله. لم يُخصم رصيد."); return; }
    const snapshot = { flowId: state.activeFlowId, fingerprint: flowFingerprint(state.doc) };
    const key = JSON.stringify([text, built.context]);
    const requestId = idRef.current?.key === key ? idRef.current.id : uuid();
    idRef.current = null;
    const controller = new AbortController();
    abortRef.current = controller;
    setError(""); setNothing(""); setProposal(null); setLoading(true);
    try {
      const res = await requestAiEdit(text, built.context, requestId, controller.signal);
      if (controller.signal.aborted) return;
      if (!res.ops.length) { setNothing(res.summary); return; }
      const outcome = applyEditOps(useFlowStore.getState().doc, built.refs, res.ops, useLayoutDirection.getState().direction);
      if (!outcome.ok) { setError(outcome.message); return; }
      setProposal({ ops: res.ops, refs: built.refs, summary: res.summary, cached: res.cached, changes: outcome.changes, ...snapshot });
    } catch (e) {
      if (controller.signal.aborted) return;
      if (!(e instanceof EditError) || e.network) idRef.current = { id: requestId, key };
      setError(e instanceof EditError ? e.message : "تعذر الاتصال، حاول مرة أخرى");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  const apply = () => {
    if (!proposal) return;
    const state = useFlowStore.getState();
    if (state.activeFlowId !== proposal.flowId || flowFingerprint(state.doc) !== proposal.fingerprint) {
      setProposal(null); setError(CHANGED); return;
    }
    const outcome = applyEditOps(state.doc, proposal.refs, proposal.ops, useLayoutDirection.getState().direction);
    if (!outcome.ok) { setProposal(null); setError(outcome.message); return; }
    state.replace(outcome.doc); // one undo entry
    onApplied("تم تعديل التدفق — راجعه قبل التفعيل" + (proposal.cached ? " · تم استرجاع نتيجة سابقة بدون خصم" : ""));
    onClose();
  };

  const alert = error && <div role="alert" data-testid="ai-edit-error" className="flex items-start gap-3 rounded-xl border border-[#F45B69]/50 bg-[#F45B69]/10 p-3 text-sm leading-7 text-[#FDA4AE]">
    <AlertTriangle size={18} className="mt-1 shrink-0" aria-hidden="true" /><p className="min-w-0 break-words">{error}</p>
  </div>;

  if (proposal) return <div className="space-y-4" data-testid="ai-edit-preview">
    <h3 className="text-lg font-bold">معاينة التعديل</h3>
    <p className="break-words text-sm leading-7 text-[#8B9E96]">{proposal.summary}</p>
    <ul className="space-y-2">{proposal.changes.map((c, i) =>
      <li key={i} className="rounded-xl border border-[#173D30] bg-[#0F2E24] p-3 text-sm leading-7"><ChangeRow c={c} /></li>)}</ul>
    <p className="text-xs text-[#8B9E96]">لن يتغيّر شيء قبل التأكيد، ويمكنك التراجع بعده (Ctrl+Z أو زر التراجع).</p>
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" className={secondary} onClick={() => setProposal(null)}>رجوع</button>
      <button type="button" data-testid="ai-edit-apply" data-autofocus className={primary} onClick={apply}>تطبيق التعديل</button>
    </div>
  </div>;

  return <div className="space-y-4">
    <p className="text-sm leading-7 text-[#8B9E96]">صف التعديل على <b className="text-white">تدفقك الحالي</b>: إضافة رسالة أو سؤال، أو تغيير نص أو توصيل. التعديل يكلّف <b className="text-[#E5B54B]">{AI_EDIT_CREDITS} أرصدة</b>، ولن يُطبَّق قبل أن تراجعه وتؤكد. الحذف غير مدعوم.</p>
    <div>
      <label htmlFor="ai-edit-prompt" className="mb-2 block text-sm font-bold">ماذا تريد أن تعدّل؟</label>
      <textarea id="ai-edit-prompt" data-testid="ai-edit-prompt" value={instruction} rows={4} maxLength={INSTRUCTION_MAX} disabled={loading}
        placeholder="أضف سؤالاً عن الميزانية بعد الترحيب" onChange={e => { setInstruction(e.target.value); setError(""); }}
        className={"w-full resize-y rounded-xl border border-[#173D30] bg-[#0F2E24] p-3 text-sm leading-7 text-white placeholder:text-[#8B9E96] disabled:cursor-not-allowed disabled:opacity-50 " + ring} />
    </div>
    {nothing && <p role="status" data-testid="ai-edit-nothing" className="rounded-xl border border-[#E5B54B]/50 bg-[#E5B54B]/10 p-3 text-sm leading-7 text-[#E5B54B]">{nothing} (لم يُخصم رصيد)</p>}
    {alert}
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" data-testid="ai-edit-submit" className={primary} disabled={loading} aria-busy={loading} onClick={() => void ask()}>
        {loading ? <><Loader2 size={18} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />جارٍ إعداد التعديل…</> : "اقتراح التعديل"}
      </button>
    </div>
  </div>;
}
