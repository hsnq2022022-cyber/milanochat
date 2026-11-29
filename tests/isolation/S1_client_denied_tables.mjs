// S1: anon / authenticated are denied on all 6 Flow runtime tables (SELECT, INSERT, UPDATE, DELETE, TRUNCATE).
// Proves: the "safe by exclusion" boundary (RLS on, zero policies, zero client grants) holds in the built schema.
import {main,clone,tx,TABLES6,UA,UB,A,rows,run} from "./lib.mjs";
await main("S1","anon/authenticated denied on all 6 Flow tables",(st,R)=>{
 const db=clone(st,"s1");
 const ops={SELECT:t=>`SELECT 1 FROM public.${t} LIMIT 1;`,
  INSERT:t=>`INSERT INTO public.${t} DEFAULT VALUES;`,
  UPDATE:t=>`UPDATE public.${t} SET tenant_id=tenant_id WHERE false;`,
  DELETE:t=>`DELETE FROM public.${t} WHERE false;`,
  TRUNCATE:t=>`TRUNCATE public.${t};`};
 const ctx=[["anon",null],["authenticated",null],["authenticated",UA],["authenticated",UB]];
 let n=0,bad=[];
 for(const t of TABLES6)for(const [role,sub] of ctx)for(const [op,sql] of Object.entries(ops)){
  const r=tx(st,db,role,sql(t),{sub});n++;
  // PASS only for SQLSTATE 42501 (insufficient_privilege): a silent empty result would mean RLS, not the grant, stopped it.
  if(r.ok||r.state!=="42501")bad.push(`${role}${sub?"("+sub.slice(0,4)+")":""} ${op} ${t}: ${r.ok?"ALLOWED":r.state}`);
 }
 R.expect(bad.length===0,`${n} attempts (6 tables x 4 contexts x 5 operations) all denied with 42501`,bad.slice(0,5).join("; ")||`${n}/${n} -> 42501`);
 // RLS is on and there are no policies: the denial must not depend on policy evaluation.
 const meta=rows(st,db,`SELECT c.relname,c.relrowsecurity rls,(SELECT count(*) FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname)::int pol
  FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname=ANY(ARRAY[${TABLES6.map(t=>`'${t}'`).join(",")}]) ORDER BY 1`);
 R.expect(meta.length===6&&meta.every(m=>m.rls===true&&m.pol===0),"all 6 tables: RLS enabled, 0 policies (matches production)",JSON.stringify(meta.map(m=>[m.relname,m.rls,m.pol])).slice(0,200));
 // Mutation self-check (own DB): a forgotten REVOKE (anon granted SELECT) must be visible to this very method.
 const mdb=clone(st,"s1m");
 run(st,mdb,`GRANT SELECT ON public.automation_flow_runs TO anon;`,"mutation");
 const m=tx(st,mdb,"anon",`SELECT 1 FROM public.automation_flow_runs LIMIT 1;`);
 R.expect(m.ok,"MUTATION: with a stray GRANT SELECT to anon the same probe is NOT denied (the method can detect a missing REVOKE)",m.ok?"probe allowed (as expected for the mutant)":m.err.split("\n")[0]);
});
