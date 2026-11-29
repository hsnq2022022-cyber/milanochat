# F-3 Phase 1b-prep: closing N4 and N7

Date: 2026-11-29 · Mode: READ-ONLY · Model: Sonnet, no subagents
Scope: N4 (how each Flow-relevant Edge Function derives the tenant) and N7 (repo vs live drift for `flow_claim_inbound` and the revision-mutation trigger). Nothing else.
Live access: `SELECT` on `pg_proc`, `pg_trigger`, `pg_class`, and the read-only `list_edge_functions` listing, project `nmhefwvhoholcjrbbila` (production). No writes, no tests run, no resources created.

Required reading confirmed (quotes verbatim):
- `docs/notes/work-protocol.md:11`: `7. **Scope-bound verdicts.** Any SAFE claim is bound to the scope that was verified (for example "Flow path only"), not to the system as a whole.`
- `docs/notes/context-handoff.md:28`: `F-3 Phase 0 (READ-ONLY tenant-isolation environment readiness).`
- `docs/audits/F-3-phase1a.md` explicit answers:
  - `**Is there any anon/authenticated path to Flow data? YES, but only the two intended, policy-gated tables; NO to the runtime tables.**`
  - `**Is the drift a tenant-leak risk? NO.**` (the `service_role` privilege delta on `automation_message_claims`)
  - `**Are the revised scenarios sufficient for F-3 Phase 1b? NEED-MORE.**`
- `docs/audits/F-3-phase0.md` was also read (Option A, throwaway local PG).

Per work-protocol rule 7, every SAFE below is bound to the scope stated in its row.

---

## 1. Edge Function tenant derivation (N4)

### How "Flow-relevant" was decided
Every directory under `supabase/functions/` was searched for Flow tables (`automation_flow_*`, `automation_message_claims`, `automation_delivery_attempts`, `automation_inbound_*`, `automation_comment_replies`) and `flow_*` / `consume_flow_reply` RPC calls. Functions with no hit were excluded. Live deployment state and the `verify_jwt` flag come from `list_edge_functions`.

