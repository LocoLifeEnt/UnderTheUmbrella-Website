-- Project EVS Button sandbox Stripe checkout hardening
-- Migration: 202607110004_evs_stripe_checkout_state_machine
-- Adds pending guest-link state and idempotent receipt guard for webhook-confirmed sandbox checkout.

alter table public.evs_guest_access_links
  drop constraint if exists evs_guest_access_links_status_check;
alter table public.evs_guest_access_links
  add constraint evs_guest_access_links_status_check
  check (status in ('pending', 'active', 'revoked', 'expired', 'converted'));
create unique index if not exists idx_evs_receipts_payment_id_unique
  on public.evs_receipts(payment_id)
  where payment_id is not null;
create index if not exists idx_evs_orders_metadata_payment_intent
  on public.evs_orders ((metadata ->> 'stripe_payment_intent_id'));
create index if not exists idx_evs_guest_access_links_project_status
  on public.evs_guest_access_links(project_id, status);
