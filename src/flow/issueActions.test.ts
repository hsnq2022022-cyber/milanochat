import { test } from "node:test";
import assert from "node:assert/strict";
import { makeNode, edgeFor, validateDocument } from "./model.ts";
import type { FlowDocument } from "./model.ts";
import { connectOptionToOrphan, explainPrompt, issueFix, issueKind, issueText, removeDanglingEdges } from "./issueActions.ts";

const base = (): FlowDocument => {
  const t = makeNode("trigger", { x: 0, y: 0 }), m = makeNode("message", { x: 0, y: 200 }, { title: "ترحيب", text: "أهلا" });
  return { version: 3, name: "x", nodes: [t, m], edges: [edgeFor({ source: t.id, sourceHandle: "next", target: m.id, targetHandle: "in" })] };
};

test("removeDanglingEdges removes only edges to missing steps and is a no-op otherwise", () => {
  const doc = base();
  assert.equal(removeDanglingEdges(doc), doc);
  const bad = { ...doc, edges: [...doc.edges, edgeFor({ source: doc.nodes[1].id, sourceHandle: "next", target: "gone", targetHandle: "in" })] };
  const issue = validateDocument(bad).find(i => issueKind(i) === "dangling_edge")!;
  assert.ok(issue);
  const fix = issueFix(issue, bad)!;
  const fixed = fix.apply(bad);
  assert.equal(fixed.edges.length, 1);
  assert.equal(validateDocument(fixed).some(i => issueKind(i) === "dangling_edge"), false);
  assert.equal(issueFix(issue, fixed), null);
});

test("an unconnected button is connected only to the single unambiguous orphan step", () => {
  const doc = base();
  const msg = { ...doc.nodes[1], data: { ...doc.nodes[1].data, options: [{ id: "b1", label: "نعم" }] } };
  const orphan = makeNode("message", { x: 0, y: 400 }, { title: "هدف", text: "ok" });
  const d1: FlowDocument = { ...doc, nodes: [doc.nodes[0], msg, orphan] };
  const issue = validateDocument(d1).find(i => issueKind(i) === "option_no_destination")!;
  assert.ok(issue);
  const fixed = issueFix(issue, d1)!.apply(d1);
  assert.ok(fixed.edges.some(e => e.source === msg.id && e.sourceHandle === "b1" && e.target === orphan.id));
  assert.equal(validateDocument(fixed).some(i => issueKind(i) === "option_no_destination"), false);
  // Ambiguous: two orphans -> no fix. No orphan -> no fix.
  const two: FlowDocument = { ...d1, nodes: [...d1.nodes, makeNode("message", { x: 0, y: 600 }, { text: "y" })] };
  assert.equal(connectOptionToOrphan(two, msg.id, "نعم"), two);
  assert.equal(issueFix(issue, two), null);
  const none: FlowDocument = { ...doc, nodes: [doc.nodes[0], msg] };
  assert.equal(connectOptionToOrphan(none, msg.id, "نعم"), none);
});

test("issues without a safe fix have none", () => {
  const doc = base();
  const empty = { ...doc, nodes: [doc.nodes[0], { ...doc.nodes[1], data: { ...doc.nodes[1].data, text: "" } }] };
  const issue = validateDocument(empty).find(i => issueKind(i) === "empty_content")!;
  assert.ok(issue);
  assert.equal(issueFix(issue, empty), null);
});

test("explain prompt carries only the code and the step title; English text for known kinds", () => {
  const doc = base();
  const issue = { message: "العقدة بلا مخرج — ترحيب", nodeId: doc.nodes[1].id, severity: "error" as const };
  const p = explainPrompt(issue, doc, "ar");
  assert.match(p, /FLOW_NO_EXIT/);
  assert.match(p, /ترحيب/);
  assert.ok(!p.includes(issue.message));
  assert.match(issueText(issue, doc, "en"), /^This step has no way out — ترحيب$/);
  assert.equal(issueText(issue, doc, "ar"), issue.message);
});
