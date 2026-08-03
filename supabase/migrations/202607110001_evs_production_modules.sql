-- Project EVS Button production modules
-- Migration: 202607110001_evs_production_modules
-- Scope: Supabase/Postgres source-of-truth schema for EVS booking, portal, guest access,
-- Stripe-backed orders/payments/memberships, files, messages, agreements, and production tasks.
-- Safety: no provider secrets, no test customers, no live charges, no email/calendar side effects.

create extension if not exists pgcrypto;
-- Public/account profile extensions. Supabase Auth remains the identity/password source.
alter table public.users add column if not exists username text;
alter table public.users add column if not exists marketing_opt_in boolean not null default false;
alter table public.users add column if not exists last_login_at timestamptz;
create unique index if not exists idx_users_username_lower_unique on public.users (lower(username)) where username is not null;
alter table public.customers add column if not exists internal_customer_number text;
alter table public.customers add column if not exists portal_status text not null default 'active' check (portal_status in ('active', 'expired', 'suspended', 'guest_only'));
alter table public.customers add column if not exists portal_expires_at timestamptz;
alter table public.customers add column if not exists marketing_opt_in boolean not null default false;
alter table public.customers add column if not exists guest_converted_at timestamptz;
create unique index if not exists idx_customers_internal_customer_number_unique on public.customers (internal_customer_number) where internal_customer_number is not null;
create unique index if not exists idx_customers_user_brand_unique on public.customers (user_id, brand_id) where user_id is not null and brand_id is not null;
-- Stable business/brand records required by the existing foundation FK model.
insert into public.businesses (name, legal_name, slug, status, metadata)
values ('Under Da Umbrella', 'Loco Life Entertainment', 'under-da-umbrella', 'active', '{"source":"evs_production_modules"}'::jsonb)
on conflict (slug) do update set
  name = excluded.name,
  legal_name = excluded.legal_name,
  status = excluded.status,
  updated_at = now();
insert into public.brands (business_id, name, slug, status, metadata)
select b.id, 'Eye Vision Studioz', 'eye-vision-studioz', 'active', '{"division":"EVS","source":"evs_production_modules"}'::jsonb
from public.businesses b
where b.slug = 'under-da-umbrella'
on conflict (slug) do update set
  name = excluded.name,
  business_id = excluded.business_id,
  status = excluded.status,
  updated_at = now();
insert into public.permissions (key, description, risk_level) values
  ('evs.admin.read', 'Read EVS booking, portal, payment, file, and production records as an admin/founder.', 'high'),
  ('evs.admin.manage', 'Manage EVS production records through approved admin workflows.', 'critical'),
  ('evs.checkout.write', 'Create EVS checkout/order/payment records through server-side functions.', 'critical'),
  ('evs.webhooks.process', 'Process verified provider webhooks idempotently.', 'critical'),
  ('evs.files.manage', 'Manage EVS protected files and publication status.', 'critical')
on conflict (key) do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on p.key in ('evs.admin.read', 'evs.admin.manage', 'evs.checkout.write', 'evs.webhooks.process', 'evs.files.manage')
where r.key in ('founder', 'owner')
on conflict do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on p.key in ('evs.admin.read', 'evs.admin.manage', 'evs.files.manage')
where r.key = 'admin'
on conflict do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on p.key in ('evs.webhooks.process')
where r.key = 'system_webhook'
on conflict do nothing;
create or replace function public.evs_default_business_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select id from public.businesses where slug = 'under-da-umbrella' limit 1;
$$;
create or replace function public.evs_default_brand_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select id from public.brands where slug = 'eye-vision-studioz' limit 1;
$$;
create or replace function public.evs_is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.has_permission('evs.admin.read') or public.has_permission('customers.read'), false);
$$;
create or replace function public.evs_current_customer_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select c.id
  from public.customers c
  where c.user_id = public.current_app_user_id()
    and c.status <> 'archived'
  order by c.created_at asc
  limit 1;
