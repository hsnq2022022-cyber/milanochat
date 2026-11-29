# ADR-009: Alert retention, deduplication and cleanup

**Status:** ACCEPTED (operator task P0-1 + P0-2).

## Decision
* **Deduplication:** at most one `open` or `acknowledged` row per `dedup_key` (`worker_http_failure`, `stuck_sleeping_run`), enforced by the partial unique index `system_alerts_one_open_per_key`. Repeated detections update `last_seen_at`, `details` and `checks_seen`; severity only escalates while the row is open. A condition that returns after being resolved opens a **new** row, so history shows separate episodes.
* **Resolution:** automatic (`resolved_by='auto'`): P0-2 as soon as no run is stuck; P0-1 after 15 minutes without a trigger (hysteresis against flapping). Acknowledged alerts are resolved the same way. Nothing is resolved by hand except through the detector.
* **Retention:** resolved alerts are kept 90 days (`system_alerts_prune(interval '90 days')`, run by the detector at most once per day and callable by `service_role`); at most 10,000 resolved rows are kept (oldest resolved go first). **Open and acknowledged alerts are never deleted**, however old.
* **Size bound:** `details` is capped at 8 KB per row (CHECK); the worst case is bounded at about 80 MB of resolved history plus a handful of open rows.
* **Privacy:** no message text, no `wa_chat_id`, no headers. Tenants appear only as an 8-character hash; run ids are stored (needed to act); worker answers are stored as a 120-character, character-whitelisted fragment.

## Rationale
The incident would have produced 8,289 rows without dedup; with it, one row records the whole 5.8 days. 90 days covers a quarterly review; the cap protects against an alert storm; keeping open alerts forever means an unresolved failure can never age out silently (work-protocol rule 4).

## Tuning
Retention and the cap are constants in `system_alerts_prune` and the daily call in `flow_observability_check`; change them with a migration and update this ADR.
