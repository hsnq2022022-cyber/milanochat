import { test } from "node:test";
import assert from "node:assert/strict";
import { formatFlowValidationReason } from "../src/flow/validationMessages.ts";
import { callTool, type Store } from "../supabase/functions/mcp/tools.ts";
import type { DraftRow } from "../supabase/functions/mcp/store.ts";

test("node8.option0:dup formats to clear Arabic and English messages with reserved words", () => {
  const ar = formatFlowValidationReason("node8.option0:dup", "ar");
  const en = formatFlowValidationReason("node8.option0:dup", "en");
  assert.ok(!ar.includes(":dup"), "must not leak raw :dup code");
  assert.ok(!en.includes(":dup"), "must not leak raw :dup code");
  assert.ok(ar.includes("الخطوة 9") && ar.includes("الخيار 1"));
  assert.ok(en.includes("Step 9") && en.includes("button 1"));
  for (const kw of ["yes", "no", "next", "true", "false", "in", "valid", "invalid", "success", "error"]) {
    assert.ok(ar.includes(kw), `missing reserved keyword ${kw} in Arabic`);
    assert.ok(en.includes(kw), `missing reserved keyword ${kw} in English`);
  }
});

test("other structural validation reasons format cleanly", () => {
  assert.match(formatFlowValidationReason("nodes:duplicate_id", "ar"), /مُعرّف/);
  assert.match(formatFlowValidationReason("edge0:dangling", "en"), /missing step/);
  assert.match(formatFlowValidationReason("graph:unreachable", "ar"), /الوصول/);
});

test("MCP list_flows attaches display name to live flows and rename_flow_draft preserves flow_key", async () => {
  const rows = new Map<string, DraftRow>([
    ["flow_booking", { flow_key: "flow_booking", name: "حجز مواعيد", document: {}, draft_revision: 1, updated_at: "2026-01-01T00:00:00Z" }],
  ]);
  const store: Store = {
    account: async () => ({ business_name: "عيادة", credits_remaining: 10, is_active: true }),
    drafts: async () => [...rows.values()].map(({ document: _d, ...r }) => r),
    liveFlows: async () => [{ flow_key: "flow_booking", platform: "instagram" }],
    draft: async (k) => rows.get(k) ?? null,
    insertDraft: async () => {},
    updateDraft: async () => false,
    renameDraft: async (k, name) => {
      const r = rows.get(k);
      if (!r) return false;
      rows.set(k, { ...r, name });
      return true;
    },
    stats: async () => ({ flow_runs: 0, messages_sent: 0, comments_received: 0, comment_replies_sent: 0 }),
  };

  const listed = JSON.parse((await callTool("list_flows", {}, store)).content[0].text);
  assert.equal(listed.live[0].flow_key, "flow_booking");
  assert.equal(listed.live[0].name, "حجز مواعيد");

  const renamed = JSON.parse((await callTool("rename_flow_draft", { flow_key: "flow_booking", name: "حجز العيادة الجديد" }, store)).content[0].text);
  assert.equal(renamed.flow_key, "flow_booking");
  assert.equal(renamed.name, "حجز العيادة الجديد");
  assert.equal(rows.get("flow_booking")!.name, "حجز العيادة الجديد");
});
