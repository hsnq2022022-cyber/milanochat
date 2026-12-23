import { edgeFor, makeNode, outputs, validateDocument } from "./model.ts";
import type { Choice, FlowDocument, FlowEdge, FlowNode } from "./model.ts";
import { cardSize, findOpenPosition } from "./layout.ts";
import type { LayoutDirection } from "./layout.ts";
import { uuid } from "../lib/uuid.ts";

/**
 * Pure part of "edit my flow by description" (no network imports, so node tests can load it):
 * the small context sent to the server, and applying the returned operations to the OPEN flow.
 * Steps that no operation names are kept as the very same objects.
 */
export type EditOp =
  | { op: "update"; ref: string; title?: string; text?: string }
  | { op: "insert"; id: string; kind: "message" | "question"; title: string; text: string;
      after: { ref: string; handle: string }; options?: string[]; input?: "text" | "email" | "phone"; field?: string }
  | { op: "connect"; from: string; handle: string; to: string };

/** Same cap as the server (generate-flow/edit.ts). */
export const EDIT_CONTEXT_MAX = 12_000;
export type EditContext = {
  steps: Array<{ ref: string; kind: string; title: string; text: string; lockTitle?: true; lockText?: true;
    outputs: Array<{ handle: string; label: string }> }>;
  links: Array<{ from: string; handle: string; to: string }>;
};
/** Short refs sent to the model -> the real ids (which never leave the browser). */
export type EditRefs = { nodes: Map<string, string>; handles: Map<string, string> };

const LINK_RE = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|me|ly|co|app|xyz|shop|store|info|iq|sa|ae|jo|om)\b(?:\/\S*)?|@[a-z0-9_.]{3,}/gi;
const SECRET_RE = /\bbearer\s+\S+|\b(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9_\-.]{24,}/gi;
const redact = (s: string) => s.replace(SECRET_RE, "[سري]").replace(LINK_RE, "[رابط]");
const FIXED = new Set(["next", "yes", "no", "valid", "success", "error"]);

/** Outputs the model may use ("invalid" is a legacy unused port). */
const ports = (n: FlowNode) => outputs(n).filter(p => p.id !== "invalid");

/**
 * Whitelist only: step kind, title, message text and button labels. Never request URLs/headers,
 * button URLs, images, keywords, condition/action values. null when the flow exceeds the cap.
 */
export function buildEditContext(doc: FlowDocument): { context: EditContext; refs: EditRefs } | null {
  for (const textMax of [300, 100]) {
    const refs: EditRefs = { nodes: new Map(), handles: new Map() };
    const nodeRef = new Map<string, string>(), handleRef = new Map<string, string>();
    doc.nodes.forEach((n, i) => { nodeRef.set(n.id, "s" + (i + 1)); refs.nodes.set("s" + (i + 1), n.id); });
    let h = 0;
    const context: EditContext = { steps: [], links: [] };
    for (const n of doc.nodes) {
      const d = n.data, ref = nodeRef.get(n.id)!;
      const speaks = d.kind === "message" || d.kind === "question";
      const blocks = d.contentBlocks ?? [];
      const rawText = speaks ? [d.text, ...blocks.map(b => b.text ?? "")].filter(Boolean).join("\n").trim() : "";
      const title = redact(d.title.trim()).slice(0, 80), text = redact(rawText).slice(0, textMax);
      const outs = ports(n).map(p => {
        let handle = p.id;
        if (!FIXED.has(p.id)) { handle = "h" + ++h; refs.handles.set(handle, p.id); }
        handleRef.set(n.id + "\u0000" + p.id, handle);
        return { handle, label: redact(p.label).slice(0, 80) };
      });
      context.steps.push({ ref, kind: d.kind, title, text,
        ...(title !== d.title.trim() ? { lockTitle: true as const } : {}),
        // Blocks are what the customer receives, so data.text alone must not be rewritten.
        ...(text !== rawText || (speaks && blocks.length) ? { lockText: true as const } : {}), outputs: outs });
    }
    for (const e of doc.edges) {
      const from = nodeRef.get(e.source), to = nodeRef.get(e.target), handle = handleRef.get(e.source + "\u0000" + (e.sourceHandle ?? "next"));
      if (from && to && handle) context.links.push({ from, handle, to });
    }
    for (const n of doc.nodes) if (n.data.kind === "goto" && nodeRef.has(n.data.gotoNode))
      context.links.push({ from: nodeRef.get(n.id)!, handle: "goto", to: nodeRef.get(n.data.gotoNode)! });
    if (context.steps.length && JSON.stringify(context).length <= EDIT_CONTEXT_MAX) return { context, refs };
  }
  return null;
}

/** What a proposal was made against. Positions and selection are ignored: moving a card is not an edit. */
export function flowFingerprint(doc: FlowDocument): string {
  return JSON.stringify([doc.name, doc.nodes.map(n => [n.id, n.data]),
    doc.edges.map(e => [e.source, e.sourceHandle ?? "next", e.target])]);
}

export type EditChange =
  | { type: "add"; title: string; text: string; options: string[]; after: string; port: string }
  | { type: "update"; step: string; field: "title" | "text"; before: string; after: string }
  | { type: "link"; from: string; port: string; to: string; was: string };
