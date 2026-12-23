import { test } from "node:test";
import assert from "node:assert/strict";
import { makeNode, edgeFor, validateDocument } from "./model.ts";
import type { FlowDocument } from "./model.ts";
import { composePrompt } from "./aiPromptCompose.ts";
import { connectOptionToOrphan, explainIssue, explainPrompt, issueFix, issueKind, issueText, removeDanglingEdges } from "./issueActions.ts";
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

test("a supported image card question (one image, <= 3 buttons, text <= 80) is NOT an issue and offers no split", () => {
  const doc = richDoc();
  assert.equal(richIssue(doc), undefined);
  assert.equal(validateForRuntime(doc).some(i => i.severity === "error"), false);
  // Planner agrees: one question effect carrying the image.
  const plan = planRuntimeTransition(doc, createRuntimeState(doc, "flow", 1), { eventKey: "e1", nowMs: 1793200000000, seed: 1 });
  assert.equal(plan.error, undefined);
  assert.deepEqual(plan.effects.map(e => e.kind), ["question"]);
  assert.equal((plan.effects[0] as { imageUrl?: string }).imageUrl, IMG);
});

test("an unsupported image question is an error naming the step, with its specific reason", () => {
  const doc = richDoc();
  const mod = (data: object): FlowDocument => ({ ...doc, nodes: doc.nodes.map(n => n.data.kind === "question" ? { ...n, data: { ...n.data, ...data } } : n) });
  const four = mod({ options: [...doc.nodes[1].data.options, { id: "d", label: "د" }] });
  const issue = richIssue(four)!;
  assert.ok(issue);
  assert.equal(issue.severity, "error");
  assert.match(issue.message, /لا يمكن إرسال صورة داخل سؤال.*3 أزرار.*الخيارات/);
  assert.equal(issueKind(issue), "rich_question");
  assert.match(issueText(issue, four, "en"), /cannot be sent as a card.*الخيارات/);
  assert.ok(issueFix(issue, four), "split fix offered for an unsupported shape");
  for (const bad of [
    mod({ contentBlocks: [], image: IMG }),
    mod({ inputMode: "text", inputField: "x" }),
    mod({ contentBlocks: [{ id: "i1", type: "image", url: IMG }, { id: "i2", type: "image", url: IMG }] }),
    mod({ contentBlocks: [{ id: "t", type: "text", text: "x" }, { id: "i1", type: "image", url: IMG }] }),
    mod({ text: "x".repeat(81) }),
  ]) assert.ok(richIssue(bad));
  const plain = mod({ contentBlocks: [] });
  assert.equal(richIssue(plain), undefined);
});

