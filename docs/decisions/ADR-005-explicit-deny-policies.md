# ADR-005: Explicit deny-all RLS policies on the Flow runtime tables

**Status:** PROPOSED — NOT APPROVED. This ADR remains PROPOSED until the operator explicitly approves it.

## Context
The Flow runtime tables (`automation_flow_runs`, `_outbox`, `_delivery_attempts`, `_activations`, `_publications`, `automation_message_claims` and 12 sibling `automation_*` tables) have RLS enabled, **zero policies** and no grants to `anon`/`authenticated`. The Supabase security advisor reports this as 41 `rls_enabled_no_policy` INFO findings (Phase 0, section 4). Isolation today is "safe by exclusion" (Phase 1a, section 5), now covered by `tests/isolation/` S1, S2, CATALOG.

## Proposal
Add an explicit policy per table and command for the client roles, for example `CREATE POLICY deny_all ON public.<t> FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);`, to (1) silence the advisor findings, (2) document the intent in the schema itself, (3) add a second line of defence if a grant is ever widened by mistake.

## Trade-offs
* Pro: a stray `GRANT SELECT` would still return 0 rows; the advisor output becomes quiet and meaningful; intent is visible in `pg_policies`.
* Con: a migration touching 40+ tables; policies are not consulted for roles that already lack privileges, so the primary control stays the REVOKE; `service_role` is unaffected (BYPASSRLS), so tenant isolation for the code path is NOT improved.
* The REVOKE-based control (ADR-007) is the control that CI enforces; policies would be defence in depth, not a replacement.

## Not done
No policy, migration or flag was created. Nothing was applied to any database. Any application needs a separate, explicitly approved migration task and a rollback file.

## Evidence
`docs/audits/F-3-phase0.md` (Q3, Q4), `docs/audits/F-3-phase1a.md` (Q5), `tests/isolation/S1_client_denied_tables.mjs`.
