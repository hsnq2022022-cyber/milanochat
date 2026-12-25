/**
 * Human-readable Arabic/English display messages for LLM / MCP flow validation
 * reason codes (e.g. `node8.option0:dup`).
 *
 * Pure presentation layer: NEVER changes validation rules or what the server
 * accepts or rejects.
 */
import type { FlowLanguage } from "./uiLocale.ts";

export const RESERVED_OPTION_HANDLES = [
  "yes", "no", "next", "true", "false", "in", "valid", "invalid", "success", "error",
] as const;

export function formatFlowValidationReason(reason: string, language: FlowLanguage = "ar"): string {
  const en = language === "en";
  const r = (reason || "").trim();
  if (!r) {
    return en ? "The flow could not be validated. Please review its steps." : "تعذّر التحقق من التدفق. يرجى مراجعة الخطوات.";
  }

  // node<N>.option<M>:dup — duplicate option id OR reserved handle word
  const optDup = /^node(\d+)\.option(\d+):dup$/.exec(r);
  if (optDup) {
    const nodeNum = Number(optDup[1]) + 1;
    const optNum = Number(optDup[2]) + 1;
    const reserved = RESERVED_OPTION_HANDLES.join(" / ");
    return en
      ? `Step ${nodeNum}, button ${optNum}: duplicate ID or reserved keyword (${reserved}). Use a unique ID like "opt_${optNum}" instead.`
      : `الخطوة ${nodeNum}، الخيار ${optNum}: مُعرّف مكرّر أو كلمة محجوزة (${reserved}). استخدم مُعرّفاً فريداً مثل "opt_${optNum}".`;
  }

  // nodes:duplicate_id
  if (r === "nodes:duplicate_id") {
    return en
      ? "Two steps share the same ID. Give every step a unique ID."
      : "يوجد خطوتان بنفس المُعرّف. يجب أن تحمل كل خطوة مُعرّفاً فريداً.";
  }

  // edge<N>:duplicate_handle
  const edgeDup = /^edge(\d+):duplicate_handle$/.exec(r);
  if (edgeDup) {
    const edgeNum = Number(edgeDup[1]) + 1;
    return en
      ? `Connection ${edgeNum}: this output already has a connection. Keep only one connection per output.`
      : `الرابط ${edgeNum}: هذا المخرج مرتبط بالفعل بخطوة أخرى. احتفظ برابط واحد فقط لكل مخرج.`;
  }

  // edge<N>:dangling
  const edgeDangling = /^edge(\d+):dangling$/.exec(r);
  if (edgeDangling) {
    const edgeNum = Number(edgeDangling[1]) + 1;
    return en
      ? `Connection ${edgeNum}: points to a missing step. Reconnect it to an existing step or remove it.`
      : `الرابط ${edgeNum}: يشير إلى خطوة غير موجودة. وصّله بخطوة قائمة أو احذفه.`;
  }

  // edge<N>:self_loop
  const edgeSelf = /^edge(\d+):self_loop$/.exec(r);
  if (edgeSelf) {
    const edgeNum = Number(edgeSelf[1]) + 1;
    return en
      ? `Connection ${edgeNum}: a step cannot connect to itself. Choose a different target step.`
      : `الرابط ${edgeNum}: لا يمكن ربط الخطوة بنفسها. اختر خطوة تالية مختلفة.`;
  }

  // edge<N>:into_trigger
  const edgeIntoTrigger = /^edge(\d+):into_trigger$/.exec(r);
  if (edgeIntoTrigger) {
    const edgeNum = Number(edgeIntoTrigger[1]) + 1;
    return en
      ? `Connection ${edgeNum}: nothing can point back to the start (trigger) step.`
      : `الرابط ${edgeNum}: لا يمكن توجيه أي رابط نحو خطوة البداية (Trigger).`;
  }

  // edge<N>:handle
  const edgeHandle = /^edge(\d+):handle$/.exec(r);
  if (edgeHandle) {
    const edgeNum = Number(edgeHandle[1]) + 1;
    return en
      ? `Connection ${edgeNum}: invalid output handle for this step (use "next", "true"/"false" for conditions, or an option ID for questions).`
      : `الرابط ${edgeHandle[1] ? edgeNum : ""}: مخرج غير صالح لهذه الخطوة (استخدم "next"، أو "true"/"false" للشرط، أو مُعرّف الخيار للسؤال).`;
  }

  if (r === "graph:unreachable") {
    return en
      ? "One or more steps cannot be reached from the start. Connect them or remove unused steps."
      : "توجد خطوة أو أكثر لا يمكن الوصول إليها من البداية. وصّلها بالمسار أو احذف الخطوات غير المستخدمة.";
  }

  if (r === "nodes:trigger_count") {
    return en
      ? "The flow must contain exactly one start (trigger) step."
      : "يجب أن يحتوي التدفق على خطوة بداية (Trigger) واحدة بالضبط.";
  }

  if (r === "nodes:count") {
    return en
      ? "The number of steps is outside the allowed limit (1 to 30)."
      : "عدد الخطوات خارج الحد المسموح (من 1 إلى 30 خطوة).";
  }

  if (r === "edges:count") {
    return en
      ? "The number of connections exceeds the allowed limit (60)."
      : "عدد الروابط تجاوز الحد المسموح (60 رابطاً).";
  }

  // Fallback: generic field:code format
  const fieldErr = /^node(\d+)(?:\.([A-Za-z0-9_.]+))?:([a-z_]+)$/.exec(r);
  if (fieldErr) {
    const nodeNum = Number(fieldErr[1]) + 1;
    const field = fieldErr[2] ? (en ? ` (${fieldErr[2]})` : ` (${fieldErr[2]})`) : "";
    const code = fieldErr[3];
    const codeLabelsAr: Record<string, string> = {
      empty: "القيمة فارغة",
      too_long: "النص أطول من الحد المسموح",
      markup: "يحتوي على وسوم أو روابط غير مسموحة",
      id: "مُعرّف غير صالح (استخدم حروفاً إنجليزية وأرقاماً و _ أو - فقط)",
      options: "عدد الخيارات غير صالح (1 إلى 10)",
      seconds: "مدة التأخير غير صالحة",
      variable: "اسم المتغير غير صالح",
      operator: "عامل المقارنة غير مدعوم",
      channel: "القناة غير مدعومة",
      kind: "نوع الخطوة غير مدعوم",
      type: "صيغة البيانات غير صالحة",
      data: "بيانات الخطوة غير صالحة",
    };
    const codeLabelsEn: Record<string, string> = {
      empty: "value is empty",
      too_long: "text exceeds maximum length",
      markup: "contains disallowed markup or links",
      id: "invalid ID (use letters, digits, _ or - only)",
      options: "invalid number of options (1 to 10)",
      seconds: "invalid delay duration",
      variable: "invalid variable name",
      operator: "unsupported comparison operator",
      channel: "unsupported channel",
      kind: "unsupported step type",
      type: "invalid data type",
      data: "invalid step data",
    };
    const detail = (en ? codeLabelsEn[code] : codeLabelsAr[code]) ?? code;
    return en
      ? `Step ${nodeNum}${field}: ${detail}.`
      : `الخطوة ${nodeNum}${field}: ${detail}.`;
  }

  return r;
}
