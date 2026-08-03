-- EVS launch staging hardening.
-- Idempotent, non-destructive: preserves all historical rows and labels them prototype.
-- No production environment or production publication is created here.

create extension if not exists btree_gist with schema extensions;

-- Explicitly classify the existing sandbox data before new launch rows are written.
-- Existing NULLs become prototype once; all future rows default to staging.
do $$
declare
  table_name text;
  constraint_name text;
begin
  for table_name in
    select t.table_name
    from information_schema.tables t
    where t.table_schema = 'public'
      and t.table_type = 'BASE TABLE'
      and (
        t.table_name like 'evs\_%' escape '\'
        or t.table_name in (
          'users', 'customers', 'customer_portal_profiles',
          'events', 'event_outbox', 'stripe_events'
        )
      )
    order by t.table_name
  loop
    execute format(
      'alter table public.%I add column if not exists data_environment text',
      table_name
    );
    execute format(
      'update public.%I set data_environment = ''prototype'' where data_environment is null',
      table_name
    );
    execute format(
      'alter table public.%I alter column data_environment set default ''staging''',
      table_name
    );
    execute format(
      'alter table public.%I alter column data_environment set not null',
      table_name
    );

    constraint_name := table_name || '_data_environment_check';
    if not exists (
      select 1
      from pg_constraint
      where conrelid = format('public.%I', table_name)::regclass
        and conname = constraint_name
    ) then
      execute format(
        'alter table public.%I add constraint %I check (data_environment in (''prototype'', ''staging'', ''production''))',
        table_name,
        constraint_name
      );
    end if;
  end loop;
end $$;

-- Customer-facing helpers are staging-aware. Administrative authorization
-- remains environment-independent so authorized staff can inspect prototypes.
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
    and c.data_environment = 'staging'
  order by c.created_at asc
  limit 1;
$$;

create or replace function public.evs_project_belongs_to_current_customer(project_uuid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.evs_projects p
    where p.id = project_uuid
      and p.customer_id = public.evs_current_customer_id()
      and p.data_environment = 'staging'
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
      and f.customer_id = p.customer_id
      and p.customer_id = public.evs_current_customer_id()
      and f.data_environment = 'staging'
      and p.data_environment = 'staging'
      and f.publication_status = 'published'
      and f.category <> 'internal_master'
      and f.payment_lock_status = 'unlocked'
  );
$$;

-- Public/browser roles never need DDL-like table privileges.
-- MAINTAIN is intentionally omitted because supported Supabase Postgres majors
-- do not all expose that privilege.
revoke truncate, references, trigger on all tables in schema public from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke truncate, references, trigger on tables from anon, authenticated;

-- Functions are closed by default. Only the six policy helpers required by
-- authenticated RLS are reopened. Service-role/server operations remain privileged.
revoke execute on all functions in schema public from public, anon, authenticated;
alter default privileges for role postgres in schema public
  revoke execute on functions from public, anon, authenticated;

grant execute on function public.current_app_user_id() to authenticated;
grant execute on function public.has_permission(text) to authenticated;
grant execute on function public.evs_current_customer_id() to authenticated;
grant execute on function public.evs_project_belongs_to_current_customer(uuid) to authenticated;
grant execute on function public.evs_file_visible_to_current_customer(uuid) to authenticated;
grant execute on function public.evs_is_admin() to authenticated;

-- Restrictive staging policies are ANDed with the existing ownership/catalog
-- policies. Admins may inspect prototype records; customers and anon cannot.
do $$
declare
  table_name text;
  policy_stub text;
begin
  for table_name in
    select t.table_name
    from information_schema.tables t
    where t.table_schema = 'public'
      and t.table_type = 'BASE TABLE'
      and (
        t.table_name like 'evs\_%' escape '\'
        or t.table_name in (
          'users', 'customers', 'customer_portal_profiles',
          'events', 'event_outbox', 'stripe_events'
        )
      )
    order by t.table_name
  loop
    policy_stub := left(table_name, 38);
    execute format(
      'drop policy if exists %I on public.%I',
      policy_stub || '_staging_anon',
      table_name
    );
    execute format(
      'create policy %I on public.%I as restrictive for all to anon using (data_environment = ''staging'') with check (data_environment = ''staging'')',
      policy_stub || '_staging_anon',
      table_name
    );
    execute format(
      'drop policy if exists %I on public.%I',
      policy_stub || '_staging_auth',
      table_name
    );
    execute format(
      'create policy %I on public.%I as restrictive for all to authenticated using (data_environment = ''staging'' or public.evs_is_admin()) with check (data_environment = ''staging'' or public.evs_is_admin())',
      policy_stub || '_staging_auth',
      table_name
    );
  end loop;
