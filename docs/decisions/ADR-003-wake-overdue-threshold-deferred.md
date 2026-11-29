# ADR-003: `FLOW_WAKE_MAX_OVERDUE_MINUTES` threshold is deferred

**Status:** DEFERRED (not rejected)

## Decision
`FLOW_WAKE_MAX_OVERDUE_MINUTES` (proposed value: 60) is NOT adopted.

## Rationale
F-2b+ showed that such a threshold would have ended both affected runs as `stale` through `flow_cancel_run`, instead of allowing the late delivery. During an authentication outage longer than the threshold, every due run would be dropped on recovery: loss instead of delay. The incident class (the scheduler's credential being rejected by the worker) can recur and nothing currently detects it.

## Preconditions for adoption
1. Alerting on non-200 worker invocations.
2. Alerting on stuck `sleeping` runs past `wake_at`.

## Evidence
See `docs/audits/F-2b-readonly-closures.md` (section 2) and `docs/audits/F-2b-plus-incident-11-09.md` (sections 5 and 6).
