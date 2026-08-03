-- Project EVS Button API grant hardening
-- Migration: 202607110002_evs_production_grant_hardening
-- Revoke default non-read privileges from anon/authenticated on EVS production tables.

revoke all on table
  public.customer_portal_profiles,
  public.evs_services,
  public.evs_pricing_rules,
  public.evs_print_products,
  public.evs_print_bundle_rules,
  public.evs_projects,
  public.evs_bookings,
  public.evs_booking_holds,
  public.evs_calendar_requests,
  public.evs_service_selections,
  public.evs_add_ons,
  public.evs_print_quantities,
  public.evs_orders,
  public.evs_order_lines,
  public.evs_payments,
  public.evs_receipts,
  public.evs_discounts,
  public.evs_promotion_claims,
  public.evs_memberships,
  public.evs_membership_entitlements,
  public.evs_files,
  public.evs_file_versions,
  public.evs_derivatives,
  public.evs_download_requests,
  public.evs_messages,
  public.evs_agreements,
  public.evs_agreement_acceptance,
  public.evs_production_tasks,
  public.evs_guest_access_links,
  public.evs_notifications,
  public.evs_snapshots,
  public.stripe_events
from anon, authenticated;
grant usage on schema public to anon, authenticated;
grant select on table
  public.evs_services,
  public.evs_pricing_rules,
  public.evs_print_products,
  public.evs_print_bundle_rules,
  public.evs_discounts,
  public.evs_agreements
to anon, authenticated;
grant select on table
  public.customer_portal_profiles,
  public.evs_projects,
  public.evs_bookings,
  public.evs_booking_holds,
  public.evs_calendar_requests,
  public.evs_service_selections,
  public.evs_add_ons,
  public.evs_print_quantities,
  public.evs_orders,
  public.evs_order_lines,
  public.evs_payments,
  public.evs_receipts,
  public.evs_promotion_claims,
  public.evs_memberships,
  public.evs_membership_entitlements,
  public.evs_files,
  public.evs_file_versions,
  public.evs_derivatives,
  public.evs_download_requests,
  public.evs_messages,
  public.evs_agreement_acceptance,
  public.evs_notifications,
  public.evs_snapshots
to authenticated;
-- Keep these server-only even for read because they contain token hashes, internal production work, or provider webhook payloads.
revoke all on table public.evs_guest_access_links, public.evs_production_tasks, public.stripe_events from anon, authenticated;
