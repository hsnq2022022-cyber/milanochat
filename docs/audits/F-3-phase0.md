# F-3 Phase 0: Tenant Isolation Environment Readiness

Date: 2026-11-29 · Mode: READ-ONLY · Model: Sonnet, no subagents
Scope: where would tenant-isolation tests run, at what cost, with what existing coverage, and is the current environment safe.

Required reading confirmed (`docs/notes/work-protocol.md`, `docs/notes/context-handoff.md`, read from `origin/ccr-0ca5dbc8-i3ehcz`; they were not on the assigned branch, which was fast-forwarded to it). The "Next task" line from `context-handoff.md`, verbatim:

> F-3 Phase 0 (READ-ONLY tenant-isolation environment readiness).

Evidence discipline (work-protocol rule 3): every claim cites a path:line, tool output or SQL result. Anything not verified is marked UNKNOWN or UNVERIFIED. Live-DB access used only `list_*`/`get_*`/`get_advisors` and `SELECT` on `pg_class`, `pg_policies` and `information_schema`. No writes, no tests run, no resources created.

---

## 1. Environment report (Q1)

**Current project is `nmhefwvhoholcjrbbila`. Production? YES.**

| Evidence | Source |
|---|---|
| It is the only project in the connected Supabase account (`list_projects` → 1 project, status `ACTIVE_HEALTHY`, ap-northeast-1, PG 17.6) | MCP `list_projects` |
| Protected deploy workflows are concurrency-grouped as the production project: `group: protected-supabase-nmhefwvhoholcjrbbila` | `.github/workflows/deploy-flow-runtime-worker-manual.yml:21`, `deploy-flow-publication-manual.yml:16`, `deploy-channels-manual.yml:21`, `deploy-flow-outbox-worker-manual.yml:21`, `deploy-milan-api-manual.yml:21`, `flow-protected-manual-release.yml:13` |
| `SUPABASE_PROJECT_REF` / `PROJECT_REF` is that ref in every deploy workflow | `deploy-flow-runtime-worker-manual.yml:33`, `deploy-flow-publication-manual.yml:28`, `deploy-channels-manual.yml:33`, `deploy-milan-api-manual.yml:33` |
| The production web build points at it | `.github/workflows/deploy.yml:97` (`VITE_SUPABASE_URL: https://nmhefwvhoholcjrbbila.supabase.co`) |
| Server default `PUBLIC_URL` is the same project | `server/src/config.ts:185` |
| It has live production Flow data and real incident history (8,289 worker 401s on this project's `flow-runtime-worker`) | `docs/notes/context-handoff.md` |
| The repo has no `supabase/config.toml` and no `.mcp.json`, so the working directory is not bound to any local or other project by file. The binding is the connected MCP (proxy-injected `api.supabase.com` credential) | `find . -name config.toml` → none |

**Plan and branching**
- Organization plan: `free` / `tier_free` (`get_organization`).
- `list_branches` returned `{"branches":[]}`. That is not proof that branching is available.
- Supabase Database Branching is a paid-plan feature (Pro or above), per Supabase's published pricing. **UNVERIFIED by API**: the only way to prove it from here is `create_branch`, which would create a billable resource and is forbidden. Treat branching as not available on the current plan.

**Alternatives if branching is unavailable**
1. A local throwaway PostgreSQL cluster, which the repo already uses (see Q2).
2. The local Supabase CLI stack, which needs Docker.
3. A second, separate Supabase project (free-tier project limit applies; UNVERIFIED how many are still allowed on this org).

**Existing isolated test DB in code or docs? YES, but only throwaway local or CI Postgres. No persistent isolated Supabase test project exists.**
- `tests/security-tenant-isolation-sql.test.mjs` header: "THROWAWAY local PostgreSQL cluster (temporary data dir, unix socket only, listen_addresses='', removed afterwards) ... Never connects to any remote host."
- `.github/workflows/flow-batch7-rls-ci.yml`: disposable `postgres:17` service container ("Apply proposal to disposable CI database only").
- `docs/flow-v3-v4-activation-readiness.md:35`: "These are local/CI results on throwaway databases. They are not production evidence."
- Local tooling in this container: PostgreSQL 16 server binaries are present (`/usr/lib/postgresql/16/bin`: `initdb`, `pg_ctl`, `postgres`, `psql` all found). `docker` binary exists; whether a Docker daemon is running was not checked. `supabase` CLI and `deno` are NOT on PATH.

---

## 2. Test inventory (Q2): no execution

Method: file names, headers and `grep` of table names across `tests/`, plus a read of the headers and selected tests. I did **not** read every test body, so "what it checks" for the broader flow suite is header- or grep-level and is marked as such.

**Default DB target:** no test in this inventory reads a Supabase URL or service key. In the three SQL suites checked, the only environment variable is `PG_BIN` (a path to local Postgres binaries). I did not audit all ~190 test files for remote URLs: UNKNOWN for the rest. The one workflow aimed at the live project is `.github/workflows/flow-live-readonly-http-smoke.yml`, described by its name as a read-only HTTP smoke; its contents were not read.

| File | Test (name or line) | What it checks | DB assumed | Runs against prod by default? | Prod/test flag |
|---|---|---|---|---|---|
| `tests/security-tenant-isolation-sql.test.mjs` | `:224` knowledge_chunks / knowledge_sources RLS: no cross-tenant direct read | Cross-tenant read denied on knowledge tables | Throwaway local PG | No | None; `PG_BIN` only (`:73`) |
| same | `:296` payments owner-SELECT-own-rows only; `:456` widget credit reservations tenant-scoped, service_role only | Tenant-scoped billing and payments RLS | Throwaway local PG | No | Same |
| `tests/security-billing-rls.test.mjs` | `:189` owner cannot write billing/state columns | Tenants-table RLS | Throwaway local PG | No | `PG_BIN` (`:56`) |
| `tests/security-channel-accounts-hardening-sql.test.mjs` | `:242` owner sees safe columns of own rows only | channel_accounts RLS and grants | Throwaway local PG | No | none seen |
| `tests/flow-publication-rpcs-sql.test.mjs` | `:157` "…activation gate, deactivation, rate limit, isolation, atomicity"; `:252` concurrent publication, "tenants independent" (`:267-268`) | Per-tenant revision numbering and publication isolation | Throwaway local PG | No | `PG_BIN` (`:81`) |
| `tests/flow-claim-begin-durable-run.test.mjs` | `:517` "forged / cross-tenant ids and invalid arguments: no row, no claim, no run" | Cross-tenant ids rejected by claim/begin-run RPC | Throwaway local PG (same harness family) | No | not read |
| `tests/sql/flow-runtime-rls.test.sql` (89 lines) | Runs `set role service_role`; asserts published revisions immutable, activation defaults off, per-tenant outbox idempotency duplicate rejected | Flow runtime table constraints | Disposable CI `postgres:17` | No | CI-only (header: "Runs only in disposable CI postgres:17") |
| `tests/sql/flow-exclusive-claim.test.sql`, `tests/sql/flow-outbox-delivery.test.sql`, `tests/sql/flow-durable-button-ingress.test.sql` | message claims, outbox delivery, durable button ingress | claims / delivery | Disposable CI PG | No | CI-only (grep-level) |
| `tests/sql/flow-drafts-rls.test.sql` | Cross-tenant RLS on `automation_flow_drafts` (`.github/workflows/flow-batch7-rls-ci.yml`) | Draft-table owner RLS | Disposable CI `postgres:17` | No | CI-only |
| `tests/flow-lifecycle-integration.test.ts` | 40-step lifecycle with real worker handlers | Lifecycle, not isolation as such | Throwaway PG 16 (`docs/flow-v3-v4-activation-readiness.md:86`) | No | n/a |
| `tests/flow-security-webhook-boundary.test.ts`, `tests/flow-security-worker-auth.test.ts`, `tests/security-account-resolution.test.ts`, `tests/security-wa-binding.test.ts` | Auth and boundary checks at handler level | Mocks / doubles (`tests/flowPublicationDouble.ts`) | Mock | No | n/a (header-level) |

Skip behaviour: SQL suites set `skip` to "PostgreSQL server binaries unavailable; static checks only" when local PG is missing (`tests/security-tenant-isolation-sql.test.mjs:~80`). Without a local PG a green run would only prove the static checks.

---

## 3. RLS coverage map (Q3)

Source: live `pg_class` / `pg_policies` / `information_schema.role_table_grants` (SELECT-only), project `nmhefwvhoholcjrbbila`, 2026-11-29.

| Table | RLS on | Forced | Policies (SELECT/INSERT/UPDATE/DELETE) | Client grants (anon/authenticated) | service_role grants | Existing test | Verdict |
|---|---|---|---|---|---|---|---|
| `automation_flow_runs` | yes | no | **none** (0 policies) | none | all DML | `tests/sql/flow-runtime-rls.test.sql` (service_role path); cross-tenant forged-id test `flow-claim-begin-durable-run.test.mjs:517` (RPC path) | Client-role denial: no coverage — needs isolation test |
| `automation_flow_outbox` | yes | no | **none** | none | all DML | `flow-runtime-rls.test.sql` (per-tenant `unique(tenant_id,idempotency_key)` duplicate rejected; DDL `automation_flow_runtime.review.sql:99`) | Idempotency covered; client-role denial and cross-tenant FK: no coverage — needs isolation test |
| `automation_flow_delivery_attempts` | yes | no | **none** | none | all DML | `tests/sql/flow-outbox-delivery.test.sql` (grep-level) | Cross-tenant: no coverage — needs isolation test |
| `automation_flow_activations` | yes | no | **none** | none | all DML | `flow-runtime-rls.test.sql`; `flow-publication-rpcs-sql.test.mjs:157` (isolation, activation gate) | Partial; direct cross-tenant FK insert not verified — needs isolation test |
| `automation_flow_publications` | yes | no | **none** | none | all DML | `flow-runtime-rls.test.sql` (immutability); `flow-publication-rpcs-sql.test.mjs:252-268` (tenants independent) | Partial; client-role denial: no coverage — needs isolation test |
| `automation_message_claims` | yes | no | **none** | none | SELECT, INSERT (`supabase/migrations/20261028220000_webhook_exclusive_claim.sql:35-36`; live grants query shows full DML on all six tables, so live differs from that migration's `SELECT,INSERT` grant, see finding F1) | `tests/sql/flow-exclusive-claim.test.sql` (grep-level) | Cross-tenant: no coverage — needs isolation test |

**Key finding (structural).** All six tables are `RLS enabled`, have **zero policies** and have **no grants to `anon` or `authenticated`**. Clients are denied by default, and only `service_role` (which bypasses RLS) can touch them. Tenant isolation here is therefore **not** enforced by RLS policies. It is enforced by:
1. the absence of client grants;
2. composite `(tenant_id, …)` foreign keys and `unique(tenant_id, idempotency_key)` constraints (`supabase/proposals/automation_flow_runtime.review.sql:45-46, 77-78, 99-100`);
3. application and RPC code running as `service_role`, which must pass and check `tenant_id` itself.

Isolation tests must target the RPC and handler layer plus the FK constraints, not only "policy A hides rows from tenant B".

Not verified in this phase: RPC function bodies, `EXECUTE` grants on the Flow RPCs, and a row-level test of any table with real data (no row data was read).

**F1 (observation, not acted on):** the live `service_role` privilege set on `automation_message_claims` (DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE) is broader than the migration's `GRANT SELECT,INSERT`. This may be a Supabase default-privilege artifact. It is not a tenant leak (service_role bypasses RLS anyway), but it is a drift to confirm.

---

## 4. Advisors snapshot (Q4)

`get_advisors(type=security)` succeeded (project `nmhefwvhoholcjrbbila`, observed 2026-11-29T09:23Z). Performance and health advisors were not run (out of scope).

| Lint | Level | Count | Tenant-isolation relevance |
|---|---|---|---|
| `rls_enabled_no_policy` | INFO | 41 | **Includes all six Flow tables in Q3** plus `automation_flow_canary_*`, `automation_flow_event_receipts`, `automation_flow_run_leases`, `automation_flow_tenant_switches`, `automation_inbound_*`, `payments`, `wa_bindings`, `widgets`, `knowledge_*`, `reply_ledger`, etc. Consistent with a deny-all-to-clients design. It becomes a real gap only if any of these tables is meant to be client-readable (then clients see zero rows). |
| `extension_in_public` | WARN | 1 | `vector` installed in `public`. Not tenant isolation. |
| `auth_leaked_password_protection` | WARN | 1 | Auth hardening, not Flow isolation. |

- **RLS gaps (tables without RLS):** none reported. The `rls_disabled_in_public` lint is absent from the results.
- **Cross-tenant exposure warnings:** none reported. No `policy_exists_rls_disabled`, `security_definer_view`, `exposed_*` or "RLS policy always true" findings.
- **Caveat:** the linter does not evaluate `SECURITY DEFINER` function bodies or `EXECUTE` grants to `authenticated`. Absence of findings is not proof of isolation.

---

## 5. Isolation test plan (Q5): spec only

Common fixture for all scenarios: two tenants A and B, each with a publication, activation, run, outbox row and claim, created on the throwaway database, never on prod.

| # | Scenario | PASS proof | FAIL proof | Target | Size |
|---|---|---|---|---|---|
| 1 | Client roles are fully denied on all Flow tables | `anon` and `authenticated` SELECT/INSERT/UPDATE/DELETE on each of the 6 tables → SQLSTATE `42501` (permission denied), not "0 rows" | Any statement succeeds, or returns rows or an empty set instead of `42501` | RLS + grants on all 6 tables | S |
| 2 | Cross-tenant FK integrity | Insert a run/outbox/delivery_attempt with `tenant_id=A` but `run_id`/`outbox_id` of tenant B → `23503` foreign-key violation | Row inserted | `automation_flow_runs`, `automation_flow_outbox`, `automation_flow_delivery_attempts` (composite FKs, `automation_flow_runtime.review.sql:77-78,100,111`) | S |
| 3 | Outbox idempotency key is tenant-scoped | Same `idempotency_key` for A and B: both succeed. Same key twice for A → `23505` | B's insert blocked by A's key, or A's duplicate accepted | `automation_flow_outbox` `unique(tenant_id,idempotency_key)` (`:99`) | S |
| 4 | Cross-tenant activation is rejected | Activation of A pointing to B's `(flow_key, revision)` → `23503`. Publish/activate RPC called with forged or foreign tenant → rejected, no row | Activation created against another tenant's publication | `automation_flow_activations` FK (`:45-46`) and publication RPCs (extends `flow-publication-rpcs-sql.test.mjs:157`) | M |
| 5 | Tenant A cannot start or advance a run for tenant B | The begin/claim-durable-run RPC given B's conversation/channel ids under A's identity → no row, no claim, no run (extends `flow-claim-begin-durable-run.test.mjs:517`; assert for every public RPC taking an id) | Any run, claim or state change for B | `automation_flow_runs`, `automation_message_claims`, claim RPCs | M |
| 6 | Message-claim and event-receipt keys are tenant-scoped | Same provider event id for A and B yields two independent claims; A cannot release, consume or observe B's claim | A claim blocks or leaks B's event | `automation_message_claims`, `automation_flow_event_receipts` | M |
| 7 | Worker lease and settlement do not cross tenants | Outbox claim/lease and delivery-settlement functions invoked for tenant A never read, lease or settle B's outbox or attempt rows (row counts and `tenant_id` unchanged for B); fairness does not starve either tenant | A's worker settles or touches a B row, or a settlement by id ignores `tenant_id` | `automation_flow_outbox`, `automation_flow_delivery_attempts`, lease and settlement RPCs | L |

Out of scope for the first batch (needs a runtime, so not available in a local-PG-only setup): HTTP-level scenarios such as "tenant A's JWT calling `flow-publication` for tenant B". This needs an edge runtime (Supabase CLI or deployed functions).

---

## 6. Environment decision brief (Q6): no resource created

**OPTION A: Local throwaway PostgreSQL 16 (existing harness, extended)**
- Requires: local PG binaries (present), the existing harness pattern (`security-tenant-isolation-sql.test.mjs`), new test files for scenarios 1–7 (DB layer), schema from `supabase/schema.sql` plus Flow migrations plus the proposals applied verbatim.
- Cost: $0.
- Setup effort: low–medium. The pattern, roles (`anon`, `authenticated`, `service_role`) and bootstrap SQL already exist.
- Isolation guarantee: strongest. Unix socket only, `listen_addresses=''`, temp dir, no remote connection possible.
- Reversibility: total (the cluster is deleted after the run).
- Limits: not real Supabase (no PostgREST, GoTrue, Vault, pg_net, edge runtime); HTTP-layer scenarios untestable.

**OPTION B: Local Supabase CLI stack (Docker)**
- Requires: Docker daemon running, `supabase` CLI (not installed here), ~GBs of images. Docker daemon status UNKNOWN.
- Cost: $0, but it needs a machine that can run Docker (this container may not).
- Setup effort: medium–high.
- Isolation guarantee: strong (local), and it includes real PostgREST/auth/edge runtime, so HTTP-level scenarios are possible.
- Reversibility: total.

**OPTION C: Separate Supabase project (test project)**
- Requires: a new project, schema replay (the live schema is partly in `supabase/proposals/` and drifted from migrations; see F1), secrets for a second project, a service key.
- Cost: $0 on the free tier if a slot is available (UNVERIFIED), otherwise paid. Creating a project is a cost-incurring action I did not take.
- Setup effort: high.
- Isolation guarantee: separate data, but real network exposure and secrets handling.
- Reversibility: pause or delete the project.

**OPTION D: Supabase Branching**
- Requires: Pro plan. The org is on `free`.
- Cost: plan upgrade plus per-hour branch charges (exact amounts UNVERIFIED; check Supabase pricing).
- Setup effort: low, but only after upgrade.
- Isolation: separate DB, though it clones production schema (and, with seeding, can pull data).
- Reversibility: delete branch; the plan upgrade is a separate decision.
- Not recommended.

**Recommendation: OPTION A**, with Option B kept as a later step only if HTTP-layer scenarios are required.
- The runtime layer is service_role-only (Q3). Scenarios 1–7 are almost entirely DB-level (grants, FKs, unique constraints, RPC behavior), and Option A covers them at $0 with no prod exposure.
- It reuses a harness already proven in this repo, so new tests match established patterns and need no new infrastructure or secrets.
- The prod project is the only Supabase project and a free-tier org: any option that touches it or needs a new paid resource conflicts with the protocol's "no flag/migration/resend without approval" stance (work-protocol.md rule 12).
- Caveat: Option A is a faithful stub, not Supabase itself. Findings from it prove behaviour of the SQL, not of the hosted platform.

---

## 7. Operator question

**To run isolation tests, we need: approval to write new test files under `tests/` and run them only on a throwaway local PostgreSQL 16 cluster in this container (Option A: no Supabase project, branch or other cloud resource, $0). Do you approve creating X? (Yes/No needed before F-3 Phase 1.)**

If the answer is Option B, C or D instead, please say which. B needs a Docker-capable machine, C needs a new Supabase project, and D needs a Pro plan upgrade. Each needs a separate explicit approval.

---

### Notes and limits of this report
- Branching on the free plan is inferred from Supabase's published pricing, not proven through the API.
- Test inventory is partly grep- and header-level; not all ~190 test files were read.
- RPC bodies and `EXECUTE` grants were not inspected; scenarios 4, 5 and 7 depend on them.
- Session environment note: the cloud session's setup script failed at container build (exit 254). It was not touched, as environment and config changes are forbidden in this task. This report does not depend on it.
