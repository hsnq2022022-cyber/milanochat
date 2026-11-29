# F-3 Phase 1b-exec: isolation test suite and execution

Date: 2026-11-29 · Model: Sonnet, no subagents · Production access: read-only `SELECT` on catalogs only
Environment: ephemeral local PostgreSQL 16.15 in the container, unix socket only, no cloud resource, removed after each run.
Everything written: `tests/isolation/`, `docs/audits/`, `docs/decisions/` (ADR-005, 006, 007). No existing migration, function, config or code was modified.

Required reading confirmed (verbatim):
- `docs/notes/work-protocol.md:11`: `7. **Scope-bound verdicts.** Any SAFE claim is bound to the scope that was verified (for example "Flow path only"), not to the system as a whole.`
- `docs/notes/context-handoff.md:28`: `F-3 Phase 0 (READ-ONLY tenant-isolation environment readiness).` (the handoff file has not been updated since; this task is F-3 Phase 1b-exec)
- `docs/audits/F-3-phase1b-prep.md` N7 answer: `**Does `flow_claim_inbound` drift affect isolation? NO.** The live body differs from the repo migration by one predicate (`test_only` → `(test_only OR production_approved)`), which is tenant-scoped and affects routing only. Live equals the test fixture byte for byte (md5 `d67fcf35…`). All cross-tenant guards are in the unchanged part.`

**Scope-bound note (rule 7):** every PASS below covers the **database layer built from the repo** (grants, RLS state, FKs, uniques, SQL functions). Edge Function code is outside it (N4 was closed read-only in Phase 1b-prep).

---

## 1. Pre-step results

### Pre-step 0: runtime table DDL extracted from production (read-only)
- Method: `SELECT` on `pg_catalog` through the connected Supabase connector (columns, defaults, constraints, indexes, triggers, ACL, RLS flag, policies, comments). A first attempt to call the Supabase Management API directly with `curl` returned `401 Invalid access token`; nothing was read or written by it, and the connector path was used instead.
- Written to `tests/isolation/schema/<table>.sql` (6 files), each with the required header (extraction date, "NOT present in supabase/migrations/", drift statement), plus `schema/live_manifest.json` (md5 manifest of the 48 functions and 6 tables).
- Live state recorded in every file: **RLS enabled, not forced, 0 policies, ACL `{postgres=arwdDxtm/postgres, service_role=arwdDxtm/postgres}`** (no anon/authenticated/PUBLIC).

| Table | In `supabase/migrations/` as CREATE TABLE? | Drift vs the repo-built schema (`ci_drift`) |
|---|---|---|
| `automation_flow_runs` | **No** (proposal `supabase/proposals/automation_flow_runtime.review.sql` + recorded shape `tests/sql/fixtures/installed-flow-runtime.sql`; later columns via migrations `20261029125000..`) | columns and constraints equal; **1 production-only index** `flow_one_awaiting_input_per_conversation` (applied live from the proposal; migration `20261029125000` header lines 16-20 omits it deliberately) |
| `automation_flow_outbox` | **No** (same) | none |
| `automation_flow_activations` | **No** (same) | none |
| `automation_flow_publications` | **No** (same) | none |
| `automation_flow_delivery_attempts` | Yes (`20261028226000`, `20261115150000`) | none |
| `automation_message_claims` | Yes (`20261028220000`) | none in structure; ACL differs from the migration's grant (N3) |

### Pre-step 1: `flow_claim_inbound` fixture
- Fixture: `tests/sql/fixtures/production-flow-claim-inbound.sql`, copied byte-for-byte to `tests/isolation/fixtures/flow_claim_inbound.sql` (file md5 `faeb5409f737966158524b654aadd1df` for both).
- Body between the `$claim$` tags, recomputed: 2,716 bytes, **raw md5 `d67fcf35e9042857c4f488d45cd9f9b9`**. Same value as the live `md5(prosrc)` (Phase 1b-prep) and as `PROD_CLAIM_RAW_MD5` at `tests/flow-claim-begin-durable-run.test.mjs:37`. Confirmed.
- The harness loads it right after the repo migrations and before the migrations that depend on it (`lib.mjs`, step "PRODUCTION flow_claim_inbound fixture"); `ci_drift` re-verifies the built body against the production md5 on every run.

