-- Extracted from production 2026-11-29 (project nmhefwvhoholcjrbbila, read-only catalog SELECT)
-- NOT present in supabase/migrations/ as a CREATE TABLE of this exact shape (see Drift line)
-- Drift: yes. Repo has an earlier shape in supabase/proposals/automation_flow_runtime.review.sql and tests/sql/fixtures/installed-flow-runtime.sql; later columns (variables, wake_at, ended_reason, ended_at, updated_at...) come from migrations 20261029125000.. . Exact diff is computed by ci_drift.mjs.
-- Live state: RLS enabled, NOT forced, 0 policies; ACL {postgres=arwdDxtm/postgres,service_role=arwdDxtm/postgres} (no anon/authenticated/PUBLIC)
-- Live table comment: CREATED_BY_20261028180000_FLOW_RUNTIME
-- Reference DDL for ci_drift.mjs and for human review; the harness builds its tables from the repo fixtures+migrations and ci_drift compares them to this file.
CREATE TABLE public.automation_flow_runs (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  flow_key text NOT NULL,
  publication_revision bigint NOT NULL,
  channel_account_id uuid NOT NULL,
  platform text NOT NULL,
  conversation_id uuid NOT NULL,
  provider_event_id text NOT NULL,
  current_node_id text NOT NULL,
  run_status text NOT NULL DEFAULT 'ready'::text,
  step_count integer NOT NULL DEFAULT 0,
  variables jsonb NOT NULL DEFAULT '{}'::jsonb,
  wake_at timestamp with time zone,
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  ended_reason text,
  ended_at timestamp with time zone,
  CONSTRAINT automation_flow_runs_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT automation_flow_runs_tenant_id_channel_account_id_platform__key UNIQUE (tenant_id, channel_account_id, platform, provider_event_id),
  CONSTRAINT automation_flow_runs_current_node_id_check CHECK (((length(current_node_id) >= 1) AND (length(current_node_id) <= 128))),
  CONSTRAINT automation_flow_runs_ended_reason_chk CHECK (((ended_reason IS NULL) OR (ended_reason = ANY (ARRAY['input_timeout'::text, 'stale'::text, 'free_text'::text, 'revision_inactive'::text, 'superseded'::text, 'ineligible'::text, 'human_takeover'::text, 'lease_exhausted'::text, 'duplicate_active'::text, 'manual'::text])))),
  CONSTRAINT automation_flow_runs_run_status_check CHECK ((run_status = ANY (ARRAY['ready'::text, 'awaiting_input'::text, 'sleeping'::text, 'handoff'::text, 'completed'::text, 'blocked'::text]))),
  CONSTRAINT automation_flow_runs_step_count_check CHECK (((step_count >= 0) AND (step_count <= 150))),
  CONSTRAINT automation_flow_runs_variables_check CHECK (((jsonb_typeof(variables) = 'object'::text) AND (octet_length((variables)::text) <= 32768))),
  CONSTRAINT automation_flow_runs_tenant_id_channel_account_id_platform_fkey FOREIGN KEY (tenant_id, channel_account_id, platform, provider_event_id) REFERENCES automation_flow_event_receipts(tenant_id, channel_account_id, platform, provider_event_id),
  CONSTRAINT automation_flow_runs_tenant_id_conversation_id_channel_acc_fkey FOREIGN KEY (tenant_id, conversation_id, channel_account_id) REFERENCES conversations(tenant_id, id, account_id),
  CONSTRAINT automation_flow_runs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  CONSTRAINT automation_flow_runs_tenant_id_flow_key_publication_revisi_fkey FOREIGN KEY (tenant_id, flow_key, publication_revision, channel_account_id, platform) REFERENCES automation_flow_publications(tenant_id, flow_key, revision, channel_account_id, platform)
);
CREATE INDEX automation_flow_runs_due_idx ON public.automation_flow_runs USING btree (wake_at) WHERE (run_status = 'sleeping'::text);
CREATE INDEX automation_flow_runs_waiting_idx ON public.automation_flow_runs USING btree (updated_at) WHERE (run_status = ANY (ARRAY['ready'::text, 'awaiting_input'::text]));
CREATE UNIQUE INDEX flow_one_active_run_per_conversation ON public.automation_flow_runs USING btree (tenant_id, conversation_id) WHERE (run_status = ANY (ARRAY['ready'::text, 'awaiting_input'::text, 'sleeping'::text]));
CREATE UNIQUE INDEX flow_one_awaiting_input_per_conversation ON public.automation_flow_runs USING btree (tenant_id, conversation_id, channel_account_id) WHERE (run_status = 'awaiting_input'::text);
CREATE TRIGGER flow_one_active_run_guard BEFORE INSERT OR UPDATE OF run_status, tenant_id, conversation_id ON public.automation_flow_runs FOR EACH ROW WHEN ((new.run_status = ANY (ARRAY['ready'::text, 'awaiting_input'::text, 'sleeping'::text]))) EXECUTE FUNCTION flow_guard_one_active_run();
