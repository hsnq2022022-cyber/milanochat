// CI check (standalone, exit 0/1): no anon/authenticated/PUBLIC privilege on any automation_* / flow_* table or view
// outside CLIENT_ALLOWLIST (lib.mjs). Builds the schema on an ephemeral local PG, or checks a prebuilt one when ISO_STATE is set.
// Catches a migration that forgets REVOKE (ADR-007): Supabase default privileges give new tables ALL to anon/authenticated.
import {main,clone,tableViolations} from "./lib.mjs";
await main("ci_catalog","no client privileges on automation_*/flow_* tables",(st,R)=>{
 const v=tableViolations(st,clone(st,"cic"));
 R.expect(v.length===0,"no anon/authenticated/PUBLIC privileges on automation_*/flow_* tables outside the allow-list",
  v.slice(0,10).map(x=>`${x.relname}:${x.role}:${x.priv}`).join("; ")||"0 violations");
});
