-- Extracted from production 2026-11-29 (project nmhefwvhoholcjrbbila, read-only catalog SELECT)
-- NOT present in supabase/migrations/ as a CREATE TABLE of this exact shape (created by 20261028226000_flow_outbox_delivery_attempts.sql)
-- Drift: partial. Created by migration 20261028226000; failure-info columns/CHECK added by 20261115150000. Exact diff computed by ci_drift.mjs.
-- Live state: RLS enabled, NOT forced, 0 policies; ACL {postgres=arwdDxtm/postgres,service_role=arwdDxtm/postgres} (no anon/authenticated/PUBLIC)
-- Live table comment: CREATED_BY_20261028226000_FLOW_OUTBOX_DELIVERY
-- Reference DDL for ci_drift.mjs and for human review; the harness builds its tables from the repo fixtures+migrations and ci_drift compares them to this file.
-- NOTE: claim_id references automation_message_claims(id) on ONE column (not tenant-composite).
CREATE TABLE public.automation_flow_delivery_attempts (
  tenant_id uuid NOT NULL,
  outbox_id uuid NOT NULL,
  claim_id uuid NOT NULL,
  outgoing_message_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'attempting'::text,
  provider_message_id text,
  attempted_at timestamp with time zone NOT NULL DEFAULT now(),
  confirmed_at timestamp with time zone,
  uncertain_at timestamp with time zone,
  review_status text NOT NULL DEFAULT 'none'::text,
  review_requested_at timestamp with time zone,
  failure_class text,
  provider_http_status integer,
  provider_error_code integer,
  provider_error_subcode integer,
  provider_error_type text,
  CONSTRAINT automation_flow_delivery_attempts_pkey PRIMARY KEY (tenant_id, outbox_id),
  CONSTRAINT automation_flow_delivery_atte_tenant_id_outgoing_message_id_key UNIQUE (tenant_id, outgoing_message_id),
  CONSTRAINT automation_flow_delivery_attempts_check CHECK (((status = 'confirmed'::text) = (confirmed_at IS NOT NULL))),
  CONSTRAINT automation_flow_delivery_attempts_check1 CHECK (((status <> 'uncertain'::text) OR (uncertain_at IS NOT NULL))),
  CONSTRAINT automation_flow_delivery_attempts_check2 CHECK (((review_status <> 'queued'::text) OR (review_requested_at IS NOT NULL))),
  CONSTRAINT automation_flow_delivery_attempts_provider_message_id_check CHECK (((provider_message_id IS NULL) OR ((length(provider_message_id) >= 1) AND (length(provider_message_id) <= 255)))),
  CONSTRAINT automation_flow_delivery_attempts_review_status_check CHECK ((review_status = ANY (ARRAY['none'::text, 'queued'::text, 'resolved'::text]))),
  CONSTRAINT automation_flow_delivery_attempts_status_check CHECK ((status = ANY (ARRAY['attempting'::text, 'confirmed'::text, 'uncertain'::text, 'rejected'::text]))),
  CONSTRAINT automation_flow_delivery_attempts_failure_info_chk CHECK (COALESCE((((failure_class IS NULL) AND (provider_http_status IS NULL) AND (provider_error_code IS NULL) AND (provider_error_subcode IS NULL) AND (provider_error_type IS NULL)) OR ((failure_class = ANY (ARRAY['outside_window'::text, 'auth'::text, 'throttled'::text, 'rejected_invalid'::text, 'permanent_other'::text, 'ambiguous'::text, 'media_rejected'::text])) AND (status = ANY (ARRAY['uncertain'::text, 'rejected'::text])) AND ((provider_http_status IS NULL) OR ((provider_http_status >= 100) AND (provider_http_status <= 599))) AND ((provider_error_code IS NULL) OR ((provider_error_code >= 0) AND (provider_error_code <= 999999999))) AND ((provider_error_subcode IS NULL) OR ((provider_error_subcode >= 0) AND (provider_error_subcode <= 999999999))) AND ((provider_error_type IS NULL) OR (provider_error_type ~ '^[A-Za-z][A-Za-z0-9_]{0,63}$'::text)) AND ((failure_class = 'ambiguous'::text) OR (((provider_http_status >= 400) AND (provider_http_status <= 499)) AND (provider_http_status <> 408))) AND ((failure_class <> 'rejected_invalid'::text) OR (provider_error_code = 100)) AND ((failure_class <> 'outside_window'::text) OR (provider_error_code = 131047) OR ((provider_error_code = 10) AND (provider_error_subcode = 2018278))) AND ((failure_class <> 'auth'::text) OR (provider_error_code = 190) OR ((provider_error_code IS NULL) AND (provider_http_status = ANY (ARRAY[401, 403])))) AND ((failure_class <> 'throttled'::text) OR (provider_error_code = ANY (ARRAY[4, 17, 32, 613, 130429, 131056]))) AND ((failure_class <> 'permanent_other'::text) OR ((provider_error_code = 10) AND (provider_error_subcode IS DISTINCT FROM 2018278))) AND ((failure_class <> 'media_rejected'::text) OR ((provider_http_status <> ALL (ARRAY[401, 403, 429])) AND (provider_error_code IS DISTINCT FROM 190))))), false)),
  CONSTRAINT automation_flow_delivery_attempts_claim_id_fkey FOREIGN KEY (claim_id) REFERENCES automation_message_claims(id) ON DELETE CASCADE,
  CONSTRAINT automation_flow_delivery_attempts_tenant_id_outbox_id_fkey FOREIGN KEY (tenant_id, outbox_id) REFERENCES automation_flow_outbox(tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX flow_meta_attempt_provider_uq ON public.automation_flow_delivery_attempts USING btree (tenant_id, provider_message_id) WHERE ((provider_message_id IS NOT NULL) AND (status = 'confirmed'::text));
