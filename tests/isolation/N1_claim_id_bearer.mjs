// N1: flow_begin_delivery / flow_finish_delivery given ANOTHER tenant's claim id. DOCUMENTS current behaviour (ADR-006).
// Neither function has a tenant argument: the claim id is the only key. The tenant of the written row is taken from the
// claim itself, never from the caller. Only service_role can execute them (S2), so the trust boundary is the Edge Function.
import {main,seeded,tx,rows,val,fp,SR,A,B,UA,L} from "./lib.mjs";
await main("N1","begin/finish delivery with another tenant's claim id (documents current behaviour, ADR-006)",(st,R)=>{
 const {db,ea,eb}=seeded(st,"n1");
 const claimA=rows(st,db,`SELECT id,tenant_id,outgoing_message_id FROM public.automation_message_claims WHERE tenant_id='${A}'`)[0];
 const claimB=rows(st,db,`SELECT id,tenant_id,outgoing_message_id FROM public.automation_message_claims WHERE tenant_id='${B}'`)[0];
 const FP64="a".repeat(64);
 // 0. clients cannot reach them at all
 for(const [role,sub] of [["anon",null],["authenticated",UA]]){
  for(const fn of [`public.flow_begin_delivery('${claimB.id}','${FP64}')`,`public.flow_finish_delivery('${claimB.id}','confirmed','mid.x')`]){
   const r=tx(st,db,role,`SELECT ${fn};`,{sub});
   R.expect(!r.ok&&r.state==="42501",`${role} cannot execute ${fn.split("(")[0]} -> 42501`,r.err.split("\n")[0]);
  }
 }
 // 1. The function signature has no tenant argument
 const args=val(st,db,`pg_get_function_arguments('public.flow_begin_delivery(uuid,text)'::regprocedure)`);
 R.document(!/tenant/i.test(args)&&!/tenant/i.test(val(st,db,`pg_get_function_arguments('public.flow_finish_delivery(uuid,text,text)'::regprocedure)`)),
  "neither function has a tenant argument (claim id is the only key)",`flow_begin_delivery(${args})`);
 // 2. Called by service_role with tenant B's claim id (the caller's tenant identity cannot even be expressed)
 const b0=fp(st,db);
 const begin=val(st,db,`public.flow_begin_delivery('${claimB.id}','${FP64}')`,SR);
 R.document(begin===true,"flow_begin_delivery(B's claim id) -> true: the call is accepted for ANY existing claim id",`returned=${begin}`);
 const att=rows(st,db,`SELECT tenant_id,outgoing_message_id,status FROM public.automation_delivery_attempts WHERE claim_id='${claimB.id}'`);
 R.expect(att.length===1&&att[0].tenant_id===B&&att[0].outgoing_message_id===claimB.outgoing_message_id,
  "the attempt row is written under the CLAIM's tenant (B) and the claim's outgoing_message_id: no cross-tenant row mixing",JSON.stringify(att));
 R.document(fp(st,db)!==b0,"A state change for tenant B happened without any tenant check (as designed: claim id = bearer token)","data fingerprint changed");
 // 3. idempotency / validation
 R.expect(val(st,db,`public.flow_begin_delivery('${claimB.id}','${FP64}')`,SR)===false,"second begin for the same claim -> false (no duplicate attempt)","");
 const b1=fp(st,db);
 R.expect(val(st,db,`public.flow_begin_delivery('${claimA.id}','not-a-fingerprint')`,SR)===false&&
  val(st,db,`public.flow_begin_delivery('99999999-9999-4999-8999-999999999999','${FP64}')`,SR)===false&&fp(st,db)===b1,
  "invalid fingerprint or unknown claim id -> false, nothing written","");
 // 4. finish
 const fin=val(st,db,`public.flow_finish_delivery('${claimB.id}','confirmed','mid.b1.out')`,SR);
 R.document(fin===true,"flow_finish_delivery(B's claim id) -> true: any caller holding the claim id can settle it",`returned=${fin}`);
 const st2=rows(st,db,`SELECT status,provider_message_id FROM public.automation_delivery_attempts WHERE claim_id='${claimB.id}'`)[0];
 R.expect(st2.status==="confirmed","state machine: attempting -> confirmed once; a second finish is a no-op",JSON.stringify(st2));
 R.expect(val(st,db,`public.flow_finish_delivery('${claimB.id}','uncertain',NULL)`,SR)===false,"confirmed attempt cannot be moved to uncertain (finish -> false)","");
 // 5. tenant A's rows untouched by anything above
 R.expect(val(st,db,`(SELECT count(*) FROM public.automation_delivery_attempts WHERE tenant_id='${A}')`)===0,"no attempt row exists for tenant A: operations on B's claim never touch A","");
 R.finding("P2","ADR-006: claim_id is a bearer token. A caller of the service-role RPCs that knows (or is handed) another tenant's claim id can begin/finish that tenant's delivery attempt; the database cannot reject it because the RPCs take no tenant. Mitigation is outside the DB (Edge Function must only pass claim ids it just created for the verified tenant).",
  "begin=true, finish=true for the foreign claim id");
});
