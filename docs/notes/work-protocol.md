# Work protocol (accumulated F-1 → F-2b+)

Operational rules for audit and change work on this project. They record how the audits F-1, F-2, F-2b and F-2b+ were run.

1. **READ-ONLY is the default for audits.** Writes require an explicit task that says so.
2. **Every audit produces at least one Markdown artifact** under `docs/audits/`.
3. **Evidence before conclusion.** UNKNOWN is a valid answer; guessing is not. Every claim cites a path:line, function, table/column, test or log record. No citation means UNKNOWN.
4. **Loss before duplication.** Before asking "can it duplicate?", ask "can it silently disappear?".
5. **Four-level distinction (execution).** Cron fired ≠ HTTP request sent ≠ worker received it ≠ processing succeeded. `cron.job_run_details` success proves only the first.
6. **Four-level distinction (delivery).** Test passed ≠ message stored ≠ Meta acknowledged ≠ recipient received.
7. **Scope-bound verdicts.** Any SAFE claim is bound to the scope that was verified (for example "Flow path only"), not to the system as a whole.
8. **Cause before fix.** No threshold or policy is derived from a measurement without knowing the cause of the measured behaviour.
9. **SELECT discipline.** Never `SELECT *` on message tables. Enumerate columns. Never read `wa_chat_id`, message bodies or other PII. Prefer aggregates.
10. **Secrets are reported as SET / UNSET / UNKNOWN only.** Never print values.
11. **Artifact-first.** The `git push` of the audit artifacts must succeed before a new session is opened.
12. **No cron, no flag change, no resend, no migration** without explicit operator approval in a separate task.
13. **ADRs for architectural decisions.** Chat is not documentation. Decisions live in `docs/decisions/`.
14. **PROPOSED ≠ ACCEPTED.** An ADR becomes ACCEPTED only when the operator explicitly approves it.
15. **Provisioning changes require operator approval.** Enabling, disabling or registering a tenant or channel account for the Flow runtime (tenant switches, canary registry, `FLOW_DURABLE_CANARY_ACCOUNT_ID`) is done only through the audited provisioning path (`flow-provisioning`, ADR-010) or an explicit, operator-approved task that names the tenant. Provisioning leaves a tenant in test mode only; production approval (`approve_production`) is a separate action that needs the typed tenant name. It is never a side effect of another task, and an agent never provisions a tenant on its own initiative.
