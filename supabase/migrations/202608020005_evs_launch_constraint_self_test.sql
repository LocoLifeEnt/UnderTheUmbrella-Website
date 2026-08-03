-- Transactional launch self-test. The test rows are deleted before commit; any
-- missing collision/idempotency/storage invariant aborts and rolls back the migration.

-- Forward correction for the required derivative/preview storage boundary.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'evs-customer-previews',
  'evs-customer-previews',
  false,
  524288000,
  array['image/jpeg','image/png','image/webp','application/pdf','video/mp4','video/quicktime','audio/mpeg','audio/wav']
)
on conflict (id) do update
set name = excluded.name,
    public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists evs_customer_private_objects_read on storage.objects;
create policy evs_customer_private_objects_read
  on storage.objects for select to authenticated
  using (
    bucket_id in ('evs-customer-originals', 'evs-customer-previews', 'evs-customer-deliverables', 'evs-legal-documents')
    and cardinality(storage.foldername(name)) = 2
    and (storage.foldername(name))[1] = public.evs_current_customer_id()::text
    and case
      when (storage.foldername(name))[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        public.evs_project_belongs_to_current_customer((storage.foldername(name))[2]::uuid)
        and (
          bucket_id = 'evs-customer-originals'
          or exists (
            select 1
            from public.evs_files f
            where f.storage_bucket = storage.objects.bucket_id
              and f.storage_path = storage.objects.name
              and f.project_id = (storage.foldername(storage.objects.name))[2]::uuid
              and public.evs_file_visible_to_current_customer(f.id)
          )
        )
      else false
    end
  );

do $$
declare
  test_resource_id uuid;
  first_hold_id uuid;
  overlap_blocked boolean := false;
begin
  select id into test_resource_id
  from public.evs_calendar_resources
  where resource_key = 'evs-primary-creator'
    and data_environment = 'staging'
    and status = 'active'
  limit 1;

  if test_resource_id is null then
    raise exception 'EVS launch self-test: staging calendar resource is missing';
  end if;

  insert into public.evs_booking_holds (
    resource_id,
    appointment_start,
    appointment_end,
    timezone,
    status,
    expires_at,
    grace_expires_at,
    metadata,
    data_environment
  ) values (
    test_resource_id,
    now() + interval '365 days',
    now() + interval '365 days 1 hour',
    'America/New_York',
    'active',
    now() + interval '10 minutes',
    now() + interval '15 minutes',
    jsonb_build_object('launch_self_test', true),
    'staging'
  ) returning id into first_hold_id;

  begin
    insert into public.evs_booking_holds (
      resource_id,
      appointment_start,
      appointment_end,
      timezone,
      status,
      expires_at,
      grace_expires_at,
      metadata,
      data_environment
    ) values (
      test_resource_id,
      now() + interval '365 days 30 minutes',
      now() + interval '365 days 90 minutes',
      'America/New_York',
      'active',
      now() + interval '10 minutes',
      now() + interval '15 minutes',
      jsonb_build_object('launch_self_test', true),
      'staging'
    );
  exception when exclusion_violation then
    overlap_blocked := true;
  end;

  delete from public.evs_booking_holds where id = first_hold_id;

  if not overlap_blocked then
    raise exception 'EVS launch self-test: overlapping staging hold was not blocked';
  end if;
  if exists (
    select 1 from public.evs_booking_holds
    where metadata @> '{"launch_self_test": true}'::jsonb
  ) then
    raise exception 'EVS launch self-test: temporary hold cleanup failed';
  end if;
  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and tablename = 'evs_orders'
      and indexname = 'uq_evs_orders_staging_checkout_idempotency'
  ) then
    raise exception 'EVS launch self-test: checkout idempotency index is missing';
  end if;
  if exists (
    select 1 from storage.buckets
    where id in ('evs-customer-originals', 'evs-customer-previews', 'evs-customer-deliverables', 'evs-legal-documents')
      and public
  ) then
    raise exception 'EVS launch self-test: an EVS storage bucket is public';
  end if;
  if (
    select count(*)
    from storage.buckets
    where id in ('evs-customer-originals', 'evs-customer-previews', 'evs-customer-deliverables', 'evs-legal-documents')
  ) <> 4 then
    raise exception 'EVS launch self-test: one or more private EVS buckets are missing';
  end if;
end
$$;
