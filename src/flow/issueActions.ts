import { canConnect, edgeFor, makeNode, outputs } from "./model.ts";
import type { ContentBlock, FlowDocument, ValidationIssue } from "./model.ts";
import { uuid } from "../lib/uuid.ts";
import type { FlowLanguage } from "./uiLocale.ts";
import { unsupportedText } from "./runtimeSupport.ts";
import { formatFlowValidationReason } from "./validationMessages.ts";

/**
 * Editor-side helpers for the issues list: plain-language text, "explain" prompt and the few SAFE,
 * deterministic fixes. Nothing here changes validation or what the server accepts.
 * Findings are classified from the validator's own messages (they carry no codes yet).
 */
export type IssueKind =
  | "dangling_edge" | "option_no_destination" | "unreachable" | "no_exit" | "implicit_end"
  | "rich_question" | "empty_content" | "duplicate_output" | "invalid_connection" | "unsupported" | "other";

const PATTERNS: Array<[IssueKind, (m: string) => boolean]> = [
  ["dangling_edge", m => m.startsWith("خط متصل بخطوة محذوفة")],
  ["option_no_destination", m => m.startsWith("الخيار «") && m.includes("» بلا وجهة")],
  ["unreachable", m => m.startsWith("العقدة غير قابلة للوصول")],
  ["no_exit", m => m.startsWith("العقدة بلا مخرج")],
  ["implicit_end", m => m.startsWith("نهاية ضمنية")],
  ["rich_question", m => m.startsWith("لا يمكن إرسال صورة داخل سؤال")],
  ["empty_content", m => m.startsWith("محتوى الرسالة فارغ")],
  ["duplicate_output", m => m.startsWith("هناك أكثر من اتصال لنفس مخرج")],
  ["invalid_connection", m => m.startsWith("توصيل غير صالح")],
];

export function issueKind(issue: ValidationIssue): IssueKind {
  if (issue.code?.startsWith("FLOW_RUNTIME_UNSUPPORTED")) return "unsupported";
  return PATTERNS.find(([, test]) => test(issue.message))?.[0] ?? "other";
}

const EN: Partial<Record<IssueKind, string>> = {
  dangling_edge: "A connection points to a deleted step",
  option_no_destination: "A button has no next step",
  unreachable: "This step cannot be reached from the start",
  no_exit: "This step has no way out",
  implicit_end: "The flow ends after this step",
  rich_question: "This image question cannot be sent as a card (one image, button question, up to 3 buttons, text up to 80 characters). Fix it or put the image in a message before the question",
  empty_content: "The message is empty",
  duplicate_output: "One output has more than one connection",
  invalid_connection: "A connection is not allowed",
};

const titleOf = (doc: FlowDocument, issue: ValidationIssue) =>
  (issue.nodeId && doc.nodes.find(n => n.id === issue.nodeId)?.data.title) || "";

const RAW_CODE_RE = /^(?:node\d+(?:\.[A-Za-z0-9_.]+)?:[a-z_]+|edge\d+:[a-z_]+|nodes:[a-z_]+|graph:[a-z_]+)$/;

/** Text shown in the list: the validator's Arabic message, formatted code message, or English sentence. */
export function issueText(issue: ValidationIssue, doc: FlowDocument, language: FlowLanguage): string {
  if (RAW_CODE_RE.test(issue.message.trim())) {
    return formatFlowValidationReason(issue.message, language);
  }
  const en = language === "en" ? EN[issueKind(issue)] : undefined;
  if (!en) return issue.message;
  const title = titleOf(doc, issue);
  return title ? en + " — " + title : en;
}

/** Short prefilled request for the AI assistant: issue code + step title only (no customer data). */
export function explainPrompt(issue: ValidationIssue, doc: FlowDocument, language: FlowLanguage): string {
  const kind = issueKind(issue);
  const code = issue.code || (kind === "other" ? "FLOW_ISSUE" : "FLOW_" + kind.toUpperCase());
  const title = titleOf(doc, issue);
  return language === "en"
    ? "Explain this flow issue in simple words and how to fix it. Issue code: " + code + (title ? ". Step: " + title : "") + "."
    : "اشرح لي هذه المشكلة في تدفقي بكلمات بسيطة وكيف أصلحها. رمز المشكلة: " + code + (title ? ". الخطوة: " + title : "") + ".";
}

