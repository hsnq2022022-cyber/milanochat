-- PROPOSAL (NOT APPLIED). Public-reply-only comment flows (trigger -> end, no message node).
-- Review, then apply manually by the owner. Nothing here has been run against any database.
--
-- WHY: public.flow_begin_comment_run (20261029300000_comment_replies.sql) rejects any
-- p_effects array shorter than 2 (returns NULL = "refused"), so a comment flow without a
-- DM node cannot start. flow_commit_run_step (called inside) already accepts 0..5 effects, the
-- outbox CHECK already allows reply_comment, flow_claim/finish_comment_reply and the
-- flow-outbox-worker need no change (the DM branch is only entered for a 'message' effect).
--
-- CHANGE (only this function, CREATE OR REPLACE, same signature, grants restated):
--   1. effect count bound 2..5 -> 1..5. With 2..5 effects behaviour is IDENTICAL to today
--      (effect[0] = reply_comment seq 0, the rest = 'message' seq i). With exactly ONE effect it
--      must be the reply_comment (seq 0) whose text equals the stored trigger publicReplyText
--      (the existing i=0 check); an empty array is still refused.
--   2. a one-effect run inserts automation_comment_replies.dm_status='skipped' (allowed by
--      automation_comment_replies_order_chk) so the activity log shows "no DM" instead of a
--      DM that stays 'pending' forever. 2..5 effects: 'pending' exactly as before.
-- Dedupe, claim, receipt, run, canary/switch checks, atomic rollback: unchanged.
--
-- DEPLOY ORDER: (1) apply this SQL, (2) deploy Edge Functions milan-api and flow-publication.
-- If the code is deployed first nothing breaks: the new code sends ONE effect only for a
-- public-reply-only flow, the old function refuses it (NULL -> outcome "refused"), and every
-- existing comment flow (trigger + one message) is untouched either way.
-- ROLLBACK: supabase/rollbacks/comment_public_reply_only.rollback.sql (restores the exact
-- 20261029300000 body). Runs already begun with one effect keep working (the worker/claim/finish
-- functions are untouched); only NEW public-reply-only comments are refused after a rollback.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='60s';

