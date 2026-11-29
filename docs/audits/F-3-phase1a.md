# F-3 Phase 1a: Closing the Phase 0 reading gaps

Date: 2026-11-29 · Mode: READ-ONLY · Model: Sonnet, no subagents
Scope: test bodies, RPC bodies, EXECUTE grants. Nothing else.
Live access used: `SELECT` on `pg_proc`, `pg_class`, `pg_policies`, `pg_default_acl`, `pg_depend`, `pg_publication_tables`, `information_schema` (project `nmhefwvhoholcjrbbila`, production). No writes, no tests run, no resources created, no DDL.

Required reading confirmed (quotes verbatim):
- `docs/notes/work-protocol.md:8`: `4. **Loss before duplication.** Before asking "can it duplicate?", ask "can it silently disappear?".`
- `docs/notes/context-handoff.md:28`: `F-3 Phase 0 (READ-ONLY tenant-isolation environment readiness).`
- `docs/audits/F-3-phase0.md:162`: `**Recommendation: OPTION A**, with Option B kept as a later step only if HTTP-layer scenarios are required.` (Option A = local throwaway PostgreSQL 16.)

## Summary of what this phase established

1. **No `anon`, `authenticated` or PUBLIC EXECUTE exists on any Flow RPC.** 48 functions checked; 0 exposed. No P0 finding.
2. **No Flow RPC uses `auth.uid()` or checks the caller's role.** Every RPC trusts the caller-supplied `p_tenant`. The only barrier is the EXECUTE grant. If one grant were ever widened, there is no second line of defence inside the function.
3. **The `service_role` drift on `automation_message_claims` is explained.** It comes from Supabase default privileges. It is not a tenant-leak path.
4. **Standing hazard (new):** `pg_default_acl` grants EXECUTE on every new function, and all privileges on every new table, in `public` to `anon` and `authenticated`. Isolation holds only because each migration explicitly revokes. It is a regression risk, not a current leak.
5. **Two Flow-adjacent tables are client-reachable by design**, gated by real RLS policies (`automation_flow_drafts`, `automation_comment_replies`). They are outside the six runtime tables.

---

## 1. Test bodies summary (Q1)

### Honest scope statement
Phase 0 found 78 test files touching the Flow tables, Flow RPCs or the security/isolation themes. I did **not** read every body line by line. Method:
- **Read in the relevant sections (tenant-A-vs-B assertions and role/grant assertions):** `flow-claim-begin-durable-run.test.mjs`, `flow-durable-button-run.test.mjs`, `flow-publication-rpcs-sql.test.mjs`, `flow-outbox-lease-recovery-sql.test.mjs`, `flow-inbound-recovery-sql.test.mjs`, `flow-multichannel-support.test.mjs`, `flow-delivery-failure-sql.test.mjs` (fixture and assertions), `security-channel-accounts-hardening-sql.test.mjs`, `tests/sql/flow-runtime-rls.test.sql` (whole file), `tests/sql/flow-outbox-delivery.test.sql` (head), plus the fixtures of `flow-internal-worker.test.ts` and `flow-lifecycle-integration.test.ts`.
- **Classified by a static scan for the remaining files** (test count, real-PG vs mock vs static-source-match, A/B markers). A scan hit is not a verified assertion. Those files are marked "scan-level".

### Classification of all 78 files (counts from the scan)
| Class | Files | What they do |
|---|---|---|
| **Real throwaway PG (SQL behaviour)** | 25 of 28 `.mjs` suites (e.g. `flow-claim-begin-durable-run`, `flow-durable-button-run`, `flow-publication-rpcs-sql`, `flow-outbox-lease-recovery-sql`, `flow-inbound-recovery-sql`, `flow-multichannel-support`, `flow-delivery-failure-sql`, `flow-run-lifecycle`, `flow-takeover-resume`, `security-*-sql`) | Start a temporary local PG cluster, load the real migrations (some via "production body" fixtures), drive the RPCs through `psql` as `service_role`, `authenticated` or `anon`. |
| **Disposable SQL scripts** | 15 files in `tests/sql/` (tests plus bootstrap/fixture scripts) | Run in CI against a disposable `postgres:17` (workflow `flow-batch7-rls-ci.yml` and others). |
| **Mock / double (TypeScript handlers)** | 29 of 35 `.test.ts` (e.g. `flow-outbox-worker`, `flow-internal-worker`, `flow-multi-active-selection`, `flow-keyword-trigger`) | Run edge-function handler code against in-memory fakes. No real DB. They prove handler logic, not database isolation. |
| **Static source-match only** | the first test (`test(... migrations, rollbacks exist ...)`) in nearly every `.mjs` | `readFileSync` plus regex over the migration text. Always runs, proves text only. |
| **Real PG + real handlers** | `flow-lifecycle-integration.test.ts` (header: "real worker handlers, throwaway PostgreSQL 16", 40 steps) | The most end-to-end suite; it has tenant B fixtures (`ACCB`, `bflow`) and a cross-tenant case (`:808`). |

