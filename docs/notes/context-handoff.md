# Context handoff

Last updated: 2026-11-29

## Completed (all READ-ONLY)
- F-1: Flow System completion and global-readiness audit — `docs/audits/F-1-flow-completion.md`
- F-2: Runtime / delivery / recovery audit — `docs/audits/F-2-runtime-delivery-recovery.md`
- F-2b: Read-only closures from F-2 — `docs/audits/F-2b-readonly-closures.md`
- F-2b+: 5.8-day late-delivery incident — `docs/audits/F-2b-plus-incident-11-09.md`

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
- **P0-1:** no alert on non-200 worker invocations (8,289 silent 401s).
- **P0-2:** no detection of stuck `sleeping` runs past `wake_at`.

## Next task
F-3 Phase 0 (READ-ONLY tenant-isolation environment readiness).

## Must NOT be reopened
- Q3 (uncertain delivery lifecycle): CLOSED.
- Q5 at Flow-path scope (retry idempotency): CLOSED. The legacy AI reply path was outside that scope.
- The pending `delay` outbox rows: INTENDED (inert markers).
- The 60-minute threshold: DEFERRED, not pending.
