-- P0-1 + P0-2: Flow worker observability and silent-failure detection (ADR-008, ADR-009).
--
-- NOT APPLIED to any database by this change. Review, then apply with an explicit operator GO.
-- Creates ONLY: table public.system_alerts, table public.system_alert_state, view public.system_alerts_status and
-- functions flow_observability_check / system_alert_ack / system_alerts_prune. No cron job, no flag, no secret.
--
-- P0-1  worker answered non-success repeatedly (the 11-09 incident: 8,289 consecutive HTTP 401 from flow-runtime-worker v29).
--       Source: net._http_response, the response log of the pg_cron -> net.http_post jobs, kept 6 h by pg_net.ttl.
--       The detector runs INSIDE Postgres (pg_cron, no HTTP, no Vault secret), so it cannot fail the way the worker's
--       Bearer check failed.
-- P0-2  runs 'sleeping' past wake_at that the worker should have leased but did not.
--       Source: automation_flow_runs, with exactly the eligibility predicates of flow_lease_due_runs
--       (20261115160000): global switch on, tenant switch on, not paused, not registry-blocked, no live lease.
--
-- Security (ADR-007): Supabase default privileges give new tables ALL and new functions EXECUTE to
-- anon/authenticated/service_role. Everything below REVOKEs explicitly, including from service_role, which gets
-- SELECT only on the tables; writes happen only through the SECURITY DEFINER functions, executable by service_role only.
--
-- MANUAL ROLLBACK (no data outside these objects is touched):
--   BEGIN;
--   DROP VIEW IF EXISTS public.system_alerts_status;
--   DROP FUNCTION IF EXISTS public.flow_observability_check(timestamptz,interval,integer,integer,interval,interval,interval);
--   DROP FUNCTION IF EXISTS public.system_alert_ack(bigint,text,text);
--   DROP FUNCTION IF EXISTS public.system_alerts_prune(interval);
--   DROP TABLE IF EXISTS public.system_alerts;
--   DROP TABLE IF EXISTS public.system_alert_state;
--   COMMIT;
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='60s';

DO $guard$
BEGIN
 IF to_regclass('public.system_alerts') IS NOT NULL OR to_regclass('public.system_alert_state') IS NOT NULL
    OR to_regclass('public.system_alerts_status') IS NOT NULL THEN
  RAISE EXCEPTION 'Existing system alert object; refusing blind replacement';
 END IF;
 IF to_regclass('public.automation_flow_runs') IS NULL
    OR to_regclass('public.automation_flow_run_leases') IS NULL
    OR to_regclass('public.automation_flow_global_switch') IS NULL
    OR to_regclass('public.automation_flow_tenant_switches') IS NULL
    OR to_regprocedure('public.flow_registry_blocks_run(uuid,uuid,text)') IS NULL
    OR to_regprocedure('public.flow_channel_temporarily_paused(uuid,uuid)') IS NULL THEN
  RAISE EXCEPTION 'Flow runtime objects required by the detector are absent (need 20261115160000)';
 END IF;
END
$guard$;

-- ---------------------------------------------------------------------------
-- Storage. One OPEN row per dedup_key (partial unique index): a condition that
-- persists for 5.8 days is ONE row with a growing checks_seen, not 8,289 rows.
-- ---------------------------------------------------------------------------
CREATE TABLE public.system_alerts(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 dedup_key text NOT NULL CHECK(dedup_key ~ '^[a-z0-9_.:-]{1,80}$'),
 kind text NOT NULL CHECK(kind IN('worker_http_failure','stuck_sleeping_run')),
 severity text NOT NULL CHECK(severity IN('warning','critical')),
 status text NOT NULL DEFAULT 'open' CHECK(status IN('open','acknowledged','resolved')),
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
 details jsonb NOT NULL DEFAULT '{}'::jsonb
  CHECK(jsonb_typeof(details)='object' AND octet_length(details::text)<=8192),
 first_seen_at timestamptz NOT NULL,
 last_seen_at timestamptz NOT NULL,
 checks_seen integer NOT NULL DEFAULT 1 CHECK(checks_seen>=1),
 acknowledged_at timestamptz,
 acknowledged_by text CHECK(acknowledged_by IS NULL OR length(acknowledged_by)<=64),
 ack_note text CHECK(ack_note IS NULL OR length(ack_note)<=500),
 resolved_at timestamptz,
 resolved_by text CHECK(resolved_by IS NULL OR length(resolved_by)<=64),
 CHECK((status='resolved')=(resolved_at IS NOT NULL)),
 CHECK(last_seen_at>=first_seen_at)
);
COMMENT ON TABLE public.system_alerts IS 'CREATED_BY_20261129100000_FLOW_OBSERVABILITY';
CREATE UNIQUE INDEX system_alerts_one_open_per_key ON public.system_alerts(dedup_key)
 WHERE status IN('open','acknowledged');