All real-PG suites skip with a message when PG binaries are absent. A "green" run without binaries proves only static checks.

### Tenant-A-vs-B assertions that exist (verified by reading)
| Test (file:line) | What is actually asserted | Layer |
|---|---|---|
| `flow-claim-begin-durable-run.test.mjs:517` test 8 | For both `canary` modes, a table-driven list of ~26 forged calls (B with A's event, A with B's account/conversation/inbound, unknown ids, wrong platform, each argument NULL): every call returns `[]`, and a whole-DB fingerprint (`fp`) is unchanged. A's existing run is untouched. Legitimate calls still work afterwards. | RPC `flow_claim_begin_durable_run` (real PG) |
| `flow-claim-begin-durable-run.test.mjs:667` test 9a | `has_function_privilege` is `false` for `anon`, `authenticated`, `public` and `true` for `service_role`; `psql` as `anon`/`authenticated` fails with `42501`; zero rows written. Function attributes pinned (`SECURITY INVOKER`, `search_path=""`). Hostile `search_path` test. | EXECUTE boundary for one RPC |
| `flow-durable-button-run.test.mjs:351` test 3 | Cross-tenant, wrong account/platform/conversation, unknown run, forged ids refused for `flow_begin_durable_run` / `flow_resume_button_run`, with a no-row-written fingerprint after each. | RPC |
| `flow-outbox-lease-recovery-sql.test.mjs:220` | Another tenant's id never finishes the row (`recover(db,B,a.id)` is `false`, state stays `leased`); each tenant's own row is finished. | RPC `flow_finish_outbox_delivery` |
| `flow-inbound-recovery-sql.test.mjs:355` | A tenant-scoped sweep never touches another tenant; a tenant not opted in is never swept; finishing with the wrong tenant does nothing; owner status view exposes only metadata columns. | RPC lease/finish + view |
| `flow-multichannel-support.test.mjs:429-450` | Unregistered account, wrong platform, cross-tenant claim, cross-tenant resume: refused, no writes. | RPC |
| `flow-publication-rpcs-sql.test.mjs:157-239` | Per-tenant revision counters (B starts at 1), "actor is not the tenant owner" refused, "account of another tenant" refused for publish and activate, rate-window pruning never touches another tenant's rows. `:289` asserts `has_function_privilege` false for `anon`/`authenticated`. | RPC publish/activate/deactivate/rate |
| `flow-publication-rpcs-sql.test.mjs:252-268` | Concurrent publication: each tenant gets its own gapless 1..4. | RPC |
| `flow-delivery-failure-sql.test.mjs:451` | `finish(db,B,…)` for A's claim → `false` ("foreign tenant -> false"). | RPC `flow_fail/finish` |
| `tests/sql/flow-outbox-delivery.test.sql:18` | `RAISE EXCEPTION 'Cross tenant send reservation'` guard on `flow_reserve_outbox_delivery`. | RPC |
| `tests/sql/flow-runtime-rls.test.sql` (whole file, 89 lines) | As `service_role` only: published revision immutable (UPDATE and DELETE raise `check_violation`), activation defaults `is_active=false`, event-receipt replay is `unique_violation`, outbox `(tenant_id, idempotency_key)` duplicate is `unique_violation`, metrics PII check. **No tenant B, no `anon`/`authenticated`.** | Constraints, single tenant |
| `security-channel-accounts-hardening-sql.test.mjs:257,298` | `authenticated` as A sees 0 rows of B's `channel_accounts`; `service_role` duplicate across tenants → `23505`. | A different table, not a Flow table |
| `flow-comment-replies-sql.test.mjs:291-293` | `anon` has no SELECT and `authenticated` has no INSERT/UPDATE on `automation_comment_replies`. | Flow-adjacent table |

