// N3: service_role privileges on automation_message_claims are broader than the migration's GRANT SELECT,INSERT.
// DOCUMENTS current behaviour (ADR-007): DELETE succeeds today, and the consequence for replay protection is demonstrated.
import {main,seeded,tx,rows,val,fp,run,event,startSql,SR,A,B,ACC,ROOT,M,L} from "./lib.mjs";
import {readFileSync} from "node:fs";
await main("N3","service_role DELETE on automation_message_claims succeeds today (documents drift, ADR-007)",(st,R)=>{
 const {db,ea,eb}=seeded(st,"n3");
 const mig=readFileSync(M+"20261028220000_webhook_exclusive_claim.sql","utf8");
 R.expect(/GRANT SELECT,INSERT ON public\.automation_message_claims TO service_role;/.test(mig)&&/REVOKE ALL ON public\.automation_message_claims FROM PUBLIC,anon,authenticated;/.test(mig),
  "migration 20261028220000 intends service_role = SELECT,INSERT only, and revokes only PUBLIC/anon/authenticated","supabase/migrations/20261028220000_webhook_exclusive_claim.sql:35-36");
 const privs=Object.fromEntries(["SELECT","INSERT","UPDATE","DELETE","TRUNCATE","REFERENCES","TRIGGER"].map(p=>[p,val(st,db,`has_table_privilege('service_role','public.automation_message_claims','${p}')`)]));
 R.document(privs.DELETE&&privs.UPDATE&&privs.TRUNCATE&&privs.SELECT&&privs.INSERT,
  "service_role holds SELECT,INSERT,UPDATE,DELETE,TRUNCATE (+REFERENCES,TRIGGER) because Supabase default privileges are not revoked from service_role",JSON.stringify(privs));
 R.expect(val(st,db,`has_table_privilege('anon','public.automation_message_claims','SELECT')`)===false&&
  val(st,db,`has_table_privilege('authenticated','public.automation_message_claims','SELECT')`)===false,"anon/authenticated hold nothing on the table (the revoke worked for them)","");
 // Two kinds of claims exist: canary-linked ones (automation_flow_canary_claims has a RESTRICT FK to the claim) and ordinary
 // ones (started with canary=false). The privilege exists for both; the FK only protects the first kind.
 const claimCanary=rows(st,db,`SELECT id FROM public.automation_message_claims WHERE tenant_id='${A}'`)[0].id;
 const dc=tx(st,db,SR,`DELETE FROM public.automation_message_claims WHERE id='${claimCanary}';`);
 R.document(!dc.ok&&dc.state==="23503","canary-linked claim: service_role DELETE is stopped by FK automation_flow_canary_claims_claim_fk (23503), not by privilege",dc.err.split("\n")[0].slice(0,170));
 // ordinary claim: start with canary=false (production_approved route) so no canary row references it
 const e3=event(st,db,"a3",A,ACC);
 const started=rows(st,db,startSql(e3,{canary:false}),SR);
 if(started.length!==1||started[0].acquired!==true)throw new Error("seed: non-canary start failed "+JSON.stringify(started));
 const claim3=rows(st,db,`SELECT id,route FROM public.automation_message_claims WHERE provider_event_id='${e3.mid}'`)[0];
 const out3=rows(st,db,`SELECT o.id FROM public.automation_flow_outbox o WHERE o.run_id='${started[0].run_id}'`)[0].id;
 run(st,db,`INSERT INTO public.automation_flow_delivery_attempts(tenant_id,outbox_id,claim_id,outgoing_message_id) VALUES('${A}','${out3}','${claim3.id}',gen_random_uuid());`,"attempt");
 const del=tx(st,db,SR,`DELETE FROM public.automation_message_claims WHERE id='${claim3.id}';`,{commit:true});
 R.document(del.ok,"ordinary claim: service_role DELETE FROM automation_message_claims -> succeeds (no 42501): the over-privilege is real",del.ok?"DELETE 1":del.err.split("\n")[0].slice(0,170));
 R.document(val(st,db,`(SELECT count(*) FROM public.automation_flow_delivery_attempts WHERE claim_id='${claim3.id}')`)===0,
  "ON DELETE CASCADE also removed the Flow delivery attempt that referenced the claim (delivery evidence lost with the claim)","attempts for the claim after delete = 0");
 const again=rows(st,db,`SELECT acquired,route FROM public.flow_claim_inbound('${A}','${ACC}','instagram','${e3.mid}','${e3.conv}','${e3.msg}',true)`,SR);
 R.document(again.length===1&&again[0].acquired===true,"replay of the SAME provider event after the delete acquires a NEW claim (acquired=true): the duplicate barrier is gone",JSON.stringify(again));
 R.finding("P2","ADR-007: service_role can DELETE/UPDATE/TRUNCATE automation_message_claims; a buggy or compromised service-role code path could erase claims and re-open processing of already-handled events (duplicate delivery), and cascade away delivery evidence. Not reachable by anon/authenticated; accepted, no tightening in this task.",
  "ordinary claim: DELETE succeeded, replay acquired=true; canary-linked claim: blocked by FK 23503");
});
