// CI check (standalone, exit 0/1): no Flow function (any public function touching automation_flow_*, automation_message_claims,
// automation_inbound_* or named *flow*/*automation*) is executable by anon, authenticated or PUBLIC (proacl NULL or '=X').
// Supabase default privileges grant EXECUTE on new functions to anon/authenticated; every migration must REVOKE (ADR-007).
import {main,clone,execViolations,flowFunctions} from "./lib.mjs";
await main("ci_public_execute","no Flow function executable by anon/authenticated/PUBLIC",(st,R)=>{
 const db=clone(st,"cip");
 const n=flowFunctions(st,db).length;
 R.expect(n>0,"the sweep sees Flow functions (guards against a vacuous pass)",`functions inspected=${n}`);
 const v=execViolations(st,db);
 R.expect(v.length===0,"no Flow function executable by anon/authenticated/PUBLIC",
  v.slice(0,10).map(x=>`${x.proname}:${x.anon?"anon ":""}${x.authenticated?"authenticated ":""}${x.public_exec?"PUBLIC":""}`).join("; ")||`0 violations in ${n} functions`);
});
