// S6: cross-tenant activation / linkage is rejected by the composite FKs; the activate RPC refuses foreign accounts.
// Also probes the single-column FKs that are NOT tenant-composite (delivery_attempts.claim_id, message_claims.conversation_id /
// inbound_message_id): if accepted at DB level they are reported as findings (the RPCs guard them, the constraints do not).
import {main,seeded,tx,rows,val,fp,event,SR,A,B,ACC,ACCB,L,J,DOC} from "./lib.mjs";
await main("S6","cross-tenant activation / linkage rejected (composite FK)",(st,R)=>{
 const {db,ea,eb,runA,runB}=seeded(st,"s6");
 const obB=rows(st,db,`SELECT id FROM public.automation_flow_outbox WHERE tenant_id='${B}'`)[0].id;
 const obA=rows(st,db,`SELECT id FROM public.automation_flow_outbox WHERE tenant_id='${A}'`)[0].id;
 const claimB=rows(st,db,`SELECT id,conversation_id,inbound_message_id FROM public.automation_message_claims WHERE tenant_id='${B}'`)[0];
 // Fresh, UNCLAIMED events so that the only reason for a rejection is the cross-tenant link under test
 // (not a unique violation on an already-used event).
 const na=event(st,db,"a9",A,ACC),nb=event(st,db,"b9",B,ACCB);
 const must23503=(label,sql,want)=>{
  const r=tx(st,db,SR,sql);
  const named=!want||r.err.includes(want);
  R.expect(!r.ok&&r.state==="23503"&&named,`${label} -> 23503 (foreign_key_violation${want?`, constraint ...${want}...`:""})`,r.ok?"INSERT ACCEPTED":r.err.split("\n")[0].slice(0,200));
 };
 must23503("activation: tenant A pointing at B's publication (flow bflow rev 1)",
  `INSERT INTO public.automation_flow_activations(tenant_id,channel_account_id,platform,flow_key,revision,is_active) VALUES('${A}','${ACC}','instagram','bflow',1,false);`);
 must23503("activation: tenant A with B's channel account",
  `INSERT INTO public.automation_flow_activations(tenant_id,channel_account_id,platform,flow_key,revision,is_active) VALUES('${A}','${ACCB}','instagram','buttons',1,false);`);
 must23503("publication: tenant A bound to B's channel account",
  `INSERT INTO public.automation_flow_publications(tenant_id,flow_key,revision,channel_account_id,platform,document,published_by) VALUES('${A}','x',1,'${ACCB}','instagram',${J(DOC)},'${A}');`);
 must23503("run: tenant A using B's conversation (receipt for the event exists)",
  `INSERT INTO public.automation_flow_event_receipts(tenant_id,channel_account_id,platform,provider_event_id) VALUES('${A}','${ACC}','instagram','mid.a9');
   INSERT INTO public.automation_flow_runs(tenant_id,flow_key,publication_revision,channel_account_id,platform,conversation_id,provider_event_id,current_node_id) VALUES('${A}','buttons',1,'${ACC}','instagram','${nb.conv}','mid.a9','start');`,"conversation_id_channel_acc_fkey");
 must23503("outbox: tenant A effect attached to B's run",
  `INSERT INTO public.automation_flow_outbox(tenant_id,run_id,idempotency_key,effect_kind,payload) VALUES('${A}','${runB}','x1','message','{"text":"x"}');`);
 must23503("delivery attempt: tenant A attempt for B's outbox row",
  `INSERT INTO public.automation_flow_delivery_attempts(tenant_id,outbox_id,claim_id,outgoing_message_id) VALUES('${A}','${obB}',(SELECT id FROM public.automation_message_claims WHERE tenant_id='${A}'),gen_random_uuid());`);
 must23503("message claim: tenant A with B's channel account",
  `INSERT INTO public.automation_message_claims(tenant_id,channel_account_id,platform,provider_event_id,conversation_id,inbound_message_id,route) VALUES('${A}','${ACCB}','instagram','mid.zz','${na.conv}','${na.msg}','flow');`,"tenant_id_channel_account_id_pla_fkey");
 // RPC level
 const before=fp(st,db);
 let act,err=null;
 try{act=val(st,db,`public.flow_activate_revision('${A}','${ACCB}','instagram','bflow',1,'${UAID()}')`,SR);}catch(e){err=e.message.split("\n").find(l=>/ERROR/.test(l));}
 R.expect(fp(st,db)===before&&(err||act===false),"flow_activate_revision(tenant A, B's account, B's flow): refused, no change",`returned=${err||JSON.stringify(act)}`);
 let pub,err2=null;
 try{pub=val(st,db,`public.flow_publish_revision('${A}','${ACCB}','instagram','bflow','${UAID()}',${J(DOC)})`,SR);}catch(e){err2=e.message.split("\n").find(l=>/ERROR/.test(l));}
 R.expect(fp(st,db)===before&&(err2||pub===null||pub===false),"flow_publish_revision(tenant A, B's account): refused, no revision created",`returned=${err2||JSON.stringify(pub)}`);
 // DB-level gaps (single-column FKs): report, do not fail
 const gap=(label,sql,sev="P2")=>{
  const r=tx(st,db,SR,sql);
  if(r.ok)R.finding(sev,`${label}: ACCEPTED by the database (no tenant-composite FK). The RPC layer guards this path; the constraint does not.`,sql.slice(0,140));
  else R.expect(true,`${label}: rejected (${r.state})`,r.err.split("\n")[0].slice(0,140));
 };
 gap("delivery_attempts.claim_id: tenant A attempt row referencing B's claim id",
  `INSERT INTO public.automation_flow_delivery_attempts(tenant_id,outbox_id,claim_id,outgoing_message_id) VALUES('${A}','${obA}','${claimB.id}',gen_random_uuid());`);
 gap("message_claims: tenant A claim pointing at B's conversation and B's inbound message",
  `INSERT INTO public.automation_message_claims(tenant_id,channel_account_id,platform,provider_event_id,conversation_id,inbound_message_id,route) VALUES('${A}','${ACC}','instagram','mid.cross','${nb.conv}','${nb.msg}','flow');`);
});
function UAID(){return "99999999-9999-4999-8999-999999999999";}
