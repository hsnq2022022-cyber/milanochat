/**
 * MCP tools. Arguments come from an external AI client and are UNTRUSTED: drafts are built and edited
 * with the same validators as the in-app AI builder. No tool publishes, activates or deletes.
 */
import { buildEditContext, applyEditOps } from "../../../src/flow/aiEditApply.ts";
import { importFlow } from "../../../src/flow/model.ts";
import { EDIT_OPS_MAX, parseEdit, parseEditContext } from "../generate-flow/edit.ts";
import { SCHEMA_DESCRIPTION, validateLlmFlow } from "../generate-flow/schema.ts";
import { toFrontendDocument } from "../generate-flow/convert.ts";
import { formatFlowValidationReason } from "../../../src/flow/validationMessages.ts";
import type { Store } from "./store.ts";
export type { Store };

export const MAX_DRAFTS = 30; // same cap as the editor's cloud drafts
const object = (properties: Record<string, unknown>, required: string[] = []) =>
  ({ type: "object", properties, required, additionalProperties: false });
const read = { readOnlyHint: true, destructiveHint: false };
const write = { readOnlyHint: false, destructiveHint: false };

export const TOOLS = [
  { name: "get_account", description: "Business name, remaining credits and whether the account is active.",
    inputSchema: object({}), annotations: read },
  { name: "list_flows", description: "The account's cloud drafts and which flows are live. Flows kept only in the browser are not visible.",
    inputSchema: object({}), annotations: read },
  { name: "get_flow", description: "One cloud draft as steps (s1..), outputs and links, plus its revision. Call before edit_flow_draft.",
    inputSchema: object({ flow_key: { type: "string" } }, ["flow_key"]), annotations: read },
  { name: "get_stats", description: "Counts of flow runs, delivered messages, comments and comment replies over the last N days (default 7).",
    inputSchema: object({ days: { type: "integer", minimum: 1, maximum: 90 } }), annotations: read },
  { name: "create_flow_draft", description: "Create a NEW cloud draft. It is never published or activated; the owner reviews it in the app." + SCHEMA_DESCRIPTION,
    inputSchema: object({ name: { type: "string", maxLength: 100 }, nodes: { type: "array" }, edges: { type: "array" } }, ["name", "nodes", "edges"]),
    annotations: write },
  { name: "edit_flow_draft", description: "Change an existing cloud draft (not the live version). Pass the revision from get_flow and up to " +
      EDIT_OPS_MAX + " operations: {op:'update',ref,title?,text?} | {op:'insert',id:'n1',kind:'message'|'question',title,text," +
      "after:{ref,handle},options?:[button labels] or input:'text'|'email'|'phone' with field} | {op:'connect',from,handle,to}. " +
      "Steps cannot be deleted. Do not change fields marked lockTitle/lockText.",
    inputSchema: object({ flow_key: { type: "string" }, revision: { type: "integer" }, operations: { type: "array", maxItems: EDIT_OPS_MAX } },
      ["flow_key", "revision", "operations"]), annotations: write },
  { name: "rename_flow_draft", description: "Rename a cloud draft while preserving its flow_key. Does not publish or change the live version.",
    inputSchema: object({ flow_key: { type: "string" }, name: { type: "string", maxLength: 100 } }, ["flow_key", "name"]),
    annotations: write },
] as const;

class ToolError extends Error {}
const fail = (message: string): never => { throw new ToolError(message); };
const flowKeyOf = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 128 ? v : fail("flow_key is required");

async function loadDraft(store: Store, key: unknown) {
  const row = await store.draft(flowKeyOf(key)) ?? fail("No cloud draft with this flow_key");
  const doc = importFlow(row.document) ?? fail("This draft cannot be read");
  const built = buildEditContext(doc) ?? fail("This flow is too large for this tool");
  return { row, doc, built };
}

