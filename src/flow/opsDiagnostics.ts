/**
 * OPERATOR-ONLY diagnostics: which server requirement each ops_* reason stands for.
 * Names only (never values or secrets). Shown in the editor ONLY to a platform operator
 * (server-decided via operator_status) or in a dev build; never in customer-facing text
 * (capabilityReasons.ts) and never in publish_live messages.
 */
export const OPS_REQUIREMENT_BY_REASON:Readonly<Record<string,string>>={
 ops_activation_not_ready:"FLOW_DURABLE_ACTIVATION_READY",
 ops_ingress_off:"FLOW_DURABLE_INGRESS_ENABLED",
 ops_release_missing:"FLOW_WORKERS_OPERATOR_RELEASE",
 ops_outbox_off:"FLOW_OUTBOX_SEND_ENABLED",
 ops_atomic_off:"FLOW_ATOMIC_CONSUME_READY",
 ops_key_missing:"FIELD_ENCRYPTION_KEY",
 ops_account_not_registered:"durable registry row for (tenant, account, platform)"};
export const OPS_REQUIREMENT_NAMES=["FLOW_DURABLE_ACTIVATION_READY","FLOW_DURABLE_INGRESS_ENABLED","FLOW_WORKERS_OPERATOR_RELEASE",
 "FLOW_OUTBOX_SEND_ENABLED","FLOW_ATOMIC_CONSUME_READY","FIELD_ENCRYPTION_KEY"] as const;
/** The diagnostic line for a reason code, or null when the code is not an ops_* requirement. */
export function operatorDiagnostic(reason:string|null|undefined):string|null{
 return reason&&OPS_REQUIREMENT_BY_REASON[reason]?`${reason} → ${OPS_REQUIREMENT_BY_REASON[reason]}`:null;
}
