# P0-1 + P0-2: Flow worker observability and silent-failure detection

Date: 2026-11-29 · Model: Sonnet, no subagents · Production access: read-only (`SELECT` on catalogs and the cron/pg_net tables, `query_logs`)
Implemented and tested on the ephemeral local PostgreSQL 16 (`tests/isolation/` harness). **Nothing was applied to production; no flag, cron job or secret was created.**

Required reading confirmed (verbatim):
- `docs/notes/work-protocol.md:8`: `4. **Loss before duplication.** Before asking "can it duplicate?", ask "can it silently disappear?".`
- `docs/notes/context-handoff.md:24-25`: `- **P0-1:** no alert on non-200 worker invocations (8,289 silent 401s).` and `- **P0-2:** no detection of stuck `sleeping` runs past `wake_at`.`
- `docs/audits/F-2b-plus-incident-11-09.md:31`: `(b) السجلات: نحو 8,289 استدعاء متتالياً بحالة 401 على النسخة 29، من 11-09 17:59:02 حتى 11-15 12:38:00.` (about 8,289 consecutive calls answered 401 on version 29, 11-09 17:59:02 to 11-15 12:38:00 UTC).

---

## 1. Pre-step 0: existing alerting (read-only)

| Question | Finding (evidence) |
|---|---|
| Sentry / Slack / mail / PagerDuty | **None.** Repo-wide search for `sentry`, `captureException`, `slack`, `webhook_url`, `mailgun`, `pagerduty`, `system_alerts` over `.ts/.mjs/.sql/.yml/.json` returned no file. |
| Health endpoint / status page | `supabase/functions/api/index.ts:71` has an operator-only `/health` for the `api` function; it says nothing about the Flow workers. `.github/workflows/flow-live-readonly-http-smoke.yml` is an unauthenticated read-only smoke run on PR/manual dispatch only ("NO SEND / NO AUTH"): it cannot see a Bearer mismatch and is not scheduled. |
| Structured logs with severity | Workers use `console.error/warn("[flow-worker] ...")` (e.g. `flow-runtime-worker/index.ts:65,68,85,148,151`), only **after** authentication. The rejected-Bearer path returns 401 without a log line (`index.ts:41-42`). Logs are not alerts. |
| Alerts / notifications table | Live and repo: only `flow_staff_notifications` (per-conversation staff inbox, unrelated). No system-level alert table. `flow-delivery-review` is a per-tenant owner console (queue, metrics): it would not show worker 401s. |
| Existing cron infrastructure | **Live `cron.job` (2 jobs, both active, `* * * * *`):** `milanochat-flow-durable-wake-v1` (POST `/functions/v1/flow-runtime-worker`, only `WHERE EXISTS` a due sleeping run) and `milanochat-flow-outbox-v1` (POST `/functions/v1/flow-outbox-worker`, only when a pending message/question exists). Both use `net.http_post` with the Bearer from Vault `flow_worker_service_role_key`. pg_cron 1.6.4, pg_net 0.20.4. The inbound-recovery and token-lifecycle cron jobs exist only as proposals, not live. |
| `function_edge_logs` | Exists (`query_logs` sources: `postgres_logs`, `edge_logs`, `function_edge_logs`, `function_logs`) and was the evidence source of F-2b+. It is reachable only through the Supabase Management API/MCP with an access token; **not queryable from SQL or from an Edge Function** without storing a management token, so it cannot drive an in-database detector. |
| **A queryable response log inside Postgres** | **Yes: `net._http_response`** (columns `id, status_code, content_type, headers, content, timed_out, error_msg, created`), written by every `net.http_post` call of the cron jobs, retained `pg_net.ttl = 6 hours`. Live now: 4 rows, all 200. During the incident every minute produced a 401 row in this table. Limitation: no URL column. |

**Conclusion: no alerting mechanism exists, so none is duplicated.** Options considered:
- **X** `system_alerts` table + operator query. Chosen for storage.
- **Y** reuse an existing log table with a threshold query in a cron. Chosen for the P0-1 *source* (`net._http_response`), which needs persistence because it is pruned after 6 h, so Y alone is not enough.
- **Z** external service: none configured; not used.

