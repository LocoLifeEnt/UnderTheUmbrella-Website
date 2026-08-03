-- Project EVS Button service-role function grants
-- Migration: 202607110005_evs_service_role_checkout_grants
-- Service-role Edge Functions are the privileged write boundary for sandbox Stripe checkout/webhooks.

grant usage on schema public to service_role;
grant all privileges on all tables in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