async function run(name: string, args: Record<string, unknown>, store: Store): Promise<unknown> {
  switch (name) {
    case "get_account": return await store.account();
    case "list_flows": {
      const [drafts, live] = await Promise.all([store.drafts(), store.liveFlows()]);
      const nameByKey = new Map(drafts.map(d => [d.flow_key, d.name]));
      const liveWithNames = live.map(f => ({ ...f, name: nameByKey.get(f.flow_key) ?? null }));
      return { drafts, live: liveWithNames };
    }
    case "get_flow": {
      const { row, built } = await loadDraft(store, args.flow_key);
      return { flow_key: row.flow_key, name: row.name, revision: row.draft_revision, ...built.context };
    }
    case "get_stats": {
      const days = args.days === undefined ? 7 : args.days;
      if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 90) fail("days must be 1..90");
      return { days, ...await store.stats(new Date(Date.now() - (days as number) * 86_400_000).toISOString()) };
    }
    case "create_flow_draft": {
      const title = typeof args.name === "string" ? args.name.replace(/[\u0000-\u001F\u007F]/g, "").trim() : "";
      if (!title || title.length > 100) fail("name must be 1..100 characters");
      const checked = validateLlmFlow({ nodes: args.nodes, edges: args.edges });
      if (!checked.ok) return fail("Invalid flow: " + formatFlowValidationReason(checked.reason, "en") + " (" + formatFlowValidationReason(checked.reason, "ar") + ")");
      const made = toFrontendDocument(checked.flow);
      if (!made.ok) return fail("Invalid flow: " + made.reason);
      if ((await store.drafts()).length >= MAX_DRAFTS) fail("Draft limit reached (" + MAX_DRAFTS + ")");
      const flow_key = "mcp_" + crypto.randomUUID();
      await store.insertDraft(flow_key, title, { version: 3, name: title, ...made.document });
      return { flow_key, revision: 1, note: "Saved as a cloud draft, not published. Restore it from cloud drafts in the app to review." };
    }
    case "edit_flow_draft": {
      const { row, doc, built } = await loadDraft(store, args.flow_key);
      if (args.revision !== row.draft_revision) fail("The draft changed. Call get_flow again.");
      const context = parseEditContext(built.context) ?? fail("This flow is too large for this tool");
      const proposal = JSON.stringify({ ops: args.operations, summary: "MCP edit" });
      // The text is written by the owner's assistant, so it counts as the instruction itself.
      const parsed = parseEdit(proposal, context, JSON.stringify(args.operations ?? null));
      if (!parsed || !parsed.ops.length) return fail("Operations are invalid for this flow (check refs, handles, locked fields, unreachable steps)");
      const out = applyEditOps(doc, built.refs, parsed.ops);
      if (!out.ok) return fail("The change was refused: it does not fit this flow or adds errors");
      if (!await store.updateDraft(row.flow_key, row.draft_revision, out.doc)) fail("The draft changed. Call get_flow again.");
      return { flow_key: row.flow_key, revision: row.draft_revision + 1, changes: out.changes, note: "Draft only; the live flow is unchanged." };
    }
    case "rename_flow_draft": {
      const key = flowKeyOf(args.flow_key);
      const title = typeof args.name === "string" ? args.name.replace(/[\u0000-\u001F\u007F]/g, "").trim() : "";
      if (!title || title.length > 100) fail("name must be 1..100 characters");
      const ok = await store.renameDraft(key, title);
      if (!ok) fail("No cloud draft with this flow_key");
      return { flow_key: key, name: title, note: "Draft renamed; flow_key preserved." };
    }
    default: return fail("Unknown tool");
  }
}

export async function callTool(name: string, args: Record<string, unknown>, store: Store) {
  try {
    return { content: [{ type: "text", text: JSON.stringify(await run(name, args, store)) }] };
  } catch (e) {
    // Database details never leave the server.
    const text = e instanceof ToolError ? e.message : "Service unavailable, try again";
    return { isError: true, content: [{ type: "text", text }] };
  }
}
