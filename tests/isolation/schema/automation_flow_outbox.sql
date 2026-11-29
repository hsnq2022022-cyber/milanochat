-- Extracted from production 2026-11-29 (project nmhefwvhoholcjrbbila, read-only catalog SELECT)
-- NOT present in supabase/migrations/ as a CREATE TABLE of this exact shape (see Drift line)
-- Drift: yes. Repo shape: proposals/automation_flow_runtime.review.sql plus ALTERs in migrations 20261029140000 (ai_*), 20261029130000 (cancel_*), later. Exact diff computed by ci_drift.mjs.
-- Live state: RLS enabled, NOT forced, 0 policies; ACL {postgres=arwdDxtm/postgres,service_role=arwdDxtm/postgres} (no anon/authenticated/PUBLIC)
-- Live table comment: CREATED_BY_20261028180000_FLOW_RUNTIME
-- Reference DDL for ci_drift.mjs and for human review; the harness builds its tables from the repo fixtures+migrations and ci_drift compares them to this file.
CREATE TABLE public.automation_flow_outbox (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  outgoing_message_id uuid NOT NULL DEFAULT gen_random_uuid(),
  effect_kind text NOT NULL,
  payload jsonb NOT NULL,
  delivery_status text NOT NULL DEFAULT 'pending'::text,
  attempts integer NOT NULL DEFAULT 0,
  lease_token uuid,
  lease_expires_at timestamp with time zone,
  retry_at timestamp with time zone,
  provider_message_id text,
  delivered_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  cancel_reason text,
  cancelled_at timestamp with time zone,
  ai_attempts integer NOT NULL DEFAULT 0,
  ai_last_error_code text,
  ai_lease_token uuid,
  ai_lease_expires_at timestamp with time zone,
  ai_answer_encrypted text,
  CONSTRAINT automation_flow_outbox_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT automation_flow_outbox_tenant_id_idempotency_key_key UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT automation_flow_outbox_tenant_id_outgoing_message_id_key UNIQUE (tenant_id, outgoing_message_id),
  CONSTRAINT automation_flow_outbox_ai_state_chk CHECK ((((ai_attempts >= 0) AND (ai_attempts <= 10)) AND ((ai_last_error_code IS NULL) OR (ai_last_error_code ~ '^[a-z0-9_]{1,48}$'::text)) AND ((ai_answer_encrypted IS NULL) OR ((ai_answer_encrypted ~~ 'enc:v1:%'::text) AND (length(ai_answer_encrypted) <= 20000))) AND ((ai_lease_token IS NULL) = (ai_lease_expires_at IS NULL)))),
  CONSTRAINT automation_flow_outbox_attempts_check CHECK (((attempts >= 0) AND (attempts <= 3))),
  CONSTRAINT automation_flow_outbox_cancel_reason_chk CHECK (((cancel_reason IS NULL) OR (cancel_reason = ANY (ARRAY['input_timeout'::text, 'stale'::text, 'free_text'::text, 'revision_inactive'::text, 'superseded'::text, 'ineligible'::text, 'human_takeover'::text, 'lease_exhausted'::text, 'duplicate_active'::text, 'manual'::text, 'no_knowledge'::text, 'ai_unavailable'::text, 'ai_retries_exhausted'::text])))),
  CONSTRAINT automation_flow_outbox_delivery_status_check CHECK ((delivery_status = ANY (ARRAY['pending'::text, 'retry_wait'::text, 'leased'::text, 'uncertain'::text, 'charge_pending'::text, 'settled'::text, 'billing_blocked'::text, 'dead_letter'::text, 'cancelled'::text]))),
  CONSTRAINT automation_flow_outbox_effect_kind_check CHECK ((effect_kind = ANY (ARRAY['message'::text, 'question'::text, 'delay'::text, 'handoff'::text, 'tag'::text, 'untag'::text, 'staff_notification'::text, 'message_image'::text, 'reply_comment'::text]))),
  CONSTRAINT automation_flow_outbox_idempotency_key_check CHECK (((length(idempotency_key) >= 1) AND (length(idempotency_key) <= 1024))),
  CONSTRAINT automation_flow_outbox_payload_check CHECK (((jsonb_typeof(payload) = 'object'::text) AND (octet_length((payload)::text) <= 65536))),
  CONSTRAINT automation_flow_outbox_tenant_id_run_id_fkey FOREIGN KEY (tenant_id, run_id) REFERENCES automation_flow_runs(tenant_id, id)
);
CREATE INDEX automation_flow_outbox_due_idx ON public.automation_flow_outbox USING btree (retry_at) WHERE (delivery_status = ANY (ARRAY['pending'::text, 'retry_wait'::text]));
