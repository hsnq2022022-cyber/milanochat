import { test } from "node:test";
import assert from "node:assert/strict";
import { makeNode, edgeFor, validateDocument } from "./model.ts";
import type { FlowDocument } from "./model.ts";
import { connectOptionToOrphan, explainPrompt, issueFix, issueKind, issueText, removeDanglingEdges } from "./issueActions.ts";
import { validateForRuntime } from "./runtimeSupport.ts";
import { createRuntimeState, planRuntimeTransition } from "./runtimePlan.ts";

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

const IMG = "https://abcd1234.supabase.co/storage/v1/object/public/flow-media/u1/0f8c2b1e-1111-4222-8333-444455556666.webp";
const richDoc = (): FlowDocument => {
  const t = makeNode("trigger", { x: 0, y: 0 }, { triggerMode: "message" });
  const q = makeNode("question", { x: 0, y: 300 }, {
    title: "الخيارات", text: "اختار", image: "", inputMode: "buttons",
    options: [{ id: "a", label: "أ" }, { id: "b", label: "ب" }, { id: "c", label: "ج" }],
    contentBlocks: [{ id: "i1", type: "image", url: IMG }],
  });
  const ends = ["a", "b", "c"].map((p, i) => ({ p, n: makeNode("message", { x: i * 100, y: 600 }, { title: "نتيجة " + p, text: "تم " + p }) }));
  const edge = (source: string, target: string, sourceHandle = "next") => edgeFor({ source, sourceHandle, target, targetHandle: "in" });
  return { version: 3, name: "x", nodes: [t, q, ...ends.map(e => e.n)],
    edges: [edge(t.id, q.id), ...ends.map(e => edge(q.id, e.n.id, e.p))] };
};
const richIssue = (d: FlowDocument) => validateForRuntime(d).find(i => i.code === "FLOW_QUESTION_RICH");

test("a question with an image or content blocks is an error naming the step", () => {
  const doc = richDoc();
  const issue = richIssue(doc)!;
  assert.ok(issue);
  assert.equal(issue.severity, "error");
  assert.match(issue.message, /لا يمكن إرسال صورة داخل سؤال.*الخيارات/);
  assert.equal(issueKind(issue), "rich_question");
  assert.match(issueText(issue, doc, "en"), /cannot contain an image.*الخيارات/);
  const legacy = { ...doc, nodes: doc.nodes.map(n => n.data.kind === "question" ? { ...n, data: { ...n.data, contentBlocks: [], image: IMG } } : n) };
  assert.ok(richIssue(legacy));
  const plain = { ...doc, nodes: doc.nodes.map(n => n.data.kind === "question" ? { ...n, data: { ...n.data, contentBlocks: [] } } : n) };
  assert.equal(richIssue(plain), undefined);
});

test("fix moves the image into a message before the question and the planner accepts it", () => {
  const doc = richDoc();
  const q = doc.nodes.find(n => n.data.kind === "question")!, t = doc.nodes[0];
  const fixed = issueFix(richIssue(doc)!, doc)!.apply(doc);
  assert.equal(fixed.nodes.length, doc.nodes.length + 1);
  const msg = fixed.nodes.find(n => !doc.nodes.some(o => o.id === n.id))!;
  const q2 = fixed.nodes.find(n => n.id === q.id)!;
  assert.equal(msg.data.kind, "message");
  assert.match(msg.data.title, /^صورة قبل: الخيارات/);
  assert.deepEqual(msg.data.contentBlocks.map(b => b.url), [IMG]);
  assert.equal(msg.data.image, "");
  assert.ok(msg.position.y < q.position.y);
  assert.deepEqual(q2.data.contentBlocks, []);
  assert.equal(q2.data.image, "");
  assert.equal(q2.data.text, "اختار");
  assert.equal(q2.data.options.length, 3);
  assert.equal(fixed.edges.some(e => e.target === q.id && e.source !== msg.id), false);
  assert.ok(fixed.edges.some(e => e.source === t.id && e.target === msg.id));
  assert.equal(fixed.edges.filter(e => e.source === msg.id).length, 1);
  assert.ok(fixed.edges.some(e => e.source === msg.id && e.target === q.id && e.sourceHandle === "next"));
  assert.equal(fixed.edges.filter(e => e.source === q.id).length, 3);
  assert.equal(richIssue(fixed), undefined);
  assert.equal(validateForRuntime(fixed).some(i => i.severity === "error"), false);
  assert.equal(issueFix({ message: "لا يمكن إرسال صورة داخل سؤال", nodeId: q.id, severity: "error" }, fixed), null);
  // Planner: media message (text + image) first, then the question awaiting input.
  const ctx = { eventKey: "e1", nowMs: 1793200000000, seed: 1 };
  const plan = planRuntimeTransition(fixed, createRuntimeState(fixed, "flow", 1), ctx);
  assert.equal(plan.error, undefined);
  assert.equal(plan.state.status, "ready");
  const next = planRuntimeTransition(fixed, plan.state, { ...ctx, eventKey: "e2" });
  assert.equal(next.error, undefined);
  const all = [...plan.effects, ...next.effects];
  assert.deepEqual(all.map(e => e.kind), ["message", "message_image", "question"]);
  assert.equal(next.state.status, "awaiting_input");
});

test("legacy image and text blocks are moved too; text-only blocks fold into the message text", () => {
  const doc = richDoc();
  const mod = (data: object): FlowDocument => ({ ...doc, nodes: doc.nodes.map(n => n.data.kind === "question" ? { ...n, data: { ...n.data, ...data } } : n) });
  const a = mod({ image: IMG, contentBlocks: [{ id: "t", type: "text", text: "مرحبا" }] });
  const fa = issueFix(richIssue(a)!, a)!.apply(a);
  const ma = fa.nodes.find(n => !a.nodes.some(o => o.id === n.id))!;
  assert.deepEqual(ma.data.contentBlocks.map(b => b.type), ["image", "text"]);
  assert.equal(ma.data.image, "");
  const b = mod({ contentBlocks: [{ id: "t", type: "text", text: "مرحبا" }] });
  const mb = issueFix(richIssue(b)!, b)!.apply(b).nodes.at(-1)!;
  assert.equal(mb.data.text, "مرحبا");
  assert.deepEqual(mb.data.contentBlocks, []);
});
