import { test } from "node:test";
import assert from "node:assert/strict";
import { validateLlmFlow, SYSTEM_PROMPT } from "../supabase/functions/generate-flow/schema.ts";
import { toFrontendDocument } from "../supabase/functions/generate-flow/convert.ts";
import { validateDocument, makeNode, edgeFor } from "../src/flow/model.ts";
import { buildBookingTemplate, BOOKING_CLOSING_MESSAGE_AR, FLOW_TEMPLATES } from "../src/flow/templates.ts";
import { safeDeleteNode } from "../src/flow/safeDelete.ts";
import { DEFAULT_MODEL, geminiModel } from "../supabase/functions/generate-flow/gemini.ts";
import { APPROVED_ORIGIN, handleGenerateFlow, type Deps as GenerateFlowDeps } from "../supabase/functions/generate-flow/handler.ts";
import type { CreditPort } from "../supabase/functions/generate-flow/credits.ts";

/* ── Phase 2: notify_staff, transfer_to_agent, tag ── */

test("Phase 2: schema prompt includes notify_staff, transfer_to_agent, and tag", () => {
  for (const kind of ["notify_staff", "transfer_to_agent", "tag"]) {
    assert.ok(SYSTEM_PROMPT.includes(kind), `SYSTEM_PROMPT missing ${kind}`);
  }
});

test("Phase 2: booking flow with tag, notify_staff, transfer_to_agent validates and converts cleanly", () => {
  const raw = {
    nodes: [
      { id: "t", type: "trigger", data: { channel: "instagram" } },
      { id: "q", type: "question", data: { text: "اختر", options: [{ id: "book", label: "حجز" }, { id: "help", label: "مساعدة" }] } },
      { id: "tg", type: "tag", data: { tag: "booking_requested" } },
      { id: "nf", type: "notify_staff", data: { message: "طلب حجز جديد" } },
      { id: "ho", type: "transfer_to_agent", data: { reason: "مساعدة بشرية" } },
      { id: "m", type: "message", data: { text: "استلمنا طلب الحجز وسيؤكده الموظف" } },
      { id: "e", type: "end" },
    ],
    edges: [
      { source: "t", target: "q", sourceHandle: "next" },
      { source: "q", target: "tg", sourceHandle: "book" },
      { source: "q", target: "ho", sourceHandle: "help" },
      { source: "tg", target: "nf", sourceHandle: "next" },
      { source: "nf", target: "m", sourceHandle: "next" },
      { source: "m", target: "e", sourceHandle: "next" },
    ],
  };
  const checked = validateLlmFlow(raw);
  assert.ok(checked.ok);
  const converted = toFrontendDocument(checked.flow);
  assert.ok(converted.ok);
  const actionNodes = converted.document.nodes.filter(n => n.data.kind === "action");
  const actions = actionNodes.map(n => n.data.actionType);
  assert.ok(actions.includes("tag"));
  assert.ok(actions.includes("notify"));
  assert.ok(actions.includes("handoff"));
  const handoff = actionNodes.find(n => n.data.actionType === "handoff");
  assert.equal(handoff?.data.actionValue, "");
  assert.equal(converted.document.edges.filter(e => e.source === handoff?.id).length, 0);
});

/* ── Phase 3: Template Gallery (Booking) ── */

test("Phase 3: booking template builds a valid flow with tag, notify, and exact non-auto-confirm message", () => {
  assert.ok(FLOW_TEMPLATES.some(t => t.id === "booking-request"));
  const doc = buildBookingTemplate("whatsapp");
  const errors = validateDocument(doc).filter(i => i.severity === "error");
  assert.equal(errors.length, 0, JSON.stringify(errors));
  assert.equal(doc.nodes.find(n => n.data.kind === "trigger")?.data.platform, "whatsapp");
  assert.ok(doc.nodes.some(n => n.data.kind === "action" && n.data.actionType === "tag"));
  assert.ok(doc.nodes.some(n => n.data.kind === "action" && n.data.actionType === "notify"));
  const closing = doc.nodes.find(n => n.data.kind === "message");
  assert.equal(closing?.data.text, BOOKING_CLOSING_MESSAGE_AR);
  assert.ok(!closing?.data.text.includes("تم الحجز"));
});

/* ── Phase 4: Safe Step Deletion ── */

