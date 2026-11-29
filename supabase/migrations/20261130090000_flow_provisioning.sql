-- 20261130090000_flow_provisioning
-- Operator-approved Flow tenant provisioning (docs/decisions/ADR-010, PROPOSED).
--
-- WHAT THIS ADDS (nothing here changes any existing object or row):
--   * automation_flow_provisioning_audit  append-only log (who / what / outcome).
--   * flow_provision_tenant(...)          ONE atomic, idempotent, rate-limited operation. TEST MODE ONLY:
--                                         enabled=true, test_only=true, production_approved=false.
--   * flow_approve_production(...)        SEPARATE, explicit step: production_approved=true, test_only=false.
--                                         Needs the exact tenant name; never implied by provisioning.
--   * flow_deprovision_tenant(...)        disables the tenant switch; keeps every row.
--   * flow_provisioning_status()          read model for the operator page.
--
-- SECURITY MODEL (read before approving):
--   The registry automation_flow_canary_accounts was deliberately writable ONLY by
--   the table owner (migration 20261029170000: "no Edge Function or leaked service
--   key can register a canary"). This migration does NOT grant any table privilege
--   to service_role. Instead the functions below are SECURITY DEFINER, owned
--   by the migration role, EXECUTE-able by service_role ONLY (revoked from PUBLIC,
--   anon and authenticated), and each one:
--     - takes an explicit operator id and writes an audit row for every call,
--     - validates the tenant, the channel account and the platform itself,
--     - can only ever write the exact rows described above, nothing else.
--   The production approval is deliberately NOT part of provisioning (operator decision): a provisioned tenant
--   stays in test mode until someone runs flow_approve_production with the typed tenant name.
--   The Edge Function flow-provisioning authenticates the operator (verified auth
--   user id in FLOW_OPERATOR_USER_IDS) before calling them. This is a conscious,
--   narrow relaxation of the "owner only" rule and needs explicit owner approval.
--
--   NOT done here (impossible from SQL or an Edge Function): FLOW_DURABLE_CANARY_ACCOUNT_ID
--   is an Edge env secret read by ~20 call sites. flow-provisioning only COMPARES it
--   with the registry and reports what must be added or removed ("partial" status).
--
-- Atomicity: each function is a single transaction. Any unexpected error rolls back
-- every write including the audit row; deliberate rejections return a coded result
-- and DO persist their audit row.
-- Rollback: supabase/rollbacks/20261130090000_flow_provisioning.rollback.sql
BEGIN;
DO $guard$
DECLARE v_marker constant text := 'CREATED_BY_20261130090000_FLOW_PROVISIONING';
BEGIN
 IF to_regclass('public.tenants') IS NULL OR to_regclass('public.channel_accounts') IS NULL
  OR to_regclass('public.automation_flow_tenant_switches') IS NULL
  OR to_regclass('public.automation_flow_canary_accounts') IS NULL THEN
  RAISE EXCEPTION 'Flow switch / canary registry tables are not installed';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
   AND table_name='automation_flow_tenant_switches' AND column_name='production_approved') THEN
  RAISE EXCEPTION 'automation_flow_tenant_switches.production_approved is missing';
 END IF;
 IF to_regclass('public.automation_flow_provisioning_audit') IS NOT NULL AND
    obj_description(to_regclass('public.automation_flow_provisioning_audit'),'pg_class') IS DISTINCT FROM v_marker THEN
  RAISE EXCEPTION 'Unrecognized existing table automation_flow_provisioning_audit; refuse blind replacement';
 END IF;
END $guard$;