$$;
create table if not exists public.customer_portal_profiles (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null unique references public.customers(id) on delete cascade,
  portal_status text not null default 'active' check (portal_status in ('active', 'expired', 'suspended', 'guest_only')),
  access_expires_at timestamptz,
  marketing_opt_in boolean not null default false,
  preferences jsonb not null default '{}'::jsonb,
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.evs_services (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brands(id) on delete restrict default public.evs_default_brand_id(),
  service_key text not null unique,
  display_name text not null,
  service_path text[] not null,
  service_type text not null check (service_type in ('photography', 'videography', 'graphic_design', 'print', 'membership', 'other')),
  status text not null default 'active' check (status in ('draft', 'active', 'retired')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.evs_pricing_rules (
  id uuid primary key default gen_random_uuid(),
  rule_key text not null unique,
  version text not null,
  status text not null default 'draft' check (status in ('draft', 'active', 'retired')),
  currency text not null default 'usd',
  rule_data jsonb not null default '{}'::jsonb,
  effective_from timestamptz,
  effective_to timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.evs_print_products (
  id uuid primary key default gen_random_uuid(),
  product_key text not null unique,
  display_name text not null,
  status text not null default 'active' check (status in ('draft', 'active', 'retired')),
  price_cents integer not null default 0 check (price_cents >= 0),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.evs_print_bundle_rules (
  id uuid primary key default gen_random_uuid(),
  rule_key text not null unique,
  status text not null default 'active' check (status in ('draft', 'active', 'retired')),
  rule_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.evs_projects (
  id uuid primary key default gen_random_uuid(),
  project_number text not null unique,
  customer_id uuid not null references public.customers(id) on delete restrict,
  brand_id uuid not null references public.brands(id) on delete restrict default public.evs_default_brand_id(),
  title text not null,
  selected_service_path text[] not null default '{}'::text[],
  selected_service_label text,
  status text not null default 'draft' check (status in ('draft', 'pending_payment', 'active', 'in_production', 'proofs_ready', 'final_files_ready', 'completed', 'cancelled', 'archived')),
  portal_status text not null default 'active' check (portal_status in ('active', 'expired', 'guest_only', 'suspended')),
  payment_status text not null default 'unpaid' check (payment_status in ('unpaid', 'pending', 'partial', 'paid', 'refunded', 'disputed', 'failed')),
  source text not null default 'website' check (source in ('website', 'admin', 'guest', 'import', 'test')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.evs_bookings (
  id uuid primary key default gen_random_uuid(),
  booking_number text not null unique,
  project_id uuid not null references public.evs_projects(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete restrict,
  service_id uuid references public.evs_services(id) on delete set null,
  selected_service_path text[] not null default '{}'::text[],
  selected_service_label text,
  status text not null default 'draft' check (status in ('draft', 'hold', 'pending_payment', 'payment_received_scheduling_attention', 'confirmed', 'completed', 'cancelled', 'rescheduled', 'failed')),
  appointment_start timestamptz,
  appointment_end timestamptz,
  timezone text not null default 'America/Chicago',
  payment_status text not null default 'unpaid' check (payment_status in ('unpaid', 'pending', 'partial', 'paid', 'failed', 'refunded', 'disputed')),
  final_balance_status text not null default 'not_due' check (final_balance_status in ('not_due', 'due', 'paid', 'waived', 'overdue')),
  stripe_payment_intent_id text,
  google_calendar_event_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.evs_booking_holds (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.evs_projects(id) on delete cascade,
  customer_id uuid references public.customers(id) on delete cascade,
  booking_id uuid references public.evs_bookings(id) on delete cascade,
  appointment_start timestamptz not null,
  appointment_end timestamptz not null,
  timezone text not null default 'America/Chicago',
  status text not null default 'active' check (status in ('active', 'confirmed', 'expired', 'released', 'conflict')),
  expires_at timestamptz not null,
  grace_expires_at timestamptz not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists public.evs_calendar_requests (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid references public.evs_bookings(id) on delete cascade,
  project_id uuid references public.evs_projects(id) on delete cascade,
  customer_id uuid references public.customers(id) on delete cascade,
  request_type text not null check (request_type in ('availability_check', 'hold', 'create_event', 'reschedule', 'cancel')),
  status text not null default 'pending' check (status in ('pending', 'succeeded', 'failed', 'requires_attention', 'conflict')),
  google_calendar_id text,
  google_event_id text,
  error_message text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create table if not exists public.evs_service_selections (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.evs_projects(id) on delete cascade,
  booking_id uuid references public.evs_bookings(id) on delete cascade,
  selection_type text not null,
  selection_key text not null,
  label text not null,
  quantity numeric not null default 1,
  amount_cents integer not null default 0,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists public.evs_add_ons (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.evs_projects(id) on delete cascade,
  booking_id uuid references public.evs_bookings(id) on delete cascade,
  add_on_key text not null,
  label text not null,
  quantity integer not null default 1 check (quantity > 0),
  amount_cents integer not null default 0 check (amount_cents >= 0),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists public.evs_print_quantities (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.evs_projects(id) on delete cascade,
  print_product_id uuid references public.evs_print_products(id) on delete restrict,
  quantity integer not null default 1 check (quantity > 0),
  unit_amount_cents integer not null default 0 check (unit_amount_cents >= 0),
  production_state text not null default 'draft' check (production_state in ('draft', 'pending_payment', 'queued', 'in_production', 'ready', 'delivered', 'cancelled')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists public.evs_orders (
  id uuid primary key default gen_random_uuid(),
  order_number text not null unique,
  customer_id uuid not null references public.customers(id) on delete restrict,
  project_id uuid references public.evs_projects(id) on delete set null,
  booking_id uuid references public.evs_bookings(id) on delete set null,
  status text not null default 'draft' check (status in ('draft', 'pending_payment', 'processing', 'paid', 'failed', 'cancelled', 'refunded', 'disputed')),
  currency text not null default 'usd',
  subtotal_cents integer not null default 0 check (subtotal_cents >= 0),
  discount_cents integer not null default 0 check (discount_cents >= 0),
  tax_cents integer not null default 0 check (tax_cents >= 0),
  total_cents integer not null default 0 check (total_cents >= 0),
  amount_due_today_cents integer not null default 0 check (amount_due_today_cents >= 0),
  remaining_balance_cents integer not null default 0 check (remaining_balance_cents >= 0),
  pricing_version text not null,
  server_quote jsonb not null default '{}'::jsonb,
  browser_quote jsonb not null default '{}'::jsonb,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.evs_order_lines (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.evs_orders(id) on delete cascade,
  line_type text not null check (line_type in ('service', 'duration', 'addon', 'print', 'discount', 'tax', 'retainer', 'membership', 'balance', 'other')),
  description text not null,
  quantity numeric not null default 1,
  unit_amount_cents integer not null default 0,
  total_amount_cents integer not null default 0,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists public.evs_payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.evs_orders(id) on delete restrict,
  customer_id uuid not null references public.customers(id) on delete restrict,
  project_id uuid references public.evs_projects(id) on delete set null,
  provider text not null default 'stripe' check (provider in ('stripe')),
  provider_payment_intent_id text,
  provider_charge_id text,
  provider_customer_id text,
  status text not null default 'pending' check (status in ('pending', 'requires_action', 'succeeded', 'failed', 'refunded', 'disputed', 'cancelled')),
  payment_purpose text not null check (payment_purpose in ('booking_retainer', 'remaining_balance', 'print_order', 'membership', 'combined')),
  amount_cents integer not null check (amount_cents >= 0),
  currency text not null default 'usd',
  paid_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists idx_evs_payments_payment_intent_unique on public.evs_payments(provider_payment_intent_id) where provider_payment_intent_id is not null;
create table if not exists public.evs_receipts (
  id uuid primary key default gen_random_uuid(),
  receipt_number text not null unique,
  order_id uuid not null references public.evs_orders(id) on delete restrict,
  payment_id uuid references public.evs_payments(id) on delete set null,
  customer_id uuid not null references public.customers(id) on delete restrict,
  project_id uuid references public.evs_projects(id) on delete set null,
  amount_cents integer not null check (amount_cents >= 0),
  currency text not null default 'usd',
  issued_at timestamptz not null default now(),
  receipt_payload jsonb not null default '{}'::jsonb,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists public.evs_discounts (
  id uuid primary key default gen_random_uuid(),
  discount_key text not null unique,
  display_name text not null,
  status text not null default 'active' check (status in ('draft', 'active', 'retired')),
  discount_type text not null check (discount_type in ('percent', 'amount')),
  percent_value numeric,
  amount_cents integer,
  max_redemptions_per_customer integer,
  eligibility jsonb not null default '{}'::jsonb,
  exclusions jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.evs_promotion_claims (
  id uuid primary key default gen_random_uuid(),
  discount_id uuid not null references public.evs_discounts(id) on delete restrict,
  customer_id uuid not null references public.customers(id) on delete cascade,
  order_id uuid references public.evs_orders(id) on delete set null,
  status text not null default 'claimed' check (status in ('claimed', 'redeemed', 'expired', 'cancelled')),
  claimed_at timestamptz not null default now(),
  redeemed_at timestamptz,
  metadata jsonb not null default '{}'::jsonb
);
create table if not exists public.evs_memberships (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete cascade,
  tier_key text not null,
  status text not null default 'pending' check (status in ('pending', 'active', 'past_due', 'cancelled', 'expired')),
  stripe_customer_id text,
  stripe_subscription_id text,
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  discount_percent numeric not null default 0,
  monthly_amount_cents integer not null default 0,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists idx_evs_memberships_subscription_unique on public.evs_memberships(stripe_subscription_id) where stripe_subscription_id is not null;
create table if not exists public.evs_membership_entitlements (
  id uuid primary key default gen_random_uuid(),
  membership_id uuid not null references public.evs_memberships(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  entitlement_key text not null,
  status text not null default 'active' check (status in ('active', 'suspended', 'expired', 'revoked')),
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists public.evs_files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.evs_projects(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete restrict,
  storage_bucket text not null,
  storage_path text not null,
  original_filename text not null,
  category text not null check (category in ('proof', 'final', 'print', 'contract', 'internal_master', 'other')),
  publication_status text not null default 'private' check (publication_status in ('private', 'pending_review', 'published', 'revoked')),
  payment_lock_status text not null default 'locked' check (payment_lock_status in ('locked', 'unlocked')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists idx_evs_files_storage_unique on public.evs_files(storage_bucket, storage_path);
create table if not exists public.evs_file_versions (
  id uuid primary key default gen_random_uuid(),
  file_id uuid not null references public.evs_files(id) on delete cascade,
  version_label text not null,
  storage_path text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists public.evs_derivatives (
  id uuid primary key default gen_random_uuid(),
  file_id uuid not null references public.evs_files(id) on delete cascade,
  preset_key text not null,
  storage_path text not null,
  status text not null default 'pending' check (status in ('pending', 'ready', 'failed', 'manual_review_required')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.evs_download_requests (
  id uuid primary key default gen_random_uuid(),
  file_id uuid references public.evs_files(id) on delete set null,
  derivative_id uuid references public.evs_derivatives(id) on delete set null,
  customer_id uuid references public.customers(id) on delete set null,
  project_id uuid references public.evs_projects(id) on delete set null,
  status text not null default 'requested' check (status in ('requested', 'authorized', 'denied', 'completed', 'failed')),
  ip_hash text,
  user_agent_hash text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create table if not exists public.evs_messages (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.evs_projects(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete restrict,
  sender_type text not null check (sender_type in ('customer', 'admin', 'system')),
  customer_safe boolean not null default true,
  subject text,
  body text not null,
  status text not null default 'visible' check (status in ('visible', 'hidden', 'archived')),
  created_at timestamptz not null default now()
);
create table if not exists public.evs_agreements (
  id uuid primary key default gen_random_uuid(),
  agreement_key text not null,
  version text not null,
  document_id text not null,
  document_url text,
  status text not null default 'draft' check (status in ('draft', 'published', 'retired')),
  effective_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (agreement_key, version)
);
create table if not exists public.evs_agreement_acceptance (
  id uuid primary key default gen_random_uuid(),
  agreement_id uuid not null references public.evs_agreements(id) on delete restrict,
  customer_id uuid references public.customers(id) on delete set null,
  guest_access_link_id uuid,
  order_id uuid references public.evs_orders(id) on delete set null,
  payment_id uuid references public.evs_payments(id) on delete set null,
  accepted_at timestamptz not null default now(),
  ip_hash text,
  user_agent_hash text,
  metadata jsonb not null default '{}'::jsonb
);
create table if not exists public.evs_production_tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.evs_projects(id) on delete cascade,
  booking_id uuid references public.evs_bookings(id) on delete set null,
  task_type text not null,
  status text not null default 'queued' check (status in ('queued', 'in_progress', 'blocked', 'done', 'cancelled')),
  assigned_user_id uuid references public.users(id) on delete set null,
  due_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.evs_guest_access_links (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.evs_projects(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  token_hash text not null unique,
  scope text not null default 'project' check (scope in ('project')),
  status text not null default 'active' check (status in ('active', 'revoked', 'expired', 'converted')),
  expires_at timestamptz not null,
  converted_user_id uuid references public.users(id) on delete set null,
  revoked_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
alter table public.evs_agreement_acceptance
  add constraint evs_agreement_acceptance_guest_fk
  foreign key (guest_access_link_id) references public.evs_guest_access_links(id) on delete set null;
create table if not exists public.evs_notifications (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references public.customers(id) on delete cascade,
  project_id uuid references public.evs_projects(id) on delete cascade,
  event_id uuid references public.events(id) on delete set null,
  notification_type text not null,
  channel text not null check (channel in ('email', 'portal', 'sms', 'internal')),
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed', 'cancelled')),
  idempotency_key text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create unique index if not exists idx_evs_notifications_idempotency_unique on public.evs_notifications(idempotency_key) where idempotency_key is not null;
create table if not exists public.evs_snapshots (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.evs_projects(id) on delete cascade,
  customer_id uuid references public.customers(id) on delete cascade,
  snapshot_type text not null,
  customer_safe boolean not null default false,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists public.stripe_events (
  id uuid primary key default gen_random_uuid(),
  stripe_event_id text not null unique,
  event_type text not null,
  livemode boolean not null default false,
  processed_at timestamptz,
  processing_status text not null default 'received' check (processing_status in ('received', 'processed', 'ignored', 'failed')),
  error_message text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create or replace function public.evs_project_belongs_to_current_customer(project_uuid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.evs_projects p
    where p.id = project_uuid
      and p.customer_id = public.evs_current_customer_id()
  );
$$;
create or replace function public.evs_file_visible_to_current_customer(file_uuid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.evs_files f
    join public.evs_projects p on p.id = f.project_id
    where f.id = file_uuid
      and p.customer_id = public.evs_current_customer_id()
      and f.publication_status = 'published'
      and f.category <> 'internal_master'
      and f.payment_lock_status = 'unlocked'
  );
$$;
create or replace function public.evs_internal_customer_number()
returns text
language sql
volatile
as $$
  select 'UDA-' || to_char(now(), 'YYYY') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
$$;
create or replace function public.evs_handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  app_user_id uuid;
  customer_id uuid;
  business_uuid uuid;
  brand_uuid uuid;
  customer_role_id uuid;
  username_value text;
begin
  business_uuid := public.evs_default_business_id();
  brand_uuid := public.evs_default_brand_id();
  username_value := nullif(lower(trim(new.raw_user_meta_data ->> 'username')), '');

  insert into public.users (auth_user_id, email, display_name, username, marketing_opt_in, status, metadata)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'display_name', new.raw_user_meta_data ->> 'full_name', new.email),
    username_value,
    coalesce((new.raw_user_meta_data ->> 'marketing_opt_in')::boolean, false),
    'active',
    jsonb_build_object('created_by', 'evs_handle_new_auth_user')
  )
  on conflict (auth_user_id) do update set
    email = excluded.email,
    display_name = coalesce(public.users.display_name, excluded.display_name),
    username = coalesce(public.users.username, excluded.username),
    marketing_opt_in = public.users.marketing_opt_in or excluded.marketing_opt_in,
    updated_at = now()
  returning id into app_user_id;

  select id into customer_id from public.customers where user_id = app_user_id and brand_id = brand_uuid limit 1;
  if customer_id is null then
    insert into public.customers (user_id, business_id, brand_id, email, status, source, internal_customer_number, portal_status, portal_expires_at, marketing_opt_in, metadata)
    values (app_user_id, business_uuid, brand_uuid, new.email, 'active', 'supabase_auth', public.evs_internal_customer_number(), 'active', now() + interval '1 year', coalesce((new.raw_user_meta_data ->> 'marketing_opt_in')::boolean, false), jsonb_build_object('created_by', 'evs_handle_new_auth_user'))
    returning id into customer_id;
  end if;

  insert into public.customer_portal_profiles (customer_id, portal_status, access_expires_at, marketing_opt_in)
  values (customer_id, 'active', now() + interval '1 year', coalesce((new.raw_user_meta_data ->> 'marketing_opt_in')::boolean, false))
  on conflict (customer_id) do nothing;

  select id into customer_role_id from public.roles where key = 'customer' limit 1;
  if customer_role_id is not null then
    insert into public.user_roles (user_id, role_id, business_id, brand_id)
    values (app_user_id, customer_role_id, business_uuid, brand_uuid)
    on conflict do nothing;
  end if;

  return new;
end;
$$;
drop trigger if exists evs_on_auth_user_created on auth.users;
create trigger evs_on_auth_user_created
after insert on auth.users
for each row execute function public.evs_handle_new_auth_user();
-- Updated-at triggers for new mutable tables.
do $$
declare table_name text;
begin
  foreach table_name in array array[
    'customer_portal_profiles','evs_services','evs_pricing_rules','evs_print_products','evs_print_bundle_rules',
    'evs_projects','evs_bookings','evs_orders','evs_payments','evs_discounts','evs_memberships',
    'evs_files','evs_derivatives','evs_production_tasks'
  ] loop
    execute format('drop trigger if exists set_%I_updated_at on public.%I', table_name, table_name);
    execute format('create trigger set_%I_updated_at before update on public.%I for each row execute function public.set_updated_at()', table_name, table_name);
  end loop;
end $$;
-- Helpful indexes.
create index if not exists idx_customer_portal_profiles_customer on public.customer_portal_profiles(customer_id);
create index if not exists idx_evs_projects_customer_status on public.evs_projects(customer_id, status);
create index if not exists idx_evs_bookings_customer_status on public.evs_bookings(customer_id, status);
create index if not exists idx_evs_bookings_project on public.evs_bookings(project_id);
create index if not exists idx_evs_booking_holds_time_status on public.evs_booking_holds(appointment_start, appointment_end, status);
create index if not exists idx_evs_orders_customer_status on public.evs_orders(customer_id, status);
create index if not exists idx_evs_payments_customer_status on public.evs_payments(customer_id, status);
create index if not exists idx_evs_receipts_customer on public.evs_receipts(customer_id, issued_at desc);
create index if not exists idx_evs_files_project_publication on public.evs_files(project_id, publication_status);
create index if not exists idx_evs_messages_project_created on public.evs_messages(project_id, created_at desc);
create index if not exists idx_evs_guest_access_project_status on public.evs_guest_access_links(project_id, status);
-- Enable RLS.
alter table public.customer_portal_profiles enable row level security;
alter table public.evs_services enable row level security;
alter table public.evs_pricing_rules enable row level security;
alter table public.evs_print_products enable row level security;
alter table public.evs_print_bundle_rules enable row level security;
alter table public.evs_projects enable row level security;
alter table public.evs_bookings enable row level security;
alter table public.evs_booking_holds enable row level security;
alter table public.evs_calendar_requests enable row level security;
alter table public.evs_service_selections enable row level security;
alter table public.evs_add_ons enable row level security;
alter table public.evs_print_quantities enable row level security;
alter table public.evs_orders enable row level security;
alter table public.evs_order_lines enable row level security;
alter table public.evs_payments enable row level security;
alter table public.evs_receipts enable row level security;
alter table public.evs_discounts enable row level security;
alter table public.evs_promotion_claims enable row level security;
alter table public.evs_memberships enable row level security;
alter table public.evs_membership_entitlements enable row level security;
alter table public.evs_files enable row level security;
alter table public.evs_file_versions enable row level security;
alter table public.evs_derivatives enable row level security;
alter table public.evs_download_requests enable row level security;
alter table public.evs_messages enable row level security;
alter table public.evs_agreements enable row level security;
alter table public.evs_agreement_acceptance enable row level security;
alter table public.evs_production_tasks enable row level security;
alter table public.evs_guest_access_links enable row level security;
alter table public.evs_notifications enable row level security;
alter table public.evs_snapshots enable row level security;
alter table public.stripe_events enable row level security;
-- API grants. Privileged writes are done by service-role Edge Functions/internal servers only.
grant usage on schema public to anon, authenticated;
grant select on public.evs_services, public.evs_pricing_rules, public.evs_print_products, public.evs_print_bundle_rules, public.evs_discounts, public.evs_agreements to anon, authenticated;
grant select on public.customer_portal_profiles, public.evs_projects, public.evs_bookings, public.evs_booking_holds, public.evs_calendar_requests, public.evs_service_selections, public.evs_add_ons, public.evs_print_quantities, public.evs_orders, public.evs_order_lines, public.evs_payments, public.evs_receipts, public.evs_promotion_claims, public.evs_memberships, public.evs_membership_entitlements, public.evs_files, public.evs_file_versions, public.evs_derivatives, public.evs_download_requests, public.evs_messages, public.evs_agreement_acceptance, public.evs_notifications, public.evs_snapshots to authenticated;
revoke all on public.evs_guest_access_links, public.evs_production_tasks, public.stripe_events from anon, authenticated;
grant execute on function public.evs_current_customer_id() to authenticated;
grant execute on function public.evs_project_belongs_to_current_customer(uuid) to authenticated;
grant execute on function public.evs_file_visible_to_current_customer(uuid) to authenticated;
revoke execute on function public.evs_is_admin() from anon;
grant execute on function public.evs_is_admin() to authenticated;
-- Policy helper macro: drop first so local reset/diff application is deterministic.
drop policy if exists customer_portal_profiles_select_own_or_admin on public.customer_portal_profiles;
create policy customer_portal_profiles_select_own_or_admin on public.customer_portal_profiles for select to authenticated using (customer_id = public.evs_current_customer_id() or public.evs_is_admin());
drop policy if exists evs_catalog_public_read on public.evs_services;
create policy evs_catalog_public_read on public.evs_services for select to anon, authenticated using (status = 'active');
drop policy if exists evs_pricing_public_read on public.evs_pricing_rules;
create policy evs_pricing_public_read on public.evs_pricing_rules for select to anon, authenticated using (status = 'active');
drop policy if exists evs_print_products_public_read on public.evs_print_products;
create policy evs_print_products_public_read on public.evs_print_products for select to anon, authenticated using (status = 'active');
drop policy if exists evs_print_bundle_rules_public_read on public.evs_print_bundle_rules;
create policy evs_print_bundle_rules_public_read on public.evs_print_bundle_rules for select to anon, authenticated using (status = 'active');
drop policy if exists evs_discounts_public_read on public.evs_discounts;
create policy evs_discounts_public_read on public.evs_discounts for select to anon, authenticated using (status = 'active');
drop policy if exists evs_agreements_public_read on public.evs_agreements;
create policy evs_agreements_public_read on public.evs_agreements for select to anon, authenticated using (status = 'published');
drop policy if exists evs_projects_select_own_or_admin on public.evs_projects;
create policy evs_projects_select_own_or_admin on public.evs_projects for select to authenticated using (customer_id = public.evs_current_customer_id() or public.evs_is_admin());
drop policy if exists evs_bookings_select_own_or_admin on public.evs_bookings;
create policy evs_bookings_select_own_or_admin on public.evs_bookings for select to authenticated using (customer_id = public.evs_current_customer_id() or public.evs_is_admin());
drop policy if exists evs_booking_holds_select_own_or_admin on public.evs_booking_holds;
create policy evs_booking_holds_select_own_or_admin on public.evs_booking_holds for select to authenticated using (customer_id = public.evs_current_customer_id() or public.evs_project_belongs_to_current_customer(project_id) or public.evs_is_admin());
drop policy if exists evs_calendar_requests_select_own_or_admin on public.evs_calendar_requests;
create policy evs_calendar_requests_select_own_or_admin on public.evs_calendar_requests for select to authenticated using (customer_id = public.evs_current_customer_id() or public.evs_project_belongs_to_current_customer(project_id) or public.evs_is_admin());
drop policy if exists evs_service_selections_select_own_or_admin on public.evs_service_selections;
create policy evs_service_selections_select_own_or_admin on public.evs_service_selections for select to authenticated using (public.evs_project_belongs_to_current_customer(project_id) or public.evs_is_admin());
drop policy if exists evs_add_ons_select_own_or_admin on public.evs_add_ons;
create policy evs_add_ons_select_own_or_admin on public.evs_add_ons for select to authenticated using (public.evs_project_belongs_to_current_customer(project_id) or public.evs_is_admin());
drop policy if exists evs_print_quantities_select_own_or_admin on public.evs_print_quantities;
create policy evs_print_quantities_select_own_or_admin on public.evs_print_quantities for select to authenticated using (public.evs_project_belongs_to_current_customer(project_id) or public.evs_is_admin());
drop policy if exists evs_orders_select_own_or_admin on public.evs_orders;
create policy evs_orders_select_own_or_admin on public.evs_orders for select to authenticated using (customer_id = public.evs_current_customer_id() or public.evs_is_admin());
drop policy if exists evs_order_lines_select_own_or_admin on public.evs_order_lines;
create policy evs_order_lines_select_own_or_admin on public.evs_order_lines for select to authenticated using (exists (select 1 from public.evs_orders o where o.id = order_id and (o.customer_id = public.evs_current_customer_id() or public.evs_is_admin())));
drop policy if exists evs_payments_select_own_or_admin on public.evs_payments;
create policy evs_payments_select_own_or_admin on public.evs_payments for select to authenticated using (customer_id = public.evs_current_customer_id() or public.evs_is_admin());
drop policy if exists evs_receipts_select_own_or_admin on public.evs_receipts;
create policy evs_receipts_select_own_or_admin on public.evs_receipts for select to authenticated using (customer_id = public.evs_current_customer_id() or public.evs_is_admin());
drop policy if exists evs_promotion_claims_select_own_or_admin on public.evs_promotion_claims;
create policy evs_promotion_claims_select_own_or_admin on public.evs_promotion_claims for select to authenticated using (customer_id = public.evs_current_customer_id() or public.evs_is_admin());
drop policy if exists evs_memberships_select_own_or_admin on public.evs_memberships;
create policy evs_memberships_select_own_or_admin on public.evs_memberships for select to authenticated using (customer_id = public.evs_current_customer_id() or public.evs_is_admin());
drop policy if exists evs_entitlements_select_own_or_admin on public.evs_membership_entitlements;
create policy evs_entitlements_select_own_or_admin on public.evs_membership_entitlements for select to authenticated using (customer_id = public.evs_current_customer_id() or public.evs_is_admin());
drop policy if exists evs_files_select_published_own_or_admin on public.evs_files;
create policy evs_files_select_published_own_or_admin on public.evs_files for select to authenticated using (public.evs_is_admin() or (customer_id = public.evs_current_customer_id() and publication_status = 'published' and category <> 'internal_master'));
drop policy if exists evs_file_versions_select_visible_or_admin on public.evs_file_versions;
create policy evs_file_versions_select_visible_or_admin on public.evs_file_versions for select to authenticated using (public.evs_is_admin() or public.evs_file_visible_to_current_customer(file_id));
drop policy if exists evs_derivatives_select_visible_or_admin on public.evs_derivatives;
create policy evs_derivatives_select_visible_or_admin on public.evs_derivatives for select to authenticated using (public.evs_is_admin() or public.evs_file_visible_to_current_customer(file_id));
drop policy if exists evs_download_requests_select_own_or_admin on public.evs_download_requests;
create policy evs_download_requests_select_own_or_admin on public.evs_download_requests for select to authenticated using (customer_id = public.evs_current_customer_id() or public.evs_is_admin());
drop policy if exists evs_messages_select_safe_own_or_admin on public.evs_messages;
create policy evs_messages_select_safe_own_or_admin on public.evs_messages for select to authenticated using (public.evs_is_admin() or (customer_id = public.evs_current_customer_id() and customer_safe = true and status = 'visible'));
drop policy if exists evs_agreement_acceptance_select_own_or_admin on public.evs_agreement_acceptance;
create policy evs_agreement_acceptance_select_own_or_admin on public.evs_agreement_acceptance for select to authenticated using (customer_id = public.evs_current_customer_id() or public.evs_is_admin());
drop policy if exists evs_notifications_select_own_or_admin on public.evs_notifications;
create policy evs_notifications_select_own_or_admin on public.evs_notifications for select to authenticated using (customer_id = public.evs_current_customer_id() or public.evs_is_admin());
drop policy if exists evs_snapshots_select_safe_own_or_admin on public.evs_snapshots;
create policy evs_snapshots_select_safe_own_or_admin on public.evs_snapshots for select to authenticated using (public.evs_is_admin() or (customer_id = public.evs_current_customer_id() and customer_safe = true));
drop policy if exists evs_guest_access_admin_only on public.evs_guest_access_links;
create policy evs_guest_access_admin_only on public.evs_guest_access_links for select to authenticated using (public.evs_is_admin());
drop policy if exists evs_production_tasks_admin_only on public.evs_production_tasks;
create policy evs_production_tasks_admin_only on public.evs_production_tasks for select to authenticated using (public.evs_is_admin());
drop policy if exists stripe_events_admin_only on public.stripe_events;
create policy stripe_events_admin_only on public.stripe_events for select to authenticated using (public.evs_is_admin());
-- Public-safe starter catalog/rules. Amounts remain prototype/configurable until owner approves final pricing.
insert into public.evs_pricing_rules (rule_key, version, status, currency, rule_data, effective_from)
values ('evs.prototype.v1', 'prototype-v1', 'active', 'usd', '{"pricingStatus":"prototype","notice":"Prototype pricing only — final prices require owner approval.","serverAuthoritative":true}'::jsonb, now())
on conflict (rule_key) do update set status = excluded.status, rule_data = excluded.rule_data, updated_at = now();
insert into public.evs_discounts (discount_key, display_name, status, discount_type, percent_value, max_redemptions_per_customer, eligibility, exclusions)
values ('free-portal-intro-5', 'Free Portal 5% Intro Discount', 'active', 'percent', 0.05, 1, '{"requiresVerifiedAccount":true,"guestEligible":false}'::jsonb, '["taxes","shipping","travel","rush fees","third-party expenses","already-discounted packages","selected print products","custom expenses"]'::jsonb)
on conflict (discount_key) do update set display_name = excluded.display_name, status = excluded.status, percent_value = excluded.percent_value, eligibility = excluded.eligibility, exclusions = excluded.exclusions, updated_at = now();
insert into public.evs_agreements (agreement_key, version, document_id, document_url, status, effective_at, metadata)
values ('evs-checkout-terms', 'placeholder-v1', 'EVS-TERMS-PLACEHOLDER-V1', '/assets/docs/evs-terms-placeholder.pdf', 'published', now(), '{"legalReviewRequired":true}'::jsonb)
on conflict (agreement_key, version) do update set document_id = excluded.document_id, document_url = excluded.document_url, status = excluded.status;
comment on table public.evs_projects is 'EVS customer projects. Customer-facing reads are protected by RLS; writes happen through server functions.';
comment on table public.evs_bookings is 'EVS booking records. Google calendar IDs remain private server-side metadata.';
comment on table public.evs_payments is 'Stripe payment records. Browser never writes successful payment state directly.';
comment on table public.stripe_events is 'Verified Stripe webhook event idempotency table.';
comment on table public.evs_guest_access_links is 'Hashed, revocable, expiring guest project access tokens. Raw tokens are never stored.';
