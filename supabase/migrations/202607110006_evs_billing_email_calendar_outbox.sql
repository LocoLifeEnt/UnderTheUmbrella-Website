-- Project EVS Button end-to-end sandbox billing/email/calendar integration
-- Migration: 202607110006_evs_billing_email_calendar_outbox
-- Scope: Stripe Billing sandbox subscriptions, controlled Gmail transactional outbox,
-- Google Calendar sandbox event outbox, and idempotency/private-provider state.
-- Safety: no provider secrets, no live-mode configuration, no customer emails embedded.

create extension if not exists pgcrypto;
-- Stripe Billing customer/subscription state. Customer ID is private server-side data.
alter table public.customers add column if not exists stripe_customer_id text;
create unique index if not exists idx_customers_stripe_customer_id_unique
  on public.customers(stripe_customer_id)
  where stripe_customer_id is not null;
alter table public.evs_memberships add column if not exists stripe_price_id text;
alter table public.evs_memberships add column if not exists stripe_product_id text;
alter table public.evs_memberships add column if not exists stripe_subscription_item_id text;
alter table public.evs_memberships add column if not exists stripe_latest_invoice_id text;
alter table public.evs_memberships add column if not exists cancel_at timestamptz;
alter table public.evs_memberships add column if not exists canceled_at timestamptz;
alter table public.evs_memberships add column if not exists ended_at timestamptz;
alter table public.evs_memberships add column if not exists last_payment_failed_at timestamptz;
alter table public.evs_memberships add column if not exists last_payment_succeeded_at timestamptz;
create index if not exists idx_evs_memberships_customer_status
  on public.evs_memberships(customer_id, status);
create index if not exists idx_evs_memberships_price_id
  on public.evs_memberships(stripe_price_id)
  where stripe_price_id is not null;
alter table public.evs_payments add column if not exists provider_invoice_id text;
alter table public.evs_payments add column if not exists provider_subscription_id text;
create index if not exists idx_evs_payments_invoice_id
  on public.evs_payments(provider_invoice_id)
  where provider_invoice_id is not null;
create index if not exists idx_evs_payments_subscription_id
  on public.evs_payments(provider_subscription_id)
  where provider_subscription_id is not null;
-- Calendar failure state requested by sandbox orchestration.
alter table public.evs_bookings
  drop constraint if exists evs_bookings_status_check;
alter table public.evs_bookings
  add constraint evs_bookings_status_check
  check (status in ('draft', 'hold', 'pending_payment', 'payment_received_scheduling_attention', 'scheduling_attention_required', 'confirmed', 'completed', 'cancelled', 'rescheduled', 'failed'));
-- Idempotent entitlements: duplicate webhooks must not create duplicate benefits.
create unique index if not exists idx_evs_entitlements_membership_key_unique
  on public.evs_membership_entitlements(membership_id, entitlement_key);
