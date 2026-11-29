-- Rollback for 20261130090000_flow_provisioning. NOT applied by anything in the repo.
-- Removes the four SECURITY DEFINER entry points (which closes the only write path
-- the Edge Function had to the canary registry) and the audit trigger function.
-- Rows already written to automation_flow_tenant_switches / automation_flow_canary_accounts
-- are NOT touched. The audit table is KEPT by default: it is the record of who changed what.
-- Dropping it is a separate, explicit decision (statement below is commented out).
BEGIN;
DROP FUNCTION IF EXISTS public.flow_provision_tenant(uuid,uuid,uuid,text,text);
DROP FUNCTION IF EXISTS public.flow_deprovision_tenant(uuid,uuid,text);
DROP FUNCTION IF EXISTS public.flow_approve_production(uuid,uuid,text);
DROP FUNCTION IF EXISTS public.flow_provisioning_status();
-- DROP TABLE IF EXISTS public.automation_flow_provisioning_audit;  -- destroys the audit trail
COMMIT;
