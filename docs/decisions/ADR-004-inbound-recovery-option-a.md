# ADR-004: Inbound recovery, Option A scoped to a single tenant

**Status:** PROPOSED — NOT APPROVED. This ADR remains PROPOSED until the operator explicitly approves it.

## Proposal
Use Option A (`inbound_recovery_tick`: flag + tenant registration + scheduler), scoped to a single tenant first.

## Rationale
Bounded blast radius. Option B (reprocess duplicates when no claim exists) changes the hot webhook path for all tenants at once and has no tests.

## Preconditions before approval
1. The SQL recovery tests pass on an isolated database (they were not executed in the audits).
2. Meta's redelivery policy is documented.

## Not done
No flag, cron or tenant registration was created. Nothing was implemented.

## Evidence
See `docs/audits/F-2b-readonly-closures.md` (section 4) and `docs/audits/F-2-runtime-delivery-recovery.md` (Q4).