DO $guard$
BEGIN
 IF to_regprocedure('public.flow_begin_comment_run(uuid,uuid,uuid,uuid,text,text,text,text,text,text,bigint,text,text,integer,jsonb)') IS NULL
 THEN RAISE EXCEPTION 'flow_begin_comment_run is missing; apply 20261029300000_comment_replies first'; END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.flow_begin_comment_run(
 p_tenant uuid,p_account uuid,p_conversation uuid,p_inbound uuid,
 p_comment_id text,p_post_id text,p_from_id text,p_from_name text,
 p_comment_encrypted text,p_flow text,p_revision bigint,p_start text,
 p_next text,p_next_step integer,p_effects jsonb
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $comment_begin$
DECLARE v_platform text; v_event text; v_reply text; v_row uuid; v_claim uuid;
 v_saved text; v_run uuid; v_ok boolean; e jsonb; i integer := 0;
BEGIN
 IF p_tenant IS NULL OR p_account IS NULL OR p_conversation IS NULL OR p_inbound IS NULL OR
    p_comment_id IS NULL OR p_comment_id !~ '^[0-9]{1,32}(_[0-9]{1,32})?$' OR
    p_post_id IS NULL OR p_post_id !~ '^[0-9]{1,32}(_[0-9]{1,32})?$' OR
    p_from_id IS NULL OR p_from_id !~ '^[0-9]{1,32}$' OR
    (p_from_name IS NOT NULL AND length(p_from_name) NOT BETWEEN 1 AND 256) OR
    p_comment_encrypted IS NULL OR p_comment_encrypted NOT LIKE 'enc:v1:%' OR
    length(p_comment_encrypted)>65536 OR
    p_flow IS NULL OR p_flow !~ '^[a-zA-Z0-9_-]{1,128}$' OR p_revision IS NULL OR p_revision<1 OR
    p_start IS NULL OR length(p_start) NOT BETWEEN 1 AND 128 OR
    p_next IS NULL OR length(p_next) NOT BETWEEN 1 AND 128 OR
    p_next_step IS NULL OR p_next_step NOT BETWEEN 1 AND 150 OR
    p_effects IS NULL OR jsonb_typeof(p_effects)<>'array' OR
    jsonb_array_length(p_effects) NOT BETWEEN 1 AND 5
 THEN RETURN NULL; END IF;
 v_event := 'comment:'||p_comment_id;
 SELECT a.platform INTO v_platform FROM public.channel_accounts a
 JOIN public.tenants t ON t.id=a.tenant_id
 JOIN public.conversations c ON c.tenant_id=a.tenant_id AND c.id=p_conversation AND c.account_id=a.id
 JOIN public.messages m ON m.tenant_id=a.tenant_id AND m.id=p_inbound AND m.conversation_id=c.id
  AND m.direction='in' AND m.wa_message_id=v_event
 WHERE a.tenant_id=p_tenant AND a.id=p_account AND a.platform IN('instagram','facebook')
  AND a.is_active AND a.agent_enabled AND a.auto_reply AND t.is_active;
 IF v_platform IS NULL THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.automation_flow_canary_accounts r
   WHERE r.tenant_id=p_tenant AND r.channel_account_id=p_account AND r.platform=v_platform)
 OR NOT EXISTS(SELECT 1 FROM public.automation_flow_global_switch WHERE singleton AND enabled)
 OR NOT EXISTS(SELECT 1 FROM public.automation_flow_tenant_switches
   WHERE tenant_id=p_tenant AND enabled AND production_approved)
 THEN RETURN NULL; END IF;
 SELECT btrim(n#>>'{data,publicReplyText}') INTO v_reply
 FROM public.automation_flow_activations a
 JOIN public.automation_flow_publications p ON p.tenant_id=a.tenant_id
  AND p.channel_account_id=a.channel_account_id AND p.platform=a.platform
  AND p.flow_key=a.flow_key AND p.revision=a.revision
 CROSS JOIN LATERAL jsonb_array_elements(p.document->'nodes') n
 WHERE a.tenant_id=p_tenant AND a.channel_account_id=p_account AND a.platform=v_platform
  AND a.flow_key=p_flow AND a.revision=p_revision AND a.is_active
  AND n->>'id'=p_start AND n#>>'{data,kind}'='trigger'
  AND n#>>'{data,platform}'=CASE v_platform WHEN 'facebook' THEN 'messenger' ELSE v_platform END
  AND n#>>'{data,triggerMode}'='comment'
 LIMIT 1;
 IF v_reply IS NULL OR length(v_reply) NOT BETWEEN 1 AND 2200 THEN RETURN NULL; END IF;
 FOR e IN SELECT value FROM jsonb_array_elements(p_effects)
 LOOP
  IF jsonb_typeof(e)<>'object' OR jsonb_typeof(e->'payload') IS DISTINCT FROM 'object' THEN RETURN NULL; END IF;
  IF i=0 THEN
   IF e->>'kind' IS DISTINCT FROM 'reply_comment' OR e#>>'{payload,kind}' IS DISTINCT FROM 'reply_comment'
    OR e#>>'{payload,commentId}' IS DISTINCT FROM p_comment_id
    OR e#>>'{payload,text}' IS DISTINCT FROM v_reply
    OR e#>>'{payload,seq}' IS DISTINCT FROM '0'
   THEN RETURN NULL; END IF;
  ELSIF e->>'kind' IS DISTINCT FROM 'message' OR e#>>'{payload,kind}' IS DISTINCT FROM 'message'
   OR e#>>'{payload,seq}' IS DISTINCT FROM i::text
  THEN RETURN NULL; END IF;
  i := i+1;
 END LOOP;
 INSERT INTO public.automation_comment_replies(
  tenant_id,channel_account_id,platform,comment_id,post_id,from_id,from_name,
  comment_text_encrypted,public_reply_text,flow_key,publication_revision,dm_status)
 VALUES(p_tenant,p_account,v_platform,p_comment_id,p_post_id,p_from_id,p_from_name,
  p_comment_encrypted,v_reply,p_flow,p_revision,
  CASE WHEN jsonb_array_length(p_effects)=1 THEN 'skipped' ELSE 'pending' END)
 ON CONFLICT ON CONSTRAINT automation_comment_replies_comment_uq DO NOTHING
 RETURNING id INTO v_row;
 IF v_row IS NULL THEN RETURN NULL; END IF;
 INSERT INTO public.automation_message_claims(
  tenant_id,channel_account_id,platform,provider_event_id,conversation_id,
  inbound_message_id,route)
 VALUES(p_tenant,p_account,v_platform,v_event,p_conversation,p_inbound,'flow')
 ON CONFLICT DO NOTHING RETURNING id INTO v_claim;
 IF v_claim IS NULL THEN
  RAISE EXCEPTION 'flow_comment_claim_exists' USING ERRCODE='23505';
 END IF;
 INSERT INTO public.automation_flow_event_receipts(
  tenant_id,channel_account_id,platform,provider_event_id)
 VALUES(p_tenant,p_account,v_platform,v_event)
 ON CONFLICT DO NOTHING RETURNING provider_event_id INTO v_saved;
 IF v_saved IS NULL THEN
  RAISE EXCEPTION 'flow_comment_receipt_exists' USING ERRCODE='23505';
 END IF;
 INSERT INTO public.automation_flow_runs(
  tenant_id,flow_key,publication_revision,channel_account_id,platform,
  conversation_id,provider_event_id,current_node_id,run_status,step_count,variables)
 VALUES(p_tenant,p_flow,p_revision,p_account,v_platform,
  p_conversation,v_event,p_start,'ready',0,'{}'::jsonb)
 RETURNING id INTO v_run;
 UPDATE public.automation_comment_replies SET run_id=v_run
 WHERE tenant_id=p_tenant AND id=v_row;
 SELECT public.flow_commit_run_step(
  p_tenant,v_run,0,'ready',p_next,p_next_step,'completed',
  '{}'::jsonb,NULL,p_effects,'started',NULL
 ) INTO v_ok;
 IF v_ok IS DISTINCT FROM true THEN
  RAISE EXCEPTION 'First comment step rejected; atomic rollback required';
 END IF;
 RETURN v_run;
END $comment_begin$;

COMMENT ON FUNCTION public.flow_begin_comment_run(uuid,uuid,uuid,uuid,text,text,text,text,text,text,bigint,text,text,integer,jsonb) IS 'CREATED_BY_20261029300000_COMMENT_REPLIES; 1-EFFECT PUBLIC-REPLY-ONLY VARIANT (comment_public_reply_only proposal)';
REVOKE ALL ON FUNCTION public.flow_begin_comment_run(uuid,uuid,uuid,uuid,text,text,text,text,text,text,bigint,text,text,integer,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.flow_begin_comment_run(uuid,uuid,uuid,uuid,text,text,text,text,text,text,bigint,text,text,integer,jsonb) TO service_role;
COMMIT;
