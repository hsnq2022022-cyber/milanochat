-- Legacy RLS policies removed from supabase/schema.sql (F-5b audit). TEST FIXTURE ONLY: never apply to a live database.
-- The security tests rebuild the legacy state from this file to prove the old behaviour is exploitable and the hardening closes it.
create policy tenants_owner_all on public.tenants
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy tenants_claim_link on public.tenants
  for update using (claim_token is not null);

create policy payments_owner on public.payments
  for all using (exists (select 1 from public.tenants t where t.id = tenant_id and t.user_id = auth.uid()));
