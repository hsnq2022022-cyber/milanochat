# ADR-001: Flow delivery is at-most-once

**Status:** ACCEPTED

## Decision
Flow delivery is at-most-once by design. A reserved outbox attempt cannot be retried through the current Flow path: `flow_reserve_outbox_delivery` inserts into `automation_flow_delivery_attempts` with `ON CONFLICT DO NOTHING` (primary key `(tenant_id, outbox_id)`), so a second reservation returns false.

## Scope
Bound to the **Flow path only**. This is not a system-wide guarantee and does not hold under all Meta or network conditions. The legacy AI reply path (`processExclusiveEvent`) was not audited for this property.

## Consequence
Silent loss is the primary risk, not duplication. An attempt that cannot be confirmed ends `uncertain` and is never resent (see ADR-002).

## Evidence
See `docs/audits/F-2-runtime-delivery-recovery.md` (Q3, Q5).
