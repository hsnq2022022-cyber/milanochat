# ADR-004: Inbound recovery, Option A (flag + tenant registration + scheduler)

**Status:** ACCEPTED (2026-11-29) — operator-approved.
**Scope:** all tenants, operator-approved (no customers exist; only the operator's own accounts).

## Decision
Use Option A (`inbound_recovery_tick`: flag + tenant registration + scheduler) for **all tenants at once**, with no canary phase and 24 hours of monitoring instead of a week. This supersedes the original proposal, which scoped Option A to a single tenant first.

## Rationale
Option B (reprocess duplicates when no claim exists) changes the hot webhook path for all tenants at once and has no tests, so it was rejected. Option A is opt-in per tenant, bounded (5 events per tick, 48 hour age cap, 5 attempts) and re-drives through the same exclusive claim as the webhook, so a provider redelivery and the sweeper cannot both answer one event. The operator accepted the wider scope because no real customers exist.

## Preconditions (status at approval)
1. The SQL recovery tests pass on an isolated database: **not re-verified before the rollout**; the operator accepted the risk.
2. Meta's redelivery policy is documented: **not done**; the operator accepted the risk.

## Rollout record (2026-11-29)
- Prerequisites: both flow workers answered HTTP 200 in the preceding hour (they answer 423 when `FLOW_WORKERS_OPERATOR_RELEASE` is off, so that gate is open); Vault secret `flow_worker_service_role_key` present; 0 unclaimed inbound messages in the preceding 48h.
- All 10 tenants registered in `automation_inbound_recovery_tenants` with `enabled=true, enabled_at=2026-11-29 17:50:42Z`. Only messages created at or after `enabled_at` are ever recovered.
- `FLOW_INBOUND_RECOVERY_ENABLED=true` set by the operator (Edge secret).
- Cron `milanochat-inbound-recovery-v1`, jobid 4, `*/5 * * * *`, created from `supabase/proposals/flow_inbound_recovery_cron.review.sql` (command md5 `c9b4b5b64649cf9f750e8f86253bc775`).
- First manual tick through the cron's own mechanism (`net.http_post` to `milan-api?action=inbound_recovery_tick`, Vault bearer): HTTP 200, `{"status":"ok","counters":{}}`.
- 24h monitoring in four six-hourly snapshots; final success requires a clean 24h.

## Rollback
```sql
SELECT cron.unschedule('milanochat-inbound-recovery-v1');
UPDATE public.automation_inbound_recovery_tenants SET enabled = false;
-- then set the Edge secret FLOW_INBOUND_RECOVERY_ENABLED=false
```

## Evidence
See `docs/audits/F-2b-readonly-closures.md` (section 4) and `docs/audits/F-2-runtime-delivery-recovery.md` (Q4).
