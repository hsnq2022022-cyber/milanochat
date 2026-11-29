# Context handoff

Last updated: 2026-11-29

## Completed
- F-1: Flow System completion and global-readiness audit — `docs/audits/F-1-flow-completion.md`
- F-2: Runtime / delivery / recovery audit — `docs/audits/F-2-runtime-delivery-recovery.md`
- F-2b: Read-only closures from F-2 — `docs/audits/F-2b-readonly-closures.md`
- F-2b+: 5.8-day late-delivery incident — `docs/audits/F-2b-plus-incident-11-09.md`
- F-3 Phase 0, 1a, 1b-prep, 1b-exec (all committed): tenant-isolation readiness, RPC/grant reality check, N4 + N7 closures, isolation suite (72 checks PASS, 8 findings, all P2)
- P0-observability: code-complete and merged (migration written, 52/52 local tests); see "Rollout state" below
- ADRs 005-009 (005 and 004 PROPOSED, 006-009 ACCEPTED)
- PR #232 merged into main (consolidation of all of the above)

## Root cause of the 5.8-day incident
- 8,289 consecutive HTTP 401 responses from `flow-runtime-worker` version 29, from 2026-11-09 17:59:02 UTC to 2026-11-15 12:38:00 UTC.
- The 401s stopped after version 30 was deployed; the first 200 is at 2026-11-15 12:39:03 UTC.
- The EXACT cause of the 401 (divergence between the Vault secret and the Edge secret `flow_worker_service_role_key`, versus older code in v29) remains **UNKNOWN**.
- v30 is the version at which the 401s ceased. This is **NOT proof** that v30 fixed the root cause.

## uncertain row link
PROVEN via enforced foreign keys: `automation_flow_delivery_attempts(tenant_id,outbox_id)` → `automation_flow_outbox(tenant_id,id)` → `automation_flow_outbox(tenant_id,run_id)` → `automation_flow_runs(tenant_id,id)`. The `uncertain` row belongs to run `d8599fd1` (the 5.8-day run).

## 60-minute wake threshold
DEFERRED. If a similar auth incident recurs, the threshold would cause **loss** (runs ended `stale`), not delay. Detection must exist first. See `docs/decisions/ADR-003-wake-overdue-threshold-deferred.md`.

## New P0s identified
- **P0-1:** no alert on non-200 worker invocations (8,289 silent 401s). Code-complete (`flow_observability_check()`, ADR-008); rollout in progress, not yet active in production.
- **P0-2:** no detection of stuck `sleeping` runs past `wake_at`. Code-complete (same function); rollout in progress, not yet active in production.

## Next task
P0-observability rollout → then P1: F-5, index.ts:2934, F-4, Inbound Recovery, Provisioning, Canary consolidation

## Rollout state
- PR #232 merged: 2026-11-29 10:40:57 UTC
- Migration applied: pending
- Cron created: pending
- Drill passed: pending

## Operational note
Operator must poll `system_alerts_status` daily until proactive notification is built (ADR-008 gap).

## Must NOT be reopened
- Q3 (uncertain delivery lifecycle): CLOSED.
- Q5 at Flow-path scope (retry idempotency): CLOSED. The legacy AI reply path was outside that scope.
- The pending `delay` outbox rows: INTENDED (inert markers).
- The 60-minute threshold: DEFERRED, not pending.