test("fix moves the image into a message before the question and the planner accepts it", () => {
  // Four buttons: not representable as one card, so the split fix applies.
  const base = richDoc();
  const qb = base.nodes.find(n => n.data.kind === "question")!;
  const endD = makeNode("message", { x: 300, y: 600 }, { title: "نتيجة d", text: "تم d" });
  const doc: FlowDocument = { ...base,
    nodes: [...base.nodes.map(n => n.data.kind === "question" ? { ...n, data: { ...n.data, options: [...n.data.options, { id: "d", label: "د" }] } } : n), endD],
    edges: [...base.edges, edgeFor({ source: qb.id, sourceHandle: "d", target: endD.id, targetHandle: "in" })] };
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
  assert.equal(q2.data.options.length, 4);
  assert.equal(fixed.edges.some(e => e.target === q.id && e.source !== msg.id), false);
  assert.ok(fixed.edges.some(e => e.source === t.id && e.target === msg.id));
  assert.equal(fixed.edges.filter(e => e.source === msg.id).length, 1);
  assert.ok(fixed.edges.some(e => e.source === msg.id && e.target === q.id && e.sourceHandle === "next"));
  assert.equal(fixed.edges.filter(e => e.source === q.id).length, 4);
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

test("explainIssue: free deterministic explanation with what / where / how", () => {
  const doc = base();
  const issue = { message: "العقدة بلا مخرج — ترحيب", nodeId: doc.nodes[1].id, severity: "error" as const };
  const ex = explainIssue(issue, doc, "ar");
  assert.match(ex.what, /مخرج/);
  assert.match(ex.where, /ترحيب/);
  assert.ok(ex.how.length > 10);
  const unsupported = explainIssue({ message: "x", nodeId: doc.nodes[1].id, severity: "error" as const,
    code: "FLOW_RUNTIME_UNSUPPORTED:inbound_message_condition" }, doc, "ar");
  assert.ok(unsupported.what.length > 5);
  const wholeFlow = explainIssue({ message: "نهاية ضمنية", severity: "warning" as const }, doc, "ar");
  assert.match(wholeFlow.where, /التدفق كله/);
  assert.match(explainIssue(issue, doc, "en").what, /no way out/);
});

test("composePrompt completes the description from guided choices", () => {
  assert.equal(composePrompt({}, "  أهلاً  "), "التفاصيل: أهلاً");
  assert.equal(composePrompt({ channel: "instagram", goal: "حجز موعد", buttons: "مع أزرار اختيار للعميل" }, ""),
    "القناة: Instagram\nالهدف: حجز موعد\nمع أزرار اختيار للعميل");
  assert.equal(composePrompt({ channel: "" }, ""), "");
});

test("applyFixPatch changes only title/text of one step and refuses a patch that adds errors", async () => {
  const { applyFixPatch } = await import("./aiFixApply.ts");
  const doc = base();
  const id = doc.nodes[1].id;
  const out = applyFixPatch(doc, id, { text: "أهلاً بك" })!;
  assert.equal(out.nodes[1].data.text, "أهلاً بك");
  assert.equal(out.nodes[1].data.title, doc.nodes[1].data.title);
  assert.deepEqual(out.edges, doc.edges);
  assert.equal(doc.nodes[1].data.text, "أهلا");           // original untouched
  assert.equal(applyFixPatch(doc, id, {}), null);
  assert.equal(applyFixPatch(doc, "missing", { text: "x" }), null);
  assert.equal(applyFixPatch(doc, id, { text: "" }), null);  // would make the message empty: new error
});

test("applyEditOps inserts a step between two steps, keeps others identical and refuses stale refs", async () => {
  const { applyEditOps, buildEditContext } = await import("./aiEditApply.ts");
  const { makeNode, edgeFor } = await import("./model.ts");
  const start = makeNode("trigger", { x: 0, y: 0 }, { title: "بداية", keywords: "hi" });
  const hello = makeNode("message", { x: 0, y: 200 }, { title: "الترحيب", text: "أهلاً" });
  const bye = makeNode("end", { x: 0, y: 400 }, { title: "النهاية" });
  const link = (a: string, b: string) => edgeFor({ source: a, sourceHandle: "next", target: b, targetHandle: "in" }, "");
  const doc = { version: 3 as const, name: "f", nodes: [start, hello, bye], edges: [link(start.id, hello.id), link(hello.id, bye.id)] };
  const built = buildEditContext(doc)!;
  const out = applyEditOps(doc, built.refs, [{ op: "insert", id: "n1", kind: "question", title: "الميزانية", text: "كم ميزانيتك؟",
    input: "text", field: "budget", after: { ref: "s2", handle: "next" } }]);
  assert.ok(out.ok);
  const added = out.doc.nodes[3];
  assert.equal(out.doc.nodes[0], start);
  assert.equal(out.doc.nodes[1], hello);
  assert.ok(out.doc.edges.some(e => e.source === hello.id && e.target === added.id));
  assert.ok(out.doc.edges.some(e => e.source === added.id && e.target === bye.id));
  assert.equal(doc.nodes.length, 3); // input untouched
  assert.equal(applyEditOps(doc, built.refs, [{ op: "update", ref: "s9", text: "x" }]).ok, false);
});