**Recommendation implemented: X + Y, no external dependency.** The detector is plain SQL on pg_cron: no HTTP, no Vault secret, so it cannot fail the way the worker's Bearer check failed.

## 2. Pre-step 1: thresholds and justification

Inputs: F-2b normal lateness of completed runs 8 to 58 s (18 runs); F-2b+ incident timeline (cron every minute; 8,289 consecutive 401; **six scattered 520/503/404 in 5.8 days**, about one background non-200 per day); `overdueGuard.ts` (`WAKE_OVERDUE_MIN_MINUTES=5`, the repo's own floor for "overdue"; ADR-003's 60-minute end-as-stale threshold is deferred because it would turn undetected outages into lost messages).

| Detector | Threshold (default, parameter) | Why this value | False-positive cost | False-negative cost |
|---|---|---|---|---|
| **P0-1** non-success (non-2xx or timeout, 423 excluded) | **≥ 5 in 10 min** (`p_http_failures`) | Background is about 1/day, so 5 in 10 min is far outside it; cron calls once a minute per worker, so 5 means 5 consecutive minutes of a worker failing | A real platform outage of ≥ 5 min also alerts: acceptable, it is a real incident | 4 or fewer in 10 min goes unseen (not a sustained failure) |
| **P0-1** auth class (401/403) | **≥ 3 in 10 min**, severity critical (`p_http_auth_failures`) | A rejected Bearer is deterministic, not a blip; 3 consecutive minutes is enough and gives the fastest signal for the exact incident class | Practically none (a legitimate 401/403 stream is never normal on these calls) | none for the incident class |
| 423 | excluded, counted as `gate_closed_423` | Documented "rollout gate closed" answer of the workers; a closed gate with overdue runs is caught by P0-2 | avoids permanent noise while the gate is intentionally closed | a closed gate with nothing due is correctly silent |
| **P0-2** stuck sleeping | **overdue > 10 min** warning (`p_stuck_warn`), **> 60 min** critical (`p_stuck_critical`) | About 10 times the largest observed lateness (58 s); tolerates a few skipped cron ticks or a worker restart; 60 min marks the point where ADR-003's end-as-stale rule would start destroying runs, so the alert must have fired long before | short worker hiccups under 10 min stay silent | a 5-minute outage is not alerted (it self-heals; the run is served late, within normal tolerance) |
| P0-1 resolve | 15 min without a trigger (`p_http_resolve_after`) | hysteresis against flapping | n/a | n/a |

Intentional holds are **not** stuck (no false alarm): global kill switch off, tenant switch off, channel/tenant paused (`flow_channel_temporarily_paused`), registry-blocked (`flow_registry_blocks_run`), live lease. The P0-2 predicate is copied from `flow_lease_due_runs` (`20261115160000`), so "stuck" means "the worker should have leased this and did not".

## 3. Design decisions

**A1 Storage.** `public.system_alerts` (id, `dedup_key`, `kind`, `severity` warning|critical, `status` open|acknowledged|resolved, `title`, `details` jsonb ≤ 8 KB, `first_seen_at`, `last_seen_at`, `checks_seen`, ack and resolve fields). One open row per key via partial unique index. `system_alert_state` holds the heartbeat (`last_check`) and `last_prune`. Write path: only the `SECURITY DEFINER` function `flow_observability_check()`. Read path: `service_role` / SQL editor. Dedup: 1000 detections = 1 row (`checks_seen` grows). Retention: ADR-009 (resolved 90 days, 10,000 cap, open never deleted).

**A2 P0-1 detection.** Runs inside `flow_observability_check()` on the proposed pg_cron job. Source: `net._http_response` rows from the last 10 minutes (`created <= now`). If the table does not exist the function still runs P0-2 and reports `http_source_present=false` in the heartbeat and the operator view. Alert content: window, counts (responses, failed, auth-rejected, 423), `status_counts` map (e.g. `{"401":5}`), first/last failure time, a 120-character whitelisted fragment of the newest failing answer and of the transport error, thresholds, and a note that the failing worker is inferred from the answer shape (`{"message":..}` = runtime worker, `{"error":..}` = outbox worker), because the log has no URL.

