# ADR-012: Move the durable account allowlist from the secret to the registry (C2)

**Status:** ACCEPTED (2026-11-30, operator). Phase 1 is merged (PR #247) and deployed for milan-api only (version 144); phase 2 (this PR) completes the code. No secret or flag changed, no migration. Depends on ADR-011 (Q2 = option B, accepted) and its Task C split.

## Context
ADR-011 decided option B: the allowlist `FLOW_DURABLE_CANARY_ACCOUNT_ID` (an Edge secret, max 200 ids) is replaced by membership in `automation_flow_canary_accounts` (PRIMARY KEY `(tenant_id, platform)`: at most one durable account per tenant and platform; writable only by an operator database session or the audited provisioning functions). Task C1 (PR #243) put every allowlist read behind one seam without changing behaviour. Four reads (S1 to S4 below) carry meaning beyond allowed / not allowed, so they were left on the secret. They are this ADR (C2); the other call sites follow in the same change (steps 3 and 5).

Facts that make the move possible (evidence in the repo, verified for this ADR):
- The SQL claim `flow_claim_inbound_durable` already re-checks the registry per event (`registryGate.ts` header, `_shared/durableRegistry.ts`). The registry is therefore already the source of truth for production durable ingress; the secret is a second, TypeScript-side gate.
- `provision_tenant` (ADR-010, migration `20261130090000_flow_provisioning`) inserts the registry row, so a provisioned test-mode tenant has one.
- Production workers (outbox `productionGate`, internal effects, wake eligibility) already require the registry in production mode, next to the allowlist.
- ADR-011 Q3 keeps `FLOW_DURABLE_ACTIVATION_READY` as a permanent freeze; Q4 flags are treated as UNSET/OFF. Neither is touched here.

## The sites that need a decision
| # | Site | Today | Why it is not a plain swap |
|---|---|---|---|
| S1 | `milan-api/flowDurableIngress.ts` `durableIngressConfigured(accountId, platform)` | Synchronous, env-only, no tenant, no IO. Called from `milan-api/index.ts` (the V2 path) to decide whether V2 ranks durable documents the way the durable engine does (`flowPrepareMessage.ts` `durableDocument`). | The registry is keyed by tenant and needs a database read; this function has neither a client nor a tenant id, and it runs on the hot path for every inbound message. |
| S2 | `milan-api/flowDurableIngress.ts` `attemptDurableInstagram` | The durable-vs-V2 gate: an account outside the allowlist returns `"fallback"` before any database access. Applies to test mode and to production canary mode alike. | After the switch the gate becomes "registered or not", which needs one read before the existing switch reads (or a merge into them). Test-only tenants did not need the registry before. |
| S3 | `flow-runtime-worker/eligibility.ts` `canWakeDurableRun` | Allowlist AND (production: registry). | Two overlapping conditions collapse into one. |
| S4 | `flow-runtime-worker/eligibility.ts` `allowlistOnlyHold` + `flow-runtime-worker/index.ts` | "The only refusal is the allowlist" parks the lease (`ALLOWLIST_PARK_MINUTES = 5`: `attempts` back to 0, `expires_at` moved ahead, so a re-allowlisted account resumes with no manual step and cannot reach `lease_exhausted`). Registry-only refusals use `registryOnlyHold` (release the lease, keep the retry budget). | With one source, "allowlist-only" no longer exists as a distinct state. |

(The wake worker's two reads are S3 and S4; the outbox and internal-effects reads were already followed by a registry check and are covered in step 3.)

## Proposal
Define **allowed = a registry row for exactly (tenant, account, platform)** for every durable path, production and test mode alike (a provisioned test-mode tenant already has one). Fail closed: a read error means not allowed and, where a worker is involved, a hold, never a cancel.

1. **S1 (V2 ranking).** Replace the synchronous secret check by a value computed where the caller already has IO and the tenant: `milan-api/index.ts` (around line 2152, where `durableIngressConfigured` is called) already has the account and the tenant in scope. Read `durableRegistryStatus` once there and pass `durableRanked` as a boolean into the existing option. If the read errors, `durableRanked` is false (V2 behaves as it does for an account outside the allowlist today). `durableIngressConfigured` keeps its other conditions (`FLOW_DURABLE_INGRESS_ENABLED`, platform rule) and takes the registry result as an argument; it stays pure and testable.
2. **S2 (durable-vs-V2 gate).** `attemptDurableInstagram` replaces the allowlist check with the registry read, performed after the cheap checks (ingress flag, `validEvent`) and before the switch reads, so an unregistered account still costs one read and then returns `"fallback"`. A registry read error returns `"retry"` (the event is redelivered), not `"fallback"`: a transient error must not silently route a registered account to the AI path. The per-event SQL claim stays as the authoritative second check, unchanged.
3. **Other workers.** `productionGate` (outbox) and internal effects drop the allowlist call because they already read the registry in production mode. Internal effects currently applies the allowlist to test-only tenants too; with the registry required for test mode as well, behaviour stays equal for provisioned tenants. Publication reports (`capabilities`, `readiness`, `activeRuntimeStatus`) stop reading the allowlist and report the registry state only; the `not_allowlisted` runtime note is replaced by the existing `registry_missing`.
4. **S3 + S4 (wake).** `canWakeDurableRun` loses the allowlist condition (the registry condition applies to production and test mode). `allowlistOnlyHold` is removed. `ALLOWLIST_PARK_MINUTES` and the park branch are removed with it, together with the matching test. The existing `registryOnlyHold` (release the lease, keep the retry budget, run stays `sleeping`) becomes the single hold behaviour. The overdue guard (`FLOW_WAKE_MAX_OVERDUE_MINUTES`) is unchanged and still ends a run that stays held too long.
5. **Provisioning.** `flow-provisioning` stops reporting the secret step as `partial`; the "add or remove these ids" list is removed. `AdminFlowProvisioning` drops the manual step. The 200-id ceiling disappears with the secret.
6. **Retiring the secret.** The code stops reading `FLOW_DURABLE_CANARY_ACCOUNT_ID` in the same change. The secret is removed from the Edge environment only after the deploy is verified (operator action, separate go).

## Rollout and rollback (one change, not staged)
C1's warning stands: a gate on the secret and a gate on the registry can disagree ("shows live while the AI answers"). C2 therefore switches **all** sites in one change and one deploy order:
1. Before the deploy, the operator checks that every account in the secret has a registry row (a read-only query on `automation_flow_canary_accounts`, compared with the ids in the secret; the secret's value is read by the operator, tooling cannot read it). Any account in the secret without a row would stop being served at deploy time.
2. Deploy the functions together: `milan-api`, `flow-publication`, `flow-outbox-worker`, `flow-internal-worker`, `flow-runtime-worker`, `flow-provisioning` (each needs its own go).
3. Rollback of one customer: delete its registry row (it holds new claims at once; V2 / AI keep answering, and pending wakes, sends and internal effects are held, not cancelled). Rollback of everyone: `FLOW_DURABLE_INGRESS_ENABLED=false` (unchanged). Rollback of the change itself: redeploy the previous function versions; the secret is still present until step 6 above.

## Consequences
- Removes the last manual provisioning step and the 200-id ceiling.
- One more database read on the inbound hot path (S1, S2). Mitigation: it is a primary-key read on a small table; the registry is already read per event by the SQL claim. A short per-request memo is allowed but no cross-request cache (a removed row must stop traffic at once).
- Customer-visible messages for an unregistered account change: the 409 "not enabled / another account" responses at activation stay as they are; the runtime note for a flow that is active but not running now always says "registry".
- Deleting the park branch removes the only code that used `ALLOWLIST_PARK_MINUTES`.
- Tests to change or add: `flow-durable-accounts.test.ts` (source pin on the secret), `flow-durable-instagram-ingress.test.ts`, `flow-wake-eligibility.test.ts` (park / hold cases), `flow-registry-allowlist-agreement.test.ts` (becomes registry-only), `flow-outbox-production-gate.test.ts`, `flow-provisioning.test.ts` and the provisioning UI spec, plus a new test that S1, S2 and the SQL claim agree for a registered, an unregistered and an unreadable registry.

## Operator decisions (2026-11-30)
The operator answered R1 to R4 in their own wording, which does not line up one-to-one with the four questions that were open in the PROPOSED text. Recorded as given, with how each was applied:

| Operator answer | Applied as |
|---|---|
| **R1: yes**, migrate durable-vs-V2 to the DB. | S1 and S2 read the registry (test mode and production alike). Done in phase 1. |
| **R2:** remove `allowlistOnlyHold` (the DB registry covers it). | Removed together with its park branch and the `parked` counter in the runtime worker response. Registry refusals use the single `registryOnlyHold`. Done in phase 1. |
| **R3:** keep `ALLOWLIST_PARK_MINUTES` as a safety timeout. | The exported constant stays (value 5, documented as the park/safety interval tied to the smallest valid `FLOW_WAKE_MAX_OVERDUE_MINUTES`) and is pinned by a test. **It has no caller after R2**; wiring it to a behaviour (for example parking the lease on a registry hold) is NOT done and needs a separate decision. |
| **R4: yes**, proceed now (monitoring is stable). | One change for the sites listed under "Implementation status"; no deploy. |

Two questions of the PROPOSED text were not answered literally and were resolved with the ADR's own recommendation. **Both CONFIRMED by the operator on 2026-11-30:**
- Registry read error in `attemptDurableInstagram`: **`"retry"`** (redelivered), not `"fallback"` (fail safe: messages are not dropped).
- The secret: the **code** stops reading `FLOW_DURABLE_CANARY_ACCOUNT_ID`; the operator then approved REMOVING the secret from the Edge environment once milan-api phase 2 was redeployed and verified (done 2026-11-30, see the handoff).

## Implementation status
**Phase 1 (this change):**
- S1 `durableIngressConfigured(platform, registered)` is pure; `durableRegistered(db, tenant, account, platform)` reads the registry once (only when ingress is on and the platform is supported) and `milan-api/index.ts` passes the fact in.
- S2 `attemptDurableInstagram` reads the registry after the cheap checks and before the switch reads: registered continues, missing or another account returns `"fallback"`, unreadable returns `"retry"`.
- S3 `canWakeDurableRun` requires the registry in test mode and production alike; the worker always reads it.
- S4 `allowlistOnlyHold` and the park branch are removed.
- Step 3 for workers: the outbox `productionGate` drops the allowlist (the registry was already required in production); internal effects drop it and now require the registry in test mode too.
- Tests: `flow-registry-selector.test.ts` (new; S1 and S2 agree for registered, missing, another account, unreadable), plus the existing suites updated; the Deno-only suites (including `flow-lifecycle-integration`, 44 steps on a throwaway PostgreSQL) pass.

**Phase 2 (done in the phase 2 PR):**
- `flow-publication`: capabilities, readiness, the catalog notes and the activation gates read the registry (exact tenant, account, platform) and no longer the secret. The registry is the durable-versus-V2 selector: an unregistered account still activates V2 text and condition flows; a graph only the durable (or comment) engine can run is refused with the registry's own Arabic reason (409 missing / another account); an unreadable registry is 503. `durableRuntimeAccepts(status)` takes the registry status only. The `not_allowlisted` runtime reason is gone (`registry_missing` replaces it). The readiness `registry` field is omitted for a plain account (status `missing`).
- `flow-provisioning` and `AdminFlowProvisioning`: no secret step. `deriveState(row)` uses the switch and the registry only (`registry_missing` is the one issue); responses no longer carry `secretActions` / `secretReadable`; the handler has no `canaryAccountId` dependency.
- `milan-api`: WhatsApp interactive replies and Instagram/Page postbacks read the registry for (tenant, account, platform); comment ingress reads it too (unreadable = error, not "ineligible").
- `_shared/durableAccounts.ts` is retired (kept for its unit tests and so the secret can be restored for a rollback). A source pin proves no Edge Function reads `FLOW_DURABLE_CANARY_ACCOUNT_ID` any more.
- The secret value itself is still in the Edge environment (rollback). Removing it is a separate operator action after the deploys are verified.

**Known residual (no migration here):** the SQL `flow_registry_blocks_run` exempts `test_only` tenants, so a test-mode run whose registry row is removed is still leased by the SQL scan and then released by the worker on every tick (no attempt consumed, the run stays `sleeping`) until `FLOW_WAKE_MAX_OVERDUE_MINUTES` ends it. A migration that removes the exemption would stop the churn; it is not part of this change.

## Not decided here
`FLOW_DURABLE_ACTIVATION_READY` (kept, ADR-011 Q3), the Q4 flags (treated as unset), Salla (P2, separate), and the "one durable account per tenant and platform" registry key (unchanged; no migration).