test("Phase 4: safeDeleteNode rewires single middle step and refuses deleting trigger or goto target", () => {
  const t = makeNode("trigger", { x: 0, y: 0 }, { platform: "instagram", triggerMode: "message" });
  const m1 = makeNode("message", { x: 0, y: 100 }, { text: "أول" });
  const m2 = makeNode("message", { x: 0, y: 200 }, { text: "ثاني" });
  const e = makeNode("end", { x: 0, y: 300 });
  const doc = {
    version: 3 as const,
    name: "اختبار",
    nodes: [t, m1, m2, e],
    edges: [
      edgeFor({ source: t.id, sourceHandle: "next", target: m1.id, targetHandle: "in" }),
      edgeFor({ source: m1.id, sourceHandle: "next", target: m2.id, targetHandle: "in" }),
      edgeFor({ source: m2.id, sourceHandle: "next", target: e.id, targetHandle: "in" }),
    ],
  };

  // Refuse trigger delete
  const delTrigger = safeDeleteNode(doc, t.id);
  assert.equal(delTrigger.ok, false);
  if (!delTrigger.ok) assert.equal(delTrigger.reason, "cannot_delete_trigger");

  // Rewire middle node safely
  const delMid = safeDeleteNode(doc, m1.id);
  assert.equal(delMid.ok, true);
  if (delMid.ok) {
    assert.equal(delMid.rewiredCount, 1);
    assert.equal(delMid.doc.nodes.length, 3);
    assert.ok(delMid.doc.edges.some(edge => edge.source === t.id && edge.target === m2.id));
  }

  // Refuse deleting a node referenced by goto
  const g = makeNode("goto", { x: 0, y: 250 }, { gotoNode: m2.id });
  const withGoto = { ...doc, nodes: [...doc.nodes, g] };
  const delGotoTarget = safeDeleteNode(withGoto, m2.id);
  assert.equal(delGotoTarget.ok, false);
  if (!delGotoTarget.ok) assert.equal(delGotoTarget.reason, "referenced_by_goto");
});

/* ── Phase 5: Official generate-flow Gemini path (Option A) ── */

const T = "11111111-1111-4111-8111-111111111111";
const OTHER_T = "22222222-2222-4222-8222-222222222222";
const REQ_ID = "44444444-4444-4444-8444-444444444444";

const makeGenerateReq = (body: unknown) =>
  new Request("https://example.supabase.co/functions/v1/generate-flow", {
    method: "POST",
    headers: {
      origin: APPROVED_ORIGIN,
      authorization: "Bearer valid-jwt-token-placeholder",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

const makeCredits = (log: string[]): CreditPort => ({
  reserve: async () => { log.push("reserve"); return { status: "reserved" }; },
  commit: async () => { log.push("commit"); return { status: "committed" }; },
  release: async () => { log.push("release"); return { status: "released" }; },
});

const baseGenerateDeps = (log: string[], over: Partial<GenerateFlowDeps> = {}): GenerateFlowDeps => ({
  env: (k) => (k === "FLOW_AI_BUILDER_ENABLED" ? "true" : ""),
  authUser: async () => ({ id: "user-1" }),
  tenantForUser: async () => ({ id: T }),
  limiter: { hit: async () => ({ allowed: true, retryAfter: 0, source: "db" }) },
  credits: makeCredits(log),
  llm: async () => JSON.stringify({
    nodes: [
      { id: "t", type: "trigger", data: { channel: "instagram" } },
      { id: "nf", type: "notify_staff", data: { message: "طلب جديد" } },
      { id: "e", type: "end" },
    ],
    edges: [
      { source: "t", target: "nf", sourceHandle: "next" },
      { source: "nf", target: "e", sourceHandle: "next" },
    ],
  }),
  ...over,
});

test("Phase 5: official generate-flow model defaults strictly to gemini-2.5-flash", () => {
  assert.equal(DEFAULT_MODEL, "gemini-2.5-flash");
  assert.equal(geminiModel(undefined), "gemini-2.5-flash");
  assert.equal(geminiModel(""), "gemini-2.5-flash");
  assert.equal(geminiModel("invalid model!"), "gemini-2.5-flash");
  assert.equal(geminiModel("gemini-2.5-flash"), "gemini-2.5-flash");
});

test("Phase 5: generate-flow preserves fail-closed flag, tenant isolation, and credit reserve/commit", async () => {
  const offLog: string[] = [];
  const off = await handleGenerateFlow(makeGenerateReq({ prompt: "حجز", tenant_id: T, request_id: REQ_ID }),
    baseGenerateDeps(offLog, { env: () => "" }));
  assert.equal(off.status, 503);
  assert.equal(offLog.length, 0);

  const mismatchLog: string[] = [];
  const mismatch = await handleGenerateFlow(makeGenerateReq({ prompt: "حجز", tenant_id: OTHER_T, request_id: REQ_ID }),
    baseGenerateDeps(mismatchLog));
  assert.equal(mismatch.status, 403);
  assert.equal(mismatchLog.length, 0);

  const okLog: string[] = [];
  const ok = await handleGenerateFlow(makeGenerateReq({ prompt: "فلو حجز", tenant_id: T, request_id: REQ_ID }),
    baseGenerateDeps(okLog));
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.equal(data.ok, true);
  assert.deepEqual(okLog, ["reserve", "commit"]);
  assert.ok(data.document.nodes.some((n: { data: { kind: string; actionType?: string } }) => n.data.kind === "action" && n.data.actionType === "notify"));
});
