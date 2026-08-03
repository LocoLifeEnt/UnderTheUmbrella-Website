-- Project EVS Button outbox grant hardening
-- Migration: 202607110007_evs_outbox_public_grant_hardening
-- Scope: remove non-read public grants from transactional email/calendar outbox tables.

revoke all privileges on public.evs_email_jobs, public.evs_calendar_jobs from anon, authenticated;
grant select on public.evs_email_jobs, public.evs_calendar_jobs to authenticated;
grant all privileges on public.evs_email_jobs, public.evs_calendar_jobs to service_role;
