/**
 * app.store.authorize: link a Salla merchant to a tenant (ADR-011 P2, Q5 approved).
 *
 * The merchant is linked ONLY when its email matches exactly one tenant. Anything else (no email, no
 * match, a query error, two tenants with the same email) is IGNORED: nothing is stored, no token is
 * encrypted or written, and no other tenant's credentials are touched. There is no default tenant:
 * an unmatched merchant is linked later by an explicit operator action, never automatically.
 *
 * Pure of Deno and npm imports so it can be tested with a fake client. `encrypt` is injected.
 */
export type SallaDb={from:(table:string)=>any};

export type AuthorizeInput={
 merchantId:string;
 merchantEmail:unknown;
 accessToken:string;
};

export type AuthorizeResult="stored"|"ignored_unmatched"|"store_failed";

export async function authorizeStore(
 sb:SallaDb,
 input:AuthorizeInput,
 encrypt:(plain:string)=>Promise<string>,
 log:{warn:(m:string)=>void;error:(m:string)=>void;info:(m:string)=>void}=console
):Promise<AuthorizeResult>{
 const email=typeof input.merchantEmail==="string"?input.merchantEmail.trim():"";
 let tenantId:string|null=null;
 if(email){
  const {data,error}=await sb.from("tenants").select("id").eq("email",email).maybeSingle();
  // A query error (for example two tenants with the same email) is NOT a match: fail closed.
  if(!error&&data&&typeof data.id==="string"&&data.id.length>0)tenantId=data.id;
 }
 if(!tenantId){
  // Logged without any identifier (no merchant id, no email, no tenant id).
  log.warn("[salla-webhook] authorize ignored: no tenant matches this merchant");
  return "ignored_unmatched";
 }
 const encryptedToken=await encrypt(input.accessToken);
 const {error}=await sb.from("channel_accounts").upsert(
  {
   tenant_id:tenantId,
   channel:"salla",
   platform:"whatsapp", // to pass the platform constraint (unchanged)
   access_token_encrypted:encryptedToken,
   external_id:input.merchantId,
   status:"active",
   is_active:true,
   updated_at:new Date().toISOString(),
  },
  {onConflict:"tenant_id, channel"}
 );
 if(error){log.error("[salla-webhook] upsert failed: "+error.message);return "store_failed";}
 log.info("[salla-webhook] store authorized and encrypted for tenant: "+tenantId);
 return "stored";
}