### Table
| Function (repo path) | Live state (version, `verify_jwt`) | How `tenant_id` is derived | Where verified | Tenant/account passed as body/query param unverified? | Verdict (scope) |
|---|---|---|---|---|---|
| **flow-publication** `supabase/functions/flow-publication/index.ts` | v38, `verify_jwt=true` | From the verified JWT: `client.auth.getUser(bearer)` (`:176`), then `tenants WHERE user_id = auth.user.id` (`:178-182`). The tenant id is never read from the body. | Inline, before any action dispatch: auth check, tenant lookup, then per-tenant rate limit (`:187`). Account scope re-checked: `.eq("id",accountId).eq("tenant_id",tenant.id)` and `account.tenant_id!==tenant.id` (`:253-255`). Actor id = verified auth user id (`scope.actorId`). Non-customer actions need the operator allowlist (`operatorAuth.ts`, header: "Operators get NO cross-tenant access"). | `accountId`, `flowKey`, `revision`, `document` come from the body, but `accountId` is verified against the derived tenant before use. | **SAFE** (scope: the derivation and scoping block `:160-260` and the activate/deactivate/publish call sites `:440-525` were read; the other ~200 lines of action branches were grep-checked for `tenant_id`/`scope.tenantId`, not read line by line) |
| **generate-flow** `generate-flow/index.ts`, `handler.ts` | v6, `verify_jwt=true` | JWT → `auth.getUser` → `tenants WHERE user_id = user.id` (`index.ts` `tenantForUser`). | `handler.ts:157-161`: body `tenant_id` "is a claim, never an authority: it must equal the tenant owned by the signed-in user"; all later calls use `tid = tenant.id`. Credit RPCs (`flow_ai_generation_*`) receive `tid`. | `tenant_id` is in the body but is compared to the JWT-derived tenant and rejected on mismatch. | **SAFE** (scope: handler lines 143-165 and the call into `credits.ts:46-62`; rest of handler grep-checked) |
| **flow-delivery-review** `flow-delivery-review/index.ts`, `review.ts` | v29, `verify_jwt=true` | Verified bearer → `auth.getUser`; body `tenantId` must be a UUID. | Inline `:61`: `tenant.user_id!==user.user.id` → 403 (owner only). Every query is `.eq("tenant_id", tenant.id)` (`review.ts:125-146`; header says the same). Read-only. | `tenantId` is in the body but verified against the JWT user as owner. | **SAFE** (scope: whole `index.ts` and the `loadFlowReview` query list in `review.ts`) |
| **flow-staff-inbox** `flow-staff-inbox/index.ts` | **Not deployed** (absent from the live function list); header says "FUTURE ONLY … No deploy" | Body `tenantId` (UUID) | `getUser(bearer)`; then owner (`tenant.user_id === actor`) or an *active* `tenant_staff_memberships` row with role `agent`/`admin` (`:48-57`); reads filtered by both `tenant_id` and `recipient_user_id`. | `tenantId` in body, verified. | **SAFE** (scope: the file as written; it is not running in production) |
| **flow-runtime-worker** `flow-runtime-worker/index.ts` | v32, `verify_jwt=false` | No tenant input. Body must be exactly `{mode:"tick"}` (`:55-56`). Tenants come from the rows returned by `flow_lease_due_runs` (`:66`) and are re-read `.eq("tenant_id",tenantId).eq("id",runId)`. | Authentication is a Bearer compared in constant time to the service-role key or the cron key (`flowWorkerAuth.ts`), then the `FLOW_WORKERS_OPERATOR_RELEASE` and `FLOW_DURABLE_SCHEDULER_ENABLED` gates. | None. | **SAFE** (scope: tenant derivation. Whether the cron key is actually in sync with the Vault copy is a secrets question, UNKNOWN here and the known cause class of the F-2b+ incident) |
| **flow-outbox-worker** `flow-outbox-worker/index.ts` | v34, `verify_jwt=false` | No tenant input; body `{mode:"tick"}` (`:73-76`). Tenant comes from each outbox row (`effect.tenant_id`). | Same Bearer check (`:63`). Per effect it re-reads the tenant, run, account and conversation with `.eq("tenant_id",effect.tenant_id)` and requires `account.tenant_id===tenant.id && conversation.tenant_id===tenant.id` (`:205-238`, `:273`). RPC calls pass `p_tenant:effect.tenant_id`. | None. | **SAFE** (scope: `index.ts` tenant handling by grep and the sections `:55-95`, `:205-280`; helper modules `deliveryFailure.ts`, `leaseRecovery.ts` use the row's tenant) |
| **flow-internal-worker** `flow-internal-worker/index.ts`, `internalEffects.ts` | **v7, `verify_jwt=false` (deployed)**; the file header says "REVIEW ONLY. Not deployed, not scheduled" (see section 3) | No tenant input; body `{mode:"tick"}`. Tenants come from outbox rows (`internalEffects.ts:153-177`). | Service-role Bearer only (cron key not accepted: `acceptsFlowWorkerBearer(auth,key,"")`), then `FLOW_INTERNAL_ACTIONS_ENABLED` gate (423 if off). Per-tenant sibling reads `.eq("tenant_id",tenantId)`; `row.tenant_id!==candidate.tenant_id` guard (`:111`). | None. | **SAFE** (scope: tenant derivation by grep of `internalEffects.ts` plus whole `index.ts`; whether the env gate is on in production is UNKNOWN: secrets/env not readable) |
| **milan-api** `milan-api/index.ts` (6,664 lines), `flowDurableIngress.ts`, `commentIngress.ts`, `inboundRecovery.ts`, `inboundRoutingRetry.ts`, `metaDeliveryReceipts.ts` | v141, `verify_jwt=false` | *(a) Webhook ingress (all `flow_claim_*`, `flow_begin_*`, `flow_resume_*`, `consume_flow_reply`, `flow_begin_delivery`, `flow_finish_delivery`):* `const tenantId = account.tenant_id` (`index.ts:1914-1917`), where `account` is the resolved channel account of the webhook event; passed as `p_tenant_id: tenantId` (`:2262`, `:2373`) and `event.tenantId` in `flowDurableIngress.ts`. *(b) `inbound_recovery_tick`* (`:3559-3585`; mode check `:3573`): no tenant input, `runInboundRecovery` is called without a tenant (`p_tenant => NULL`, opted-in tenants only, `inboundRecovery.ts:297`). *(c) Claim-token setup actions* (`bind_number`, `wa_status`, `qa_*`, `ingest_text`, `comment_activity`; `:4140-4200`). *(d) Owner JWT actions* via `ownedTenant()` (`:322-336`, `ownedTenant`: `auth.getUser` → `tenants.user_id`). | (a) After Meta signature verification (`verifyMetaSignature`, `:1468`, used `:3130`, `:3155`; `:2812` for the other channel) the event is mapped to a channel account. (b) Bearer = service key or cron key (`:3563`), plus `inboundRecoveryEnabled` gate, plus `mode:"tick"`. (c) `tenantByClaim(sb, req, body.tenantId)` → `tenantByClaimToken`: constant-time SHA-256 digest compare against `tenants.claim_token` AND `user_id IS NULL` (`claimToken.ts` header and `:55-60`); a wrong token, an unknown tenant and an already-claimed tenant all return the same null. (d) JWT. | **(c) Yes, by design:** `body.tenantId` is the setup wizard's tenant, authorized by a 128-bit secret token from the `x-tenant-token` header, valid only while the tenant is unclaimed. `comment_activity` (reads `automation_comment_replies`, decrypting comment text for that tenant) is one of these actions (`commentActivity.ts:53-71`, every query keyed `.eq("tenant_id", tenantId)`). | **SAFE** for (b) and (d) and for the hand-off of `account.tenant_id` into the RPCs in (a). **SAFE (capability-token model, not identity)** for (c). **UNKNOWN** for how a webhook event is resolved to `account` in (a): that code (account lookup by page id / phone id, `security-account-resolution`, `security-wa-binding` tests) was not read in this task |
| `flowWorkerAuth.ts` (shared) | n/a | n/a | `acceptsFlowWorkerBearer(authorization, serviceRoleKey, cronBearerKey)`: requires `Bearer ` prefix, constant-time compare, an empty cron key never matches, an empty service key rejects everything. | n/a | **SAFE** (scope: the file, 28 lines) |

### Functions excluded as not Flow-relevant (no Flow table or `flow_*` RPC reference found)
`agent-prompt`, `api`, `channel-token-lifecycle`, `channels`, `conversation-previews`, `create-payment`, `meta-auth`, `salla-webhook`, `tenant-admin`, `topup-create`, `wayl-topup-webhook`, `wayl-webhook`. Several of these contain generic `.rpc(` calls (billing and token lifecycle); none references the Flow tables or `flow_*` functions. Their own tenant derivation was **not** audited: this is an absence-of-Flow-surface finding only (work-protocol rule 7).

### Answers to the N4 sub-questions
- **Any path where tenant is passed as body/query without verification?** No unverified path found in the paths read. The three body-supplied tenant values are all verified: `generate-flow` (must equal the JWT tenant), `flow-delivery-review` and `flow-staff-inbox` (JWT user must own it, or be active staff), and the milan-api claim-token actions (secret token, unclaimed tenant only).
- **Workers** receive no tenant input at all. They derive it from database rows leased or selected by the database itself.
- **Residual UNKNOWN:** how milan-api maps a signed webhook event to a `channel_accounts` row (the origin of `account.tenant_id`). A bug there would hand a wrong tenant to every Flow RPC, since the RPCs trust the passed tenant (Phase 1a, section 2).

---

## 2. Drift analysis (N7)

### 2.1 `flow_claim_inbound`

Compared three sources: the live function, the repo migration `supabase/migrations/20261028220000_webhook_exclusive_claim.sql:38-103`, and the test fixture `tests/sql/fixtures/production-flow-claim-inbound.sql`.

| Check | Result |
|---|---|
| Live `prosrc` | 2,716 bytes, raw md5 `d67fcf35e9042857c4f488d45cd9f9b9` |
| Fixture body (between `$claim$` tags), recomputed by me | 2,716 bytes, md5 `d67fcf35e9042857c4f488d45cd9f9b9`. **Identical to live.** Also equals `PROD_CLAIM_RAW_MD5` pinned at `tests/flow-claim-begin-durable-run.test.mjs:37`. |
| Repo migration body | 2,691 bytes, md5 `3ca29d9bca4eb176079140a99909e3ed`. **Differs.** |
| Line diff repo → live | exactly one line (line 28 of the body) |
| Attributes, grants, comment | Live: `prosecdef=false` (`SECURITY INVOKER`), `search_path=""`, marker `CREATED_BY_20261028220000_WEBHOOK_EXCLUSIVE_CLAIM`, `EXECUTE` only for `service_role`/`postgres`: matches the migration's attributes and `REVOKE`/`GRANT`. |

**The single semantic difference (verbatim):**
```
repo : WHERE tenant_id=p_tenant_id AND enabled AND test_only) AND
live : WHERE tenant_id=p_tenant_id AND enabled AND (test_only OR production_approved)) AND
```
This is in the `automation_flow_tenant_switches` check that decides the route.
- Repo: a message is routed to `flow` only for tenants in test mode (`test_only`).
- Live: a message is also routed to `flow` for tenants with `production_approved`.
Everything else (argument guard, the `messages`/`conversations`/`channel_accounts` tenant-join validation, `ON CONFLICT DO NOTHING` claim insert, loser path) is byte-identical. The fixture's own header documents this ("Production differs from the repo body in ONE predicate").

**Does the difference affect tenant isolation? NO.**
- The changed predicate is itself tenant-scoped (`WHERE tenant_id=p_tenant_id`) and only decides `flow` versus `legacy_ai` routing for the tenant that passed the validation join. It does not widen which tenant's rows are read or written.
- All cross-tenant guards are in the unchanged part: the `m.tenant_id=p_tenant_id` / `c.tenant_id=m.tenant_id` / `a.tenant_id=c.tenant_id` join, and the claim's `UNIQUE(tenant_id, channel_account_id, platform, provider_event_id)` (migration `:17-31`) plus composite FK to `channel_accounts(tenant_id,id,platform)`.
- It does matter for **test fidelity**, not isolation: a harness that applies only the repo migration gates routing on `test_only`, while production also routes `production_approved` tenants to `flow`. Tests for S5, S6 and anything that depends on `route='flow'` must install the fixture body (as `flow-claim-begin-durable-run.test.mjs` already does), or they exercise different routing than production.

### 2.2 The revision-mutation trigger

| | Name | Source |
|---|---|---|
| **Live** | trigger `automation_flow_publications_immutable` (BEFORE UPDATE OR DELETE, per row, enabled) on `automation_flow_publications` → function `reject_automation_flow_revision_mutation()`; body `RAISE EXCEPTION 'Published revision is immutable' USING ERRCODE='23514'`; `SECURITY INVOKER`, `search_path=""`; marker `CREATED_BY_20261028180000_FLOW_RUNTIME` | live catalog |
| **Repo proposal** | function `reject_automation_flow_publication_mutation()`; message `'Published flow revisions are immutable'`, `errcode='23514'`; same trigger name | `supabase/proposals/automation_flow_runtime.review.sql:22-32` |
| **Repo test fixture of the installed shape** | function `reject_automation_flow_revision_mutation()`, message `'Published revision is immutable'`, `23514`, marker `20261028180000` | `tests/sql/fixtures/installed-flow-runtime.sql:78-87` |

So the live object matches the **test fixture** (`installed-flow-runtime.sql`, "tailored to LIVE table shapes inspected read-only"), not the **proposal** file in `supabase/proposals/`. The marker `20261028180000_FLOW_RUNTIME` is not the name of any file in `supabase/migrations/`: the runtime tables and this trigger were installed from a script that is not in the repo under that name (the fixture is the only repo record of the installed shape).

**Does the difference matter? NO, for tenant isolation.**
- Function name and error message text differ; **trigger name, events (UPDATE, DELETE), timing, `search_path`, `SECURITY INVOKER` and SQLSTATE `23514` are the same** in all three sources. The existing CI test (`tests/sql/flow-runtime-rls.test.sql`) asserts `check_violation` (23514), which holds for live and for both repo variants.
- It does not touch `tenant_id` or any grant. Immutability protects published revisions per tenant identically under either name.
- Test guidance: assert SQLSTATE `23514`, never the message text or the function name.

---

## 3. Other drift sightings (listed, not investigated)

For a later task. Each is evidence-based (source in parentheses) and **none has been analysed beyond the observation**.

1. **`flow-internal-worker` is deployed live** (v7, `verify_jwt=false`, updated recently) while its file header says "REVIEW ONLY. Not deployed, not scheduled." (`list_edge_functions` vs `flow-internal-worker/index.ts:2`). Its production gate `FLOW_INTERNAL_ACTIONS_ENABLED` could not be read (secrets).
2. **`generate-flow` is deployed live** (v6, `verify_jwt=true`) while its header says "NOT deployed; not in any deploy workflow" (`generate-flow/index.ts:2`).
3. **Edge functions live but with no repo directory:** `img-proxy`, `salla-test-products` (`list_edge_functions`).
4. **Edge functions in the repo but not live:** `flow-staff-inbox` (header says future only), `tenant-admin`, `topup-create`, `wayl-topup-webhook`.
5. **Deploy provenance varies:** only `flow-publication`'s live entrypoint is a GitHub-runner path; the others are `/tmp/user_fn_…` paths (manual or tool deploys). A bundle-vs-repo source comparison was not done.
6. **Runtime table DDL is not in `supabase/migrations/`.** `automation_flow_runs/outbox/activations/publications` and their trigger function come from `supabase/proposals/automation_flow_runtime.review.sql` and the `installed-flow-runtime.sql` fixture; `20261028180000` is not a migration file. Live migration history was not compared (`list_migrations` not used).
7. **`consume_flow_reply`** (live, `SECURITY DEFINER`) is defined only in `supabase/proposals/consume_flow_reply_v2.sql:17`. Its live body was not compared with that file.
8. **`flow_begin_durable_run` and `flow_resume_button_run`** have repo definitions in both `supabase/proposals/flow_durable_button_ingress.review.sql` and later migrations (`20261029230000…`, `20261029350000…`). Which text is live was not compared.
9. **`service_role` privilege delta on the six runtime tables** (already reported in Phase 1a, section 4; intended set undecided).
10. Repo hygiene: `supabase/functions/milan-api/index.ts.bak` is tracked.

A systematic live-body-versus-repo hash comparison for all 48 Flow functions would close items 6 to 8 and is the natural next read-only task.

---

## 4. Explicit answers

**Is any Edge Function path a tenant-derivation risk? NO, bound to the paths read** (work-protocol rule 7): `flow-publication`, `generate-flow`, `flow-delivery-review`, `flow-staff-inbox` (not deployed), the three workers, and milan-api's recovery tick, owner-JWT actions, claim-token actions and the `account.tenant_id` hand-off into the RPCs. Three body-supplied tenants exist and all are verified. **One residual UNKNOWN:** how milan-api resolves a signed webhook event to a channel account (the source of `account.tenant_id`) was not read. The twelve functions with no Flow surface were not audited.

**Does `flow_claim_inbound` drift affect isolation? NO.** The live body differs from the repo migration by one predicate (`test_only` → `(test_only OR production_approved)`), which is tenant-scoped and affects routing only. Live equals the test fixture byte for byte (md5 `d67fcf35…`). All cross-tenant guards are in the unchanged part.

**Are test assertions for S1–N7 now fully specifiable? NO.**
- **Now fully specifiable:** S1, S2, S3, S4, S5, S6, S7, N2, N4 (static, from the table in section 1), N5, N6, N7 (closed by this report: install the production body of `flow_claim_inbound`; assert SQLSTATE `23514` for the immutability trigger, never message or function name).
- **Still blocked on two operator decisions (unchanged from Phase 1a):** **N1** (intended behaviour of `flow_begin_delivery` / `flow_finish_delivery` when given another tenant's claim id) and **N3** (intended `service_role` privilege set on the claims and runtime tables). Without them those two cannot be written as pass/fail.
- **Two residual items for the test design:** the milan-api account-resolution UNKNOWN (N4) can be a static or unit scenario later; the harness must install the production `flow_claim_inbound` fixture, not the repo migration alone.

### Limits of this report
- N4 reads: `flow-publication` (about 330 of 538 lines), `generate-flow` (index and handler head), `flow-delivery-review` (index, the query list of `review.ts`), `flow-staff-inbox` (whole), the three workers (auth block, tenant handling by grep, key sections), and milan-api (tenant derivation, claim-token, recovery tick; not the 6,664 lines). Edge-function secrets and env flags are not readable and are UNKNOWN.
- N7: `flow_claim_inbound` compared by recomputed md5 (live vs fixture) and a line diff (repo vs fixture); the trigger compared by definition. Other functions were not diffed.
- Session note: the cloud session's setup script failed at container build (exit 254). It was not touched.