end $$;

-- One explicit resource model backs both availability and conflict protection.
create table if not exists public.evs_calendar_resources (
  id uuid primary key default gen_random_uuid(),
  resource_key text not null,
  display_name text not null,
  resource_type text not null default 'creator' check (resource_type in ('creator', 'studio', 'camera_kit', 'crew', 'other')),
  google_calendar_id text,
  status text not null default 'active' check (status in ('active', 'inactive', 'retired')),
  data_environment text not null default 'staging' check (data_environment in ('prototype', 'staging', 'production')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (data_environment, resource_key)
);

-- Composite identity prevents a staging child from pointing at a prototype
-- resource while retaining UUID primary keys for existing integrations.
create unique index if not exists uq_evs_calendar_resources_id_environment
  on public.evs_calendar_resources (id, data_environment);

create table if not exists public.evs_resource_availability (
  id uuid primary key default gen_random_uuid(),
  resource_id uuid not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  availability_state text not null check (availability_state in ('green', 'yellow', 'red')),
  reason text,
  data_environment text not null default 'staging' check (data_environment in ('prototype', 'staging', 'production')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.evs_resource_availability'::regclass
      and conname = 'evs_resource_availability_resource_environment_fk'
  ) then
    alter table public.evs_resource_availability
      add constraint evs_resource_availability_resource_environment_fk
      foreign key (resource_id, data_environment)
      references public.evs_calendar_resources (id, data_environment)
      on delete cascade;
  end if;
end $$;

insert into public.evs_calendar_resources (
  resource_key,
  display_name,
  resource_type,
  status,
  data_environment,
  metadata
)
values (
  'evs-primary-creator',
  'EVS Primary Creator',
  'creator',
  'active',
  'staging',
  jsonb_build_object('catalog_version', 'evs-launch-v1', 'calendar_binding', 'environment')
)
on conflict (data_environment, resource_key) do update
set display_name = excluded.display_name,
    resource_type = excluded.resource_type,
    status = excluded.status,
    metadata = excluded.metadata,
    updated_at = now();

alter table public.evs_booking_holds
  add column if not exists resource_id uuid;

alter table public.evs_orders
  add column if not exists checkout_idempotency_key text;

create unique index if not exists uq_evs_orders_staging_checkout_idempotency
  on public.evs_orders (checkout_idempotency_key)
  where checkout_idempotency_key is not null and data_environment = 'staging';

update public.evs_booking_holds h
set resource_id = r.id
from public.evs_calendar_resources r
where h.resource_id is null
  and r.resource_key = 'evs-primary-creator'
  and r.data_environment = h.data_environment;

-- A historical prototype resource is created only if old holds need one.
insert into public.evs_calendar_resources (
  resource_key,
  display_name,
  resource_type,
  status,
  data_environment,
  metadata
)
select
  'evs-primary-creator',
  'EVS Primary Creator (prototype)',
  'creator',
  'retired',
  'prototype',
  '{"historical":true}'::jsonb
where exists (
  select 1 from public.evs_booking_holds
  where resource_id is null and data_environment = 'prototype'
)
on conflict (data_environment, resource_key) do nothing;

update public.evs_booking_holds h
set resource_id = r.id
from public.evs_calendar_resources r
where h.resource_id is null
  and r.resource_key = 'evs-primary-creator'
  and r.data_environment = h.data_environment;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.evs_booking_holds'::regclass
      and conname = 'evs_booking_holds_resource_environment_fk'
  ) then
    alter table public.evs_booking_holds
      add constraint evs_booking_holds_resource_environment_fk
      foreign key (resource_id, data_environment)
      references public.evs_calendar_resources (id, data_environment)
      on delete restrict;
  end if;
end $$;

alter table public.evs_booking_holds
  alter column resource_id set not null;

create index if not exists idx_evs_booking_holds_resource_window
  on public.evs_booking_holds (resource_id, appointment_start, appointment_end, status);
create index if not exists idx_evs_resource_availability_resource_window
  on public.evs_resource_availability (resource_id, starts_at, ends_at, availability_state);

-- Staging holds/confirmed bookings cannot overlap on the same resource.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.evs_booking_holds'::regclass
      and conname = 'evs_booking_holds_no_staging_overlap'
  ) then
    alter table public.evs_booking_holds
      add constraint evs_booking_holds_no_staging_overlap
      exclude using gist (
        resource_id with =,
        tstzrange(appointment_start, appointment_end, '[)') with &&
      )
      where (
        status in ('active', 'confirmed')
        and data_environment = 'staging'
      );
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.evs_booking_holds'::regclass
      and conname = 'evs_booking_holds_valid_window'
  ) then
    alter table public.evs_booking_holds
      add constraint evs_booking_holds_valid_window
      check (data_environment = 'prototype' or appointment_end > appointment_start);
  end if;