CREATE TABLE IF NOT EXISTS public.automation_flow_provisioning_audit(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 operator_user_id uuid NOT NULL,
 action text NOT NULL CONSTRAINT automation_flow_provisioning_audit_action_chk
  CHECK(action IN ('provision','deprovision','approve_production')),
 outcome text NOT NULL CONSTRAINT automation_flow_provisioning_audit_outcome_chk
  CHECK(outcome IN ('applied','noop','rejected')),
 reason text NOT NULL CONSTRAINT automation_flow_provisioning_audit_reason_chk
  CHECK(length(reason) BETWEEN 1 AND 64),
 tenant_id uuid NOT NULL,            -- no FK: the audit trail must outlive the tenant
 channel_account_id uuid,
 platform text CONSTRAINT automation_flow_provisioning_audit_platform_chk
  CHECK(platform IS NULL OR platform IN ('instagram','whatsapp','facebook')),
 created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.automation_flow_provisioning_audit IS 'CREATED_BY_20261130090000_FLOW_PROVISIONING';
CREATE INDEX IF NOT EXISTS automation_flow_provisioning_audit_rate_idx
 ON public.automation_flow_provisioning_audit(operator_user_id,action,created_at DESC)
 WHERE outcome='applied' AND action IN ('provision','approve_production');
CREATE INDEX IF NOT EXISTS automation_flow_provisioning_audit_tenant_idx
 ON public.automation_flow_provisioning_audit(tenant_id,created_at DESC);

CREATE OR REPLACE FUNCTION public.flow_provisioning_audit_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $f$
BEGIN
 RAISE EXCEPTION 'automation_flow_provisioning_audit is append-only';
END $f$;
COMMENT ON FUNCTION public.flow_provisioning_audit_immutable() IS 'CREATED_BY_20261130090000_FLOW_PROVISIONING';
DROP TRIGGER IF EXISTS automation_flow_provisioning_audit_no_change ON public.automation_flow_provisioning_audit;
CREATE TRIGGER automation_flow_provisioning_audit_no_change
 BEFORE UPDATE OR DELETE ON public.automation_flow_provisioning_audit
 FOR EACH ROW EXECUTE FUNCTION public.flow_provisioning_audit_immutable();
DROP TRIGGER IF EXISTS automation_flow_provisioning_audit_no_truncate ON public.automation_flow_provisioning_audit;
CREATE TRIGGER automation_flow_provisioning_audit_no_truncate
 BEFORE TRUNCATE ON public.automation_flow_provisioning_audit
 FOR EACH STATEMENT EXECUTE FUNCTION public.flow_provisioning_audit_immutable();

ALTER TABLE public.automation_flow_provisioning_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.automation_flow_provisioning_audit FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.automation_flow_provisioning_audit TO service_role;

-- ---------------------------------------------------------------- provision
CREATE OR REPLACE FUNCTION public.flow_provision_tenant(
 p_operator uuid,p_tenant uuid,p_account uuid,p_platform text,p_note text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $f$
DECLARE
 v_note text := NULLIF(btrim(coalesce(p_note,'')),'');
 v_last timestamptz;
 v_active boolean;
 v_registered uuid;
 v_sw_exists boolean;
 v_sw_enabled boolean;
BEGIN
 IF p_operator IS NULL OR p_tenant IS NULL OR p_account IS NULL OR p_platform IS NULL
  OR p_platform NOT IN ('instagram','whatsapp','facebook')
  OR (v_note IS NOT NULL AND length(v_note)>500) THEN
  RETURN jsonb_build_object('ok',false,'code','invalid_arguments');
 END IF;
 -- Lock order is always operator -> tenant (deprovision takes the tenant lock only).
 PERFORM pg_advisory_xact_lock(pg_catalog.hashtextextended('flow_provisioning_op:'||p_operator::text,0));
 PERFORM pg_advisory_xact_lock(pg_catalog.hashtextextended('flow_provisioning_tenant:'||p_tenant::text,0));

 SELECT max(a.created_at) INTO v_last FROM public.automation_flow_provisioning_audit a
  WHERE a.operator_user_id=p_operator AND a.action='provision' AND a.outcome='applied';
 IF v_last IS NOT NULL AND v_last > now() - interval '60 seconds' THEN
  INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id,channel_account_id,platform)
   VALUES(p_operator,'provision','rejected','rate_limited',p_tenant,p_account,p_platform);
  RETURN jsonb_build_object('ok',false,'code','rate_limited',
   'retry_after_seconds',greatest(1,ceil(extract(epoch FROM (v_last + interval '60 seconds' - now())))::int));
 END IF;

 SELECT t.is_active INTO v_active FROM public.tenants t WHERE t.id=p_tenant;
 IF NOT FOUND THEN
  INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id,channel_account_id,platform)
   VALUES(p_operator,'provision','rejected','tenant_not_found',p_tenant,p_account,p_platform);
  RETURN jsonb_build_object('ok',false,'code','tenant_not_found');
 END IF;
 IF v_active IS DISTINCT FROM true THEN
  INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id,channel_account_id,platform)
   VALUES(p_operator,'provision','rejected','tenant_inactive',p_tenant,p_account,p_platform);
  RETURN jsonb_build_object('ok',false,'code','tenant_inactive');
 END IF;

 -- A connected channel of exactly this tenant and platform is mandatory.
 IF NOT EXISTS(SELECT 1 FROM public.channel_accounts c WHERE c.id=p_account AND c.tenant_id=p_tenant
   AND c.platform=p_platform AND c.is_active IS NOT FALSE AND c.status IS NOT DISTINCT FROM 'active') THEN
  INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id,channel_account_id,platform)
   VALUES(p_operator,'provision','rejected','no_connected_channel',p_tenant,p_account,p_platform);
  RETURN jsonb_build_object('ok',false,'code','no_connected_channel');
 END IF;

 SELECT r.channel_account_id INTO v_registered FROM public.automation_flow_canary_accounts r
  WHERE r.tenant_id=p_tenant AND r.platform=p_platform;
 IF v_registered IS NOT NULL AND v_registered<>p_account THEN
  INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id,channel_account_id,platform)
   VALUES(p_operator,'provision','rejected','registry_conflict',p_tenant,p_account,p_platform);
  RETURN jsonb_build_object('ok',false,'code','registry_conflict');
 END IF;

 SELECT true,s.enabled INTO v_sw_exists,v_sw_enabled
  FROM public.automation_flow_tenant_switches s WHERE s.tenant_id=p_tenant;
 -- Already provisioned (switch enabled + this account registered): change NOTHING, whatever its approval state.
 IF v_registered=p_account AND coalesce(v_sw_enabled,false) THEN
  INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id,channel_account_id,platform)
   VALUES(p_operator,'provision','noop','already_provisioned',p_tenant,p_account,p_platform);
  RETURN jsonb_build_object('ok',true,'outcome','noop','tenant_id',p_tenant,'channel_account_id',p_account,'platform',p_platform);
 END IF;

 -- TEST MODE ONLY. Provisioning never grants the production approval. A switch that is already
 -- enabled keeps its flags untouched (a live tenant is never downgraded or upgraded here); a missing or
 -- disabled switch starts in test mode, so deprovision -> provision cannot silently bring production back.
 IF v_sw_exists IS NULL THEN
  INSERT INTO public.automation_flow_tenant_switches(tenant_id,enabled,test_only,production_approved)
   VALUES(p_tenant,true,true,false);
 ELSIF NOT v_sw_enabled THEN
  UPDATE public.automation_flow_tenant_switches
   SET enabled=true,test_only=true,production_approved=false,updated_at=now() WHERE tenant_id=p_tenant;
 END IF;
 INSERT INTO public.automation_flow_canary_accounts(tenant_id,channel_account_id,platform,approved_by,note)
  VALUES(p_tenant,p_account,p_platform,'operator:'||p_operator::text,v_note)
  ON CONFLICT (tenant_id,platform) DO NOTHING;
 INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id,channel_account_id,platform)
  VALUES(p_operator,'provision','applied','provisioned',p_tenant,p_account,p_platform);
 RETURN jsonb_build_object('ok',true,'outcome','applied','tenant_id',p_tenant,'channel_account_id',p_account,'platform',p_platform);