-- Email outbox. Real sending is sandbox-gated to the owner-approved test recipient.
create table if not exists public.evs_email_jobs (
  id uuid primary key default gen_random_uuid(),
  job_type text not null,
  customer_id uuid references public.customers(id) on delete set null,
  project_id uuid references public.evs_projects(id) on delete set null,
  booking_id uuid references public.evs_bookings(id) on delete set null,
  order_id uuid references public.evs_orders(id) on delete set null,
  payment_id uuid references public.evs_payments(id) on delete set null,
  receipt_id uuid references public.evs_receipts(id) on delete set null,
  membership_id uuid references public.evs_memberships(id) on delete set null,
  from_identity text not null,
  recipient_email text not null,
  actual_recipient_email text,
  subject text not null,
  body_text text not null,
  body_html text,
  status text not null default 'pending' check (status in ('pending', 'processing', 'sent', 'failed', 'suppressed', 'cancelled')),
  idempotency_key text not null,
  provider text not null default 'gmail' check (provider in ('gmail')),
  provider_message_id text,
  attempts integer not null default 0,
  next_retry_at timestamptz not null default now(),
  last_error text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz
);
create unique index if not exists idx_evs_email_jobs_idempotency_unique on public.evs_email_jobs(idempotency_key);
create index if not exists idx_evs_email_jobs_status_retry on public.evs_email_jobs(status, next_retry_at);
-- Calendar outbox. Google event ID is private; customer portals see only safe booking status.
create table if not exists public.evs_calendar_jobs (
  id uuid primary key default gen_random_uuid(),
  job_type text not null default 'create_booking_event',
  customer_id uuid references public.customers(id) on delete set null,
  project_id uuid references public.evs_projects(id) on delete set null,
  booking_id uuid references public.evs_bookings(id) on delete set null,
  order_id uuid references public.evs_orders(id) on delete set null,
  payment_id uuid references public.evs_payments(id) on delete set null,
  calendar_id text not null,
  google_event_id text,
  event_title text not null,
  event_start timestamptz not null,
  event_end timestamptz not null,
  timezone text not null default 'America/Chicago',
  status text not null default 'pending' check (status in ('pending', 'processing', 'sent', 'failed', 'cancelled')),
  idempotency_key text not null,
  attempts integer not null default 0,
  next_retry_at timestamptz not null default now(),
  last_error text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz
);
create unique index if not exists idx_evs_calendar_jobs_idempotency_unique on public.evs_calendar_jobs(idempotency_key);
create index if not exists idx_evs_calendar_jobs_status_retry on public.evs_calendar_jobs(status, next_retry_at);
create unique index if not exists idx_evs_calendar_jobs_booking_sent_unique
  on public.evs_calendar_jobs(booking_id)
  where status = 'sent' and booking_id is not null;
-- Updated-at triggers for the new outbox tables.
do $$
declare table_name text;
begin
  foreach table_name in array array['evs_email_jobs','evs_calendar_jobs'] loop
    execute format('drop trigger if exists set_%I_updated_at on public.%I', table_name, table_name);
    execute format('create trigger set_%I_updated_at before update on public.%I for each row execute function public.set_updated_at()', table_name, table_name);
  end loop;
end $$;
alter table public.evs_email_jobs enable row level security;
alter table public.evs_calendar_jobs enable row level security;
-- Customers may read safe job status only; bodies/private IDs stay behind Edge Functions/admin.
revoke select on public.evs_email_jobs, public.evs_calendar_jobs from authenticated;
grant select (
  id, job_type, customer_id, project_id, booking_id, order_id, payment_id,
  receipt_id, membership_id, subject, status, provider, attempts,
  next_retry_at, created_at, updated_at, sent_at
) on public.evs_email_jobs to authenticated;
grant select (
  id, job_type, customer_id, project_id, booking_id, order_id, payment_id,
  event_title, event_start, event_end, timezone, status, attempts,
  next_retry_at, created_at, updated_at, sent_at
) on public.evs_calendar_jobs to authenticated;
revoke all on public.evs_email_jobs, public.evs_calendar_jobs from anon;
drop policy if exists evs_email_jobs_select_own_or_admin on public.evs_email_jobs;
create policy evs_email_jobs_select_own_or_admin on public.evs_email_jobs for select to authenticated using (
  public.evs_is_admin() or customer_id = public.evs_current_customer_id()
);
drop policy if exists evs_calendar_jobs_select_own_or_admin on public.evs_calendar_jobs;
create policy evs_calendar_jobs_select_own_or_admin on public.evs_calendar_jobs for select to authenticated using (
  public.evs_is_admin() or customer_id = public.evs_current_customer_id()
);
grant all privileges on public.evs_email_jobs, public.evs_calendar_jobs to service_role;
grant all privileges on all sequences in schema public to service_role;
comment on table public.evs_email_jobs is 'Controlled Gmail transactional outbox. Sandbox sends only to the approved owner test recipient with idempotency.';
comment on table public.evs_calendar_jobs is 'Controlled Google Calendar outbox. Sandbox events use [SANDBOX TEST] titles and deterministic event IDs.';
comment on column public.customers.stripe_customer_id is 'Private Stripe sandbox customer ID; never exposed to browser.';
comment on column public.evs_bookings.google_calendar_event_id is 'Private Google Calendar event ID; never exposed to customers.';