**A3 P0-2 detection.** Same function. Query over `automation_flow_runs` with the `flow_lease_due_runs` predicates (section 2). Alert content: count, tenants affected, `oldest_wake_at`, `oldest_overdue_seconds`, up to 5 oldest run ids, runs per tenant keyed by an 8-character hash (raw tenant ids are never stored; tested), thresholds and the predicate text.

**A4 Notification path.** Direct SQL, no push (honest limit):
```sql
SELECT * FROM public.system_alerts_status;   -- open_alerts, open_critical, last_check_age_s (detector alive?), http_source_present
SELECT id,severity,status,kind,title,first_seen_at,last_seen_at,checks_seen,details
  FROM public.system_alerts WHERE status IN ('open','acknowledged') ORDER BY severity DESC,last_seen_at DESC;
SELECT public.system_alert_ack(<id>,'<operator>','<note>');  -- records "seen"; does NOT close the alert
```
Alerts close automatically when the condition clears. A push channel (email, chat) would need an external service and secret: out of scope and recorded as a limit in ADR-008.

## 4. Files added / modified

Added:
- `supabase/migrations/20261129100000_flow_observability_alerts.sql`
- `tests/observability/run.mjs`, `tests/observability/fixtures/net_stub.sql`, `tests/observability/last_run.log`
- `docs/audits/P0-observability.md`
- `docs/decisions/ADR-008-flow-worker-observability.md`, `docs/decisions/ADR-009-alert-retention.md`

Modified:
- `tests/isolation/lib.mjs` (the catalog sweep now also covers tables named `system_alert*`; baseline results unchanged)

No existing migration, Edge Function, flag or config was changed. No Edge Function was added (the detector is SQL).

## 5. Test results (`node tests/observability/run.mjs`, local PostgreSQL 16.15, exit 0: 52 PASS, 0 FAIL, 0 SKIP)

| Test | Scenario | Result |
|---|---|---|
| O1 | P0-1: 5 x HTTP 401 → exactly one open **critical** alert with `status_counts {"401":5}` and the worker's own answer | PASS |
| O2 | P0-1 dedup: 100 x 401 then 50 x 502, 4 checks → **1 row**, `checks_seen=4`, `failed=150` | PASS |
| O3 | No false positives: 4 x 502, 200 x 200 and 500 x 423 → no alert; adding one 403 (5 failures) → warning | PASS |
| O4 | 2 x 401 → none; 3 x 401 → critical; 5 timeouts → alert (`timeout:5`) | PASS |
| O5 | Recovery with hysteresis: still open at +12 min, resolved (auto) at +30 min, a new burst opens a **new** row | PASS |
| O6 | P0-2: run 30 min overdue → warning with run id/count/age, no raw tenant id; at 90 min the **same row** escalates to critical | PASS |
| O7 | Exclusions: 5 min overdue, live lease, global switch off, tenant switch off, tenant inactive → no alert; control (all eligible) → alert | PASS |
| O8 | Recovery: the real `flow_lease_due_runs` leases the run → next check resolves the alert; further checks add nothing; a later stuck run opens a new row | PASS |
| O9 | Idempotency: two checks in one window → one row per detector (first check opens 2, second opens 0 and updates 2) | PASS |
| O10 | Acknowledge keeps one row; retention prunes resolved > 90 days only; open/acknowledged never pruned; heartbeat/view present | PASS |
| O11 | **Replay of the 11-09 shape** (a 401 per minute for 90 min, a run overdue from minute 1): P0-1 alert at the check 2.5 min after the first 401; P0-2 alert 10.5 min after `wake_at`; critical by minute 65; **2 rows total** | PASS |
| O12 | Schema: RLS on and 0 policies; 0 anon/authenticated privileges (SELECT/INSERT/UPDATE/DELETE all 42501) on both tables and the view; `service_role` SELECT only (no default-ACL over-privilege); 3 functions EXECUTE for `service_role` only; `search_path=''`; invalid parameters 22023; catalog sweep clean | PASS |
| O13 | No `net._http_response`: no crash, P0-2 still alerts, `http_source_present=false` visible | PASS |
| O14 | `ci_catalog`, `ci_public_execute`, `ci_drift` (baseline schema) still pass; full isolation suite re-run: 13/13 PASS (72 pass, 0 fail) | PASS |

