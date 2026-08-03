-- EVS staging auth, guest-link, email/calendar outbox hardening.
-- No email or calendar provider call is performed by this migration.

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

do $$
begin
  if has_table_privilege('authenticated', 'public.evs_email_jobs', 'select') then
    raise exception 'authenticated retains table-wide SELECT on evs_email_jobs';
  end if;
  if has_table_privilege('authenticated', 'public.evs_calendar_jobs', 'select') then
    raise exception 'authenticated retains table-wide SELECT on evs_calendar_jobs';
  end if;
  if not has_column_privilege('authenticated', 'public.evs_email_jobs', 'status', 'select') then
    raise exception 'authenticated cannot read safe email status';
  end if;
  if not has_column_privilege('authenticated', 'public.evs_calendar_jobs', 'event_start', 'select') then
    raise exception 'authenticated cannot read safe calendar schedule status';
  end if;
  if has_column_privilege('authenticated', 'public.evs_email_jobs', 'body_text', 'select')
     or has_column_privilege('authenticated', 'public.evs_email_jobs', 'body_html', 'select')
     or has_column_privilege('authenticated', 'public.evs_email_jobs', 'actual_recipient_email', 'select')
     or has_column_privilege('authenticated', 'public.evs_email_jobs', 'provider_message_id', 'select') then
    raise exception 'authenticated can read private email outbox fields';
  end if;
  if has_column_privilege('authenticated', 'public.evs_calendar_jobs', 'calendar_id', 'select')
     or has_column_privilege('authenticated', 'public.evs_calendar_jobs', 'google_event_id', 'select')
     or has_column_privilege('authenticated', 'public.evs_calendar_jobs', 'last_error', 'select') then
    raise exception 'authenticated can read private calendar outbox fields';
  end if;
  if has_any_column_privilege('anon', 'public.evs_email_jobs', 'select')
     or has_any_column_privilege('anon', 'public.evs_calendar_jobs', 'select') then
    raise exception 'anon can read EVS outbox fields';
  end if;
  if not exists (
    select 1
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname in ('evs_email_jobs', 'evs_calendar_jobs', 'event_outbox')
      and c.relrowsecurity
    group by n.nspname
    having count(*) = 3
  ) then
    raise exception 'one or more outbox tables do not have RLS enabled';
  end if;
  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'event_outbox'
      and policyname = 'event_outbox_select_authorized'
      and coalesce(qual, '') like '%has_permission%'
  ) then
    raise exception 'BOTTI/event outbox is not permission-gated';
  end if;
end $$;

comment on table public.evs_email_jobs is
  'Server-written transactional email outbox. Customers may read safe delivery status columns for their own staging rows; bodies and provider identifiers remain service-role-only.';
comment on table public.evs_calendar_jobs is
  'Server-written calendar outbox. Customers may read safe schedule/status columns for their own staging rows; calendar/provider identifiers remain service-role-only.';