/**
 * Plain-language, deterministic explanation of ONE issue: what it means, where it is and how to
 * fix it. Free and instant: it never calls the AI generator and never changes the flow.
 */
export type IssueExplanation = { what: string; where: string; how: string };

const HOW_AR: Record<IssueKind, [string, string]> = {
  dangling_edge: ["يوجد خط توصيل يشير إلى خطوة تم حذفها.", "اضغط «إصلاح» لحذف الخطوط اليتيمة تلقائياً، أو احذفها يدوياً."],
  option_no_destination: ["أحد الأزرار لا يقود إلى أي خطوة، فلن يعرف النظام ماذا يفعل عند الضغط عليه.", "اسحب خطاً من نقطة الزر إلى الخطوة التالية. إن كانت هناك خطوة واحدة غير موصولة فسيوصله «إصلاح» لك."],
  unreachable: ["هذه الخطوة غير موصولة بالبداية، فلن يصل إليها أي عميل.", "صلها بخطوة قبلها، أو احذفها إن لم تعد لازمة."],
  no_exit: ["بعد هذه الخطوة لا يوجد مخرج، فيتوقف التدفق عندها بلا إنهاء واضح.", "صلها بخطوة تالية أو أضف خطوة «إنهاء»."],
  implicit_end: ["التدفق ينتهي بعد هذه الخطوة دون عقدة «إنهاء». هذا تحذير فقط ولا يمنع النشر.", "أضف خطوة «إنهاء» بعدها إن أردت نهاية واضحة، أو اتركه كما هو إن كان مقصوداً."],
  rich_question: ["السؤال يحتوي صورة أو محتوى إضافياً، ولا يمكن إرسال ذلك داخل سؤال بأزرار.", "اضغط «إصلاح» ليُنقل المحتوى إلى رسالة قبل السؤال تلقائياً."],
  empty_content: ["نص الرسالة فارغ، ولا يمكن إرسال رسالة بلا محتوى.", "افتح الخطوة واكتب نص الرسالة."],
  duplicate_output: ["هناك أكثر من خط خارج من المخرج نفسه، والنظام يحتاج وجهة واحدة لكل مخرج.", "احذف الخطوط الزائدة وأبقِ واحداً."],
  invalid_connection: ["هذا التوصيل غير مسموح بين هذين النوعين من الخطوات.", "احذف الخط وصل الخطوة بنوع مناسب."],
  unsupported: ["", "غيّر هذه الخطوة أو احذفها حتى تُنشر."],
  other: ["هناك ملاحظة على هذه الخطوة في الفحص.", "افتح الخطوة وراجع إعداداتها، ثم أعد الفحص."],
};

export function explainIssue(issue: ValidationIssue, doc: FlowDocument, language: FlowLanguage): IssueExplanation {
  const kind = issueKind(issue);
  const title = titleOf(doc, issue);
  const reason = issue.code?.startsWith("FLOW_RUNTIME_UNSUPPORTED:") ? issue.code.slice("FLOW_RUNTIME_UNSUPPORTED:".length) : "";
  const en = language === "en";
  const [whatAr, howAr] = HOW_AR[kind];
  const what = en
    ? (EN[kind] ?? (kind === "unsupported" ? unsupportedText(reason, true) : "There is a note on this step."))
    : kind === "unsupported" ? unsupportedText(reason, false) : whatAr;
  const where = title
    ? (en ? "Step: " + title + " (use «Go to step»)." : "الخطوة: «" + title + "» (اضغط «اذهب للخطوة»).")
    : (en ? "This applies to the whole flow." : "تخص التدفق كله وليست خطوة بعينها.");
  const how = en
    ? "Fix it directly on the canvas. If a «Fix» button is shown, it applies the safe change for you."
    : howAr;
  return { what, where, how };
}

export type IssueFix = { id: string; apply: (doc: FlowDocument) => FlowDocument };

/** Removes every connection whose source or target step no longer exists. */
export function removeDanglingEdges(doc: FlowDocument): FlowDocument {
  const ids = new Set(doc.nodes.map(n => n.id));
  const edges = doc.edges.filter(e => ids.has(e.source) && ids.has(e.target));
  return edges.length === doc.edges.length ? doc : { ...doc, edges };
}

const hasIncoming = (doc: FlowDocument, id: string) => doc.edges.some(e => e.target === id);