CREATE INDEX system_alerts_status_seen_idx ON public.system_alerts(status,last_seen_at DESC);
CREATE INDEX system_alerts_resolved_prune_idx ON public.system_alerts(resolved_at) WHERE status='resolved';

CREATE TABLE public.system_alert_state(
 key text PRIMARY KEY CHECK(key IN('last_check','last_prune')),
 value jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(value)='object' AND octet_length(value::text)<=4096),
 updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.system_alert_state IS 'CREATED_BY_20261129100000_FLOW_OBSERVABILITY';

ALTER TABLE public.system_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_alert_state ENABLE ROW LEVEL SECURITY;
-- Deliberately NO policies: no client role may read or write (operator access = service_role / SQL editor).
REVOKE ALL ON public.system_alerts FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON public.system_alert_state FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.system_alerts TO service_role;
GRANT SELECT ON public.system_alert_state TO service_role;
REVOKE ALL ON SEQUENCE public.system_alerts_id_seq FROM PUBLIC,anon,authenticated,service_role;

-- ---------------------------------------------------------------------------
-- Detector. SECURITY DEFINER (owner postgres) so it can read net._http_response and write the alert tables
-- whoever calls it; EXECUTE is limited to service_role below. search_path is empty; every name is qualified.
-- All thresholds are parameters with the documented defaults (ADR-008) so they can be tuned without a migration.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.flow_observability_check(
 p_now timestamptz DEFAULT now(),
 p_http_window interval DEFAULT interval '10 minutes',
 p_http_failures integer DEFAULT 5,
 p_http_auth_failures integer DEFAULT 3,
 p_http_resolve_after interval DEFAULT interval '15 minutes',
 p_stuck_warn interval DEFAULT interval '10 minutes',
 p_stuck_critical interval DEFAULT interval '60 minutes'
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $obs$
DECLARE
 v_total integer:=0; v_failed integer:=0; v_auth integer:=0; v_gated integer:=0;
 v_first timestamptz; v_last timestamptz; v_codes jsonb:='{}'::jsonb; v_sample text; v_err text;
 v_http_fired boolean:=false; v_http_sev text; v_http_present boolean:=false;
 v_stuck integer:=0; v_oldest timestamptz; v_tenants integer:=0; v_samples jsonb:='[]'::jsonb; v_by_tenant jsonb:='{}'::jsonb;
 v_stuck_sev text; v_age_s integer;
 v_opened integer:=0; v_updated integer:=0; v_resolved integer:=0; v_n integer; v_inserted boolean;
 v_prune_at timestamptz; v_pruned integer:=0;
BEGIN
 IF p_now IS NULL OR p_http_window IS NULL OR p_http_resolve_after IS NULL OR p_stuck_warn IS NULL OR p_stuck_critical IS NULL
    OR p_http_failures IS NULL OR p_http_auth_failures IS NULL
    OR p_http_window<interval '1 minute' OR p_http_window>interval '6 hours'
    OR p_http_resolve_after<interval '0' OR p_http_resolve_after>interval '1 day'
    OR p_http_failures<1 OR p_http_failures>1000 OR p_http_auth_failures<1 OR p_http_auth_failures>1000
    OR p_stuck_warn<interval '1 minute' OR p_stuck_warn>interval '1 day' OR p_stuck_critical<p_stuck_warn
    OR p_stuck_critical>interval '30 days' THEN
  RAISE EXCEPTION 'flow_observability_check: invalid parameters' USING ERRCODE='22023';
 END IF;

 ------------------------------------------------------------------ P0-1: worker HTTP responses
 -- 423 is the workers' documented "rollout gate closed" answer: counted separately, never a failure here
 -- (a closed gate with overdue runs is caught by P0-2 instead).
 IF pg_catalog.to_regclass('net._http_response') IS NOT NULL THEN
  v_http_present:=true;
  SELECT count(*)::integer,
         count(*) FILTER (WHERE f.failed)::integer,
         count(*) FILTER (WHERE f.status_code IN(401,403))::integer,
         count(*) FILTER (WHERE f.status_code=423)::integer,
         min(f.created) FILTER (WHERE f.failed),
         max(f.created) FILTER (WHERE f.failed)
    INTO v_total,v_failed,v_auth,v_gated,v_first,v_last
  FROM (SELECT r.created,r.status_code,
         ((r.status_code IS NULL OR r.timed_out IS TRUE OR r.status_code<200 OR r.status_code>=300)
           AND coalesce(r.status_code,0)<>423) AS failed
        FROM net._http_response r
        WHERE r.created>p_now-p_http_window AND r.created<=p_now) f;
  IF v_failed>0 THEN
   SELECT coalesce(pg_catalog.jsonb_object_agg(k,c),'{}'::jsonb) INTO v_codes
   FROM (SELECT coalesce(r.status_code::text,'timeout') AS k,count(*) AS c
         FROM net._http_response r
         WHERE r.created>p_now-p_http_window AND r.created<=p_now
          AND (r.status_code IS NULL OR r.timed_out IS TRUE OR r.status_code<200 OR r.status_code>=300)
          AND coalesce(r.status_code,0)<>423
         GROUP BY 1) s;
   -- Sample of the newest failing response: only a short, character-whitelisted fragment of the worker's own
   -- answer ({"message":"unauthorized"} style) and the transport error text. Never headers, never request data.
   SELECT left(pg_catalog.regexp_replace(coalesce(r.content,''),'[^A-Za-z0-9 _:,.{}"-]','','g'),120),
          left(pg_catalog.regexp_replace(coalesce(r.error_msg,''),'[^A-Za-z0-9 _:,.-]','','g'),120)
     INTO v_sample,v_err
   FROM net._http_response r
   WHERE r.created>p_now-p_http_window AND r.created<=p_now
    AND (r.status_code IS NULL OR r.timed_out IS TRUE OR r.status_code<200 OR r.status_code>=300)
    AND coalesce(r.status_code,0)<>423
   ORDER BY r.created DESC,r.id DESC LIMIT 1;
  END IF;
  v_http_fired:=(v_failed>=p_http_failures OR v_auth>=p_http_auth_failures);
  v_http_sev:=CASE WHEN v_auth>=p_http_auth_failures THEN 'critical' ELSE 'warning' END;
 END IF;

 IF v_http_fired THEN
  INSERT INTO public.system_alerts AS a(dedup_key,kind,severity,title,details,first_seen_at,last_seen_at)
  VALUES('worker_http_failure','worker_http_failure',v_http_sev,
   CASE WHEN v_auth>=p_http_auth_failures
    THEN 'Flow worker calls are being rejected (HTTP 401/403): scheduler credentials or deployment problem'
    ELSE 'Flow worker calls are failing (non-2xx / timeout)' END,
   pg_catalog.jsonb_build_object('window_seconds',extract(epoch FROM p_http_window)::integer,
    'responses_in_window',v_total,'failed',v_failed,'auth_rejected',v_auth,'gate_closed_423',v_gated,
    'status_counts',v_codes,'first_failure_at',v_first,'last_failure_at',v_last,
    'sample_content',v_sample,'sample_error',v_err,
    'thresholds',pg_catalog.jsonb_build_object('failures',p_http_failures,'auth_failures',p_http_auth_failures),
    'source','net._http_response (pg_cron -> net.http_post responses, 6h retention)',
    'note','the response log does not carry the URL: the failing worker is inferred from sample_content '||
            '(flow-runtime-worker answers {"message":..}, flow-outbox-worker answers {"error":..})'),
   p_now,p_now)
  ON CONFLICT(dedup_key) WHERE status IN('open','acknowledged') DO UPDATE
   SET severity=CASE WHEN a.severity='critical' OR EXCLUDED.severity='critical' THEN 'critical' ELSE 'warning' END,
       title=EXCLUDED.title,details=EXCLUDED.details,last_seen_at=EXCLUDED.last_seen_at,
       checks_seen=a.checks_seen+1
  RETURNING (xmax=0) INTO v_inserted;
  IF v_inserted THEN v_opened:=v_opened+1; ELSE v_updated:=v_updated+1; END IF;
 ELSE
  -- Hysteresis: only close once nothing has re-triggered it for p_http_resolve_after (intermittent failure must not flap).
  UPDATE public.system_alerts SET status='resolved',resolved_at=p_now,resolved_by='auto'
  WHERE dedup_key='worker_http_failure' AND status IN('open','acknowledged')
   AND last_seen_at<=p_now-p_http_resolve_after;
  GET DIAGNOSTICS v_n=ROW_COUNT; v_resolved:=v_resolved+v_n;
 END IF;

 ------------------------------------------------------------------ P0-2: sleeping runs the worker should have served
 SELECT count(*)::integer,min(s.wake_at),count(DISTINCT s.tenant_id)::integer INTO v_stuck,v_oldest,v_tenants
 FROM (SELECT run.tenant_id,run.id,run.wake_at
   FROM public.automation_flow_runs run
   WHERE run.run_status='sleeping' AND run.wake_at<=p_now-p_stuck_warn
    AND EXISTS(SELECT 1 FROM public.automation_flow_global_switch g WHERE g.singleton AND g.enabled)
    AND EXISTS(SELECT 1 FROM public.automation_flow_tenant_switches x WHERE x.tenant_id=run.tenant_id AND x.enabled
        AND (x.test_only OR (x.production_approved AND run.platform IN('instagram','whatsapp','facebook'))))
    AND NOT EXISTS(SELECT 1 FROM public.automation_flow_run_leases l
        WHERE l.tenant_id=run.tenant_id AND l.run_id=run.id AND l.expires_at>p_now)
    AND NOT public.flow_channel_temporarily_paused(run.tenant_id,run.channel_account_id)
    AND NOT public.flow_registry_blocks_run(run.tenant_id,run.channel_account_id,run.platform)) s;
 IF v_stuck>0 THEN
  v_age_s:=extract(epoch FROM p_now-v_oldest)::integer;
  v_stuck_sev:=CASE WHEN p_now-v_oldest>=p_stuck_critical THEN 'critical' ELSE 'warning' END;
  SELECT coalesce(pg_catalog.jsonb_agg(q.id ORDER BY q.wake_at,q.id),'[]'::jsonb) INTO v_samples
  FROM (SELECT run.id,run.wake_at FROM public.automation_flow_runs run
    WHERE run.run_status='sleeping' AND run.wake_at<=p_now-p_stuck_warn
     AND EXISTS(SELECT 1 FROM public.automation_flow_global_switch g WHERE g.singleton AND g.enabled)
     AND EXISTS(SELECT 1 FROM public.automation_flow_tenant_switches x WHERE x.tenant_id=run.tenant_id AND x.enabled
        AND (x.test_only OR (x.production_approved AND run.platform IN('instagram','whatsapp','facebook'))))
     AND NOT EXISTS(SELECT 1 FROM public.automation_flow_run_leases l
        WHERE l.tenant_id=run.tenant_id AND l.run_id=run.id AND l.expires_at>p_now)
     AND NOT public.flow_channel_temporarily_paused(run.tenant_id,run.channel_account_id)
     AND NOT public.flow_registry_blocks_run(run.tenant_id,run.channel_account_id,run.platform)
    ORDER BY run.wake_at,run.id LIMIT 5) q;
  -- tenants appear only as a short hash (display masking, not security): counts per hash for the 5 largest.
  SELECT coalesce(pg_catalog.jsonb_object_agg(h,c),'{}'::jsonb) INTO v_by_tenant
  FROM (SELECT pg_catalog.substr(pg_catalog.md5(run.tenant_id::text),1,8) AS h,count(*) AS c
    FROM public.automation_flow_runs run
    WHERE run.run_status='sleeping' AND run.wake_at<=p_now-p_stuck_warn
     AND EXISTS(SELECT 1 FROM public.automation_flow_global_switch g WHERE g.singleton AND g.enabled)
     AND EXISTS(SELECT 1 FROM public.automation_flow_tenant_switches x WHERE x.tenant_id=run.tenant_id AND x.enabled
        AND (x.test_only OR (x.production_approved AND run.platform IN('instagram','whatsapp','facebook'))))
     AND NOT EXISTS(SELECT 1 FROM public.automation_flow_run_leases l
        WHERE l.tenant_id=run.tenant_id AND l.run_id=run.id AND l.expires_at>p_now)
     AND NOT public.flow_channel_temporarily_paused(run.tenant_id,run.channel_account_id)
     AND NOT public.flow_registry_blocks_run(run.tenant_id,run.channel_account_id,run.platform)
    GROUP BY 1 ORDER BY 2 DESC,1 LIMIT 5) t;
  INSERT INTO public.system_alerts AS a(dedup_key,kind,severity,title,details,first_seen_at,last_seen_at)
  VALUES('stuck_sleeping_run','stuck_sleeping_run',v_stuck_sev,
   'Sleeping flow runs are overdue and were not served by the wake worker',
   pg_catalog.jsonb_build_object('stuck_runs',v_stuck,'tenants_affected',v_tenants,'oldest_wake_at',v_oldest,
    'oldest_overdue_seconds',v_age_s,'sample_run_ids',v_samples,'runs_by_tenant_hash',v_by_tenant,
    'thresholds',pg_catalog.jsonb_build_object('warn_seconds',extract(epoch FROM p_stuck_warn)::integer,
      'critical_seconds',extract(epoch FROM p_stuck_critical)::integer),
    'predicate','sleeping AND wake_at overdue AND global+tenant switch on AND no live lease AND not paused AND not registry-blocked (same as flow_lease_due_runs)'),
   p_now,p_now)
  ON CONFLICT(dedup_key) WHERE status IN('open','acknowledged') DO UPDATE
   SET severity=CASE WHEN a.severity='critical' OR EXCLUDED.severity='critical' THEN 'critical' ELSE 'warning' END,
       details=EXCLUDED.details,last_seen_at=EXCLUDED.last_seen_at,checks_seen=a.checks_seen+1
  RETURNING (xmax=0) INTO v_inserted;
  IF v_inserted THEN v_opened:=v_opened+1; ELSE v_updated:=v_updated+1; END IF;
 ELSE
  -- Exact state, not a rate: resolve as soon as no run is stuck.
  UPDATE public.system_alerts SET status='resolved',resolved_at=p_now,resolved_by='auto'
  WHERE dedup_key='stuck_sleeping_run' AND status IN('open','acknowledged');
  GET DIAGNOSTICS v_n=ROW_COUNT; v_resolved:=v_resolved+v_n;
 END IF;

 ------------------------------------------------------------------ heartbeat + daily retention (ADR-009)
 INSERT INTO public.system_alert_state AS s(key,value,updated_at)
 VALUES('last_check',pg_catalog.jsonb_build_object('at',p_now,'http_source_present',v_http_present,
   'http_failed',v_failed,'stuck_runs',v_stuck),now())
 ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=EXCLUDED.updated_at;
 SELECT (st.value->>'at')::timestamptz INTO v_prune_at FROM public.system_alert_state st WHERE st.key='last_prune';
 IF v_prune_at IS NULL OR v_prune_at<=p_now-interval '1 day' THEN
  v_pruned:=public.system_alerts_prune(interval '90 days');
  INSERT INTO public.system_alert_state AS s(key,value,updated_at)
  VALUES('last_prune',pg_catalog.jsonb_build_object('at',p_now,'deleted',v_pruned),now())
  ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=EXCLUDED.updated_at;
 END IF;

 RETURN pg_catalog.jsonb_build_object('checked_at',p_now,'http_source_present',v_http_present,
  'http',pg_catalog.jsonb_build_object('responses',v_total,'failed',v_failed,'auth_rejected',v_auth,'gate_closed_423',v_gated,'fired',v_http_fired),
  'stuck',pg_catalog.jsonb_build_object('runs',v_stuck,'oldest_overdue_seconds',v_age_s),
  'alerts_opened',v_opened,'alerts_updated',v_updated,'alerts_resolved',v_resolved,'pruned',v_pruned);
END
$obs$;

CREATE FUNCTION public.system_alert_ack(p_id bigint,p_by text,p_note text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $ack$
BEGIN
 IF p_id IS NULL OR p_by IS NULL OR length(btrim(p_by)) NOT BETWEEN 1 AND 64 THEN RETURN false; END IF;
 -- Acknowledging records that a human saw it; the alert stays open (and keeps deduplicating) until the
 -- condition clears and the detector resolves it. It never hides a persisting failure.
 UPDATE public.system_alerts SET status='acknowledged',acknowledged_at=now(),acknowledged_by=btrim(p_by),
   ack_note=left(p_note,500)
 WHERE id=p_id AND status='open';
 RETURN FOUND;
END
$ack$;

CREATE FUNCTION public.system_alerts_prune(p_older interval DEFAULT interval '90 days')
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $prune$
DECLARE v_n integer; v_cap integer;
BEGIN
 IF p_older IS NULL OR p_older<interval '1 day' OR p_older>interval '3650 days' THEN
  RAISE EXCEPTION 'system_alerts_prune: invalid retention' USING ERRCODE='22023';
 END IF;
 -- Only RESOLVED alerts are ever deleted; an open or acknowledged alert is kept however old it is.
 DELETE FROM public.system_alerts WHERE status='resolved' AND resolved_at<now()-p_older;
 GET DIAGNOSTICS v_n=ROW_COUNT;
 -- Hard cap: keep at most 10,000 resolved rows (oldest resolved go first).
 DELETE FROM public.system_alerts WHERE id IN(
  SELECT id FROM public.system_alerts WHERE status='resolved' ORDER BY resolved_at DESC,id DESC OFFSET 10000);
 GET DIAGNOSTICS v_cap=ROW_COUNT;
 RETURN v_n+v_cap;
END
$prune$;

COMMENT ON FUNCTION public.flow_observability_check(timestamptz,interval,integer,integer,interval,interval,interval)
 IS 'CREATED_BY_20261129100000_FLOW_OBSERVABILITY';
COMMENT ON FUNCTION public.system_alert_ack(bigint,text,text) IS 'CREATED_BY_20261129100000_FLOW_OBSERVABILITY';
COMMENT ON FUNCTION public.system_alerts_prune(interval) IS 'CREATED_BY_20261129100000_FLOW_OBSERVABILITY';
REVOKE ALL ON FUNCTION public.flow_observability_check(timestamptz,interval,integer,integer,interval,interval,interval)
 FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.system_alert_ack(bigint,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.system_alerts_prune(interval) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.flow_observability_check(timestamptz,interval,integer,integer,interval,interval,interval) TO service_role;
GRANT EXECUTE ON FUNCTION public.system_alert_ack(bigint,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.system_alerts_prune(interval) TO service_role;

-- ---------------------------------------------------------------------------
-- Operator read path (SQL editor / service_role). security_invoker: the caller's own privileges apply.
-- ---------------------------------------------------------------------------
CREATE VIEW public.system_alerts_status WITH (security_invoker=true) AS
 SELECT (SELECT count(*) FROM public.system_alerts WHERE status='open')::integer AS open_alerts,
        (SELECT count(*) FROM public.system_alerts WHERE status='open' AND severity='critical')::integer AS open_critical,
        (SELECT count(*) FROM public.system_alerts WHERE status='acknowledged')::integer AS acknowledged_alerts,
        (SELECT s.value->>'at' FROM public.system_alert_state s WHERE s.key='last_check') AS last_check_at,
        (SELECT round(extract(epoch FROM now()-s.updated_at))::integer FROM public.system_alert_state s WHERE s.key='last_check') AS last_check_age_s,
        (SELECT (s.value->>'http_source_present')::boolean FROM public.system_alert_state s WHERE s.key='last_check') AS http_source_present;
COMMENT ON VIEW public.system_alerts_status IS 'CREATED_BY_20261129100000_FLOW_OBSERVABILITY';
REVOKE ALL ON public.system_alerts_status FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.system_alerts_status TO service_role;

COMMIT;