Role-switching tests (`SET ROLE authenticated`) in `flow-credits-pause.test.mjs:264`, `flow-outbox-ai-retry.test.mjs:332`, `flow-run-lifecycle.test.mjs:386`, `flow-takeover-resume.test.mjs:375`: header-level only (they test denial of the migration's new objects); I did not read each.

### What is NOT asserted anywhere I read
- **No test checks that `anon`/`authenticated` are denied SELECT/INSERT/UPDATE/DELETE on the six runtime tables** (`automation_flow_runs`, `automation_flow_outbox`, `automation_flow_delivery_attempts`, `automation_flow_activations`, `automation_flow_publications`, `automation_message_claims`). Only `automation_comment_replies` has this check.
- **No test catalogs all Flow functions at once** for client EXECUTE. Denial is asserted per function inside each migration's own suite.
- **No test asserts tenant-scoping for `flow_begin_delivery` / `flow_finish_delivery`** (they take no tenant, see Q2). The only reference is `tests/flow-delivery-*`/`security` scan hits; unverified.
- **Mock tests** (TypeScript) never exercise real FK or unique constraints.
- `flow-claim-begin-durable-run.test.mjs:117` states the production `flow_claim_inbound` body **differs from the repo body** (md5 pinned). So the repo migration is not authoritative for that function; the live DB is.

---

## 2. RPC bodies summary (Q2)

Source of truth for bodies: the **live** definitions in `pg_proc.prosrc` (authoritative, since the repo and live differ for at least `flow_claim_inbound`). File:line below is the latest repo definition.

Tallies across **48** Flow-related functions in `public`:
- **0** call `auth.uid()`; **0** check `current_user`/`session_user`/`auth.role()`. Their identity model is "the caller (an edge function holding the service key) supplies the tenant".
- **4** are `SECURITY DEFINER` (`consume_flow_reply`, `flow_ai_generation_reserve`, `flow_ai_generation_commit`, `flow_ai_generation_release`), all with `search_path=""`. The other 44 are `SECURITY INVOKER`, also `search_path=""` (0 functions without a pinned `search_path`).
- **37** take a tenant parameter (`p_tenant` / `p_tenant_id`); **11** do not (9 callable functions plus 2 trigger functions, listed below).

### Functions taking a tenant parameter, 37 (scoping filter from the live body; grouped rows cover several functions)
| Function (repo file:line of latest definition) | Tenant filter in body (live) | Validates caller identity? |
|---|---|---|
| `flow_publish_revision` (`20261115170000_flow_publication_rpcs.sql:134`) | `WHERE t.id=p_tenant_id AND t.user_id=p_actor_id AND t.is_active`; `WHERE a.id=p_account_id AND a.tenant_id=p_tenant_id` | `p_actor_id` checked against `tenants.user_id`; not `auth.uid()` |
| `flow_activate_revision` (`:196`) | `WHERE s.tenant_id=p_tenant_id AND s.enabled …`; joins `channel_accounts a ON a.tenant_id=t.id` | actor/tenant checked via parameters |
| `flow_deactivate_revision` (`:248`) | `WHERE t.id=p_tenant_id AND t.user_id=p_actor_id`; `a.tenant_id=p_tenant_id` | same |
| `flow_publication_rate_allow` (`:274`) | `tenants WHERE id=p_tenant_id`; `ON CONFLICT(tenant_id,window_start)` | no |
| `flow_claim_inbound` (`20261028220000:38`; **live body differs from repo**) | `WHERE m.id=p_inbound_message_id AND m.tenant_id=p_tenant_id`; `c.tenant_id=m.tenant_id`; `a.tenant_id=c.tenant_id` | no |
| `flow_claim_inbound_durable` (`20261029170000:221`) | same pattern | no |
| `flow_claim_begin_durable_run` (`20261029330000:228`) | **No filter of its own**: all-NULL guard, then delegates to the two claim functions and `flow_begin_durable_run_superseding`; the cross-tenant checks run inside them (proved by test 8) | no |
| `flow_begin_durable_run` (`20261029350000:82`) | `JOIN messages m ON m.tenant_id=cl.tenant_id AND m.id=cl.inbound_message_id`; same for `conversations`, `channel_accounts` | no |
| `flow_begin_durable_run_superseding` (`20261029190000:136`) | `WHERE run.tenant_id=p_tenant AND run.conversation_id=p_conversation` | no |
| `flow_resume_button_run` (`20261029230000:389`) | `WHERE tenant_id=p_tenant AND id=p_run AND run_status='awaiting_input'`; `tenant_id=p_tenant AND enabled AND production_approved` | no |
| `flow_begin_comment_run` (`20261029300000:406`) | joins on `a.tenant_id`, `c.tenant_id=a.tenant_id AND c.id=p_conversation AND c.account_id=a.id`, `m.tenant_id=a.tenant_id` | no |
| `flow_commit_run_step` (`20261029300000:238`) | `FROM automation_flow_runs WHERE id=p_run AND tenant_id=p_tenant FOR UPDATE`; `x.tenant_id=p_tenant AND x.enabled` | no (lease token separately) |
| `flow_cancel_run` (`20261029130000:192`) | `WHERE r.tenant_id=p_tenant AND r.id=p_run FOR UPDATE` | no |
| `flow_conversation_human_takeover` (`20261029150000:119`) | `WHERE c.tenant_id=p_tenant AND c.id=p_conversation` | no |
| `flow_channel_temporarily_paused` (`:152`) | `tenants WHERE id=p_tenant`; `ca.tenant_id=p_tenant AND ca.id=p_account` | no |
| `flow_registry_blocks_run` (`20261115160000:109`) | `g.tenant_id=p_tenant AND g.channel_account_id=p_account` | no |
| `flow_reserve_outbox_delivery` (`20261029300000:307`) | `WHERE s.tenant_id=p_tenant AND o.id=p_outbox AND s.enabled`; run join on tenant | no |
| `flow_finish_outbox_delivery` (`20261029210000:350`) | `WHERE tenant_id=p_tenant AND id=p_outbox …` (3 statements) | no |
| `flow_fail_outbox_delivery` (`20261115150000:245`) | `WHERE o.tenant_id=p_tenant AND o.id=p_outbox`; attempts `tenant_id=p_tenant AND outbox_id=p_outbox` | no |
| `flow_skip_outbox_effect` (`20261029130000:358`) | `WHERE tenant_id=p_tenant AND id=p_outbox` | no |
| `flow_apply_internal_effect` (`20261028228000:57`) | `WHERE tenant_id=p_tenant AND enabled AND test_only`; `r.tenant_id=o.tenant_id` | no |
| `flow_claim_outbox_ai` / `flow_store_outbox_ai_answer` / `flow_finish_outbox_ai` (`20261029140000:122/182/206`) | `WHERE x.tenant_id=p_tenant AND x.id=p_outbox` (token also required for store/finish) | no |
| `flow_claim_comment_reply` / `flow_finish_comment_reply` (`20261029300000:513/569`) | `WHERE s.tenant_id=p_tenant AND x.id=p_outbox`; `cr.tenant_id=p_tenant AND cr.run_id=o.run_id` | no |
| `flow_record_meta_delivery` (`20261028229000:37`) | `WHERE d.tenant_id=p_tenant AND d.provider_message_id=p_provider_message_id` | no |
| `flow_inbound_routing_failed` / `_resolved` (`20261029340000:146/199`) | `m.tenant_id=p_tenant AND m.direction='in'`; `r.tenant_id=p_tenant AND r.channel_account_id=p_account` | no |
| `flow_inbound_recovery_lease` (`20261029360000:187`) | `(p_tenant IS NULL OR m.tenant_id=p_tenant)`: **optional** tenant, `NULL` sweeps all tenants | no |
| `flow_inbound_recovery_finish` / `_live_resolved` (`:283/:330`) | `x.tenant_id=p_tenant AND x.inbound_message_id=p_inbound`; `o.tenant_id=p_tenant` | no |
| `flow_staff_can` (`20261028227000:71`) | `t.id=p_tenant AND t.user_id=p_actor`; `m.tenant_id=p_tenant AND m.user_id=p_actor AND m.status='active'`; `c.tenant_id=p_tenant` | actor param vs membership; not `auth.uid()` |
| `flow_ai_generation_reserve/commit/release` (`20261029310000:127/207/235`, `SECURITY DEFINER`) | `g.tenant_id=p_tenant_id AND g.request_id=p_request_id`; `tenants WHERE id=p_tenant_id FOR UPDATE` | no |
| `consume_flow_reply` (`supabase/proposals/consume_flow_reply_v2.sql:17`, `SECURITY DEFINER`; **applied live, defined only under `proposals/`**) | `WHERE t.id=p_tenant_id`; `c.tenant_id=m.tenant_id` | no |

### Functions without a tenant parameter (9 callable + 2 triggers): the cross-tenant surface to test
| Function | Keyed by | Observation (live body) |
|---|---|---|
| `flow_begin_delivery(p_claim_id, p_request_fingerprint)` (`20261028224000:40`) | claim UUID | Looks up `automation_message_claims WHERE id=p_claim_id`, then inserts an attempt using the claim's own `tenant_id`. No caller tenant is compared. A caller holding a valid claim id of another tenant can create that tenant's attempt row. |
| `flow_finish_delivery(p_claim_id, p_status, p_provider_message_id)` (`:58`) | claim UUID | `UPDATE … WHERE claim_id=p_claim_id AND status='attempting'`: no tenant filter, no actor check. |
| `flow_queue_uncertain_deliveries(min_age, limit)` (`:78`) | none (global sweep, bounded 1..10080 min, 1..500) | Operates across all tenants by design. |
| `flow_lease_due_runs(p_limit)` (`20261115160000:157`) | none (global sweep) | Leases due runs for all tenants; per-row it joins `x.tenant_id=run.tenant_id` and the registry guard. |
| `flow_expire_waiting_runs`, `flow_end_stale_paused_runs`, `flow_skip_blocked_outbox`, `flow_queue_outbox_human_review`, `flow_resolve_duplicate_active_runs` | none (global sweeps) | Use per-row `tenant_id` joins; no caller scoping. |
| trigger functions `flow_guard_one_active_run`, `reject_automation_flow_revision_mutation` | trigger | Not callable as RPCs. |

The claim-id functions rely on claim UUIDs being unguessable and on every caller being a trusted service. Nothing in the database enforces that a claim belongs to the caller's tenant.

### Where users actually reach an RPC
Only `flow-publication` is user-JWT-facing. It verifies the bearer with `client.auth.getUser(...)` (`supabase/functions/flow-publication/index.ts:176`), derives the tenant from `tenants.user_id = auth.user.id` (`:178-182`), re-checks the account against that tenant (`:253-255`), and passes the derived `tenantId` into `flow_publish_revision` / `flow_activate_revision` / `flow_deactivate_revision` / `flow_publication_rate_allow` (`:106-107`, `:187`, `:470`, `:501`, `:522`). Every other RPC call site (`milan-api`, `flow-runtime-worker`, `flow-outbox-worker`, `generate-flow/credits.ts`) is webhook- or worker-driven. I did not audit those edge-function call sites for how each derives `p_tenant`: **UNKNOWN, out of scope for this phase** (needs a read of each handler's tenant derivation; see Q6, scenario N4).

---

## 3. EXECUTE grants matrix (Q3)

Live catalog, `public` schema, all 48 functions matched by body/name against the Flow tables or `flow_*` naming.

| Check | Result |
|---|---|
| Functions examined | 48 |
| `has_function_privilege('anon', …, 'EXECUTE')` true | **0** |
| `has_function_privilege('authenticated', …, 'EXECUTE')` true | **0** |
| `proacl IS NULL` (default PUBLIC execute) | **0** |
| Explicit PUBLIC (`=X/…`) entry in `proacl` | **0** |
| ACL on every function | `{postgres=X/postgres,service_role=X/postgres}` |
| Functions executable by `service_role` | 48 / 48 |

Per-function grant matrix (identical for all 48; listing the groups):

| Function group | anon | authenticated | PUBLIC | service_role | postgres (owner) |
|---|---|---|---|---|---|
| All 48 listed in Q2 (tenant-param, tenant-less, secdef, triggers) | no | no | no | **EXECUTE** | EXECUTE |

A second query (functions matched by `prosrc` against `automation_` / `flow_` that are **not** named `flow_*` / `consume_flow_reply` / `reject_*`) returned **0 rows**: no other function in `public` touches these tables.

**P0 finding (anon/authenticated/PUBLIC EXECUTE on a Flow RPC): NONE.**

Related catalog facts (needed for Q5):
- **Default privileges are open to clients.** `pg_default_acl` for role `postgres` and `supabase_admin` in schema `public`: new functions get `anon=X, authenticated=X, service_role=X`; new tables get `anon, authenticated, service_role = arwdDxtm`. Every migration must therefore revoke explicitly, as the repo's migrations do (e.g. `20261028220000…sql:35` `REVOKE ALL … FROM PUBLIC,anon,authenticated`). A forgotten `REVOKE` on a future function or table would be born client-callable. Today's live state shows none.
- **Table grants (six runtime tables):** each has ACL `{postgres=arwdDxtm/postgres,service_role=arwdDxtm/postgres}`. No `anon`/`authenticated`/PUBLIC entry; no column-level grants for them on these six tables.
- **Views:** `automation_inbound_recovery_status` (depends on `automation_inbound_recovery`) has `security_invoker=true` and ACL `{postgres, service_role}` only; `anon`/`authenticated` have no SELECT. No view depends on the six runtime tables.
- **Realtime publications:** `pg_publication_tables` returned **0** rows for any `automation_*` / `flow_*` table. There is no realtime path to these tables.

---

## 4. service_role drift analysis (Q4)

| | Privileges on `public.automation_message_claims` |
|---|---|
| Migration `20261028220000_webhook_exclusive_claim.sql:35-36` | `REVOKE ALL … FROM PUBLIC,anon,authenticated;` then `GRANT SELECT,INSERT … TO service_role;` |
| Live `pg_class.relacl` | `{postgres=arwdDxtm/postgres, service_role=arwdDxtm/postgres}` |
| Live `role_table_grants` for `service_role` | DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE (grantor `postgres`) |
| **Delta (extra vs migration)** | **DELETE, UPDATE, TRUNCATE, TRIGGER, REFERENCES** (grantor `postgres`; ACL letters `d`, `w`, `D`, `t`, `x`; `m` MAINTAIN also present in `arwdDxtm`) |

**Cause (supported by evidence):** `pg_default_acl` (role `postgres`, schema `public`, objtype `r`) grants `service_role=arwdDxtm` on every table created by `postgres`. The migration's `REVOKE` names only `PUBLIC, anon, authenticated`, so the default grant to `service_role` was never removed and `GRANT SELECT,INSERT` was additive. All six runtime tables show the identical ACL, which fits a uniform pattern, not a one-off manual grant. I did not read the history of who ran what, so "default-ACL mechanism" is the best-supported explanation, not a proven one.

**Classification: BENIGN for tenant isolation; a least-privilege and data-loss drift.**
- Not a tenant leak: `service_role` has `BYPASSRLS`, so these privileges add nothing to what it can already read or write on a table it can `SELECT`. No client role holds any privilege on the table.
- Not reachable from a less-trusted path: the only holders are `postgres` (owner) and `service_role`.
- Integrity relevance (work-protocol rule 4, "loss before duplication"): `DELETE`/`TRUNCATE` on the claims table is the privilege that could make claims silently disappear, after which a webhook replay could be re-processed and re-delivered. The repo's own test title says the migration is "service_role only, no DELETE" (`flow-claim-begin-durable-run.test.mjs:63`). That guarantee is not what the live table shows. Whether any code path issues DELETE/TRUNCATE on this table: **UNKNOWN** (not searched; out of scope).
- Because the same default applies to all six tables, the same delta presumably exists on the other five. The repo ACL intent for those tables was not compared individually here. That comparison is **UNKNOWN**.

---

## 5. Isolation posture verdict (Q5)

**Current posture: SAFE BY EXCLUSION, not safe by policy.**

- **Runtime tables (the six, plus the other `automation_*` runtime tables):** RLS on, zero policies, zero client grants. A client role cannot read or write them directly. Policies would not even be consulted for `anon`/`authenticated`, since the privilege check fails first.
- **RPCs:** every Flow RPC is executable only by `service_role`/`postgres`. None verifies the caller's identity. All 37 tenant-taking functions filter by the passed tenant, but they trust it. 9 callable functions take no tenant at all (claim-id or global sweeps).
- **Path from a user to Flow data:**
  - **To the six runtime tables, the Flow RPCs, the recovery view, realtime:** none found. The user-reachable route is through edge functions running as `service_role`. `flow-publication` derives the tenant from the verified JWT (`index.ts:176-182`). Other edge functions: UNKNOWN (not audited).
  - **To drafts:** `automation_flow_drafts` is client-readable and writable by design: `authenticated` has SELECT/INSERT/UPDATE (column-level), gated by three real RLS policies requiring `EXISTS (tenants t WHERE t.id = tenant_id AND t.user_id = auth.uid())`. This is **safe by policy**, tested by `tests/sql/flow-drafts-rls.test.sql` (CI).
  - **To comment replies:** `automation_comment_replies` has `authenticated` column-level SELECT (including `comment_text_encrypted`, `from_id`, `from_name`) gated by the policy `tenant_id IN (SELECT t.id FROM tenants t WHERE t.user_id = auth.uid())`. This is **safe by policy**. `anon` has nothing. It is outside the six tables but is client-visible Flow data.
- **Defence in depth that does exist:** composite `(tenant_id, …)` foreign keys, `unique(tenant_id, …)` keys, tenant joins inside every body, `search_path=""` on every function, hostile-`search_path` test. These prevent a *trusted* caller's bug from crossing tenants through constraint violations or filtered writes; they do not stop a caller that passes another tenant's id with a valid combination.
- **What would break isolation:** (1) a future migration that forgets `REVOKE` (defaults are open); (2) any edge function that derives `p_tenant` from request input instead of an authenticated session; (3) claim-id leakage (tenant-less RPCs).

---

## 6. Revised test scenarios (Q6)

Phase 0 listed seven scenarios. Statuses below.

### Still valid (unchanged or lightly adjusted)
| # | Phase 0 scenario | Status | PASS | FAIL | What it proves |
|---|---|---|---|---|---|
| 1 | Client roles denied on all Flow tables | **VALID, high value.** Confirmed uncovered for the six runtime tables. | `anon`/`authenticated` SELECT/INSERT/UPDATE/DELETE on each → `42501` and `has_table_privilege` false | Any success, or a silent empty result instead of `42501` | The exclusion that isolation depends on |
| 2 | Cross-tenant FK integrity | **VALID.** Bodies confirm composite FKs are the deepest guard. | Insert with `tenant_id=A` and `run_id`/`outbox_id`/claim of B → `23503` | Row inserted | DB-level backstop independent of RPC filters |
| 3 | Outbox idempotency tenant-scoped | **VALID, partly covered** (`flow-runtime-rls.test.sql` proves the same-tenant duplicate). Missing half: same key for B succeeds. | A and B both accept `k`; A's second `k` → `23505` | B blocked, or A duplicate accepted | `unique(tenant_id, idempotency_key)` |

### Adjusted (based on RPC bodies)
| # | Phase 0 scenario | Adjustment | PASS | FAIL | What it proves |
|---|---|---|---|---|---|
| 4 | Cross-tenant activation rejected | **Largely covered** by `flow-publication-rpcs-sql.test.mjs:157-206`. Adjust: add *forged `p_actor_id`* (actor = another tenant's owner) and *revision/flow_key of another tenant*. | Publish/activate/deactivate with A's tenant and B's actor/account/flow → refused, no row | Any state change | Actor binding that substitutes for `auth.uid()` |
| 5 | Tenant A cannot start or advance a run for B | **Covered** by test 8 (`:517`), `flow-durable-button-run` (3), `flow-multichannel-support` (`:429`). Adjust to a **gap-filling sweep**: apply the same forged-id table to the RPCs *not* covered: `flow_commit_run_step`, `flow_cancel_run`, `flow_resume_button_run` (token), `flow_begin_comment_run`, `flow_claim_comment_reply`. | Forged ids return no row / `false`; DB fingerprint unchanged | Any row changed | Tenant filter inside each lifecycle RPC |
| 6 | Claim / receipt keys tenant-scoped | **Adjust:** `automation_message_claims` unique is `(tenant_id, channel_account_id, platform, provider_event_id)` plus `inbound_message_id UNIQUE`; assert A and B can hold the same `provider_event_id`. Include the `service_role` DELETE/TRUNCATE drift (new N3). | Two independent claims; neither visible to the other's RPC | A claim blocks or leaks B's | Claim scoping |
| 7 | Worker lease & settlement not crossing tenants | **Split.** (a) tenant-taking settlement RPCs: covered by `flow-outbox-lease-recovery-sql.test.mjs:220`, `flow-delivery-failure-sql.test.mjs:451`, `flow-inbound-recovery-sql.test.mjs:355` → keep only gaps (`flow_claim_outbox_ai` token paths, `flow_record_meta_delivery`). (b) the **tenant-less** RPCs become new scenario N1. | Settlement for tenant A never alters B | Any B row touched | Lease/settlement scoping |

### New (not anticipated in Phase 0)
| # | Scenario | PASS | FAIL | What it proves | Size |
|---|---|---|---|---|---|
| **N1** | **Tenant-less claim-id RPCs** (`flow_begin_delivery`, `flow_finish_delivery`): characterize the behaviour with another tenant's claim id | Documented, asserted behaviour: call with a claim of B succeeds or fails per the *intended* contract, and the result is recorded so a change is a conscious one. If the intended contract is "must be scoped", FAIL = the call mutates B's attempt row. | Test cannot state an intended contract (decision needed) | Whether claim-id possession is the only guard. **Needs an operator/design decision before it can be a pass/fail test.** | M |
| **N2** | **Catalog sweep: EXECUTE and table-grant exposure** over the final schema | For every function in `public` referencing the Flow/claims tables (or named `flow_*`): `anon`/`authenticated`/PUBLIC EXECUTE false; for every `automation_*` table: client role has no privilege except the allow-list (`automation_flow_drafts`, `automation_comment_replies`). Allow-list changes require editing the test. | Any function or table outside the allow-list is client-reachable | Guards the **default-ACL regression hazard** (Q3). Pure catalog queries: also usable as a `SELECT`-only check. | S |
| **N3** | **`service_role` privilege shape on claims/runtime tables** | Test the *intended* privilege set per table (e.g. claims: SELECT, INSERT only) | `service_role` holds DELETE/UPDATE/TRUNCATE where the migration says it should not (live today) | Surfaces the drift in Q4. **Needs an operator decision on the intended set first** (tighten live, or accept and relax the test). | S |
| **N4** | **Edge-function tenant derivation** for each `rpc("flow_*")` call site (`milan-api`, `flow-runtime-worker`, `flow-outbox-worker`, `generate-flow`) | Static check: `p_tenant` flows from an authenticated session, a verified webhook binding, or a DB row, never from raw request body | A call site passes `req.body.tenant*` | The one barrier that is not in the database | M (static) / L (HTTP) |
| **N5** | **Optional-tenant sweep** `flow_inbound_recovery_lease(p_tenant => NULL)` | NULL sweeps only opted-in tenants (verified by `flow-inbound-recovery-sql.test.mjs:355`); extend to a leak check on the returned columns | Returns a non-opted-in tenant's row | Blast radius of the one RPC where the tenant is optional | S |
| **N6** | **Client-reachable Flow data** (`automation_flow_drafts`, `automation_comment_replies`) as `authenticated` A vs B | A sees only A; cannot UPDATE tenant_id to B (`WITH CHECK`); no DELETE; B's rows invisible; `anon` nothing | Any B row visible or writable | The only policy-based (not exclusion-based) isolation for Flow data. `flow-drafts-rls.test.sql` covers drafts in CI; `comment_replies` has `:291-293` for grants only, **no A-vs-B row test seen** | S |
| **N7** | **Live drift check**: repo bodies vs live bodies (`flow_claim_inbound`, `consume_flow_reply`, the revision-mutation trigger name) | Pinned hashes of live bodies equal the test fixtures | Hash mismatch | The harness tests the same code as production (`flow-claim-begin…:117` proves it differs for one function today; the revision trigger is named `reject_automation_flow_revision_mutation` live, while `proposals/automation_flow_runtime.review.sql:22` defines `…_publication_mutation`; the live name is in `tests/sql/fixtures/installed-flow-runtime.sql:78`) | M (needs a live `SELECT`, no writes) |

Out of scope for DB-level tests, not new: HTTP-level (edge runtime) scenarios remain deferred as in Phase 0.

---

## 7. Explicit answers

**Is there any anon/authenticated path to Flow data? YES, but only the two intended, policy-gated tables; NO to the runtime tables.**
- To the six runtime tables (`automation_flow_runs`, `automation_flow_outbox`, `automation_flow_delivery_attempts`, `automation_flow_activations`, `automation_flow_publications`, `automation_message_claims`), the other runtime tables, all 48 Flow RPCs, the recovery status view, and realtime: **NO** (verified from the live catalog: zero client privileges, zero client EXECUTE, zero PUBLIC EXECUTE, no publications).
- `authenticated` (not `anon`) can read/write its **own tenant's** `automation_flow_drafts` and read its own `automation_comment_replies`, enforced by RLS policies tied to `auth.uid()`. This is by design.
- Indirect path through edge functions running as `service_role`: only `flow-publication` was read (tenant derived from the verified JWT). The others are **UNKNOWN**.

**Is the drift a tenant-leak risk? NO.** It adds DELETE, UPDATE, TRUNCATE, TRIGGER, REFERENCES (and MAINTAIN) for `service_role` only, which already bypasses RLS and is held by no client path. It is a least-privilege and data-loss concern (claims could be deleted by a buggy service-role code path), not a tenant-leak. Whether any code deletes from the table: UNKNOWN.

**Are the revised scenarios sufficient for F-3 Phase 1b? NEED-MORE.**
- **Sufficient to start** the DB-layer work in a throwaway PG: S1, S2, S3, S4, S5, S6, S7, N2, N5, N6.
- **Two need an operator/design decision first**, or they cannot be pass/fail: **N1** (what is the intended contract for claim-id RPCs?) and **N3** (what is the intended `service_role` privilege set?).
- **N4 and N7** need small, bounded reads (edge-function call sites; a live-body `SELECT`) that were out of scope here.
- Everything above is still Option A (throwaway local PG). No new resource is required.

### Limits of this report
- Test bodies: 11 files read in the tenant/grant-relevant sections; the other 67 are scan-level classifications. Role-switching tests in four suites were not read.
- `anon`/`authenticated` privileges were checked for the six tables, the functions, `automation_*`/`flow_*` tables and one dependent view. Tables outside the `automation_*`/`flow_*` prefixes were not enumerated here.
- Function bodies were read via aggregated live extracts (tenant filter lines, role checks) and the full source of four tenant-less functions. Not every line of all 48 bodies was read.
- Repo-vs-live body drift was confirmed for one function (via a test), and one trigger name differs; a systematic repo-vs-live diff was not performed (N7).
- Session note: the cloud session's setup script failed at container build (exit 254). It was not touched, since config changes are forbidden here.
