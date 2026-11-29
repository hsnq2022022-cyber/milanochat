-- Extracted from production 2026-11-29 (project nmhefwvhoholcjrbbila, read-only catalog SELECT)
-- NOT present in supabase/migrations/ as a CREATE TABLE of this exact shape (see Drift line)
-- Drift: partial. Repo shape in proposals/automation_flow_runtime.review.sql and installed-flow-runtime.sql. Exact diff computed by ci_drift.mjs.
-- Live state: RLS enabled, NOT forced, 0 policies; ACL {postgres=arwdDxtm/postgres,service_role=arwdDxtm/postgres} (no anon/authenticated/PUBLIC)
-- Live table comment: CREATED_BY_20261028180000_FLOW_RUNTIME
-- Reference DDL for ci_drift.mjs and for human review; the harness builds its tables from the repo fixtures+migrations and ci_drift compares them to this file.
CREATE TABLE public.automation_flow_activations (
  tenant_id uuid NOT NULL,
  channel_account_id uuid NOT NULL,
  platform text NOT NULL,
  flow_key text NOT NULL,
  revision bigint NOT NULL,
  is_active boolean NOT NULL DEFAULT false,
  activated_at timestamp with time zone,
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT automation_flow_activations_pkey PRIMARY KEY (tenant_id, channel_account_id, platform, flow_key),
  CONSTRAINT automation_flow_activations_tenant_id_channel_account_id_p_fkey FOREIGN KEY (tenant_id, channel_account_id, platform) REFERENCES channel_accounts(tenant_id, id, platform),
  CONSTRAINT automation_flow_activations_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  CONSTRAINT automation_flow_activations_tenant_id_flow_key_revision_ch_fkey FOREIGN KEY (tenant_id, flow_key, revision, channel_account_id, platform) REFERENCES automation_flow_publications(tenant_id, flow_key, revision, channel_account_id, platform)
);
