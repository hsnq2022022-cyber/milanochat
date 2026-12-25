/**
 * Data access for ONE tenant. The service role bypasses RLS, so every query here MUST filter by
 * this tenant id (enforced by tests/mcp.test.ts). Only drafts are ever written.
 */
export type DraftRow = { flow_key: string; name: string; document: unknown; draft_revision: number; updated_at: string };
export type Store = {
  account(): Promise<{ business_name: string | null; credits_remaining: number; is_active: boolean }>;
  drafts(): Promise<Omit<DraftRow, "document">[]>;
  liveFlows(): Promise<Array<{ flow_key: string; platform: string }>>;
  draft(flowKey: string): Promise<DraftRow | null>;
  insertDraft(flowKey: string, name: string, document: unknown): Promise<void>;
  /** false when the draft moved past `revision` (never overwrite a newer save). */
  updateDraft(flowKey: string, revision: number, document: unknown): Promise<boolean>;
  /** Rename a draft without changing its flow_key. false when no matching draft exists. */
  renameDraft(flowKey: string, name: string): Promise<boolean>;
  stats(sinceIso: string): Promise<{ flow_runs: number; messages_sent: number; comments_received: number; comment_replies_sent: number }>;
};

// deno-lint-ignore no-explicit-any
export function supabaseStore(client: any, tenantId: string): Store {
  const rows = async <T>(q: PromiseLike<{ data: T | null; error: unknown }>): Promise<T | null> => {
    const { data, error } = await q;
    if (error) throw new Error("db");
    return data;
  };
  const count = async (table: string, timeColumn: string, sinceIso: string, column?: string, value?: string) => {
    let q = client.from(table).select("tenant_id", { count: "exact", head: true }).eq("tenant_id", tenantId).gte(timeColumn, sinceIso);
    if (column) q = q.eq(column, value);
    const { count: n, error } = await q;
    if (error) throw new Error("db");
    return Number(n ?? 0);
  };
  const drafts = () => client.from("automation_flow_drafts");
  return {
    async account() {
      const row = await rows<Awaited<ReturnType<Store["account"]>>>(client.from("tenants")
        .select("business_name,credits_remaining,is_active").eq("id", tenantId).maybeSingle());
      if (!row) throw new Error("db");
      return row;
    },
    async drafts() {
      return await rows<Omit<DraftRow, "document">[]>(drafts().select("flow_key,name,draft_revision,updated_at")
        .eq("tenant_id", tenantId).order("updated_at", { ascending: false }).limit(100)) ?? [];
    },
    async liveFlows() {
      return await rows<Array<{ flow_key: string; platform: string }>>(client.from("automation_flow_activations")
        .select("flow_key,platform").eq("tenant_id", tenantId).eq("is_active", true).limit(100)) ?? [];
    },
    draft: (flowKey) => rows<DraftRow>(drafts().select("flow_key,name,document,draft_revision,updated_at")
      .eq("tenant_id", tenantId).eq("flow_key", flowKey).maybeSingle()),
    async insertDraft(flowKey, name, document) {
      await rows(drafts().insert({ tenant_id: tenantId, flow_key: flowKey, name, document }));
    },
    async updateDraft(flowKey, revision, document) {
      const row = await rows(drafts().update({ document, draft_revision: revision + 1, updated_at: new Date().toISOString() })
        .eq("tenant_id", tenantId).eq("flow_key", flowKey).eq("draft_revision", revision).select("draft_revision").maybeSingle());
      return !!row;
    },
    async renameDraft(flowKey, name) {
      const row = await rows(drafts().update({ name, updated_at: new Date().toISOString() })
        .eq("tenant_id", tenantId).eq("flow_key", flowKey).select("flow_key").maybeSingle());
      return !!row;
    },
    async stats(since) {
      const [flow_runs, messages_sent, comments_received, comment_replies_sent] = await Promise.all([
        // a run is counted by its last activity
        count("automation_flow_runs", "updated_at", since),
        count("automation_flow_outbox", "delivered_at", since, "delivery_status", "delivered"),
        count("inbound_comments", "created_at", since),
        count("automation_comment_replies", "replied_at", since, "reply_status", "sent"),
      ]);
      return { flow_runs, messages_sent, comments_received, comment_replies_sent };
    },
  };
}
