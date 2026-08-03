-- Project EVS Button signup trigger hardening
-- Migration: 202607110003_evs_auth_trigger_customer_variable_fix
-- Fixes ambiguous PL/pgSQL variable/column reference in the Supabase Auth -> public profile trigger.

create or replace function public.evs_handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  app_user_id uuid;
  customer_uuid uuid;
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

  select c.id into customer_uuid
  from public.customers c
  where c.user_id = app_user_id
    and c.brand_id = brand_uuid
  limit 1;

  if customer_uuid is null then
    insert into public.customers (user_id, business_id, brand_id, email, status, source, internal_customer_number, portal_status, portal_expires_at, marketing_opt_in, metadata)
    values (
      app_user_id,
      business_uuid,
      brand_uuid,
      new.email,
      'active',
      'supabase_auth',
      public.evs_internal_customer_number(),
      'active',
      now() + interval '1 year',
      coalesce((new.raw_user_meta_data ->> 'marketing_opt_in')::boolean, false),
      jsonb_build_object('created_by', 'evs_handle_new_auth_user')
    )
    returning id into customer_uuid;
  end if;

  insert into public.customer_portal_profiles (customer_id, portal_status, access_expires_at, marketing_opt_in)
  values (customer_uuid, 'active', now() + interval '1 year', coalesce((new.raw_user_meta_data ->> 'marketing_opt_in')::boolean, false))
  on conflict on constraint customer_portal_profiles_customer_id_key do nothing;

  select id into customer_role_id from public.roles where key = 'customer' limit 1;
  if customer_role_id is not null then
    insert into public.user_roles (user_id, role_id, business_id, brand_id)
    values (app_user_id, customer_role_id, business_uuid, brand_uuid)
    on conflict do nothing;
  end if;

  return new;
end;
$$;