END $f$;
COMMENT ON FUNCTION public.flow_provision_tenant(uuid,uuid,uuid,text,text) IS 'CREATED_BY_20261130090000_FLOW_PROVISIONING';

-- -------------------------------------------------------------- deprovision
CREATE OR REPLACE FUNCTION public.flow_deprovision_tenant(
 p_operator uuid,p_tenant uuid,p_confirm_name text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $f$
DECLARE
 v_name text;
 v_enabled boolean;
 v_accounts jsonb;
BEGIN
 IF p_operator IS NULL OR p_tenant IS NULL OR p_confirm_name IS NULL THEN
  RETURN jsonb_build_object('ok',false,'code','invalid_arguments');
 END IF;
 PERFORM pg_advisory_xact_lock(pg_catalog.hashtextextended('flow_provisioning_tenant:'||p_tenant::text,0));
 SELECT t.business_name INTO v_name FROM public.tenants t WHERE t.id=p_tenant;
 IF NOT FOUND THEN
  INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id)
   VALUES(p_operator,'deprovision','rejected','tenant_not_found',p_tenant);
  RETURN jsonb_build_object('ok',false,'code','tenant_not_found');
 END IF;
 IF btrim(p_confirm_name) IS DISTINCT FROM btrim(v_name) THEN
  INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id)
   VALUES(p_operator,'deprovision','rejected','name_mismatch',p_tenant);
  RETURN jsonb_build_object('ok',false,'code','name_mismatch');
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('channel_account_id',r.channel_account_id,'platform',r.platform)
   ORDER BY r.platform),'[]'::jsonb) INTO v_accounts
  FROM public.automation_flow_canary_accounts r WHERE r.tenant_id=p_tenant;
 SELECT s.enabled INTO v_enabled FROM public.automation_flow_tenant_switches s WHERE s.tenant_id=p_tenant;
 IF v_enabled IS TRUE THEN
  UPDATE public.automation_flow_tenant_switches SET enabled=false,updated_at=now() WHERE tenant_id=p_tenant;
  INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id)
   VALUES(p_operator,'deprovision','applied','deprovisioned',p_tenant);
  RETURN jsonb_build_object('ok',true,'outcome','applied','tenant_id',p_tenant,'accounts',v_accounts);
 END IF;
 INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id)
  VALUES(p_operator,'deprovision','noop',CASE WHEN v_enabled IS NULL THEN 'not_provisioned' ELSE 'already_disabled' END,p_tenant);
 RETURN jsonb_build_object('ok',true,'outcome','noop','tenant_id',p_tenant,'accounts',v_accounts);
