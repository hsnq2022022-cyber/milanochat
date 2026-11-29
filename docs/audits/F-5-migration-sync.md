# F-5: Migration history sync (repo `supabase/migrations/` vs live `supabase_migrations.schema_migrations`)

Date: 2026-11-29 · Model: Sonnet, no subagents · Production access: **read-only** (`SELECT` on `supabase_migrations.schema_migrations`, catalogs, `storage.buckets`). **Nothing was written to production, no file was renamed, no migration was added.** Project `nmhefwvhoholcjrbbila`, PostgreSQL 17.

Required reading confirmed:
- `docs/notes/work-protocol.md:7`: `3. **Evidence before conclusion.** UNKNOWN is a valid answer; guessing is not.`
- `docs/notes/work-protocol.md:16`: `12. **No cron, no flag change, no resend, no migration** without explicit operator approval in a separate task.`
- `docs/audits/F-1-flow-completion.md:124` (P1): `اتساق سجل الترحيلات | 18 ملفاً في المستودع بلا مطابق بالاسم في سجل Supabase، بعضها مُطبَّق باسم آخر (مثل flow_runtime_advance_production_gate)، وجداول بعضها موجود | مطابقة سجلية قبل أي إعادة بناء | منع انجراف | لا تعديل بلا موافقة`

## 1. Method and evidence rules