### Harness bootstrap (Part C step 1-3)
`node tests/isolation/setup.mjs smoke`: PostgreSQL 16.15 started, every step of the chain applied (synthetic base tables, Supabase default privileges, recorded installed-flow-runtime shape, 27 migrations in order, the production `flow_claim_inbound`, `consume_flow_reply_v2.sql`) with **no failed migration**, producing **exactly the 48 Flow functions production has** and 18 `automation_*` tables (production also has `automation_flow_drafts`, outside this chain). No infrastructure blocker occurred.

---

## 2. Per-scenario results (full run: `node tests/isolation/run_all.mjs`, exit 0; log in `tests/isolation/last_run.log`)

| Scenario | Status | Evidence (file:line, assertion, output) |
|---|---|---|
| **S1** anon/authenticated denied on the 6 tables | **PASS** (3/3) | `S1_client_denied_tables.mjs:18` 120 attempts (6 tables x anon, authenticated, authenticated JWT-A, JWT-B x SELECT/INSERT/UPDATE/DELETE/TRUNCATE) all SQLSTATE `42501`; `:22` all 6 tables RLS on, 0 policies; `:27` mutation: with a stray `GRANT SELECT ... TO anon` the same probe is allowed, so the method can detect a missing REVOKE |
| **S2** anon/authenticated denied EXECUTE on 48 functions | **PASS** (4/4) | `S2_...:12` function set = 48; `:14` names equal the production manifest; `:16` 0 functions executable by anon/authenticated/PUBLIC (`has_function_privilege` + `proacl`); `:33` 92 direct calls (46 non-trigger functions x 2 roles) all `42501` |
| **S3** A cannot SELECT/alter B's runs | **PASS** (7/7) | `S3_...:10,12` client contexts `42501`; `:16` `flow_cancel_run(A, run of B)` → `false`, whole-DB fingerprint unchanged; `:18` B's run still `awaiting_input`; `:20` takeover probe changes nothing; `:23` positive control `flow_cancel_run(B, run of B)` → `true`; `:26` documents that `service_role` sees both tenants' runs (BYPASSRLS) |
| **S4** A cannot execute B's flow | **PASS** (6/6) | `S4_...:31` 22 forged start calls (11 cases x canary/non-canary: B's flow, account, conversation, inbound, whole foreign event, unknown ids, other platform) return no row, fingerprint unchanged; `:33` A's own run untouched; `:37` `flow_resume_button_run(A, B's run)` → `false`; `:40` `flow_begin_durable_run_superseding(A, B's data)` → `NULL`; `:44` positive control: B starts its own flow |
| **S5** A cannot claim B's outbox | **PASS** (10/10) | `S5_...:21` six RPCs (`reserve`, `finish`, `fail`, `skip`, `store_ai_answer`, `apply_internal_effect`) with tenant A + B's outbox id → `false`, fingerprint unchanged; `:25` `flow_claim_outbox_ai` → `not_claimable`; `:26` B's row still `pending`, no attempt row; `:31` positive control `reserve(B, B's outbox)` → `true`; `:35` A cannot settle B's leased row |
| **S6** cross-tenant activation rejected (composite FK) | **PASS** (9/9) + 2 findings | `S6_...:16` 7 cross-tenant inserts (activation to B's publication, activation with B's account, publication with B's account, run with B's conversation, outbox to B's run, delivery attempt for B's outbox, claim with B's account) all `23503` naming the intended constraint; `:37,40` `flow_activate_revision` and `flow_publish_revision` refuse A + B's account. Findings (P2): see section 3 |
| **S7** outbox idempotency tenant-scoped | **PASS** (3/3) | `S7_...:8` same key accepted for A and B (2 rows); `:11` constraint is `UNIQUE (tenant_id, idempotency_key)`; `:14` same-tenant replay → `23505` |
| **N1** begin/finish delivery with another tenant's claim id (ADR-006) | **PASS** (14/14, documents current behaviour) + 1 finding | `N1_...:14` clients denied `42501`; `:19` no tenant argument; `:24` `flow_begin_delivery(B's claim)` → `true`; `:26` the row is written under the claim's tenant B, no mixing; `:28` change for B without a tenant check; `:30,32` idempotent and input-validated; `:37` `flow_finish_delivery(B's claim)` → `true`; `:39,40` state machine one-way; `:42` no row for A |
| **N3** service_role DELETE on `automation_message_claims` (ADR-007) | **PASS** (7/7, documents current behaviour) + 1 finding | `N3_...:8` migration grants only SELECT,INSERT (`20261028220000...sql:35-36`); `:11` live-equivalent privileges: SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER; `:19` canary-linked claim: DELETE stopped by FK `automation_flow_canary_claims_claim_fk` (`23503`); `:28` ordinary claim: DELETE succeeds; `:29` the cascade removed the Flow delivery attempt; `:32` replay of the same provider event then returns `acquired=true` |
| **CATALOG** sweep | **PASS** (5/5) | `CATALOG_...:7,13,15` 0 client privileges on any `automation_*`/`flow_*` table (pg_class + `information_schema.role_table_grants` + column privileges) and 0 client EXECUTE; `:20,23` mutation: a new table and function created without REVOKE are flagged for anon and authenticated |
| `ci_catalog` | **PASS** (exit 0) | 0 violations |
| `ci_public_execute` | **PASS** (exit 0) | 48 functions inspected, 0 violations (guards against a vacuous pass) |
| `ci_drift` | **PASS** (exit 0) with 4 accepted findings | 48 functions + 6 tables compared; 0 unaccepted drift. Accepted (listed in `drift_allowlist.json` with reasons): `flow_ai_generation_commit` CRLF-only; `flow_ai_generation_release` and `_reserve` differ only in SQL comments (production has none); `automation_flow_runs` extra production index |

Totals in the final run: 72 PASS, 0 FAIL, 0 SKIP, 8 FINDING lines. No scenario was skipped.

Test-design bugs fixed during development (not product defects): S6 first used already-claimed events and tripped unique constraints before the FKs; S7 had a wrong setup assertion; N3 initially assumed every claim could be deleted (the canary FK blocks that). All three were corrected before the recorded run.

---

## 3. Discovered issues (classification)

**P0: none. P1: none.** No scenario that asserts a security property failed.

| # | Class | Issue | Evidence | Status |
|---|---|---|---|---|
| 1 | **P2** | `claim_id` is a bearer token for `flow_begin_delivery` / `flow_finish_delivery`: any service-role caller holding another tenant's claim id can begin/finish that tenant's delivery attempt; the DB cannot reject it (no tenant argument). No row mixing. | N1 `:24-:37` | Accepted, ADR-006. Phase 2 option: add a tenant argument and check |
| 2 | **P2** (loss class per work-protocol rule 4) | `service_role` can `DELETE`/`UPDATE`/`TRUNCATE` `automation_message_claims` (migration intends SELECT,INSERT). An ordinary claim can be deleted, which cascades away the delivery attempt and lets a replay of the same event acquire a new claim. Canary-linked claims are protected only by an FK. Whether any code path deletes claims: not searched. | N3 `:11,:19-:32` | Accepted, ADR-007, not tightened |
| 3 | **P2** | Single-column FKs are not tenant-composite: `automation_flow_delivery_attempts.claim_id → automation_message_claims(id)`, and `automation_message_claims.conversation_id → conversations(id)` / `inbound_message_id → messages(id)`. The database accepts an attempt of tenant A referencing tenant B's claim, and a claim of tenant A referencing tenant B's conversation and message. The RPCs (`flow_claim_inbound` join on `tenant_id`) prevent it in normal operation; the constraints do not. | S6 `:44,45` (FINDING lines) | Open, candidate for Phase 2 (composite FKs) |
| 4 | **P2** | Default privileges give new tables and functions to `anon`/`authenticated`; isolation relies on every migration revoking. Nothing is exposed today (0 client privileges, 0 client EXECUTE). | CATALOG `:20,23` (mutation proves the sweep catches it), S1 `:27` | Mitigated by the new CI checks; **not yet wired into a CI workflow** (no config changes allowed here) |
| 5 | **P2** | Repo-vs-production drift: runtime table DDL not in `supabase/migrations/` (4 of 6 tables); production-only index `flow_one_awaiting_input_per_conversation`; `consume_flow_reply` applied live but defined only in `supabase/proposals/`; 3 `flow_ai_generation_*` bodies differ from the migration in comments/line endings only. | `ci_drift`, `drift_allowlist.json` | Documented and CI-pinned |
| 6 | info | By design, `service_role` bypasses RLS and sees both tenants (S3 `:26`). Row-level isolation for that role is the application's job. | S3 | n/a |

Environment limits of the harness (not issues): PostgreSQL 16 locally vs 17 in production (the `MAINTAIN` privilege `m` is normalised in `ci_drift`); `tenants`, `channel_accounts`, `conversations`, `messages` are the repo's synthetic minimal shapes, not production tables; no PostgREST, GoTrue, Vault, pg_net or Edge runtime.

---

## 4. Explicit answers

**Is there any anon/authenticated path to Flow data? NO** for the six runtime tables, the other `automation_*`/`flow_*` tables checked, and all 48 Flow functions (S1, S2, CATALOG, `ci_*`: 0 client privileges, 0 client EXECUTE, verified in the built schema and, read-only, in production in Phase 1a). The two policy-gated, client-reachable Flow-adjacent tables (`automation_flow_drafts`, `automation_comment_replies`) are the intended exception and were not re-tested here.

**Is tenant A isolated from tenant B on every tested surface? YES**, bound to the database layer and to every surface where a tenant can be expressed: client roles (S1, S2, S3), tenant-scoped RPCs for start, resume, supersede, activate, publish and every outbox operation (S3, S4, S5, S6), composite FKs (S6), tenant-scoped uniques (S7). Two documented surfaces are **not** enforced by the database, and are not isolation failures of the tested ones: the tenant-less claim-id RPCs (N1, ADR-006) and the single-column FKs (S6 findings). `service_role` itself is not row-isolated by design.

**What fails and needs fixing before Pilot?** Nothing failed; no P0/P1. Items to decide, none blocking the isolation result:
1. Wire `ci_catalog`, `ci_public_execute` and `ci_drift` into CI (needs a workflow change, approval required).
2. Decide on tightening `service_role` on the claims table: `REVOKE DELETE, UPDATE, TRUNCATE` (ADR-007), after confirming no code path needs it.
3. Decide on adding a tenant argument/check to `flow_begin_delivery` / `flow_finish_delivery` (ADR-006).
4. Decide on composite FKs for `delivery_attempts.claim_id` and the claims' conversation/message links (finding 3).
5. Bring the runtime table DDL and the live-only index under `supabase/migrations/`.

**Ready for Phase 2 (fixes)? YES.** The suite is a regression net with mutation self-checks: S1, S2, S3, S4, S5, S6, S7, CATALOG and `ci_*` must stay green across any fix. N1 and N3 intentionally pin today's behaviour and will fail when ADR-006/007 are acted on; they must be updated in the same change. Phase 2 inputs: items 2-5 above and ADR-005 (still PROPOSED).

---

## 5. Drift summary

1. **Runtime DDL not in migrations:** `automation_flow_runs`, `_outbox`, `_activations`, `_publications` exist in production from `supabase/proposals/automation_flow_runtime.review.sql` (and the recorded shape in `tests/sql/fixtures/installed-flow-runtime.sql`); marker `CREATED_BY_20261028180000_FLOW_RUNTIME` is not a migration file. Reference DDL is now in `tests/isolation/schema/`.
2. **Production-only index** on `automation_flow_runs`: `flow_one_awaiting_input_per_conversation` (from the proposal; the migration omits it deliberately).
3. **Function bodies:** `flow_claim_inbound` production body ≠ repo migration (one predicate, Phase 1b-prep; the harness uses the production body). `flow_ai_generation_commit` (CRLF) and `_release`, `_reserve` (comments) differ textually from migration `20261029310000`; executable text identical. `consume_flow_reply` is defined only under `supabase/proposals/`.
4. **Revision trigger:** live function `reject_automation_flow_revision_mutation` vs repo proposal `..._publication_mutation` (Phase 1b-prep); matches the installed-shape fixture used by the harness; behaviour (SQLSTATE `23514`) equal.
5. **Privileges:** `service_role` has `UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER` (+`MAINTAIN` on PG17) on the runtime tables; migration `20261028220000:36` grants SELECT,INSERT on the claims table (N3, ADR-007).
6. **Not re-checked here (still open from Phase 1b-prep):** `flow-internal-worker` and `generate-flow` deployed while their headers say not deployed; Edge Functions live without a repo directory; live migration history vs repo.

Session note: the cloud session's setup script failed at container build (exit 254). It was not touched; the suite does not depend on it (PostgreSQL 16 binaries were present).