END $f$;
COMMENT ON FUNCTION public.flow_deprovision_tenant(uuid,uuid,text) IS 'CREATED_BY_20261130090000_FLOW_PROVISIONING';

-- ------------------------------------------------------- approve production
-- SEPARATE from provisioning. Requires a provisioned tenant (switch enabled + registry row), a connected
-- channel for every registered account and the exact tenant name. Rate limited like provisioning
-- (one applied approval per minute per operator). Idempotent.
CREATE OR REPLACE FUNCTION public.flow_approve_production(
 p_operator uuid,p_tenant uuid,p_confirm_name text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $f$
DECLARE
 v_name text;
 v_active boolean;
 v_last timestamptz;
 v_enabled boolean;
 v_approved boolean;
 v_test_only boolean;
 v_accounts jsonb;
BEGIN
 IF p_operator IS NULL OR p_tenant IS NULL OR p_confirm_name IS NULL THEN
  RETURN jsonb_build_object('ok',false,'code','invalid_arguments');
 END IF;
 PERFORM pg_advisory_xact_lock(pg_catalog.hashtextextended('flow_provisioning_op:'||p_operator::text,0));
 PERFORM pg_advisory_xact_lock(pg_catalog.hashtextextended('flow_provisioning_tenant:'||p_tenant::text,0));

 SELECT max(a.created_at) INTO v_last FROM public.automation_flow_provisioning_audit a
  WHERE a.operator_user_id=p_operator AND a.action='approve_production' AND a.outcome='applied';
 IF v_last IS NOT NULL AND v_last > now() - interval '60 seconds' THEN
  INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id)
   VALUES(p_operator,'approve_production','rejected','rate_limited',p_tenant);
  RETURN jsonb_build_object('ok',false,'code','rate_limited',
   'retry_after_seconds',greatest(1,ceil(extract(epoch FROM (v_last + interval '60 seconds' - now())))::int));
 END IF;

 SELECT t.business_name,t.is_active INTO v_name,v_active FROM public.tenants t WHERE t.id=p_tenant;
 IF NOT FOUND THEN
  INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id)
   VALUES(p_operator,'approve_production','rejected','tenant_not_found',p_tenant);
  RETURN jsonb_build_object('ok',false,'code','tenant_not_found');
 END IF;
 IF btrim(p_confirm_name) IS DISTINCT FROM btrim(v_name) THEN
  INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id)
   VALUES(p_operator,'approve_production','rejected','name_mismatch',p_tenant);
  RETURN jsonb_build_object('ok',false,'code','name_mismatch');
 END IF;
 IF v_active IS DISTINCT FROM true THEN
  INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id)
   VALUES(p_operator,'approve_production','rejected','tenant_inactive',p_tenant);
  RETURN jsonb_build_object('ok',false,'code','tenant_inactive');
 END IF;

 SELECT s.enabled,s.production_approved,s.test_only INTO v_enabled,v_approved,v_test_only
  FROM public.automation_flow_tenant_switches s WHERE s.tenant_id=p_tenant;
 SELECT coalesce(jsonb_agg(jsonb_build_object('channel_account_id',r.channel_account_id,'platform',r.platform)
   ORDER BY r.platform),'[]'::jsonb) INTO v_accounts
  FROM public.automation_flow_canary_accounts r WHERE r.tenant_id=p_tenant;
 IF coalesce(v_enabled,false) IS NOT TRUE OR v_accounts='[]'::jsonb THEN
  INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id)
   VALUES(p_operator,'approve_production','rejected','not_provisioned',p_tenant);
  RETURN jsonb_build_object('ok',false,'code','not_provisioned');
 END IF;
 -- Every registered account must still be a connected channel of this tenant.
 IF EXISTS(SELECT 1 FROM public.automation_flow_canary_accounts r WHERE r.tenant_id=p_tenant AND NOT EXISTS(
   SELECT 1 FROM public.channel_accounts c WHERE c.id=r.channel_account_id AND c.tenant_id=p_tenant
    AND c.platform=r.platform AND c.is_active IS NOT FALSE AND c.status IS NOT DISTINCT FROM 'active')) THEN
  INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id)
   VALUES(p_operator,'approve_production','rejected','no_connected_channel',p_tenant);
  RETURN jsonb_build_object('ok',false,'code','no_connected_channel');
 END IF;
 IF v_approved IS TRUE AND v_test_only IS FALSE THEN
  INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id)
   VALUES(p_operator,'approve_production','noop','already_approved',p_tenant);
  RETURN jsonb_build_object('ok',true,'outcome','noop','tenant_id',p_tenant,'accounts',v_accounts);
 END IF;
 UPDATE public.automation_flow_tenant_switches
  SET production_approved=true,test_only=false,updated_at=now() WHERE tenant_id=p_tenant;
 INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id)
  VALUES(p_operator,'approve_production','applied','production_approved',p_tenant);
 RETURN jsonb_build_object('ok',true,'outcome','applied','tenant_id',p_tenant,'accounts',v_accounts);
