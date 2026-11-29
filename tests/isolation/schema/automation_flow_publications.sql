-- Extracted from production 2026-11-29 (project nmhefwvhoholcjrbbila, read-only catalog SELECT)
-- NOT present in supabase/migrations/ as a CREATE TABLE of this exact shape (see Drift line)
-- Drift: partial. Repo shape in proposals/automation_flow_runtime.review.sql and installed-flow-runtime.sql. Exact diff computed by ci_drift.mjs.
-- Live state: RLS enabled, NOT forced, 0 policies; ACL {postgres=arwdDxtm/postgres,service_role=arwdDxtm/postgres} (no anon/authenticated/PUBLIC)
-- Live table comment: CREATED_BY_20261028180000_FLOW_RUNTIME
-- Reference DDL for ci_drift.mjs and for human review; the harness builds its tables from the repo fixtures+migrations and ci_drift compares them to this file.
CREATE TABLE public.automation_flow_publications (
  tenant_id uuid NOT NULL,
  flow_key text NOT NULL,
  revision bigint NOT NULL,
  channel_account_id uuid NOT NULL,
  platform text NOT NULL,
  document jsonb NOT NULL,
  published_by uuid NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT automation_flow_publications_pkey PRIMARY KEY (tenant_id, flow_key, revision),
  CONSTRAINT automation_flow_publications_tenant_id_flow_key_revision_ch_key UNIQUE (tenant_id, flow_key, revision, channel_account_id, platform),
  CONSTRAINT automation_flow_publications_document_check CHECK (((jsonb_typeof(document) = 'object'::text) AND ((document ->> 'version'::text) = '3'::text) AND (jsonb_typeof((document -> 'nodes'::text)) = 'array'::text) AND (jsonb_typeof((document -> 'edges'::text)) = 'array'::text) AND (octet_length((document)::text) <= 4194304))),
  CONSTRAINT automation_flow_publications_flow_key_check CHECK ((flow_key ~ '^[a-zA-Z0-9_-]{1,128}$'::text)),
  CONSTRAINT automation_flow_publications_platform_check CHECK ((platform = ANY (ARRAY['facebook'::text, 'instagram'::text, 'whatsapp'::text]))),
  CONSTRAINT automation_flow_publications_revision_check CHECK ((revision > 0)),
  CONSTRAINT automation_flow_publications_tenant_id_channel_account_id__fkey FOREIGN KEY (tenant_id, channel_account_id, platform) REFERENCES channel_accounts(tenant_id, id, platform),
  CONSTRAINT automation_flow_publications_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);
CREATE TRIGGER automation_flow_publications_immutable BEFORE DELETE OR UPDATE ON public.automation_flow_publications FOR EACH ROW EXECUTE FUNCTION reject_automation_flow_revision_mutation();