Test-design corrections during development (not product defects): a response-timestamp helper placed rows in the future (O2/O5), one assertion was inverted (O3), and two UPDATE probes hit column errors before the privilege check (O12). All fixed before the recorded run.

## 6. Explicit answers

**If the 11-09 incident happened again tomorrow, would we be alerted?**
- **Today: NO.** The migration and cron job are not applied; nothing detects it (as in the incident).
- **After the rollout in section 7: YES, as a recorded alert, with latency** (O11 replay): the **P0-1 critical alert exists about 2.5 minutes after the first 401 plus up to one cron minute, so at most about 3.5 minutes**; the **P0-2 alert exists 10.5 minutes after the run's `wake_at` plus up to one cron minute, so at most about 11.5 minutes**, escalating to critical at 60 minutes. Two rows, not thousands.
- **But it is only seen when someone looks** (next question).

**What is the maximum silent failure window today?**
- **Today (nothing applied): unbounded.** Observed 5.8 days (499,261 s) in the incident; it ended only because someone noticed a late message.
- **After rollout:** the window until an alert *exists* is at most about 3.5 min (auth failures), about 5 min (other repeated failures), about 11.5 min (stuck run). The window until a *human sees it* equals the operator's polling interval, because there is no push notification. A stopped detector shows only as a growing `last_check_age_s`.

**Is the operator notified proactively or must they poll?**
**Must poll.** The alert is written to `system_alerts` within minutes, but nothing is sent. A scheduled check of `SELECT * FROM public.system_alerts_status` (for example a daily or hourly routine) is required until a push channel is chosen. A push channel needs an external service and a secret, which this task could not add; it is recorded in ADR-008 as the main residual gap.

## 7. Rollout notes (for the operator; none of this was executed)

1. **Apply the migration** `supabase/migrations/20261129100000_flow_observability_alerts.sql` (its guard refuses if the objects already exist or `20261115160000` is missing). Manual rollback SQL is in the migration header.
2. **Env flags: none required.** No Edge Function and no secret are involved.
3. **Create the cron job** (name and schedule proposed; verify the name is unused first):
```sql
SELECT cron.schedule('milanochat-flow-observability-v1','* * * * *',$$SELECT public.flow_observability_check();$$);
```
   Runs as `postgres` inside the database; one cheap query set per minute (the sleeping-run scan uses the existing partial index on `wake_at`, `net._http_response` holds at most 6 h of rows).
4. **Verify the first alert** with a drill, not a production write: call the runtime worker three times with a wrong Bearer through `net.http_post` (for example from the SQL editor); each answers 401 and does no work and each response is logged in `net._http_response`. After the next minute, `SELECT * FROM public.system_alerts_status;` must show an open critical alert (`status_counts {"401":3}`). It resolves itself 15 minutes after the last rejection. To check P0-2 without waiting, run `SELECT public.flow_observability_check(p_stuck_warn => interval '1 minute');` while a run is genuinely overdue (it writes only if something is really stuck).
5. **Can it be turned off safely?** Yes. `SELECT cron.unschedule('milanochat-flow-observability-v1');` stops it; the objects are inert without the job. A misfire can only add or update rows in `system_alerts` (no send, no charge, no run change, no flag); the worst case is noise, bounded by dedup (one row per condition) and the 10,000-row cap. Full removal: the rollback SQL in the migration header.
6. **Suggested follow-ups (not done):** a push notifier or an external scheduled poll; logging a line on a rejected worker Bearer; adding the migration to the isolation chain (needs the production manifest regenerated after it is applied, otherwise `S2` and `ci_drift` would see 4 extra objects).

### Limits of this work
- Local PG16 has no pg_net or pg_cron: the response log is a faithful stub (same table and columns), and the cron job was not executed. The first real firing is unverified until the drill in step 4.
- The detector was not run against production data; production reads were limited to `cron.job`, `net._http_response`, extension versions and log sources.
- `net._http_response` carries no URL; worker attribution in P0-1 is a heuristic (P0-2 is the cause-independent backstop).
- Session note: the cloud session's setup script failed at container build (exit 254); it was not touched and the work does not depend on it.
