-- Extracted from production 2026-11-29 (project nmhefwvhoholcjrbbila, read-only catalog SELECT)
-- NOT present in supabase/migrations/ as a CREATE TABLE of this exact shape (created by 20261028220000_webhook_exclusive_claim.sql)
-- Drift: no material drift expected vs migration 20261028220000 (columns/constraints identical as read); ACL differs (see N3). Exact diff computed by ci_drift.mjs.
-- Live state: RLS enabled, NOT forced, 0 policies; ACL {postgres=arwdDxtm/postgres,service_role=arwdDxtm/postgres} (no anon/authenticated/PUBLIC)
-- Live table comment: CREATED_BY_20261028220000_WEBHOOK_EXCLUSIVE_CLAIM
-- Reference DDL for ci_drift.mjs and for human review; the harness builds its tables from the repo fixtures+migrations and ci_drift compares them to this file.
-- NOTE: conversation_id and inbound_message_id reference conversations(id)/messages(id) on ONE column (not tenant-composite).
CREATE TABLE public.automation_message_claims (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  channel_account_id uuid NOT NULL,
  platform text NOT NULL,
  provider_event_id text NOT NULL,
  conversation_id uuid NOT NULL,
  inbound_message_id uuid NOT NULL,
  route text NOT NULL,
  outgoing_message_id uuid NOT NULL DEFAULT gen_random_uuid(),
  claimed_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT automation_message_claims_pkey PRIMARY KEY (id),
  CONSTRAINT automation_message_claims_inbound_message_id_key UNIQUE (inbound_message_id),
  CONSTRAINT automation_message_claims_outgoing_message_id_key UNIQUE (outgoing_message_id),
  CONSTRAINT automation_message_claims_tenant_id_channel_account_id_plat_key UNIQUE (tenant_id, channel_account_id, platform, provider_event_id),
  CONSTRAINT automation_message_claims_platform_check CHECK ((platform = ANY (ARRAY['instagram'::text, 'facebook'::text, 'whatsapp'::text]))),
  CONSTRAINT automation_message_claims_provider_event_id_check CHECK (((length(provider_event_id) >= 1) AND (length(provider_event_id) <= 256))),
  CONSTRAINT automation_message_claims_route_check CHECK ((route = ANY (ARRAY['legacy_ai'::text, 'flow'::text]))),
  CONSTRAINT automation_message_claims_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES conversations(id),
  CONSTRAINT automation_message_claims_inbound_message_id_fkey FOREIGN KEY (inbound_message_id) REFERENCES messages(id),
  CONSTRAINT automation_message_claims_tenant_id_channel_account_id_pla_fkey FOREIGN KEY (tenant_id, channel_account_id, platform) REFERENCES channel_accounts(tenant_id, id, platform),
  CONSTRAINT automation_message_claims_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);
