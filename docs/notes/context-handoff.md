# Context handoff

Last updated: 2026-12-01 (Flow-only ACTIVE: Instagram account ai_enabled=false since 10:42Z; milan-api 147; project closed)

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
1. **C2 (ADR-012 ACCEPTED) is code-complete AND deployed.** The registry is the only account gate and the durable-versus-V2 selector everywhere; no deployed Edge Function reads `FLOW_DURABLE_CANARY_ACCOUNT_ID` (source pin in `tests/flow-durable-accounts.test.ts`). R2 confirmed by the operator: a registry read error is `"retry"`. `ALLOWLIST_PARK_MINUTES` is kept but has no caller (R3). Known residual: SQL `flow_registry_blocks_run` still exempts `test_only` tenants (no migration).
2. **Secret removal (operator action).** The operator approved removing `FLOW_DURABLE_CANARY_ACCOUNT_ID` from the Edge secrets after milan-api v145 was verified (done: the 10:50Z recovery tick answered 200). No tool in the agent sessions can delete an Edge secret (the Supabase connector only sets one; the Management API refused the session), so it is removed in the Supabase dashboard (Edge Functions, Secrets) or by `supabase secrets unset FLOW_DURABLE_CANARY_ACCOUNT_ID`. Safe at any time: no deployed code reads it. After removal, `supabase/functions/_shared/durableAccounts.ts` (retired, kept only for its unit tests) can be deleted in a cleanup PR.
3. P1 queue: F-5 (migration history sync), P1b / P4 (ADR-011, not started).
(F-4 / F-4b Builder UI done; PRs #236, #237, #238. Inbound Recovery is LIVE, see below. P0-observability rollout is done. Provisioning automation, PR #240, is deployed: see "Provisioning automation: LIVE".)

## Canary and gate model (ADR-011 ACCEPTED 2026-11-29)
- Q1 done (PR #242): a database test-mode tenant activates the BASIC set (Instagram text and condition) only. `FLOW_PUBLICATION_CANARY_*` is not retired yet.
- Q2 = option B (registry replaces the secret): C1 seam done (PR #243); C2 = ADR-012 (ACCEPTED): code-complete (phases 1 and 2).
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

## Inbound Recovery: LIVE, 24h monitoring complete, clean (2026-11-29 17:50:42Z to 2026-11-30 17:57Z)
- Final snapshot: 289/289 cron runs succeeded, 290 ticks all HTTP 200 (0% non-200), 0 `system_alerts`, 10 tenants enabled, no recovery rows. Verdict: ACTIVE, 24h clean.
- ADR-004 ACCEPTED: all tenants, operator-approved (no customers exist). ADR preconditions (isolated SQL tests, Meta redelivery policy) were not re-verified; operator accepted the risk.
- 10 of 10 tenants registered `enabled=true` (`enabled_at` 17:50:42Z; only later messages are recovered). `FLOW_INBOUND_RECOVERY_ENABLED=true` set by the operator.
- Cron `milanochat-inbound-recovery-v1`, jobid 4, every 5 minutes. First manual tick: HTTP 200, `counters {}`.
- Monitoring: four snapshots at +6h/+12h/+18h/+24h (23:56Z, 05:56Z, 11:56Z, 17:56Z). Intervene only on a new alert or a tick non-200 rate above 5%, and ask before rolling back. Final success requires 24h clean.
- Rollback: `SELECT cron.unschedule('milanochat-inbound-recovery-v1'); UPDATE public.automation_inbound_recovery_tenants SET enabled=false;` then set `FLOW_INBOUND_RECOVERY_ENABLED=false`.

## Provisioning automation: LIVE (2026-11-30)
- Migration `20261130090000_flow_provisioning` applied to production on the operator's go (history row name `flow_provisioning`; function bodies verified by md5 against the repo file; EXECUTE for service_role only; audit table append-only with RLS).
- Edge Function `flow-provisioning` registered and deployed through `deploy-flow-provisioning-manual.yml` (first deploy, version 1, `verify_jwt=true`). Operator page: `#/admin/flow-provisioning`. ADR-010 is ACCEPTED; ADR-012 removed the manual secret step.
- Two separate steps: `provision_tenant` = TEST MODE only (`enabled=true, test_only=true, production_approved=false`); `approve_production` = a separate action that needs the typed tenant name. Provisioning never grants production approval. Deprovision closes the switch and keeps the registry row (fail-closed).
- No tenant has been provisioned through it yet (the one production tenant, `e4318f83-ce13-4996-98e0-de53d8e5a04f`, predates it).

## Deployed Edge Function versions (2026-12-01)
milan-api 147, salla-webhook 37, flow-publication 40, flow-outbox-worker 36, flow-runtime-worker 34, flow-internal-worker 9, flow-provisioning 1. Deploys go only through the protected manual workflows (each needs its own go; every identity pin was re-pinned after the last code change, see `.github/workflows/deploy-*-manual.yml`; any later change to `supabase/functions` or `scripts/deploy-functions.js` needs a re-pin PR before the next deploy).

## Flow-only (one owner per message): ACTIVE on Instagram (2026-12-01)
- ENABLED 2026-12-01 ~10:42Z on the operator's go: `channel_accounts` row `98baa5e7-c342-4452-a321-f21dc4e38120` (Instagram, tenant `e4318f83-...`) `ai_enabled=false` (one row; `agent_enabled`/`auto_reply` unchanged). Rollback: `UPDATE public.channel_accounts SET ai_enabled=true WHERE id='98baa5e7-c342-4452-a321-f21dc4e38120';`
- Pre-enable checks passed: operator confirmed no Railway; read-only health check (0 alerts, 0 cron failures in 12h, no open runs, no stuck outbox beyond the known inert/uncertain rows; deployed v147 gates `legacyAnswer` behind `answerUnlessAiDisabled`); live test DM 10:38Z -> `flow` claim -> delay -> reply delivered 10:41:05Z with a provider id, 0 `legacy_ai` claims.
- Other accounts unchanged (`ai_enabled=true`): Facebook (never received a message; token expires 2026-12-01 19:35Z; webhook subscription unverified), WhatsApp (no token, last inbound 2026-09-26), Salla WhatsApp (never received a message). No WhatsApp traffic reaches this system.
- Follow-up: watch `automation_message_claims.route` on Instagram for `legacy_ai` (expected none); Dashboard switch for `ai_enabled` not built (setting it is an operator SQL write).
Goal: an account can be Flow-only, so the AI autoresponder never answers there; ownership is still decided once per event in `automation_message_claims`.
- Phase 2 (PR #254, merged first): free text on a waiting button question re-asks the same question with its buttons (after the activation and document checks), a tap clears the `__reask_` counters, and at `MAX_REASKS=3` (button and typed questions) the conversation is handed to staff (`ai_handoff`, `_shared/conversationHandoff.ts`), the run is cancelled (`free_text`) and the result is `handled`, never the AI.
- Phase 1 (Flow-only PR, merged second): `channel_accounts.ai_enabled` (existing column, default true, no migration) is read by every milan-api account select; `ai_enabled=false` makes `legacyAnswer` skip the AI (`messageRouting.ts` `aiAllowed` / `answerUnlessAiDisabled`), record `unresolved_questions` and send nothing (`ai_disabled_for_account`). true/null = unchanged.
- No UI switch yet: the channels PATCH allowlist excludes `ai_enabled`; setting it is an operator SQL write with its own go. A Dashboard switch is a later, separate task.
- Deploy: re-pin PR #256 (all 7 protected workflows pinned to `34c0b3da`), milan-api dry run (run 46624059948) then real deploy (run 46624129424): version 147, contains `answerUnlessAiDisabled` and `reaskButtonQuestion`; first requests after the deploy all HTTP 200.
- Operator manual checklist (before enabling Flow-only on an account):
  1. Meta app dashboard > Instagram > Webhooks: callback URL is the milan-api webhook URL only (`.../functions/v1/milan-api/...`); not a Railway or other host. Subscribed fields include `messages` and `messaging_postbacks`.
  2. Meta app dashboard > WhatsApp > Configuration: callback URL is the milan-api webhook URL only.
  3. Messenger/Facebook Page webhooks (if used): callback URL is milan-api only.
  4. Instagram account settings > Apps and websites (and the Facebook Page's connected apps): exactly one app (ours) connected; remove any older/second app that could still receive messages.
  5. Railway: the old `server/` service is stopped or deleted (no running deployment), or at minimum receives no webhook traffic (its logs show no Meta webhook requests). Note: Railway can also serve the old website widget; confirm nothing customer-facing still depends on it.
  6. Tell Claude when done; then Claude runs the database check: no outgoing messages without a matching `automation_message_claims` row since the last check, and zero new `legacy_ai` claims expected after enabling.
- Enabling (only on the operator's signal, its own go): `UPDATE public.channel_accounts SET ai_enabled=false WHERE id='<account id>' AND tenant_id='<tenant id>';` Rollback: set it back to true. Then a live test: matching message -> Flow answers; non-matching -> silence + `unresolved_questions` row; free text on a button question -> the same question is re-sent; after 3 -> staff hand-over.
- Accepted as unverified (operator, 2026-12-01): deployed non-repo functions `conversation-previews`, `img-proxy`, `create-payment`, `wayl-webhook`, `channel-token-lifecycle`, `salla-test-products` (no AI paths suspected). Verified clean: `api` v110, `agent-prompt` v78, `meta-auth` v65.
- Out of scope, still AI: the website widget (milan-api and server).
- Known: re-asks still unsent when the cap hands over are not delivered (the outbox skips taken-over conversations); `flow-outbox-worker/aiEscalation.ts` keeps an inline copy of the hand-over patch (its test pins it import-free).

## Must NOT be reopened
- Q3 (uncertain delivery lifecycle): CLOSED.
- Q5 at Flow-path scope (retry idempotency): CLOSED. The legacy AI reply path was outside that scope.
- The pending `delay` outbox rows: INTENDED (inert markers).
- The 60-minute threshold: DEFERRED, not pending.
