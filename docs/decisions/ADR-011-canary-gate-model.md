# ADR-011: Canary and feature gate model

**Status:** ACCEPTED, 2026-11-29, by explicit operator instruction. Accepted: the five-layer model and rules 1-7, and the decisions Q1 to Q6 below. Q4 (flags treated as unset/off) and Q5 (P2 approved; the one Salla account is the developer's test tenant) were answered by the operator on 2026-11-29 and are recorded below. Accepting a decision is not a deploy approval: every Edge deploy needs its own go.

## Context
Flow rollout is controlled by many independent gates in four places: an Edge secret allowlist (`FLOW_DURABLE_CANARY_ACCOUNT_ID`), database tables (global switch, tenant switches, the canary registry, activations), per-feature Edge flags (`FLOW_RICH_BUTTONS_ENABLED`, `FLOW_MEDIA_SEND_ENABLED`, …) and a few build-time browser flags. ADR-010 now manages the tenant switch and the registry through an audited path, but the allowlist secret stays manual by design.

The audit (`docs/audits/canary-gates-inventory.md`, 38 controls) found:
- The gates themselves are mostly necessary kill switches and rollout gates (32 of 38).
- The same checks are hand-written at many sites: the worker release string at 9, the "workers ready" conjunction at 6, the multichannel flag at 6, and the activation chain re-derived in three reporting actions.
- One control duplicates another by design (secret allowlist vs registry row).
- Five controls look obsolete, each conditionally.
- No raw `===` comparison against a canary id remains (PR #234); the one hardcoded tenant in code is a Salla fallback, not a Flow allowlist.
- ADR-010's test mode cannot activate a flow: the Edge activation gate is stricter than the database (`test_only` is ignored there).

## Decision (proposed)
### The model: five layers, each with one job
| Layer | Where | Controls | Changed by |
|---|---|---|---|
| 0. Kill switches | Edge env + one DB row | `FLOW_WORKERS_OPERATOR_RELEASE`, `FLOW_OUTBOX_SEND_ENABLED`, `FLOW_ATOMIC_CONSUME_READY`, `FLOW_DURABLE_INGRESS_ENABLED`, `FLOW_DURABLE_SCHEDULER_ENABLED`, `FLOW_INBOUND_RECOVERY_ENABLED`, `FLOW_RUNTIME_MODE=off`, `automation_flow_global_switch` | Operator, instantly, global |
| 1. Tenant state | DB | `automation_flow_tenant_switches` (`enabled`, `test_only`, `production_approved`) | Provisioning only: `provision_tenant` (test mode), `approve_production`, `deprovision_tenant` (ADR-010) |
| 2. Account scope | DB (+ env today) | `automation_flow_canary_accounts` (registry) and the allowlist `FLOW_DURABLE_CANARY_ACCOUNT_ID` | Registry: provisioning. Allowlist: manual (target: see option B) |
| 3. Feature gates | Edge env, default OFF | buttons, internal actions, media (+ capability set), AI step + RAG, comment automation, multichannel, message-scope policy, meta receipts, delivery review, staff inbox, AI builder | Operator, per feature, global |
| 4. Business state | DB | tenant active, account active / agent / auto reply, credits, takeover | The product, not the rollout |

### Rules
1. **One definition per gate.** A gate's meaning (its flag name, its exact value, its fail-closed read) lives in one helper. Every Edge Function still performs its own check, in the order the pin tests require (after authentication, before any database access or send); only the spelling is shared.
2. **Fail closed, exactly.** A flag is ON only for the exact string `true` (the release gate for its exact value). A missing value, a malformed value or a reader that throws means OFF.
3. **No hardcoded tenant or account ids in code.** A fallback tenant is never allowed. Anything that needs a specific tenant or account lives in a table.
4. **Reports derive from the same inputs as decisions.** `capabilities`, `readiness` and `catalog` must be built from the same gate snapshot as the activation decision, so a report cannot disagree with the decision.
5. **Every gate has a retire condition.** One-time stage gates (for example `FLOW_DURABLE_ACTIVATION_READY`, `FLOW_SHADOW_MODE`) record when they can go. A gate without one is a permanent kill switch and says so.
6. **Secret values are verified by the operator.** Tooling cannot read Edge secrets; "ON" is claimed only from observed behavior and labelled as inferred.
7. **New gates are added to the inventory** with layer, default, owner and retire condition in the same change.

### Allowlist: two options (operator decides)
- **A. Keep both.** The secret stays as a deliberate second gate next to the registry row (current behavior). The manual step and the 200-id ceiling remain.
- **B. Database allowlist.** The runtime gates read membership from `automation_flow_canary_accounts` (already per tenant, account and platform) instead of the secret. Removes the manual step, the ceiling and the "partial" state; the secret may stay as an optional extra narrowing. Touches 14 call sites in 7 functions and needs its own review and tests.

### Proposed changes (none applied)
| # | Change | Condition |
|---|---|---|
| P1 | One helper for the worker release gate; replace 9 inline copies; update 3 pin tests | Q6. Patch verified in a scratch copy (applies cleanly; 118 TypeScript suites: only the 7 environment failures that also fail on `main`) |
| P1b | One helper for the workers-ready conjunction and one reader for the multichannel flag | After P1 |
| P2 | Remove the hardcoded Salla fallback tenant (ignore and log unmatched merchants) | Q5, plus a security review (integration, tenant isolation) |
| P3 | Activation gate accepts database test-mode tenants; retire `FLOW_PUBLICATION_CANARY_READY/_TENANT_ID/_ACCOUNT_ID` | Q1 |
| P4 | One gate snapshot shared by activation, reports and workers | After P1 |
| P5 | Database allowlist (option B); retire the 200-id ceiling | Q2 |
| P6 | Retire `FLOW_DURABLE_ACTIVATION_READY`, `FLOW_SHADOW_MODE`, `VITE_ENABLE_FLOW_CANARY_CONTROLS` | Q3, Q4 |

## Task C split: allowlist read (P5 / Q2 option B), 2026-11-29
The 14 allowlist reads are split. Nothing in C2 may be coded before ADR-012 is PROPOSED.

**C1 (done in code, behavior-neutral seam).** `durableAccountAllowedFromEnv(get, accountId)` in `supabase/functions/_shared/durableAccounts.ts` is now the one place that names `FLOW_DURABLE_CANARY_ACCOUNT_ID`. The 10 inline reads (`flow-publication` activation gates x2 and index x3, `milan-api` x5: WhatsApp durable replies, Instagram postbacks, comment ingress, and the two reads in `flowDurableIngress.ts`, whose routing meaning stays C2) call it. The 4 reads that get the raw value by injection (outbox `productionGate`, internal effects, wake eligibility x2) already go through `durableAccountAllowed` and are unchanged. Same parser, same fail-closed rules, same positions. The allowlist SOURCE is still the secret.

**C2 (DEFERRED, needs ADR-012 PROPOSED first).** Moving the source to `automation_flow_canary_accounts` changes semantics, not just spelling, at these points:
- **Durable vs V2 routing:** `durableIngressConfigured` and `attemptDurableInstagram` (`milan-api/flowDurableIngress.ts`) decide whether an account is served by the durable engine or falls back to V2. A registry read there is a per-event database read on the hot path, and `durableIngressConfigured` is synchronous today.
- **`allowlistOnlyHold`** (`flow-runtime-worker/eligibility.ts`): "the ONLY refusal is the allowlist" has no meaning once the allowlist is the registry; it collapses into `registryOnlyHold` (release the lease, keep the retry budget).
- **`ALLOWLIST_PARK_MINUTES`:** the park-the-lease behavior exists only for the allowlist hold; its fate follows the previous point.
- Also open for ADR-012: test-only tenants (the registry is not required for them today, while internal effects and wake still require the allowlist), the loss of the 409 "not enabled / another account" messages for unregistered accounts, and `flow-provisioning` / `AdminFlowProvisioning` (the manual secret step and the `partial` state).

**Interim risk (until C2).** A gate that reads the registry could disagree with one that reads the secret, which is the "shows live while the AI answers" failure that `registryGate.ts` closed. This is why C1 is a seam only: no gate changes source until C2 moves them together.

## Consequences
- P1 (PR #241), P3 (PR #242) and the C1 seam (PR #243) are merged to the repository only; no Edge Function was deployed. Everything else still waits for its own approval (see Decisions).
- Approving P1 touches 7 production Edge sources (a pure refactor) and 3 tests; each Edge Function would need a normal reviewed deploy.
- Approving P3 changes who can activate a flow: every database test-mode tenant could activate the basic (text and condition) flow set.
- Approving P5 changes the single most security-relevant allowlist; it needs the same care as the registry itself.

## Decisions (2026-11-29)
| Q | Decision | State | Where |
|---|---|---|---|
| Q1 | The activation gate accepts database test-mode tenants for the BASIC set only (Instagram text and condition). Durable, advanced, comment, Facebook and WhatsApp still need production approval. | **Done and merged** (P3; PR #242). The three places agree: `activationGates.ts`, `canActivate` (accounts), `capabilities`. `FLOW_PUBLICATION_CANARY_*` is not yet retired. | `testModeActivationAuthorized` in `src/flow/serverPublicationValidation.ts` |
| Q2 | **Option B**: the allowlist moves to the database registry (`automation_flow_canary_accounts`); the 200-id ceiling is retired when it lands. | **Decided; partially done.** C1 (one read seam) is merged (PR #243). C2 (the actual source switch) is specified in ADR-012 (ACCEPTED 2026-11-30); phase 1 (ingress gate, wake worker, outbox gate, internal effects) is implemented, phase 2 (publication, provisioning, WhatsApp/postback/comment reads) is pending. See "Task C split". | `durableAccountAllowedFromEnv`; ADR-012 |
| Q3 | `FLOW_DURABLE_ACTIVATION_READY` is **kept** as a permanent global activation freeze (kill switch, rule 5: no retire condition). | Decided. P6 does NOT retire it. Nothing to code. | Layer 0 |
| Q6 | The worker-release pin moves from inline text to one helper. | **Done and merged** (P1; PR #241): `workersReleased` in `_shared/workerRelease.ts`, 3 pin tests updated, no behavior change. | `_shared/workerRelease.ts` |
| Q4 | `FLOW_SHADOW_MODE`, `FLOW_RUNTIME_MODE=message_only` and `VITE_ENABLE_FLOW_CANARY_CONTROLS` are treated as **UNSET / OFF** (operator instruction 2026-11-29; no customers exist). This is an operator assertion: tooling cannot read the secrets, so it is not verified. | **Decided (assumed OFF).** P6 may retire these three flags in its own task (code change, own review and deploy go). | |
| Q5 | **P2 approved** (operator, 2026-11-29): remove the hardcoded Salla fallback tenant. The one production Salla account is the developer's test tenant (Task D, `canary-gates-inventory.md` section 8). | **Approved**; implemented in its own PR (see the P2 PR). Deploy of `salla-webhook` needs its own go. | `supabase/functions/salla-webhook/index.ts` |

Status of the proposed changes: P1 done; P3 done; P5 = C1 done, C2 specified in ADR-012 (ACCEPTED; phase 1 implemented, phase 2 pending); P1b and P4 not started (they follow P1 and need their own task); P2 approved (code in its own PR); P6 is narrowed to the three Q4 flags, now free to retire (`FLOW_DURABLE_ACTIVATION_READY` stays).

## Questions (all answered above)
1. **Q1.** Should the activation gate accept database test-mode tenants, so ADR-010's test mode can activate a flow (P3)?
2. **Q2.** Option A (keep the secret) or option B (database allowlist, P5)?
3. **Q3.** Is a global activation freeze (`FLOW_DURABLE_ACTIVATION_READY`) still wanted?
4. **Q4.** Are `FLOW_SHADOW_MODE`, `FLOW_RUNTIME_MODE=message_only` and `VITE_ENABLE_FLOW_CANARY_CONTROLS` unset or in use? (Tooling cannot read them.)
5. **Q5.** Approve removing the hardcoded Salla fallback tenant (P2)? How should an unmatched merchant be linked, and is the one existing Salla account intended?
6. **Q6.** Accept moving the worker-release pin from inline text to one helper (P1)?

## Not decided here
Separation of duties between `provision_tenant` and `approve_production` (ADR-010 allows one operator to do both); registering `flow-provisioning` in the deploy tooling; wake support beyond Instagram (a functional limit, not a gate).

## Evidence
`docs/audits/canary-gates-inventory.md` (inventory, line references, duplicate clusters, findings), `docs/audits/canary-gates-proposed-diffs/` (patches P1 and P2, not applied), `tests/flow-durable-accounts.test.ts` (source pin on the allowlist), `tests/flow-worker-operator-release.test.ts` (gate order pins).