export type EditOutcome = { ok: true; doc: FlowDocument; changes: EditChange[] } | { ok: false; message: string };

const STALE = "الاقتراح لا يطابق تدفقك، لم يتغيّر شيء.";
export const EDIT_ADDS_ERRORS = "التعديل المقترح يضيف أخطاء إلى التدفق، لذلك لن يُطبَّق.";

/** Errors per step; a proposal may not raise the count of any step (or of the flow itself). */
function errorCounts(doc: FlowDocument) {
  const out = new Map<string, number>();
  for (const i of validateDocument(doc)) if (i.severity === "error") out.set(i.nodeId ?? "", (out.get(i.nodeId ?? "") ?? 0) + 1);
  return out;
}

/** All operations or nothing. The input document is never mutated. */
export function applyEditOps(doc: FlowDocument, refs: EditRefs, ops: EditOp[], direction: LayoutDirection = "TB"): EditOutcome {
  const bad: EditOutcome = { ok: false, message: STALE };
  if (!ops.length) return bad;
  let nodes = [...doc.nodes], edges = [...doc.edges];
  const ids = new Map(refs.nodes), handles = new Map<string, string>(); // handles of new buttons: "n1|b1"
  const changes: EditChange[] = [];
  const find = (ref: string) => nodes.find(n => n.id === ids.get(ref));
  const portId = (ref: string, handle: string) => handles.get(ref + "|" + handle) ?? refs.handles.get(handle) ?? handle;
  const name = (id: string | undefined) => nodes.find(n => n.id === id)?.data.title ?? "";
  const portLabel = (n: FlowNode, id: string) => ports(n).find(p => p.id === id)?.label ?? "";
  const link = (from: FlowNode, handle: string, target: string): FlowEdge => {
    const edge = edgeFor({ source: from.id, sourceHandle: handle, target, targetHandle: "in" }, portLabel(from, handle));
    edges = [...edges.filter(e => !(e.source === from.id && (e.sourceHandle ?? "next") === handle)), edge];
    return edge;
  };
  const targetOf = (source: string, handle: string) => edges.find(e => e.source === source && (e.sourceHandle ?? "next") === handle)?.target;

  for (const op of ops) {
    if (op.op === "update") {
      const node = find(op.ref);
      if (!node) return bad;
      const patch: { title?: string; text?: string } = {};
      for (const field of ["title", "text"] as const) {
        const value = op[field];
        if (value === undefined || value === node.data[field]) continue;
        patch[field] = value;
        changes.push({ type: "update", step: node.data.title, field, before: String(node.data[field] ?? ""), after: value });
      }
      if (Object.keys(patch).length) nodes = nodes.map(n => n === node ? { ...n, data: { ...n.data, ...patch } } : n);
    } else if (op.op === "insert") {
      const from = find(op.after.ref);
      if (!from || ids.has(op.id)) return bad;
      const port = portId(op.after.ref, op.after.handle);
      if (!ports(from).some(p => p.id === port)) return bad;
      const options: Choice[] = (op.options ?? []).map(label => ({ id: uuid(), label, buttonType: "button", action: "step" }));
      const node = makeNode(op.kind, from.position, { title: op.title, text: op.text, platform: from.data.platform, options,
        ...(op.input ? { inputMode: op.input, inputField: op.field ?? "response" } : {}) });
      const size = cardSize(from);
      const preferred = direction === "LR" ? { x: from.position.x + size.width + 90, y: from.position.y }
        : { x: from.position.x, y: from.position.y + size.height + 90 };
      node.position = findOpenPosition(nodes, node, preferred);
      nodes = [...nodes, node];
      ids.set(op.id, node.id);
      options.forEach((o, i) => handles.set(op.id + "|b" + (i + 1), o.id));
      const next = targetOf(from.id, port);
      const label = portLabel(from, port);
      link(from, port, node.id);
      if (next) for (const p of ports(node)) link(node, p.id, next);
      changes.push({ type: "add", title: op.title, text: op.text, options: op.options ?? [], after: from.data.title, port: label });
      if (next) changes.push({ type: "link", from: op.title, port: "", to: name(next), was: "" });
    } else if (op.op === "connect") {
      const from = find(op.from), to = find(op.to);
      if (!from || !to || from === to || to.data.kind === "trigger") return bad;
      const port = portId(op.from, op.handle);
      if (!ports(from).some(p => p.id === port)) return bad;
      const was = targetOf(from.id, port);
      if (was === to.id) continue;
      link(from, port, to.id);
      changes.push({ type: "link", from: from.data.title, port: portLabel(from, port), to: to.data.title, was: name(was) });
    } else return bad;
  }
  if (!changes.length) return bad;
  if (nodes.length > 100 || edges.length > 250) return { ok: false, message: "التعديل يتجاوز الحد الأقصى لحجم التدفق." };
  const next: FlowDocument = { ...doc, nodes, edges };
  const before = errorCounts(doc);
  for (const [key, count] of errorCounts(next)) if (count > (before.get(key) ?? 0)) return { ok: false, message: EDIT_ADDS_ERRORS };
  return { ok: true, doc: next, changes };
}
