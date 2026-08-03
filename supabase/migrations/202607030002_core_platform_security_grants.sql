-- Under the Umbrella Core Platform Security Grants
-- Migration: 202607030002_core_platform_security_grants
-- Scope: Sandbox-first security hardening for authenticated RLS access. No feature tables or provider integrations.

-- Harden trigger helper search_path to satisfy Supabase security advisor.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
-- Explicit API role privileges: anon remains denied; authenticated may read only through RLS policies.
grant usage on schema public to authenticated;
revoke all on table
  public.businesses,
  public.brands,
  public.users,
  public.roles,
  public.permissions,
  public.role_permissions,
  public.user_roles,
  public.customers,
  public.audit_logs,
  public.events,
  public.event_outbox,
  public.approvals,
  public.decision_locks,
  public.business_rules
from anon;
grant select on table
  public.businesses,
  public.brands,
  public.users,
  public.roles,
  public.permissions,
  public.role_permissions,
  public.user_roles,
  public.customers,
  public.audit_logs,
  public.events,
  public.event_outbox,
  public.approvals,
  public.decision_locks,
  public.business_rules
to authenticated;
-- RLS helper functions are for authenticated policy evaluation only, not public anonymous RPC access.
revoke execute on function public.current_app_user_id() from anon;
revoke execute on function public.has_permission(text) from anon;
grant execute on function public.current_app_user_id() to authenticated;
grant execute on function public.has_permission(text) to authenticated;
