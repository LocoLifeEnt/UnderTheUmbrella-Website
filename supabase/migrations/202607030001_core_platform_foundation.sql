-- Under the Umbrella Core Platform Foundation
-- Migration: 202607030001_core_platform_foundation
-- Scope: Sandbox-first foundation only. No bookings, payments, memberships, notifications, media galleries, or customer features.

create extension if not exists pgcrypto;
create table if not exists public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  legal_name text,
  slug text not null unique,
  status text not null default 'active' check (status in ('active', 'inactive', 'archived')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.brands (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete restrict,
  name text not null,
  slug text not null unique,
  status text not null default 'active' check (status in ('active', 'inactive', 'archived')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.users (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid not null unique references auth.users(id) on delete cascade,
  email text not null,
  display_name text,
  status text not null default 'active' check (status in ('active', 'inactive', 'invited', 'suspended')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.roles (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  name text not null,
  description text,
  hierarchy_level integer not null default 0,
  scope_type text not null default 'platform' check (scope_type in ('platform', 'business', 'brand')),
  system_role boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists public.permissions (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  description text,
  risk_level text not null default 'low' check (risk_level in ('low', 'medium', 'high', 'critical')),
  created_at timestamptz not null default now()
);
create table if not exists public.role_permissions (
  role_id uuid not null references public.roles(id) on delete cascade,
  permission_id uuid not null references public.permissions(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (role_id, permission_id)
);
create table if not exists public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  role_id uuid not null references public.roles(id) on delete restrict,
  business_id uuid references public.businesses(id) on delete cascade,
  brand_id uuid references public.brands(id) on delete cascade,
  assigned_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (user_id, role_id, business_id, brand_id)
);
create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.users(id) on delete set null,
  business_id uuid not null references public.businesses(id) on delete restrict,
  brand_id uuid references public.brands(id) on delete restrict,
  first_name text,
  last_name text,
  email text,
  phone text,
  status text not null default 'active' check (status in ('active', 'inactive', 'lead', 'archived')),
  source text,
  notes text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_type text not null check (actor_type in ('user', 'admin', 'employee', 'hermes', 'system', 'webhook')),
  actor_user_id uuid references public.users(id) on delete set null,
  action text not null,
  target_type text not null,
  target_id uuid,
  environment text not null check (environment in ('hermes-sandbox', 'development', 'production')),
  before_data jsonb,
  after_data jsonb,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  event_type text not null,
  schema_version text not null default '1.0',
  environment text not null check (environment in ('hermes-sandbox', 'development', 'production')),
  source text not null,
  aggregate_type text,
  aggregate_id uuid,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists public.event_outbox (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  handler_key text not null,
  status text not null default 'pending' check (status in ('pending', 'processing', 'processed', 'failed', 'cancelled')),
  attempts integer not null default 0 check (attempts >= 0),
  last_error text,
  next_retry_at timestamptz,
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (event_id, handler_key)
);
create table if not exists public.approvals (
  id uuid primary key default gen_random_uuid(),
  action_type text not null,
  target_type text,
  target_id uuid,
  requested_by uuid references public.users(id) on delete set null,
  approved_by uuid references public.users(id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'expired', 'cancelled', 'executed', 'failed')),
  risk_level text not null default 'medium' check (risk_level in ('low', 'medium', 'high', 'critical')),
  summary text not null,
  proposed_payload jsonb not null default '{}'::jsonb,
  decision_reason text,
  expires_at timestamptz,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists public.decision_locks (
  id uuid primary key default gen_random_uuid(),
  lock_key text not null unique,
  description text not null,
  risk_level text not null default 'high' check (risk_level in ('low', 'medium', 'high', 'critical')),
  required_permission_key text references public.permissions(key) on delete restrict,
  active boolean not null default true,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists public.business_rules (
  id uuid primary key default gen_random_uuid(),
  rule_key text not null unique,
  rule_name text not null,
  scope_type text not null check (scope_type in ('platform', 'business', 'brand', 'service', 'membership')),
  scope_id uuid,
  description text not null,
  trigger text not null,
  enforcement_location text not null,
  requires_approval boolean not null default false,
  version text not null default 'v1.0',
  risk_level text not null default 'medium' check (risk_level in ('low', 'medium', 'high', 'critical')),
  status text not null default 'proposed' check (status in ('proposed', 'active', 'deprecated', 'retired')),
  effective_from timestamptz,
  effective_to timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
create trigger set_businesses_updated_at before update on public.businesses for each row execute function public.set_updated_at();
create trigger set_brands_updated_at before update on public.brands for each row execute function public.set_updated_at();
create trigger set_users_updated_at before update on public.users for each row execute function public.set_updated_at();
create trigger set_customers_updated_at before update on public.customers for each row execute function public.set_updated_at();
create trigger set_business_rules_updated_at before update on public.business_rules for each row execute function public.set_updated_at();
create or replace function public.current_app_user_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select id from public.users where auth_user_id = auth.uid() and status = 'active' limit 1;
$$;
create or replace function public.has_permission(permission_key text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.user_roles ur
    join public.role_permissions rp on rp.role_id = ur.role_id
    join public.permissions p on p.id = rp.permission_id
    join public.users u on u.id = ur.user_id
    where u.auth_user_id = auth.uid()
      and u.status = 'active'
      and p.key = permission_key
  );
$$;
insert into public.permissions (key, description, risk_level) values
  ('businesses.read', 'Read business records.', 'medium'),
  ('businesses.manage', 'Manage business records.', 'high'),
  ('brands.read', 'Read brand records.', 'medium'),
  ('brands.manage', 'Manage brand records.', 'high'),
  ('rbac.read', 'Read roles, permissions, and role assignments.', 'high'),
  ('rbac.manage', 'Manage roles, permissions, and role assignments.', 'critical'),
  ('customers.read', 'Read customer records within authorized scope.', 'high'),
  ('customers.manage', 'Manage customer records within authorized scope.', 'critical'),
  ('audit.read', 'Read audit logs.', 'high'),
  ('events.read', 'Read event log and outbox state.', 'medium'),
  ('events.manage', 'Manage event processing state.', 'high'),
  ('approvals.read', 'Read approval requests and DecisionLocks.', 'high'),
  ('approvals.manage', 'Approve or deny gated actions.', 'critical'),
  ('business_rules.read', 'Read business rules.', 'medium'),
  ('business_rules.manage', 'Manage business rules.', 'high'),
  ('hermes.actions.read', 'Read Hermes proposed actions.', 'high'),
  ('hermes.actions.execute_approved', 'Execute approved Hermes actions.', 'critical'),
  ('environments.promote', 'Promote changes between environments.', 'critical'),
  ('production.deploy', 'Approve production deployment.', 'critical'),
  ('data.delete', 'Delete or hard-remove protected data.', 'critical')
on conflict (key) do nothing;
insert into public.roles (key, name, description, hierarchy_level, scope_type, system_role) values
  ('owner', 'Owner', 'Platform owner with final approval authority.', 100, 'platform', true),
  ('admin', 'Admin', 'Administrative operator for platform/business operations.', 80, 'platform', true),
  ('manager', 'Manager', 'Business or brand manager.', 60, 'business', true),
  ('employee', 'Employee', 'Employee with assigned business/brand scope.', 40, 'brand', true),
  ('contractor', 'Contractor', 'Limited scoped contributor.', 30, 'brand', true),
  ('customer', 'Customer', 'Authenticated customer account.', 10, 'brand', true),
  ('member', 'Member', 'Customer with membership entitlement context.', 15, 'brand', true),
  ('hermes_readonly', 'Hermes Read Only', 'Hermes read-only production-safe role.', 20, 'platform', true),
  ('hermes_operator', 'Hermes Operator', 'Hermes approval-gated operation role.', 50, 'platform', true),
  ('system_webhook', 'System Webhook', 'System actor for trusted webhook processing.', 70, 'platform', true)
on conflict (key) do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
cross join public.permissions p
where r.key = 'owner'
on conflict do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on p.key in (
  'businesses.read', 'brands.read', 'rbac.read', 'customers.read', 'audit.read', 'events.read',
  'approvals.read', 'approvals.manage', 'business_rules.read', 'hermes.actions.read'
)
where r.key = 'admin'
on conflict do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on p.key in (
  'businesses.read', 'brands.read', 'customers.read', 'events.read', 'business_rules.read'
)
where r.key = 'manager'
on conflict do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on p.key in ('brands.read', 'business_rules.read')
where r.key in ('employee', 'contractor', 'customer', 'member', 'hermes_readonly')
on conflict do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on p.key in (
  'brands.read', 'customers.read', 'events.read', 'approvals.read', 'business_rules.read',
  'hermes.actions.read', 'hermes.actions.execute_approved'
)
where r.key = 'hermes_operator'
on conflict do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on p.key in ('events.manage')
where r.key = 'system_webhook'
on conflict do nothing;
insert into public.decision_locks (lock_key, description, risk_level, required_permission_key) values
  ('production_deploy', 'Production deployment requires owner-approved DecisionLock release.', 'critical', 'production.deploy'),
  ('data_delete', 'Protected data deletion requires explicit owner approval.', 'critical', 'data.delete'),
  ('hermes_execute_production', 'Hermes production execution requires approved action path.', 'critical', 'hermes.actions.execute_approved'),
  ('rbac_change', 'Role and permission changes require approval.', 'critical', 'rbac.manage'),
  ('business_rule_change', 'High-risk business rule changes require approval.', 'high', 'business_rules.manage')
on conflict (lock_key) do nothing;
insert into public.business_rules (rule_key, rule_name, scope_type, description, trigger, enforcement_location, requires_approval, version, risk_level, status) values
  ('platform.production_action_approval_required', 'Production Action Approval Required', 'platform', 'Production actions affecting customers, payments, bookings, memberships, media access, outbound messages, or Hermes execution require ApprovalRouter unless explicitly classified low-risk.', 'Production mutation requested', 'ApprovalRouter/API layer', true, 'v1.0', 'critical', 'proposed'),
  ('platform.no_sandbox_to_production', 'No Sandbox to Production Promotion', 'platform', 'Sandbox changes cannot deploy or write directly to production.', 'Promotion or deployment requested', 'CI/CD and deployment policy', true, 'v1.0', 'critical', 'proposed'),
  ('platform.customer_data_access_scoped', 'Customer Data Access Scoped', 'platform', 'Customers may only access their own records and employees may only access permitted role/brand scope.', 'Data access requested', 'RLS/API/RBAC', false, 'v1.0', 'critical', 'proposed'),
  ('platform.hermes_production_draft_first', 'Hermes Production Draft-First', 'platform', 'Hermes may draft and queue production actions but execution requires approved policy path.', 'Hermes action created', 'AI Gateway/ApprovalRouter', true, 'v1.0', 'critical', 'proposed')
on conflict (rule_key) do nothing;
create index if not exists idx_brands_business_id on public.brands(business_id);
create index if not exists idx_users_auth_user_id on public.users(auth_user_id);
create index if not exists idx_user_roles_user_id on public.user_roles(user_id);
create index if not exists idx_user_roles_role_id on public.user_roles(role_id);
create index if not exists idx_customers_user_id on public.customers(user_id);
create index if not exists idx_customers_business_brand on public.customers(business_id, brand_id);
create index if not exists idx_audit_logs_environment_created on public.audit_logs(environment, created_at desc);
create index if not exists idx_events_type_created on public.events(event_type, created_at desc);
create index if not exists idx_event_outbox_status_retry on public.event_outbox(status, next_retry_at);
create index if not exists idx_approvals_status_risk on public.approvals(status, risk_level, created_at desc);
create index if not exists idx_business_rules_scope on public.business_rules(scope_type, scope_id);
alter table public.businesses enable row level security;
alter table public.brands enable row level security;
alter table public.users enable row level security;
alter table public.roles enable row level security;
alter table public.permissions enable row level security;
alter table public.role_permissions enable row level security;
alter table public.user_roles enable row level security;
alter table public.customers enable row level security;
alter table public.audit_logs enable row level security;
alter table public.events enable row level security;
alter table public.event_outbox enable row level security;
alter table public.approvals enable row level security;
alter table public.decision_locks enable row level security;
alter table public.business_rules enable row level security;
create policy users_select_self on public.users for select to authenticated using (auth_user_id = auth.uid());
create policy businesses_select_authorized on public.businesses for select to authenticated using (public.has_permission('businesses.read'));
create policy brands_select_authorized on public.brands for select to authenticated using (public.has_permission('brands.read'));
create policy roles_select_authorized on public.roles for select to authenticated using (public.has_permission('rbac.read'));
create policy permissions_select_authorized on public.permissions for select to authenticated using (public.has_permission('rbac.read'));
create policy role_permissions_select_authorized on public.role_permissions for select to authenticated using (public.has_permission('rbac.read'));
create policy user_roles_select_authorized on public.user_roles for select to authenticated using (
  public.has_permission('rbac.read') or user_id = public.current_app_user_id()
);
create policy customers_select_scoped on public.customers for select to authenticated using (
  public.has_permission('customers.read') or user_id = public.current_app_user_id()
);
create policy audit_logs_select_authorized on public.audit_logs for select to authenticated using (public.has_permission('audit.read'));
create policy events_select_authorized on public.events for select to authenticated using (public.has_permission('events.read'));
create policy event_outbox_select_authorized on public.event_outbox for select to authenticated using (public.has_permission('events.read'));
create policy approvals_select_authorized on public.approvals for select to authenticated using (
  public.has_permission('approvals.read') or requested_by = public.current_app_user_id() or approved_by = public.current_app_user_id()
);
create policy decision_locks_select_authorized on public.decision_locks for select to authenticated using (public.has_permission('approvals.read'));
create policy business_rules_select_authorized on public.business_rules for select to authenticated using (public.has_permission('business_rules.read'));
comment on table public.businesses is 'Legal/operational business entities for the platform foundation.';
comment on table public.brands is 'Public-facing brands under the platform.';
comment on table public.users is 'Application profile mapped to Supabase auth.users.';
comment on table public.roles is 'RBAC roles.';
comment on table public.permissions is 'RBAC permissions.';
comment on table public.user_roles is 'User role assignments scoped by platform, business, or brand.';
comment on table public.customers is 'Foundation customer identity records. No customer portal features in Phase 1.';
comment on table public.audit_logs is 'Audit trail for sensitive platform actions.';
comment on table public.events is 'Internal event log foundation.';
comment on table public.event_outbox is 'Outbox foundation for idempotent workflow side effects.';
comment on table public.approvals is 'ApprovalRouter foundation.';
comment on table public.decision_locks is 'DecisionLock foundation for critical actions.';
comment on table public.business_rules is 'Versioned business rules registry foundation.';
