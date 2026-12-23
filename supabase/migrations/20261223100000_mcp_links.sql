-- REVIEW ONLY: secret MCP connection link per tenant. NOT applied by this repository;
-- apply only with an explicit owner GO, BEFORE deploying the `mcp` function.
-- Stores only the SHA-256 of the token. One link per tenant (creating again replaces it).
-- Owners manage their link through mcp_link_create/status/revoke (tenant taken from
-- auth.uid(), never from the caller); only service_role may resolve a hash.
-- Rollback: supabase/rollbacks/20261223100000_mcp_links.rollback.sql
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='60s';

CREATE TABLE public.mcp_links (
 tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
 token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 last_used_at timestamptz
);
ALTER TABLE public.mcp_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mcp_links FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mcp_links TO service_role;

CREATE FUNCTION public.mcp_link_tenant() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $own$
DECLARE v_id uuid;
BEGIN
 SELECT t.id INTO v_id FROM public.tenants t WHERE t.user_id = auth.uid();
 IF v_id IS NULL THEN RAISE EXCEPTION 'mcp_link: no tenant' USING ERRCODE = '42501'; END IF;
 RETURN v_id;
END $own$;

CREATE FUNCTION public.mcp_link_create() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $new$
DECLARE
 v_tenant uuid := public.mcp_link_tenant();
 -- two v4 uuids = 244 random bits from the server's strong generator
 v_token text := 'milan_mcp_' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
 v_expires timestamptz := now() + interval '90 days';
BEGIN
 INSERT INTO public.mcp_links AS l (tenant_id, token_hash, expires_at)
 VALUES (v_tenant, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_expires)
 ON CONFLICT (tenant_id) DO UPDATE
  SET token_hash = excluded.token_hash, expires_at = excluded.expires_at, created_at = now(), last_used_at = NULL;
 RETURN jsonb_build_object('token', v_token, 'expires_at', v_expires);
END $new$;

CREATE FUNCTION public.mcp_link_status() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $st$
DECLARE v_row public.mcp_links%ROWTYPE;
BEGIN
 SELECT * INTO v_row FROM public.mcp_links l WHERE l.tenant_id = public.mcp_link_tenant() AND l.expires_at > now();
 IF NOT FOUND THEN RETURN jsonb_build_object('active', false); END IF;
 RETURN jsonb_build_object('active', true, 'created_at', v_row.created_at, 'expires_at', v_row.expires_at,
  'last_used_at', v_row.last_used_at);
END $st$;

CREATE FUNCTION public.mcp_link_revoke() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $rv$
 DELETE FROM public.mcp_links WHERE tenant_id = public.mcp_link_tenant();
$rv$;

CREATE FUNCTION public.mcp_link_resolve(p_hash text) RETURNS uuid
LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $rs$
 UPDATE public.mcp_links SET last_used_at = now()
  WHERE token_hash = p_hash AND expires_at > now() RETURNING tenant_id;
$rs$;

REVOKE ALL ON FUNCTION public.mcp_link_tenant(), public.mcp_link_create(), public.mcp_link_status(),
 public.mcp_link_revoke(), public.mcp_link_resolve(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_link_create(), public.mcp_link_status(), public.mcp_link_revoke() TO authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_link_resolve(text) TO service_role;
COMMIT;
