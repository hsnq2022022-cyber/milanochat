# ADR-006: `claim_id` is a bearer token for `flow_begin_delivery` / `flow_finish_delivery`

**Status:** ACCEPTED (operator decision recorded in the F-3 Phase 1b-exec task: test-only, no code change).

## Context
`flow_begin_delivery(p_claim_id, p_request_fingerprint)` and `flow_finish_delivery(p_claim_id, p_status, p_provider_message_id)` take no tenant argument (Phase 1a, section 2; `supabase/migrations/20261028224000_delivery_attempts.sql:40,58`). They look the claim up by id and write the attempt under the **claim's own** `tenant_id` and `outgoing_message_id`. Only `service_role` can execute them (`tests/isolation/S2`).

## Decision
Tenant scoping for these two RPCs is delegated to the caller: the service-role Edge Function (`milan-api`, JWT/webhook-verified tenant) must only pass claim ids it has just created for that tenant. The database does not and cannot reject a foreign claim id.

## Consequences
* A holder of another tenant's claim id can begin/finish that tenant's delivery attempt (documented, asserted by `tests/isolation/N1_claim_id_bearer.mjs`).
* No cross-tenant row mixing is possible: the written row always carries the claim's tenant (asserted in N1).
* Claim ids are random UUIDs; there is no listing path for them reachable by a client (S1, S2).

## Mitigation and review trigger
N1 pins the current behaviour; if it changes, the test fails and forces a conscious decision. **Phase 2 may add a tenant argument and check** (`WHERE c.id=p_claim_id AND c.tenant_id=p_tenant`) if N1 or a later audit shows an exploitable path (for example a caller that derives `claim_id` from request input). That change is a migration and needs its own approval.

## Not done
No code, migration or grant was changed.
