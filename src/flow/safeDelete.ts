/**
 * Safe step deletion for DRAFT flows only.
 *
 * Rewires incoming edges to the deleted step's single outgoing target when
 * possible, and refuses deletion if it would:
 *  - delete the trigger step,
 *  - break a `goto` reference targeting this step,
 *  - leave a previously reachable step unreachable (orphan),
 *  - leave the flow with no valid path from the trigger.
 */
import { canConnect, edgeFor, outputs, type FlowDocument, type FlowEdge, type FlowNode } from "./model.ts";

export type SafeDeleteFailureReason =
  | "not_found"
  | "cannot_delete_trigger"
  | "referenced_by_goto"
  | "ambiguous_outgoing"
  | "breaks_reachability"
  | "no_valid_path";

export type SafeDeleteResult =
  | { ok: true; doc: FlowDocument; rewiredCount: number }
  | { ok: false; reason: SafeDeleteFailureReason; message: { ar: string; en: string } };

const MESSAGES: Record<SafeDeleteFailureReason, { ar: string; en: string }> = {
  not_found: {
    ar: "الخطوة المطلوب حذفها غير موجودة في المسودة.",
    en: "The step to delete does not exist in this draft.",
  },
  cannot_delete_trigger: {
    ar: "لا يمكن حذف خطوة البداية (Trigger).",
    en: "The start (trigger) step cannot be deleted.",
  },
  referenced_by_goto: {
    ar: "لا يمكن حذف هذه الخطوة لأن هناك خطوة انتقال (GoTo) تشير إليها.",
    en: "Cannot delete this step because a GoTo step points to it.",
  },
  ambiguous_outgoing: {
    ar: "لا يمكن إعادة توصيل هذه الخطوة تلقائياً لأن لها أكثر من مخرج. عدّل الروابط يدوياً أولاً.",
    en: "Cannot auto-rewire a step with multiple outgoing branches. Reconnect them manually first.",
  },
  breaks_reachability: {
    ar: "حذف هذه الخطوة سيترك خطوات أخرى معلّقة وغير قابلة للوصول.",
    en: "Deleting this step would leave other steps unreachable.",
  },
  no_valid_path: {
    ar: "حذف هذه الخطوة سيترك التدفق بلا مسار صالح من البداية.",
    en: "Deleting this step would leave the flow without a valid path from the start.",
  },
};

function reachableFromTrigger(nodes: FlowNode[], edges: FlowEdge[]): Set<string> {
  const trigger = nodes.find(n => n.data.kind === "trigger");
  const visited = new Set<string>();
  if (!trigger) return visited;
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    const list = adj.get(e.source) ?? [];
    list.push(e.target);
    adj.set(e.source, list);
  }
  const stack = [trigger.id];
  while (stack.length) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const next of adj.get(id) ?? []) stack.push(next);
  }
  return visited;
}

export function safeDeleteNode(doc: FlowDocument, nodeId: string): SafeDeleteResult {
  const node = doc.nodes.find(n => n.id === nodeId);
  if (!node) return { ok: false, reason: "not_found", message: MESSAGES.not_found };
  if (node.data.kind === "trigger") {
    return { ok: false, reason: "cannot_delete_trigger", message: MESSAGES.cannot_delete_trigger };
  }

  const gotoRef = doc.nodes.some(n => n.id !== nodeId && n.data.kind === "goto" && n.data.gotoNode === nodeId);
  if (gotoRef) {
    return { ok: false, reason: "referenced_by_goto", message: MESSAGES.referenced_by_goto };
  }

  const incoming = doc.edges.filter(e => e.target === nodeId);
  const outgoing = doc.edges.filter(e => e.source === nodeId);

  if (outgoing.length > 1 && incoming.length > 0) {
    return { ok: false, reason: "ambiguous_outgoing", message: MESSAGES.ambiguous_outgoing };
  }

  const beforeReachable = reachableFromTrigger(doc.nodes, doc.edges);
  const remainingNodes = doc.nodes.filter(n => n.id !== nodeId);
  const baseEdges = doc.edges.filter(e => e.source !== nodeId && e.target !== nodeId);

  let nextEdges = [...baseEdges];
  let rewiredCount = 0;

  if (outgoing.length === 1 && incoming.length > 0) {
    const target = outgoing[0].target;
    const targetHandle = outgoing[0].targetHandle || "in";
    for (const inc of incoming) {
      const candidate = {
        source: inc.source,
        sourceHandle: inc.sourceHandle || "next",
        target,
        targetHandle,
      };
      const draftDoc: FlowDocument = { ...doc, nodes: remainingNodes, edges: nextEdges };
      if (!canConnect(candidate, draftDoc)) {
        return { ok: false, reason: "no_valid_path", message: MESSAGES.no_valid_path };
      }
      const src = remainingNodes.find(n => n.id === inc.source)!;
      const label = outputs(src).find(p => p.id === candidate.sourceHandle)?.label ?? "";
      nextEdges.push(edgeFor(candidate, label));
      rewiredCount++;
    }
  }

  const afterReachable = reachableFromTrigger(remainingNodes, nextEdges);

  // Every previously reachable surviving node must stay reachable.
  for (const n of remainingNodes) {
    if (beforeReachable.has(n.id) && !afterReachable.has(n.id)) {
      return { ok: false, reason: "breaks_reachability", message: MESSAGES.breaks_reachability };
    }
  }

  // Trigger must still have at least one valid path if there are other nodes left.
  if (remainingNodes.length > 1 && afterReachable.size < 2) {
    return { ok: false, reason: "no_valid_path", message: MESSAGES.no_valid_path };
  }

  return {
    ok: true,
    doc: { ...doc, nodes: remainingNodes, edges: nextEdges },
    rewiredCount,
  };
}
