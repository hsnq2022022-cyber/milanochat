# ADR-007: Supabase default privileges require an explicit REVOKE in every migration

**Status:** ACCEPTED (operator decision recorded in the F-3 Phase 1b-exec task: test-only for the `service_role` over-privilege, no tightening).

## Context
`pg_default_acl` (verified live 2026-11-29) grants every new table in `public` `ALL` to `anon`, `authenticated`, `service_role`, and every new function `EXECUTE` to the same roles. A migration that forgets `REVOKE ... FROM PUBLIC, anon, authenticated` therefore creates a **client-reachable** object. All 6 Flow runtime tables and all 48 Flow functions currently have the revoke (0 client privileges), so nothing is exposed today.

## Decision
1. **Every migration that creates an `automation_*` / `flow_*` table or function MUST revoke explicitly** from `PUBLIC, anon, authenticated` and grant `service_role` only what it needs.
2. **CI enforces it:** `tests/isolation/ci_catalog.mjs` (tables), `ci_public_execute.mjs` (functions), plus `CATALOG` and S1/S2 (with mutation self-checks proving the sweeps detect a missing revoke). The allow-list of client-reachable Flow tables is `automation_flow_drafts` and `automation_comment_replies` (policy-gated), in `tests/isolation/lib.mjs`.
3. **Known, accepted drift (N3):** the default grant to `service_role` is not revoked by existing migrations, so `service_role` holds `UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER` on `automation_message_claims` (and the other runtime tables) although migration `20261028220000_webhook_exclusive_claim.sql:36` grants only `SELECT,INSERT`. This is not reachable by `anon`/`authenticated`. It is **documented, not tightened**, by `tests/isolation/N3_service_role_delete_claims.mjs`: ordinary claims can be deleted by `service_role` (which re-opens replay and cascades delivery evidence); canary-linked claims are protected only by an FK.

## Consequences
Isolation of the runtime tables remains "safe by exclusion" and depends on revokes staying in place. Tightening `service_role` is a separate migration and a separate approval.

## Not done
No grant was changed in any database.
