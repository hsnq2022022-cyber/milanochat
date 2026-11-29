// S3: tenant A cannot read or alter tenant B's runs.
// service_role bypasses RLS BY DESIGN, so "A cannot SELECT B" is proved on the two surfaces that exist:
//   (a) client JWT contexts (authenticated, sub = owner of A): no table access at all,
//   (b) the tenant-scoped RPC surface: a call carrying tenant A with tenant B's run id changes nothing.
// and the by-design behaviour of service_role is DOCUMENTED, not asserted as isolation.
import {main,seeded,tx,rows,val,fp,SR,A,B,UA} from "./lib.mjs";
await main("S3","tenant A cannot SELECT/alter tenant B's runs",(st,R)=>{
 const {db,runA,runB}=seeded(st,"s3");
 const sel=tx(st,db,"authenticated",`SELECT id FROM public.automation_flow_runs WHERE tenant_id='${B}';`,{sub:UA});
 R.expect(!sel.ok&&sel.state==="42501","authenticated (JWT sub = owner of A) SELECT B's runs -> 42501",sel.err.split("\n")[0]);
 const sel2=tx(st,db,"anon",`SELECT id FROM public.automation_flow_runs;`);
 R.expect(!sel2.ok&&sel2.state==="42501","anon SELECT runs -> 42501",sel2.err.split("\n")[0]);
 // (b) RPC surface with tenant A + B's run id
 const before=fp(st,db);
 const cancel=val(st,db,`public.flow_cancel_run('${A}','${runB}','manual','awaiting_input')`,SR);
 R.expect(cancel===false&&fp(st,db)===before,"flow_cancel_run(tenant A, run of B) -> false, no row changed",`returned=${cancel}, data fingerprint unchanged=${fp(st,db)===before}`);
 const stB=val(st,db,`(SELECT run_status FROM public.automation_flow_runs WHERE id='${runB}')`);
 R.expect(stB==="awaiting_input","B's run still awaiting_input after A's attempt",`run_status=${stB}`);
 const take=val(st,db,`public.flow_conversation_human_takeover('${A}',(SELECT conversation_id FROM public.automation_flow_runs WHERE id='${runB}'))`,SR);
 R.expect(fp(st,db)===before,"flow_conversation_human_takeover(tenant A, conversation of B): read-only probe, changes nothing (true = fail-closed 'treat as taken over' for a non-matching row)",`returned=${JSON.stringify(take)}`);
 // positive control: the same RPC with the OWNING tenant works, so the negative result is meaningful
 const ok=val(st,db,`public.flow_cancel_run('${B}','${runB}','manual','awaiting_input')`,SR);
 R.expect(ok===true,"positive control: flow_cancel_run(tenant B, run of B) -> true",`returned=${ok}`);
 // documented by-design behaviour
 const both=rows(st,db,`SELECT count(DISTINCT tenant_id)::int n FROM public.automation_flow_runs`,SR)[0].n;
 R.document(both===2,"service_role sees runs of BOTH tenants (BYPASSRLS): row-level isolation for this role is the code's job, not the database's",`distinct tenants visible to service_role = ${both}`);
});