- Repo side: the 43 `*.sql` files in `supabase/migrations/` (name = `<stamp>_<name>.sql`). Live side: all 40 rows of `schema_migrations` (40 distinct versions, 40 distinct names; confirmed by `count(*)`).
- Matching, in this order: (1) same version and same name; (2) same version, different name; (3) same name, different version; (4) different name and version but **identical normalized content** (comments `--...` removed, whitespace collapsed, md5), searched across every `.sql` under `supabase/` (migrations, proposals, rollbacks, root files).
- Content comparison (category D) is possible **only when the live row has a body**. `statements` is empty for 15 rows and comment-only for 6, so those comparisons are UNKNOWN, not "equal".
- "Applied to production?" is judged by live objects: `CREATED_BY_<stamp>` catalog comments (the repo's own migrations tag what they create), then existence of each object a file creates (tables, views, indexes, functions, columns, policies, buckets). Existence of a function proves only that *some* version exists (`CREATE OR REPLACE`).
- Normalization was identical in SQL and Node. The test of the method: the 3 comparable same-name pairs match exactly.

## 2. Counts

Repo 43 files, live 40 rows.

| Your category | Result | Count |
|---|---|---|
| **A** file name differs only (same timestamp prefix) | none | **0** |
| **B** file in repo, no live history row (by version or name) | 19 files: 4 are applied under another name with identical content (F); 15 have no live row at all (B*) | **19** (4 + 15) |
| **C** live history row, no repo migration file (by version or name) | 16 rows: 4 are the live side of F; 5 have a body identical to a `supabase/proposals/` file (P); 7 have no repo source (C*) | **16** (4 + 5 + 7) |
| **D** same name, different content | **0 differences found**, but only **3** pairs are comparable (all identical); **21** pairs are UNKNOWN (no live body) | **0 (21 UNKNOWN)** |
| **E (new, not in your list)** same name, **different version** | 9 pairs (3 identical content, 6 live comment-only) | **9** |
| **X (control)** same version and same name | 15 pairs, all with an empty live body | **15** |

Reconciliation: repo 43 = X 15 + E 9 + F 4 + B* 15. Live 40 = X 15 + E 9 + F 4 + P 5 + C* 7. Both sum exactly.

Relation to F-1: F-1 said "18 repo files without a name match in the history". By name, 19 repo files have no same-name live row today (43 − 15 − 9). The difference of one is consistent with `20261126100000_manual_credit_admin.sql`, which was added after F-1, but I did not re-derive F-1's own list, so treat that as likely, not proven.

## 3. Detail

### X. Same version and same name (15)

| Repo file | Live version | Live body | `CREATED_BY_<stamp>` marker live |
|---|---|---|---|
| `20261028227000_tenant_staff_memberships.sql` | 20261028227000 | none (0 statements) | yes |
| `20261028228000_flow_internal_actions.sql` | 20261028228000 | none (0 statements) | yes |
| `20261029130000_flow_run_lifecycle.sql` | 20261029130000 | none (0 statements) | yes |
| `20261029140000_flow_outbox_ai_retry.sql` | 20261029140000 | none (0 statements) | yes |
| `20261029150000_flow_takeover_resume.sql` | 20261029150000 | none (0 statements) | yes |
| `20261029160000_flow_credits_pause.sql` | 20261029160000 | none (0 statements) | yes |
| `20261029170000_flow_canary_claim_durable.sql` | 20261029170000 | none (0 statements) | yes |
| `20261029180000_flow_durable_button_run_guards.sql` | 20261029180000 | none (0 statements) | yes |
| `20261029190000_flow_begin_durable_run_superseding.sql` | 20261029190000 | none (0 statements) | yes |
| `20261029210000_flow_media_effects.sql` | 20261029210000 | none (0 statements) | yes |
| `20261029220000_flow_media_stale_sweep.sql` | 20261029220000 | none (0 statements) | no |
| `20261029230000_flow_multichannel_support.sql` | 20261029230000 | none (0 statements) | yes |
| `20261029250000_milan_rate_limits.sql` | 20261029250000 | none (0 statements) | yes |
| `20261029300000_comment_replies.sql` | 20261029300000 | none (0 statements) | yes |
| `20261029330000_flow_claim_begin_durable_run.sql` | 20261029330000 | none (0 statements) | yes |

### E. Same name, different version (9)

| Repo file | Live version | Content comparison | Marker live |
|---|---|---|---|
| `20261028220000_webhook_exclusive_claim.sql` | 20261028173448 | IDENTICAL (normalized md5) | yes |
| `20261028224000_delivery_attempts.sql` | 20261028175104 | IDENTICAL (normalized md5) | yes |
| `20261029340000_flow_inbound_routing_retry.sql` | 20261125121850 | live body is comments only (adoption no-op row): UNKNOWN | yes |
| `20261029350000_flow_durable_keyword_start.sql` | 20261125121941 | live body is comments only (adoption no-op row): UNKNOWN | no |
| `20261029360000_flow_inbound_recovery.sql` | 20261125122059 | live body is comments only (adoption no-op row): UNKNOWN | yes |
| `20261115150000_flow_delivery_failure_info.sql` | 20261125122235 | live body is comments only (adoption no-op row): UNKNOWN | yes |
| `20261115160000_flow_registry_wake_hold.sql` | 20261125122409 | live body is comments only (adoption no-op row): UNKNOWN | yes |
| `20261115170000_flow_publication_rpcs.sql` | 20261125122521 | live body is comments only (adoption no-op row): UNKNOWN | no |
| `20261129100000_flow_observability_alerts.sql` | 20261129104747 | IDENTICAL (normalized md5) | yes |

### F. Different name and different version, content IDENTICAL (4)

| Repo file | Live version | Live name |
|---|---|---|
| `20261028225000_flow_runtime_advance.sql` | 20261029112225 | `flow_runtime_advance_production_gate` |
| `20261028226000_flow_outbox_delivery_attempts.sql` | 20261029112918 | `flow_outbox_delivery_attempts_production_guard` |
| `20261028229000_flow_meta_delivery_receipts.sql` | 20261029113522 | `flow_meta_delivery_receipts_server_owned` |
| `20261029122000_flow_scheduler_extensions.sql` | 20261029121955 | `flow_scheduler_extensions_pgcron_pgnet_no_jobs` |

### P. Live row whose body equals a file in `supabase/proposals/` (5)

| Live version | Live name | Identical repo file |
|---|---|---|
| 20261028224100 | `flow_production_approval_gate` | `supabase/proposals/automation_flow_production_approval.sql` |
| 20261028225359 | `consume_flow_reply_v2_additive` | `supabase/proposals/consume_flow_reply_v2.sql` |
| 20261028231158 | `harden_four_public_function_search_paths` | `supabase/proposals/harden_existing_function_search_paths.sql` |
| 20261029120443 | `flow_durable_button_ingress_atomic_operator_gated` | `supabase/proposals/flow_durable_button_ingress.review.sql` |
| 20261029125444 | `flow_vault_authenticated_conditional_cron_jobs` | `supabase/proposals/flow_scheduler_vault_jobs.review.sql` |

### B*. Repo file with no live row by version, name or content (15)

| Repo file | Applied to prod? | Evidence |
|---|---|---|
| `20261009_orders_insert_hardening.sql` | applied | 2/2 objects live (function `orders_force_safe_insert`, index `orders_wayl_code_idx`); stamp has 8 digits |
| `20261028221000_consume_reply_atomic.sql` | existence only | function `consume_reply` exists; which version is live is UNKNOWN (CREATE OR REPLACE) |
| `20261028230000_wayl_atomic_topup.sql` | NOT APPLIED | `wayl_grant_topup_once` exists in no schema |
| `20261029125000_flow_durable_button_run.sql` | applied (implied) | `flow_begin_durable_run`, `flow_resume_button_run` live; recorded successors 130000..180000 depend on it |
| `20261029200000_flow_media_storage.sql` | applied (bucket only) | bucket `flow-media` exists; its `storage.objects` policies were not checked: UNKNOWN |
| `20261029240000_tenants_billing_rls.sql` | NOT APPLIED | policies `tenants_owner_select/update/delete` absent; `anon`/`authenticated` still hold INSERT/UPDATE on `tenants` |
| `20261029260000_match_knowledge_tenant_guard.sql` | existence only | function `match_knowledge` exists; whether it has the tenant guard is UNKNOWN |
| `20261029270000_payments_owner_read_only.sql` | NOT APPLIED | policy `payments_owner_select` absent; `anon`/`authenticated` still hold INSERT/UPDATE/DELETE/TRUNCATE on `payments` |
| `20261029280000_widget_credit_reservations.sql` | applied | 5/5 objects live + marker |
| `20261029290000_wa_bindings_verification.sql` | applied | column `wa_bindings.is_verified` live |
| `20261029310000_flow_ai_generations.sql` | applied | 5/5 objects live + marker |
| `20261029320000_oauth_tables.sql` | applied | 16/16 objects live + marker |
| `20261115120000_channel_accounts_hardening.sql` | applied | index `channel_accounts_channel_external_id_global_uq` live + marker |
| `20261115130000_wayl_topup_atomic_grant.sql` | NOT APPLIED | `wayl_grant_topup_once` exists in no schema |
| `20261126100000_manual_credit_admin.sql` | NOT APPLIED | 0/4 objects live (`tenant_admin_actions`, its index, `admin_adjust_credits`, `admin_set_tenant_active`) |

### C*. Live row with no repo source at all (7)

| Live version | Live name | Probable repo relation (inferred from object markers; NOT proven) |
|---|---|---|
| 20260913170629 | `fix_wa_binding_tenant_to_milano` | data fix; none |
| 20261028155425 | `automation_flow_switches` | objects carry marker 20261028170000 (`automation_flow_global_switch`, `_tenant_switches`); no repo file |
| 20261028162746 | `flow_runtime_tenant_bound` | runtime tables carry marker 20261028180000; DDL exists only as `tests/isolation/schema/*` and fixtures |
| 20261028162931 | `flow_publication_server_rpcs` | UNKNOWN |
| 20261028165300 | `flow_publication_rate_limit` | objects carry marker 20261028200000 (`flow_publication_rate_allow`); no repo file |
| 20261028165716 | `harden_widget_human_rpc_acl` | UNKNOWN |
| 20261028175039 | `widget_reply_credit` | objects carry marker 20261028223000 (`consume_widget_reply`, `widget_reply_ledger`); no repo file |


## 4. Findings that matter more than naming

1. **Five repo migrations are NOT applied to production** (evidence in B* above): `20261028230000_wayl_atomic_topup`, `20261115130000_wayl_topup_atomic_grant` (the function `wayl_grant_topup_once` exists in **no** schema), `20261029240000_tenants_billing_rls`, `20261029270000_payments_owner_read_only`, `20261126100000_manual_credit_admin`. Whether each was *meant* to stay unapplied is UNKNOWN; it is an operator decision (question 1). All five are on `main`, and the CI suite passed at the PR #232 merge; CI works on throwaway databases, so a green CI says nothing about production.
2. **Defense in depth on `payments` and `tenants`.** Live `anon` and `authenticated` hold `INSERT/UPDATE/DELETE/TRUNCATE` (and more) table privileges on `public.payments` and `public.tenants`. **RLS is on for both** (`payments`: 0 policies, so client roles are denied; `tenants`: one `SELECT` policy `user read own tenant`), so this is **not an open hole today**, but RLS is the only barrier. The two unapplied migrations above are the ones that would revoke those privileges. This is a finding for a separate task; nothing was changed.
3. **Eight applied-but-unrecorded migrations** (B*, "applied"): their objects are live but no history row exists, so a fresh `supabase db push` against production would try to re-run them.
4. **Six adoption rows** (E, comment-only bodies, 2026-11-25) were created to mark already-present changes; their own `created_by` says `version = time this row was recorded, not the file stamp`. They carry no SQL, so they prove nothing about content. Two of the six (`flow_durable_keyword_start`, `flow_publication_rpcs`) have no `CREATED_BY` marker either, so their applied state rests only on that note: UNKNOWN by independent evidence.
5. **Stamp anomalies:** `20261009_orders_insert_hardening.sql` has an 8-digit stamp (the other 42 have 14). No duplicate stamps. Repo stamps and live versions differ in 13 pairs (E + F). For the 2026-11-25 adoption rows the row itself says the version is the time it was recorded; the reason for the other 7 is not recorded (UNKNOWN).
6. **Root cause of the repeated friction (PR #232 CI failure).** Roughly 18 test files hard-code the set of known migration stamps (`s<="…"||[…].includes(s)`), so each new migration file forces an edit to all of them. That is a maintenance trap, independent of the history drift.

## 5. Proposed fix per category (proposals only)

| Category | Proposal | Needs prod write? |
|---|---|---|
| A (0) | nothing to do | no |
| X (15) | Keep. Optional: back-fill the 15 empty bodies is **not** recommended (it would re-state SQL that was never executed as recorded). Record the mapping (this report). | no |
| E (9) | Treat the **repo stamp as canonical** and publish the mapping repo stamp ↔ live version (this report, section 3). Optionally, in one approved batch, `UPDATE schema_migrations SET version=<repo stamp>` for the 3 content-identical pairs. Do not rename repo files (see section 6). | optional (3 rows) |
| F (4) | Same as E: mapping now; history alignment only if the operator wants CLI parity. | optional |
| P (5) | The live SQL exists in `supabase/proposals/`. Promote each proposal to a migration file named after the live row (copy, do not move; keep the proposal) so the repo has a source for each live row. | no (repo-only) |
| B* applied (8) | Add history rows as **adoption no-ops** (precedent: the six 2026-11-25 rows), one per file, so `db push` does not re-run them. | yes, 8 rows |
| B* existence-only (2) | Verify before adopting: compare live function bodies (`prosrc` md5) with the file (`consume_reply`, `match_knowledge`). | read-only first |
| B* NOT applied (5) | **Do not adopt.** Each needs its own decision and its own rollout task (payments/billing are sensitive). Until then, the file stays on `main` but unrecorded, which is the honest state. | later, per file |
| C* (7) | No repo source exists. Capture the live SQL as `statements` already stored in history into repo files (`supabase/migrations/` baseline, section 7) so the repo can rebuild. Pure read, then repo-only write. | no (repo-only) |
| D (0, 21 UNKNOWN) | Close the 21 UNKNOWN pairs by comparing live function/constraint definitions against the files (the repo already stores `tests/isolation/schema/live_manifest.json` md5 values for functions). | read-only |
| Systemic | Replace the hard-coded stamp allow-lists with a single manifest file read by those tests. | no (repo-only) |

## 6. `flow_observability_alerts` specifically

- **Confirmed live:** history row `20261129104747 | flow_observability_alerts | created_by: the operator account`; normalized body md5 equals the repo file (IDENTICAL); function-body md5s were also checked at rollout. Repo file: `20261129100000_flow_observability_alerts.sql`.
- **Why not rename the repo file to `20261129104747_…`:** (a) the live objects carry the comment `CREATED_BY_20261129100000_FLOW_OBSERVABILITY`, and `tests/observability/run.mjs`, ADR-008 and the P0 audit all name `20261129100000`; (b) the 18 guard allow-lists were just edited for `20261129100000`; (c) it breaks the "stamp in file = stamp in `CREATED_BY_` marker" invariant that the CI throwaway checks use.
- **Recommended:** keep the repo file as is, and record `20261129100000 ↔ 20261129104747` in this mapping (done). If CLI parity is wanted later, one approved `UPDATE supabase_migrations.schema_migrations SET version='20261129100000' WHERE version='20261129104747'` aligns it; it is a one-row, reversible change, and I did **not** run it.
- **Not recommended:** a new "sync" migration; the objects already exist, so any DDL would fail the migration's own guard.

## 7. Runtime tables into `supabase/migrations/`

Facts (read from `tests/isolation/lib.mjs`, not assumed):
- The F-3 harness does **not** build from `tests/isolation/schema/`. It builds from fixtures (`tests/sql/fixtures/flow-live-shape-bootstrap.sql`, `installed-flow-switches.sql`, `installed-flow-runtime.sql`) plus an **explicit named list** of migrations, plus one proposal (`consume_flow_reply_v2.sql`). `tests/isolation/schema/*.sql` (6 tables) is the extracted live DDL that `ci_drift.mjs` compares the built schema against, with `live_manifest.json`.
- The runtime tables (`automation_flow_runs`, `_outbox`, `_activations`, `_publications`, `_delivery_attempts`, `automation_message_claims`) have **no `CREATE TABLE` in `supabase/migrations/`**. Live markers: `CREATED_BY_20261028180000_FLOW_RUNTIME` (+ other stamps); they correspond to history rows with no repo file (C*).

Proposal (no execution):
1. Add one **baseline adoption migration** early in the stamp order (before `20261028220000`), written as `CREATE TABLE IF NOT EXISTS …` with the DDL taken from `tests/isolation/schema/*.sql`, guarded so it is a no-op where the objects exist. Record it in production history as an adoption no-op (no SQL executed).
2. **Do not add it to the harness chain.** The harness lists migrations by name, so a new file changes nothing there, and the fixtures already create these tables. Keep `schema/` as the `ci_drift` reference.
3. Add one new CI check: apply the baseline to an empty database and assert the result equals `tests/isolation/schema/*.sql` (reusing `ci_drift`). This is what proves the baseline is faithful.
4. **Risk to check first:** the ~18 stamp-allow-list tests. A baseline stamp earlier than every `s<="…"` cutoff passes them; verify when implementing (UNKNOWN until then).

## 8. UNKNOWN (not resolved here)

- Content equality of the 21 pairs whose live body is empty or comment-only.
- Applied state of `20261028221000_consume_reply_atomic` and `20261029260000_match_knowledge_tenant_guard` (function exists; version unknown), `20261029200000_flow_media_storage` (policies on `storage.objects` not checked), `20261029220000_flow_media_stale_sweep`, `20261029350000_flow_durable_keyword_start` and `20261115170000_flow_publication_rpcs` (no marker).
- Relation of the 7 C* rows to repo files beyond the object-marker hints.
- The ~14 root-level `supabase/*.sql` files (`schema.sql`, `*_migration.sql`, `widgets_*`): not in history (history starts at `20260913170629`); their application state was **not examined**.
- Whether the five unapplied migrations are intentionally held back.

## 9. Operator decisions requested

1. The five repo migrations that are **not applied** (two Wayl top-up, `tenants_billing_rls`, `payments_owner_read_only`, `manual_credit_admin`): apply, hold, or retire? Each would be its own approved rollout task.
2. History alignment policy: keep "repo stamp canonical + mapping" (zero production writes), or approve a batch that updates 3 to 7 history versions and inserts 8 adoption rows?
3. Approve the baseline adoption migration for the runtime tables (section 7) and the allow-list-to-manifest change as separate repo-only tasks?

## 10. Not done

No production write, no rename, no new migration, no flag change. The exact files and rows are listed above; nothing was applied.
