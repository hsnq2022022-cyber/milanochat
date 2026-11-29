// S7: automation_flow_outbox.idempotency_key is unique per (tenant_id, idempotency_key), not globally.
import {main,seeded,tx,rows,val,SR,A,B,L} from "./lib.mjs";
await main("S7","outbox idempotency_key is tenant-scoped",(st,R)=>{
 const {db,runA,runB}=seeded(st,"s7");
 const ins=(t,run,k)=>`INSERT INTO public.automation_flow_outbox(tenant_id,run_id,idempotency_key,effect_kind,payload) VALUES('${t}','${run}',${L(k)},'message','{"text":"x"}');`;
 // across tenants: both succeed in one transaction
 const cross=tx(st,db,SR,ins(A,runA,"shared-key-2")+ins(B,runB,"shared-key-2")+"SELECT count(*) FROM public.automation_flow_outbox WHERE idempotency_key='shared-key-2';");
 R.expect(cross.ok&&cross.out.split("\n").pop()==="2","tenant A and tenant B can BOTH hold key 'shared-key-2' (not globally unique)",cross.ok?`rows=${cross.out.split("\n").pop()}`:cross.err.split("\n")[0]);
 // the same holds for outgoing_message_id uniqueness being tenant-scoped in the table definition
 const uq=rows(st,db,`SELECT pg_get_constraintdef(c.oid) d FROM pg_constraint c WHERE conrelid='public.automation_flow_outbox'::regclass AND contype='u' ORDER BY 1`).map(r=>r.d);
 R.expect(uq.includes("UNIQUE (tenant_id, idempotency_key)"),"constraint is UNIQUE (tenant_id, idempotency_key)",uq.join(" | "));
 // same-tenant retry is rejected, so a replay cannot create a second effect
 const dup=tx(st,db,SR,ins(A,runA,"replay")+ins(A,runA,"replay"));
 R.expect(!dup.ok&&dup.state==="23505","replayed effect for the same tenant -> 23505 (no duplicate effect)",dup.err.split("\n")[0]);
});