end $$;

alter table public.evs_calendar_resources enable row level security;
alter table public.evs_resource_availability enable row level security;
revoke all on public.evs_calendar_resources, public.evs_resource_availability from anon, authenticated;
grant select on public.evs_calendar_resources, public.evs_resource_availability to authenticated;
grant all privileges on public.evs_calendar_resources, public.evs_resource_availability to service_role;

drop policy if exists evs_calendar_resources_admin_read on public.evs_calendar_resources;
create policy evs_calendar_resources_admin_read
  on public.evs_calendar_resources for select to authenticated
  using (public.evs_is_admin());

drop policy if exists evs_resource_availability_admin_read on public.evs_resource_availability;
create policy evs_resource_availability_admin_read
  on public.evs_resource_availability for select to authenticated
  using (public.evs_is_admin());

-- Private customer-scoped storage. Object names are always:
-- customer_uuid/project_uuid/filename.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  (
    'evs-customer-originals',
    'evs-customer-originals',
    false,
    104857600,
    array['image/jpeg','image/png','image/tiff','image/webp','application/pdf','video/mp4','video/quicktime','audio/mpeg','audio/wav','application/zip']
  ),
  (
    'evs-customer-previews',
    'evs-customer-previews',
    false,
    524288000,
    array['image/jpeg','image/png','image/webp','application/pdf','video/mp4','video/quicktime','audio/mpeg','audio/wav']
  ),
  (
    'evs-customer-deliverables',
    'evs-customer-deliverables',
    false,
    1073741824,
    array['image/jpeg','image/png','image/tiff','image/webp','application/pdf','video/mp4','video/quicktime','audio/mpeg','audio/wav','application/zip']
  ),
  (
    'evs-legal-documents',
    'evs-legal-documents',
    false,
    52428800,
    array['application/pdf','image/jpeg','image/png']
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

-- Customers can only mutate originals in an owned staging project. Deliverables
-- and legal documents remain server-written and require a visible evs_files row.
drop policy if exists evs_customer_originals_insert on storage.objects;
create policy evs_customer_originals_insert
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'evs-customer-originals'
    and cardinality(storage.foldername(name)) = 2
    and (storage.foldername(name))[1] = public.evs_current_customer_id()::text
    and case
      when (storage.foldername(name))[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        public.evs_project_belongs_to_current_customer((storage.foldername(name))[2]::uuid)
      else false
    end
  );

drop policy if exists evs_customer_originals_update on storage.objects;
create policy evs_customer_originals_update
  on storage.objects for update to authenticated
  using (
    bucket_id = 'evs-customer-originals'
    and cardinality(storage.foldername(name)) = 2
    and (storage.foldername(name))[1] = public.evs_current_customer_id()::text
    and case
      when (storage.foldername(name))[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        public.evs_project_belongs_to_current_customer((storage.foldername(name))[2]::uuid)
      else false
    end
  )
  with check (
    bucket_id = 'evs-customer-originals'
    and cardinality(storage.foldername(name)) = 2
    and (storage.foldername(name))[1] = public.evs_current_customer_id()::text
    and case
      when (storage.foldername(name))[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        public.evs_project_belongs_to_current_customer((storage.foldername(name))[2]::uuid)
      else false
    end
  );

drop policy if exists evs_customer_originals_delete on storage.objects;
create policy evs_customer_originals_delete
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'evs-customer-originals'
    and cardinality(storage.foldername(name)) = 2
    and (storage.foldername(name))[1] = public.evs_current_customer_id()::text
    and case
      when (storage.foldername(name))[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        public.evs_project_belongs_to_current_customer((storage.foldername(name))[2]::uuid)
      else false
    end
  );

-- Keep new helper/table grants closed after the global revoke above.
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.current_app_user_id() to authenticated;
grant execute on function public.has_permission(text) to authenticated;
grant execute on function public.evs_current_customer_id() to authenticated;
grant execute on function public.evs_project_belongs_to_current_customer(uuid) to authenticated;
grant execute on function public.evs_file_visible_to_current_customer(uuid) to authenticated;
grant execute on function public.evs_is_admin() to authenticated;