/**
 * Connects a button with no destination to the next step ONLY when that step is unambiguous:
 * exactly one non-start step has no incoming connection at all, and the connection is allowed.
 * Returns the same document when there is no single safe answer.
 */
export function connectOptionToOrphan(doc: FlowDocument, nodeId: string, label?: string): FlowDocument {
  const node = doc.nodes.find(n => n.id === nodeId);
  if (!node) return doc;
  const open = outputs(node).filter(p => p.id !== "next" && p.id !== "valid" && p.id !== "invalid" &&
    !doc.edges.some(e => e.source === nodeId && e.sourceHandle === p.id));
  const ports = label === undefined ? open : open.filter(p => p.label === label);
  if (ports.length !== 1) return doc;
  const targets = doc.nodes.filter(n => n.id !== nodeId && n.data.kind !== "trigger" && !hasIncoming(doc, n.id));
  if (targets.length !== 1) return doc;
  const c = { source: nodeId, sourceHandle: ports[0].id, target: targets[0].id, targetHandle: "in" };
  if (!canConnect(c, doc)) return doc;
  return { ...doc, edges: [...doc.edges, edgeFor(c, ports[0].label)] };
}

/**
 * Moves a question's image / content blocks into a NEW message step placed just above it. Every
 * connection that pointed at the question now points at the message, and one "next" connection
 * goes message -> question. The question keeps its text and buttons. The planner needs a non-empty
 * text on a media message: leading text blocks become that text, else a neutral "تفضل".
 */
export function splitRichQuestion(doc: FlowDocument, nodeId: string): FlowDocument {
  const q = doc.nodes.find(n => n.id === nodeId);
  if (!q || q.data.kind !== "question") return doc;
  const image = typeof q.data.image === "string" ? q.data.image.trim() : "";
  const moved: ContentBlock[] = [...(image ? [{ id: uuid(), type: "image" as const, url: image }] : []), ...(q.data.contentBlocks ?? [])];
  if (!moved.length) return doc;
  let lead = 0;
  while (lead < moved.length && moved[lead].type === "text") lead++;
  const hasImage = moved.some(b => b.type === "image");
  // Without an image block the planner would refuse a block-only message: fold text blocks into the text.
  const take = hasImage ? lead : moved.every(b => b.type === "text") ? moved.length : lead;
  const text = moved.slice(0, take).map(b => (b.text ?? "").trim()).filter(Boolean).join("\n\n") || "تفضل";
  const msg = makeNode("message", { x: q.position.x, y: q.position.y - 160 }, {
    title: "صورة قبل: " + (q.data.title || "السؤال"), text, image: "", options: [], contentBlocks: moved.slice(take),
  });
  const nodes = doc.nodes.map(n => n.id !== nodeId ? n
    : { ...n, data: { ...n.data, image: "", contentBlocks: [] } })
    .map(n => n.data.kind === "goto" && n.data.gotoNode === nodeId ? { ...n, data: { ...n.data, gotoNode: msg.id } } : n);
  const edges = doc.edges.map(e => e.target === nodeId ? { ...e, target: msg.id } : e);
  const link = edgeFor({ source: msg.id, sourceHandle: "next", target: nodeId, targetHandle: "in" }, "التالي");
  return { ...doc, nodes: [...nodes, msg], edges: [...edges, link] };
}

/** A fix only when one is safe and deterministic; otherwise null (the list then offers go-to-step only). */
export function issueFix(issue: ValidationIssue, doc: FlowDocument): IssueFix | null {
  const kind = issueKind(issue);
  if (kind === "dangling_edge") {
    if (removeDanglingEdges(doc) === doc) return null;
    return { id: "remove_dangling_edge", apply: removeDanglingEdges };
  }
  if (kind === "option_no_destination" && issue.nodeId) {
    const label = /^الخيار «(.*?)» بلا وجهة/s.exec(issue.message)?.[1];
    if (connectOptionToOrphan(doc, issue.nodeId, label) === doc) return null;
    return { id: "connect_option", apply: d => connectOptionToOrphan(d, issue.nodeId!, label) };
  }
  if (kind === "rich_question" && issue.nodeId) {
    if (splitRichQuestion(doc, issue.nodeId) === doc) return null;
    return { id: "split_rich_question", apply: d => splitRichQuestion(d, issue.nodeId!) };
  }
  return null;
}
