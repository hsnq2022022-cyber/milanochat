# ADR-008: Flow worker observability (P0-1 and P0-2)

**Status:** ACCEPTED (operator task P0-1 + P0-2). Implemented in the repo, **not applied** to any database; the cron job is proposed, not created.

## Context
Between 2026-11-09 17:59 and 2026-11-15 12:38 UTC, 8,289 consecutive HTTP 401 responses from `flow-runtime-worker` v29 went undetected for 5.8 days; two runs fell silent (F-2b+). pg_cron reported success every minute (it proves only that the SQL ran), the worker rejected the scheduler's Bearer before logging anything, and no alert existed. Work-protocol rule 4: "Loss before duplication. Before asking 'can it duplicate?', ask 'can it silently disappear?'".

## Decision
Two independent detectors, both inside PostgreSQL, run by one SQL function `public.flow_observability_check()` (migration `20261129100000_flow_observability_alerts.sql`) on a proposed pg_cron job:

| | P0-1 worker non-success | P0-2 stuck sleeping run |
|---|---|---|
| Source | `net._http_response`: the response log of the pg_cron to `net.http_post` jobs (pg_net 0.20.4, kept 6 h) | `automation_flow_runs` with the eligibility predicates of `flow_lease_due_runs` |
| Fires when | ≥ 5 non-2xx or timed-out responses in 10 min, or ≥ 3 of them 401/403. HTTP 423 (documented closed rollout gate) is not a failure | `sleeping`, `wake_at` overdue > 10 min, global and tenant switch on, no live lease, channel not paused, not registry-blocked |
| Severity | critical if ≥ 3 auth rejections; else warning | warning at 10 min overdue; critical at 60 min |
| Resolves | after 15 min without a trigger (hysteresis) | immediately when no run is stuck (exact state) |

Why two: P0-1 names the likely cause quickly (401 = scheduler credential/deploy), P0-2 is cause-independent and also covers a closed gate, a dead cron job or a lease that never commits. Neither depends on the worker, its Bearer, Vault or an HTTP hop, so neither can fail the way the worker's authentication failed.

Thresholds are function parameters (defaults above) and are tunable without a migration. Basis: normal lateness ≤ 58 s over 18 runs (F-2b); six scattered platform errors (520/503/404) in 5.8 days of ~8,289 calls, about one per day (F-2b+); cron cadence 1/min. 5 failures in 10 minutes is far outside that background; 3 consecutive auth rejections are deterministic, not a blip; 10 minutes overdue is about ten times the largest observed lateness.

Storage and notification: table `system_alerts` (one open row per `dedup_key`; a 5.8-day condition is one row with a growing `checks_seen`), heartbeat in `system_alert_state`, operator view `system_alerts_status`. Operator access is SQL (service_role / SQL editor); **there is no push notification**. Acknowledging (`system_alert_ack`) records that a human saw it and never closes it.

Security (ADR-007): RLS on, no policies, every client privilege revoked, `service_role` has SELECT only; writes only through three `SECURITY DEFINER` functions (search_path `''`) executable by `service_role` only.

## Reference incident
F-2b+: `docs/audits/F-2b-plus-incident-11-09.md`. Replayed in `tests/observability/run.mjs` O11: a 401 per minute for 90 minutes and a run overdue from minute 1 yield P0-1 at the check 2.5 minutes after the first 401 and P0-2 at 10.5 minutes after the wake time, with exactly 2 alert rows.

## Known limits
* Detection is recorded, not pushed: an operator must query (or a future notifier must poll) `system_alerts_status`. The dead-man case (the detector's own cron job stopped) is visible only as a growing `last_check_age_s`.
* `net._http_response` has no URL column: the failing worker is inferred from the body shape of the worker's own answer. Attribution is a hint; P0-2 is the authority.
* `net._http_response` is pruned after 6 h; the detector uses only the last 10 minutes, so a detector outage longer than 6 h loses the P0-1 evidence (P0-2 still sees the stuck runs).
* The workers log nothing on a rejected Bearer (`flow-runtime-worker/index.ts:41-42`); not changed here.

## If thresholds need tuning
Change the function defaults or the arguments of the cron command (no schema change); record the new values in this ADR. Too many warnings: raise `p_http_failures` or `p_stuck_warn`. Missed slow failures: lower them. Moving to push notification needs a separate decision (external channel, secret) and a new ADR.

## Not done
No flag, cron job or secret was created; nothing was applied to production.
