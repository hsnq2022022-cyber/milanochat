// CATALOG: sweep information_schema / pg_catalog for anon/authenticated/PUBLIC privileges on any automation_* or flow_* table
// (and EXECUTE on any Flow function). Catches a missing REVOKE (ADR-007). Includes a mutation test proving the sweep can fail.
import {main,clone,run,rows,tableViolations,execViolations,CLIENT_ALLOWLIST,L} from "./lib.mjs";
await main("CATALOG","client grants sweep over automation_*/flow_* tables and Flow functions",(st,R)=>{
 const db=clone(st,"cat");
 const tv=tableViolations(st,db);
 R.expect(tv.length===0,"0 anon/authenticated/PUBLIC privileges on any automation_*/flow_* table outside the allow-list",
  tv.slice(0,6).map(v=>`${v.relname}:${v.role}:${v.priv}`).join("; ")||"0 violations");
 // the same through information_schema.role_table_grants (the view operators will query)
 const isg=rows(st,db,`SELECT table_name,grantee,privilege_type FROM information_schema.role_table_grants
  WHERE table_schema='public' AND grantee IN('anon','authenticated','PUBLIC') AND (table_name LIKE 'automation\\_%' OR table_name LIKE 'flow\\_%')
   AND table_name<>ALL(ARRAY[${CLIENT_ALLOWLIST.map(L).join(",")}])`);
 R.expect(isg.length===0,"information_schema.role_table_grants: 0 rows for anon/authenticated/PUBLIC",isg.slice(0,4).map(v=>`${v.table_name}:${v.grantee}:${v.privilege_type}`).join("; ")||"0 rows");
 const ev=execViolations(st,db);
 R.expect(ev.length===0,"0 Flow functions executable by anon/authenticated/PUBLIC",ev.slice(0,4).map(v=>v.proname).join(", ")||"0 violations");
 // Mutation test (own DB): a table and a function created the way a careless migration would (no REVOKE) must be caught.
 run(st,db,`CREATE TABLE public.automation_flow_probe(id int);
  CREATE FUNCTION public.flow_probe() RETURNS int LANGUAGE sql AS 'SELECT 1';`,"mutation");
 const tv2=tableViolations(st,db),ev2=execViolations(st,db);
 R.expect(tv2.some(v=>v.relname==="automation_flow_probe"&&v.role==="anon")&&tv2.some(v=>v.role==="authenticated"),
  "MUTATION: a new automation_flow_* table without REVOKE is flagged for anon and authenticated (default privileges are open)",
  tv2.filter(v=>v.relname==="automation_flow_probe").map(v=>`${v.role}:${v.priv}`).slice(0,4).join(","));
 R.expect(ev2.some(v=>v.proname==="flow_probe"&&v.anon&&v.authenticated),
  "MUTATION: a new flow_* function without REVOKE is flagged as executable by anon and authenticated",JSON.stringify(ev2.filter(v=>v.proname==="flow_probe")).slice(0,160));
});
