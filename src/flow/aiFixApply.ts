import { validateDocument } from "./model.ts";
import type { FlowDocument } from "./model.ts";

/** Pure part of "fix it for me" (no network imports, so node tests can load it). */
export type FixPatch = { title?: string; text?: string };

/**
 * New document with the patch applied to ONE step, or null when it must not be applied:
 * empty patch, unknown step, or it would add validation errors. Only title/text can change.
 */
export function applyFixPatch(doc: FlowDocument, nodeId: string, patch: FixPatch): FlowDocument | null {
  if (patch.title === undefined && patch.text === undefined) return null;
  if (!doc.nodes.some(n => n.id === nodeId)) return null;
  const next: FlowDocument = { ...doc, nodes: doc.nodes.map(n => n.id !== nodeId ? n : { ...n, data: {
    ...n.data, ...(patch.title !== undefined ? { title: patch.title } : {}), ...(patch.text !== undefined ? { text: patch.text } : {}) } }) };
  const errors = (d: FlowDocument) => validateDocument(d).filter(i => i.severity === "error").length;
  return errors(next) > errors(doc) ? null : next;
}
