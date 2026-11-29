# ADR-002: `uncertain` outbox rows are never auto-resent

**Status:** ACCEPTED

## Decision
Outbox rows in the `uncertain` state are never automatically resent. Resolution is human-only.

## Rationale
Whether Meta accepted the message is unknown. A resend risks a duplicate delivery to the customer.

## Reference case
The 2026-11-15 `uncertain` row, tied by enforced foreign keys to run `d8599fd1` (the run whose wake was 5.8 days late). Attempt reserved 2026-11-15 12:40:03.644506 UTC, marked `uncertain` 2026-11-15 12:40:04.271378 UTC, no provider message id, no failure class.

## Evidence
See `docs/audits/F-2-runtime-delivery-recovery.md` (Q3) and `docs/audits/F-2b-plus-incident-11-09.md`.
