# F-3 tenant-isolation suite (`tests/isolation/`)

Real PostgreSQL 16, no mocks, **no remote connection of any kind**. Each run starts a throwaway cluster
(temporary data dir, unix socket only, `listen_addresses=''`) and removes it afterwards.

## Run
```
node tests/isolation/run_all.mjs            # whole suite, one cluster, result table, exit 0/1
node tests/isolation/S1_client_denied_tables.mjs   # any single scenario (bootstraps its own cluster)
node tests/isolation/ci_drift.mjs           # CI checks are standalone, exit 0/1
node tests/isolation/setup.mjs smoke        # bootstrap only, prints function/table counts
```
Prerequisites: Node 22+, PostgreSQL server binaries (`/usr/lib/postgresql/<v>/bin`, or `PG_BIN`).
As root the harness runs the server as the `postgres` OS user (`runuser`). Without binaries it stops with
`infrastructure blocked: ...` (it never silently passes).

## What is built
`lib.mjs` applies, in order: the repo's synthetic roles/tables (`tests/sql/fixtures/*`), Supabase default
privileges (anon/authenticated/service_role get ALL on new tables and EXECUTE on new functions, as verified live in
`pg_default_acl`), the recorded installed shape of the runtime tables (`installed-flow-runtime.sql`), then
`supabase/migrations` in order, then the **production** `flow_claim_inbound` body
(`fixtures/flow_claim_inbound.sql`, raw prosrc md5 `d67fcf35e9042857c4f488d45cd9f9b9`) over the repo migration body,
then `consume_flow_reply_v2.sql` (a live function that exists only under `supabase/proposals/`).
Result: exactly the 48 Flow functions production has.

## Files
| File | Purpose |
|---|---|
| `PLAN.md` | the 10 scenarios: target, what each proves, PASS/FAIL, size |
| `schema/*.sql` | DDL of the 6 runtime tables **extracted read-only from production 2026-11-29** (reference; header says "NOT present in supabase/migrations/") |
| `schema/live_manifest.json` | md5 manifest of the 48 production functions and 6 tables, used by `ci_drift.mjs` |
| `fixtures/flow_claim_inbound.sql` | production body of `flow_claim_inbound` |
| `S1`..`S7`, `N1`, `N3`, `CATALOG` | the scenarios |
| `ci_catalog`, `ci_public_execute`, `ci_drift` | standalone CI checks |
| `drift_allowlist.json` | accepted, explained differences between the built schema and production |
| `lib.mjs`, `setup.mjs`, `run_all.mjs` | harness |
| `last_run.log` | output of the last full run |

## Conventions
* Every scenario clones its own database from the bootstrapped template, so scenarios cannot affect each other.
* `expect` = a property that must hold (FAIL is a finding). `document` = characterisation of **current** behaviour
  (ADR-006 for N1, ADR-007 for N3): PASS means the behaviour is still exactly the documented one. `finding` = reported, not pass/fail.
* Role checks assert SQLSTATE `42501`; the immutability trigger is asserted by SQLSTATE `23514` elsewhere in the repo, never by name or message.
* Cross-tenant probes compare a whole-database data fingerprint before and after (nothing may change) and include a
  positive control (the owning tenant can do the same thing), so a refusal is meaningful.

## Adding a migration
A new `automation_*` / `flow_*` table or function MUST `REVOKE ALL ... FROM PUBLIC, anon, authenticated` (ADR-007).
`ci_catalog` and `ci_public_execute` fail otherwise. Update `schema/live_manifest.json` only from a fresh read-only extraction.
