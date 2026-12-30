-- Google Workspace integration (additive only). NOT APPLIED by this change: applying it is a production
-- action that needs the owner's approval. Creates three new tables and two new functions; it alters and
-- drops nothing that already exists. All access is service_role only (RLS on, no policies).
BEGIN;

CREATE TABLE public.google_connections (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  google_email text,
  access_token_ct text NOT NULL,
  refresh_token_ct text NOT NULL,
  expires_at timestamptz NOT NULL,
  scopes text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.google_oauth_states (
  nonce_hash text PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  verifier_ct text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);

CREATE TABLE public.google_effects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 500),
  spec jsonb NOT NULL,
  result_prefix text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','leased','succeeded','failed','uncertain')),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  lease_token uuid,
  lease_expires_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  result jsonb,
  error_kind text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (tenant_id, idempotency_key)
);
CREATE INDEX google_effects_due ON public.google_effects (next_attempt_at) WHERE status IN ('pending','leased');

ALTER TABLE public.google_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.google_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.google_effects ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.google_connections, public.google_oauth_states, public.google_effects FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.google_connections, public.google_oauth_states, public.google_effects TO service_role;

-- Claim due effects. An expired lease means the previous attempt may or may not have reached Google:
-- only retry-safe operations are retried; a non-guarded sheet append becomes 'uncertain' (never repeated).
CREATE FUNCTION public.flow_google_claim(p_limit integer)
RETURNS SETOF public.google_effects
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.google_effects SET status='uncertain', finished_at=now(), lease_token=NULL, error_kind='lease_expired'
   WHERE status='leased' AND lease_expires_at < now()
     AND ((spec->>'service'='sheets' AND spec->>'op'='append' AND coalesce(spec->>'dedupeColumn','')='') OR attempts >= 5);
  RETURN QUERY
  UPDATE public.google_effects e SET status='leased', attempts=e.attempts+1, lease_token=gen_random_uuid(),
         lease_expires_at=now()+interval '2 minutes'
   WHERE e.id IN (
     SELECT id FROM public.google_effects
      WHERE attempts < 5 AND ((status='pending' AND next_attempt_at<=now()) OR (status='leased' AND lease_expires_at<now()))
      ORDER BY next_attempt_at FOR UPDATE SKIP LOCKED LIMIT least(greatest(p_limit,1),20))
   RETURNING e.*;
END $$;

-- Settle only with the current lease token.
CREATE FUNCTION public.flow_google_finish(p_id uuid, p_lease uuid, p_status text, p_result jsonb, p_error text, p_retry_seconds integer)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_status NOT IN ('succeeded','failed','uncertain','pending') THEN RETURN false; END IF;
  UPDATE public.google_effects SET status=p_status, result=p_result, error_kind=p_error, lease_token=NULL, lease_expires_at=NULL,
    next_attempt_at=now()+make_interval(secs=>greatest(coalesce(p_retry_seconds,0),0)),
    finished_at=CASE WHEN p_status='pending' THEN NULL ELSE now() END
   WHERE id=p_id AND status='leased' AND lease_token=p_lease;
  RETURN FOUND;
END $$;

REVOKE ALL ON FUNCTION public.flow_google_claim(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.flow_google_finish(uuid,uuid,text,jsonb,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flow_google_claim(integer), public.flow_google_finish(uuid,uuid,text,jsonb,text,integer) TO service_role;
COMMIT;
