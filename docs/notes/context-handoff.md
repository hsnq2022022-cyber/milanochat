# Context handoff

Last updated: 2026-11-30 (ADR-011 and ADR-012 ACCEPTED; C2 phase 1 in PR, phase 2 pending; P2 merged, not deployed)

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
- **P0-1:** no alert on non-200 worker invocations (8,289 silent 401s). Code-complete (`flow_observability_check()`, ADR-008); ACTIVE in production since 2026-11-29 (see "Rollout state").
- **P0-2:** no detection of stuck `sleeping` runs past `wake_at`. Code-complete (same function); ACTIVE in production since 2026-11-29. The P0-2 path has not fired in production (no stuck runs); only P0-1 was exercised by the drill.

## Next task
1. **C2 phase 2 (ADR-012 ACCEPTED 2026-11-30; phase 1 done).** Phase 1 moved the durable-vs-V2 gate (S1, S2), the wake worker (S3, S4), the outbox gate and internal effects to the registry. Still on the secret via the C1 seam: `flow-publication` (capabilities, readiness, activation), `flow-provisioning` + `AdminFlowProvisioning`, `milan-api/index.ts` (WhatsApp replies, Instagram postbacks) and `commentIngress.ts`. Until phase 2 ships every account must be in BOTH the registry and the secret. Operator to confirm: registry read error = `"retry"`; the secret stays in the Edge env until a separate go. `ALLOWLIST_PARK_MINUTES` is kept but has no caller (R3).
2. **Deploys, each needing its own explicit go** (nothing below is deployed): `flow-publication` (test-mode activation, PR #242; allowlist seam, PR #243), the workers (worker-release helper, PR #241), and `salla-webhook` (P2 fix, PR #245).
3. P1 queue: F-5 (migration history sync), `milan-api/index.ts:2934` (the WhatsApp durable-replies allowlist read, now behind the C1 seam), P1b / P4 (ADR-011, not started).
(F-4 / F-4b Builder UI done; PRs #236, #237, #238. Inbound Recovery is LIVE, see below. P0-observability rollout is done. Provisioning automation, PR #240, is merged but NOT deployed.)

## Canary and gate model (ADR-011 ACCEPTED 2026-11-29)
- Q1 done (PR #242): a database test-mode tenant activates the BASIC set (Instagram text and condition) only. `FLOW_PUBLICATION_CANARY_*` is not retired yet.
- Q2 = option B (registry replaces the secret): C1 seam done (PR #243); C2 = ADR-012 (ACCEPTED): phase 1 in the C2 PR, phase 2 pending.
- Q3: `FLOW_DURABLE_ACTIVATION_READY` stays as a permanent kill switch.
- Q4: `FLOW_SHADOW_MODE`, `FLOW_RUNTIME_MODE=message_only`, `VITE_ENABLE_FLOW_CANARY_CONTROLS` treated as UNSET/OFF (operator assertion, not verified by tooling); P6 may retire them in its own task.
- Q5: P2 APPROVED and the code is merged (PR #245): `salla-webhook` no longer attaches an unmatched merchant to a hardcoded tenant (`salla-webhook/authorize.ts`, `tests/salla-webhook-authorize.test.ts`). **Not deployed.** The one production Salla account (the developer's test tenant, created 2026-10-24) is untouched. Still open for a separate Salla security review: no replay protection, the tenant id in a log line, the cross-tenant uninstall delete, and whether Salla verifies the merchant email (`docs/audits/canary-gates-inventory.md` section 8).
- Q6 done (PR #241): one `workersReleased` helper.

## Rollout state
- PR #232 merged: 2026-11-29 10:40:57 UTC
- Migration applied: 2026-11-29 10:47:47 UTC (via Supabase connector; history row `20261129104747 flow_observability_alerts`, differs from the repo file stamp `20261129100000` — F-5 history sync). Function-body md5s match the repo file.
- Cron created: 2026-11-29 ~10:48 UTC, `milanochat-flow-observability-v1`, `* * * * *`, jobid 3, active (25 runs, 0 failed at 11:13 UTC)
- Drill passed: 2026-11-29 10:48:30 UTC — 3 wrong-Bearer calls to `flow-runtime-worker` → 401 → alert #1 critical (`status_counts {"401":3}`) opened at 10:49:00, acknowledged, auto-resolved 11:13:00 (hysteresis confirmed). 0 open alerts. The resolved drill row stays (ADR-009: pruned after 90 days).
- Status: P0-1 + P0-2 ACTIVE in production.
- Rollback: `cron.unschedule('milanochat-flow-observability-v1')`; full removal SQL is in the migration header.

## Operational note
Operator must poll `system_alerts_status` daily until proactive notification is built (ADR-008 gap).

## Inbound Recovery: LIVE, 24h monitoring (started 2026-11-29 17:50:42Z)
- ADR-004 ACCEPTED: all tenants, operator-approved (no customers exist). ADR preconditions (isolated SQL tests, Meta redelivery policy) were not re-verified; operator accepted the risk.
- 10 of 10 tenants registered `enabled=true` (`enabled_at` 17:50:42Z; only later messages are recovered). `FLOW_INBOUND_RECOVERY_ENABLED=true` set by the operator.
- Cron `milanochat-inbound-recovery-v1`, jobid 4, every 5 minutes. First manual tick: HTTP 200, `counters {}`.
- Monitoring: four snapshots at +6h/+12h/+18h/+24h (23:56Z, 05:56Z, 11:56Z, 17:56Z). Intervene only on a new alert or a tick non-200 rate above 5%, and ask before rolling back. Final success requires 24h clean.
- Rollback: `SELECT cron.unschedule('milanochat-inbound-recovery-v1'); UPDATE public.automation_inbound_recovery_tenants SET enabled=false;` then set `FLOW_INBOUND_RECOVERY_ENABLED=false`.

## Provisioning automation: PR #240 merged, NOT deployed
- Operator-approved path for the manual enablement steps: Edge Function `flow-provisioning` -> atomic SQL functions (migration `20261130090000_flow_provisioning`, audit table, rollback) -> operator page `#/admin/flow-provisioning`. ADR-010 is ACCEPTED (operator decisions 2026-11-29).
- Two separate steps: `provision_tenant` = TEST MODE only (`enabled=true, test_only=true, production_approved=false`); `approve_production` = a separate action that needs the typed tenant name. Provisioning never grants production approval.
- The `FLOW_DURABLE_CANARY_ACCOUNT_ID` secret step stays manual by design: the page reports `partial` and lists the exact ids to add or remove.
- Still needed before it goes live: apply the migration, register and deploy the function (each its own explicit go). Nothing was applied to production.

## Must NOT be reopened
- Q3 (uncertain delivery lifecycle): CLOSED.
- Q5 at Flow-path scope (retry idempotency): CLOSED. The legacy AI reply path was outside that scope.
- The pending `delay` outbox rows: INTENDED (inert markers).
- The 60-minute threshold: DEFERRED, not pending.