END $f$;
COMMENT ON FUNCTION public.flow_approve_production(uuid,uuid,text) IS 'CREATED_BY_20261130090000_FLOW_PROVISIONING';

-- ------------------------------------------------------------------- status
CREATE OR REPLACE FUNCTION public.flow_provisioning_status() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $f$
 SELECT coalesce(jsonb_agg(x.item ORDER BY x.name),'[]'::jsonb) FROM (
  SELECT t.business_name AS name, jsonb_build_object(
   'tenant_id',t.id,'business_name',t.business_name,'is_active',t.is_active,
   'switch',CASE WHEN s.tenant_id IS NULL THEN NULL ELSE jsonb_build_object(
     'enabled',s.enabled,'production_approved',s.production_approved,'test_only',s.test_only) END,
   'registry',(SELECT coalesce(jsonb_agg(jsonb_build_object('channel_account_id',r.channel_account_id,'platform',r.platform)
      ORDER BY r.platform),'[]'::jsonb) FROM public.automation_flow_canary_accounts r WHERE r.tenant_id=t.id),
   'connected_accounts',(SELECT coalesce(jsonb_agg(jsonb_build_object('channel_account_id',c.id,'platform',c.platform)
      ORDER BY c.platform,c.id),'[]'::jsonb) FROM public.channel_accounts c
      WHERE c.tenant_id=t.id AND c.is_active IS NOT FALSE AND c.status IS NOT DISTINCT FROM 'active'
        AND c.platform IN ('instagram','whatsapp','facebook'))
  ) AS item
  FROM public.tenants t LEFT JOIN public.automation_flow_tenant_switches s ON s.tenant_id=t.id
  ORDER BY t.business_name LIMIT 500
 ) x;
$f$;
COMMENT ON FUNCTION public.flow_provisioning_status() IS 'CREATED_BY_20261130090000_FLOW_PROVISIONING';

REVOKE ALL ON FUNCTION public.flow_provision_tenant(uuid,uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.flow_deprovision_tenant(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.flow_approve_production(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.flow_provisioning_status() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.flow_provisioning_audit_immutable() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.flow_provision_tenant(uuid,uuid,uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.flow_deprovision_tenant(uuid,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.flow_approve_production(uuid,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.flow_provisioning_status() TO service_role;
COMMIT;
