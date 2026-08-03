-- Versioned EVS staging catalog and canonical integer-cent quote engine.
-- Catalog data is seeded in the next generated migration.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.evs_catalog_versions (
  version_key text primary key,
  data_environment text not null check (data_environment in ('prototype', 'staging', 'production')),
  lifecycle_status text not null check (lifecycle_status in ('draft', 'staging_active', 'retired', 'production_active')),
  publication_status text not null check (publication_status in ('owner_review_required', 'approved_for_staging', 'approved_for_production')),
  source_file_name text not null,
  source_sha256 text not null check (source_sha256 ~ '^[a-f0-9]{64}$'),
  source_metadata jsonb not null default '{}'::jsonb,
  offer_count integer not null check (offer_count >= 0),
  add_on_count integer not null check (add_on_count >= 0),
  print_product_count integer not null check (print_product_count >= 0),
  business_rule_count integer not null check (business_rule_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (version_key, data_environment),
  check (
    (data_environment <> 'production' and lifecycle_status <> 'production_active' and publication_status <> 'approved_for_production')
    or
    (data_environment = 'production' and lifecycle_status = 'production_active' and publication_status = 'approved_for_production')
  )
);

create table if not exists public.evs_catalog_offers (
  id uuid primary key default gen_random_uuid(),
  catalog_version text not null,
  data_environment text not null default 'staging' check (data_environment in ('prototype', 'staging', 'production')),
  offer_key text not null,
  brand text not null,
  department text not null,
  category text not null,
  service_name text not null,
  offer_name text not null,
  pricing_mode text not null,
  base_price_cents integer check (base_price_cents >= 0),
  retainer_bps integer not null default 5000 check (retainer_bps between 0 and 10000),
  duration_unit text not null,
  included_deliverables text not null,
  non_member_revisions text not null,
  member_revisions text not null,
  turnaround text not null,
  tax_group text not null,
  retainer_rule text not null,
  quote_trigger text not null default '',
  notes text not null default '',
  workbook_status text not null check (workbook_status in ('Launch v1', 'Manual approval')),
  min_quantity integer not null default 1 check (min_quantity between 1 and 999),
  manual_approval boolean not null default false,
  checkout_eligible boolean not null default false,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint evs_catalog_offers_version_environment_fk
    foreign key (catalog_version, data_environment)
    references public.evs_catalog_versions (version_key, data_environment)
    on delete restrict,
  unique (catalog_version, offer_key),
  check (data_environment <> 'production'),
  check (not checkout_eligible or (not manual_approval and base_price_cents is not null))
);

create table if not exists public.evs_catalog_add_ons (
  id uuid primary key default gen_random_uuid(),
  catalog_version text not null,
  data_environment text not null default 'staging' check (data_environment in ('prototype', 'staging', 'production')),
  add_on_key text not null,
  department text not null,
  eligibility text not null,
  display_name text not null,
  pricing_mode text not null,
  price_cents integer check (price_cents >= 0),
  rate_bps integer check (rate_bps between 0 and 10000),
  rule_text text not null,
  tax_group text not null,
  workbook_status text not null check (workbook_status in ('Launch v1', 'Manual approval')),
  manual_approval boolean not null default false,
  checkout_eligible boolean not null default false,
  membership_discount_eligible boolean not null default true,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint evs_catalog_add_ons_version_environment_fk
    foreign key (catalog_version, data_environment)
    references public.evs_catalog_versions (version_key, data_environment)
    on delete restrict,
  unique (catalog_version, add_on_key),
  check (data_environment <> 'production'),
  check ((price_cents is null)::integer + (rate_bps is null)::integer >= 1),
  check (not checkout_eligible or (not manual_approval and (price_cents is not null or rate_bps is not null)))
);

create table if not exists public.evs_catalog_print_products (
  id uuid primary key default gen_random_uuid(),
  catalog_version text not null,
  data_environment text not null default 'staging' check (data_environment in ('prototype', 'staging', 'production')),
  product_key text not null,
  product_type text not null,
  size_or_package text not null,
  pricing_mode text not null,
  customer_price_cents integer check (customer_price_cents >= 0),
  checkout_mode text not null,
  tax_group text not null,
  production_note text not null,
  manual_approval boolean not null default false,
  checkout_eligible boolean not null default false,
  membership_discount_eligible boolean not null default false,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint evs_catalog_print_products_version_environment_fk
    foreign key (catalog_version, data_environment)
    references public.evs_catalog_versions (version_key, data_environment)
    on delete restrict,
  unique (catalog_version, product_key),
  check (data_environment <> 'production'),
  check (not checkout_eligible or (not manual_approval and customer_price_cents is not null))
);

create table if not exists public.evs_catalog_business_rules (
  id uuid primary key default gen_random_uuid(),
  catalog_version text not null,
  data_environment text not null default 'staging' check (data_environment in ('prototype', 'staging', 'production')),
  rule_key text not null,
  rule_name text not null,
  required_behavior text not null,
  workbook_status text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint evs_catalog_business_rules_version_environment_fk
    foreign key (catalog_version, data_environment)
    references public.evs_catalog_versions (version_key, data_environment)
    on delete restrict,
  unique (catalog_version, rule_key),
  check (data_environment <> 'production')
);

create index if not exists idx_evs_catalog_offers_path
  on public.evs_catalog_offers (catalog_version, department, category, service_name, offer_name);
create index if not exists idx_evs_catalog_add_ons_department
  on public.evs_catalog_add_ons (catalog_version, department, eligibility);
create index if not exists idx_evs_catalog_print_products_type
  on public.evs_catalog_print_products (catalog_version, product_type, size_or_package);

-- Keep updated_at deterministic without assuming a public set_updated_at grant.
do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'evs_catalog_versions',
    'evs_catalog_offers',
    'evs_catalog_add_ons',
    'evs_catalog_print_products',
    'evs_catalog_business_rules'
  ] loop
    execute format('drop trigger if exists set_%I_updated_at on public.%I', table_name, table_name);
    execute format(
      'create trigger set_%I_updated_at before update on public.%I for each row execute function public.set_updated_at()',
      table_name,
      table_name
    );
  end loop;
end $$;

alter table public.evs_catalog_versions enable row level security;
alter table public.evs_catalog_offers enable row level security;
alter table public.evs_catalog_add_ons enable row level security;
alter table public.evs_catalog_print_products enable row level security;
alter table public.evs_catalog_business_rules enable row level security;

revoke all on public.evs_catalog_versions from anon, authenticated;
revoke all on public.evs_catalog_offers from anon, authenticated;
revoke all on public.evs_catalog_add_ons from anon, authenticated;
revoke all on public.evs_catalog_print_products from anon, authenticated;
revoke all on public.evs_catalog_business_rules from anon, authenticated;
grant select on public.evs_catalog_versions to anon, authenticated;
grant select on public.evs_catalog_offers to anon, authenticated;
grant select on public.evs_catalog_add_ons to anon, authenticated;
grant select on public.evs_catalog_print_products to anon, authenticated;
grant select on public.evs_catalog_business_rules to anon, authenticated;
grant all privileges on
  public.evs_catalog_versions,
  public.evs_catalog_offers,
  public.evs_catalog_add_ons,
  public.evs_catalog_print_products,
  public.evs_catalog_business_rules
to service_role;

drop policy if exists evs_catalog_versions_staging_read on public.evs_catalog_versions;
create policy evs_catalog_versions_staging_read
  on public.evs_catalog_versions for select to anon, authenticated
  using (
    data_environment = 'staging'
    and lifecycle_status = 'staging_active'
    and publication_status = 'approved_for_staging'
  );

drop policy if exists evs_catalog_versions_admin_read on public.evs_catalog_versions;
create policy evs_catalog_versions_admin_read
  on public.evs_catalog_versions for select to authenticated
  using (public.evs_is_admin());

drop policy if exists evs_catalog_offers_staging_read on public.evs_catalog_offers;
create policy evs_catalog_offers_staging_read
  on public.evs_catalog_offers for select to anon, authenticated
  using (
    data_environment = 'staging'
    and exists (
      select 1 from public.evs_catalog_versions v
      where v.version_key = catalog_version
        and v.data_environment = 'staging'
        and v.lifecycle_status = 'staging_active'
        and v.publication_status = 'approved_for_staging'
    )
  );

drop policy if exists evs_catalog_add_ons_staging_read on public.evs_catalog_add_ons;
create policy evs_catalog_add_ons_staging_read
  on public.evs_catalog_add_ons for select to anon, authenticated
  using (
    data_environment = 'staging'
    and exists (
      select 1 from public.evs_catalog_versions v
      where v.version_key = catalog_version
        and v.data_environment = 'staging'
        and v.lifecycle_status = 'staging_active'
        and v.publication_status = 'approved_for_staging'
    )
  );

drop policy if exists evs_catalog_print_products_staging_read on public.evs_catalog_print_products;
create policy evs_catalog_print_products_staging_read
  on public.evs_catalog_print_products for select to anon, authenticated
  using (
    data_environment = 'staging'
    and exists (
      select 1 from public.evs_catalog_versions v
      where v.version_key = catalog_version
        and v.data_environment = 'staging'
        and v.lifecycle_status = 'staging_active'
        and v.publication_status = 'approved_for_staging'
    )
  );

drop policy if exists evs_catalog_business_rules_staging_read on public.evs_catalog_business_rules;
create policy evs_catalog_business_rules_staging_read
  on public.evs_catalog_business_rules for select to anon, authenticated
  using (
    data_environment = 'staging'
    and exists (
      select 1 from public.evs_catalog_versions v
      where v.version_key = catalog_version
        and v.data_environment = 'staging'
        and v.lifecycle_status = 'staging_active'
        and v.publication_status = 'approved_for_staging'
    )
  );

drop policy if exists evs_catalog_offers_admin_read on public.evs_catalog_offers;
create policy evs_catalog_offers_admin_read
  on public.evs_catalog_offers for select to authenticated
  using (public.evs_is_admin());

drop policy if exists evs_catalog_add_ons_admin_read on public.evs_catalog_add_ons;
create policy evs_catalog_add_ons_admin_read
  on public.evs_catalog_add_ons for select to authenticated
  using (public.evs_is_admin());

drop policy if exists evs_catalog_print_products_admin_read on public.evs_catalog_print_products;
create policy evs_catalog_print_products_admin_read
  on public.evs_catalog_print_products for select to authenticated
  using (public.evs_is_admin());

drop policy if exists evs_catalog_business_rules_admin_read on public.evs_catalog_business_rules;
create policy evs_catalog_business_rules_admin_read
  on public.evs_catalog_business_rules for select to authenticated
  using (public.evs_is_admin());

-- Canonical quote engine. Browser totals are never inputs. Tax can only be
-- supplied by a trusted service-role caller after a tax-provider calculation.
create or replace function public.evs_quote_catalog_v1(
  p_offer_key text,
  p_base_quantity integer default 1,
  p_add_ons jsonb default '[]'::jsonb,
  p_print_items jsonb default '[]'::jsonb,
  p_membership_active boolean default false,
  p_tax_cents integer default null,
  p_tax_source text default null,
  p_catalog_version text default 'evs-launch-v1',
  p_data_environment text default 'staging'
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, pg_temp
as $$
declare
  offer_row public.evs_catalog_offers%rowtype;
  add_on_row public.evs_catalog_add_ons%rowtype;
  print_row public.evs_catalog_print_products%rowtype;
  item jsonb;
  item_key text;
  item_quantity integer;
  membership_active boolean := coalesce(p_membership_active, false);
  seen_add_ons text[] := '{}'::text[];
  seen_prints text[] := '{}'::text[];
  line_items jsonb := '[]'::jsonb;
  base_subtotal integer := 0;
  flat_add_on_subtotal integer := 0;
  percent_add_on_subtotal integer := 0;
  print_subtotal integer := 0;
  eligible_service_subtotal integer := 0;
  eligible_percent_add_on_subtotal integer := 0;
  eligible_print_subtotal integer := 0;
  percent_basis integer := 0;
  percent_unit_amount integer := 0;
  percent_amount integer := 0;
  service_discount integer := 0;
  print_discount integer := 0;
  discount_total integer := 0;
  subtotal integer := 0;
  taxable_review_required boolean := false;
  tax_amount integer := 0;
  tax_status text := 'not_required';
  requires_manual_quote boolean := false;
  manual_reasons jsonb := '[]'::jsonb;
  total integer := 0;
  amount_due_today integer := 0;
  remaining_balance integer := 0;
  quote_body jsonb;
  quote_hash text;
  catalog_publication_status text;
begin
  if p_data_environment is distinct from 'staging' then
    raise exception 'Only the staging EVS catalog may be quoted by this function';
  end if;
  if p_catalog_version is distinct from 'evs-launch-v1' then
    raise exception 'Unsupported EVS catalog version: %', p_catalog_version;
  end if;
  if p_base_quantity is null or p_base_quantity < 1 or p_base_quantity > 999 then
    raise exception 'Base quantity must be an integer from 1 through 999';
  end if;
  if jsonb_typeof(coalesce(p_add_ons, '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p_print_items, '[]'::jsonb)) <> 'array' then
    raise exception 'Add-ons and print items must be JSON arrays';
  end if;
  if p_tax_cents is not null and p_tax_cents < 0 then
    raise exception 'Tax cents cannot be negative';
  end if;
  if p_tax_cents is null and p_tax_source is not null then
    raise exception 'Tax source cannot be supplied without tax cents';
  end if;

  select publication_status into catalog_publication_status
  from public.evs_catalog_versions
    where version_key = p_catalog_version
      and data_environment = 'staging'
      and lifecycle_status = 'staging_active'
      and publication_status in ('owner_review_required', 'approved_for_staging');
  if not found then
    raise exception 'Catalog version % is not active for staging review', p_catalog_version;
  end if;
  if catalog_publication_status <> 'approved_for_staging' then
    requires_manual_quote := true;
    manual_reasons := manual_reasons || jsonb_build_array('catalog_owner_approval_required');
  end if;

  select * into offer_row
  from public.evs_catalog_offers
  where catalog_version = p_catalog_version
    and data_environment = p_data_environment
    and offer_key = trim(p_offer_key);
  if not found then
    raise exception 'Unknown EVS offer key: %', p_offer_key;
  end if;

  if p_base_quantity < offer_row.min_quantity then
    raise exception 'Offer % requires a minimum quantity of %', offer_row.offer_key, offer_row.min_quantity;
  end if;
  if offer_row.base_price_cents is null then
    requires_manual_quote := true;
    manual_reasons := manual_reasons || jsonb_build_array('offer_price_requires_quote');
  else
    base_subtotal := offer_row.base_price_cents * p_base_quantity;
    eligible_service_subtotal := base_subtotal;
    line_items := line_items || jsonb_build_array(jsonb_build_object(
      'kind', 'offer',
      'key', offer_row.offer_key,
      'label', offer_row.service_name || ' — ' || offer_row.offer_name,
      'quantity', p_base_quantity,
      'unit_amount_cents', offer_row.base_price_cents,
      'amount_cents', base_subtotal,
      'tax_group', offer_row.tax_group,
      'source', p_catalog_version
    ));
  end if;
  if offer_row.manual_approval or not offer_row.checkout_eligible then
    requires_manual_quote := true;
    manual_reasons := manual_reasons || jsonb_build_array('offer_requires_manual_approval');
  end if;
  taxable_review_required := lower(offer_row.tax_group) not in ('digital photography');

  -- Pass one validates fixed-price add-ons and defers percentage add-ons.
  for item in select value from jsonb_array_elements(coalesce(p_add_ons, '[]'::jsonb)) loop
    if jsonb_typeof(item) <> 'object' then
      raise exception 'Each add-on entry must be an object';
    end if;
    item_key := trim(coalesce(item->>'key', ''));
    if item_key = '' or item_key = any(seen_add_ons) then
      raise exception 'Add-on keys must be non-empty and unique: %', item_key;
    end if;
    seen_add_ons := array_append(seen_add_ons, item_key);
    begin
      item_quantity := coalesce((item->>'quantity')::integer, 1);
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'Add-on quantity must be an integer for %', item_key;
    end;
    if item_quantity < 1 or item_quantity > 100 then
      raise exception 'Add-on quantity must be from 1 through 100 for %', item_key;
    end if;

    select * into add_on_row
    from public.evs_catalog_add_ons
    where catalog_version = p_catalog_version
      and data_environment = p_data_environment
      and add_on_key = item_key;
    if not found then
      raise exception 'Unknown EVS add-on key: %', item_key;
    end if;
    -- Eligibility is fail-closed. Department equality alone is not sufficient:
    -- it previously allowed portrait/event/photo-only add-ons on unrelated work.
    if not (case
      when add_on_row.department = 'All' then true
      when add_on_row.department = 'Graphic Design'
           and add_on_row.eligibility = 'Photo add-ons' then
        offer_row.department = 'Photography'
      when add_on_row.department = 'Custom Artwork' then
        offer_row.department = 'Graphic Design' and offer_row.category = 'Artwork'
      when add_on_row.department <> offer_row.department then false
      when add_on_row.eligibility = 'All' then true
      when add_on_row.department = 'Photography' then case
        when add_on_row.eligibility in ('All portrait paths', 'Portraits') then
          offer_row.category = 'Portraits'
        when add_on_row.eligibility = 'Family / group' then
          offer_row.category = 'Portraits' and offer_row.service_name = 'Family'
        when add_on_row.eligibility = 'Portraits / commercial' then
          offer_row.category in ('Portraits', 'Commercial')
        when add_on_row.eligibility = 'Events' then
          offer_row.category = 'Events'
        when add_on_row.eligibility = 'Events / commercial' then
          offer_row.category in ('Events', 'Commercial')
        when add_on_row.eligibility = 'Specialty / commercial' then
          offer_row.category in ('Specialty', 'Commercial')
        else false
      end
      when add_on_row.department = 'Videography' then case
        when add_on_row.eligibility in ('All capture paths', 'Events / productions') then
          offer_row.category <> 'Editing'
        else false
      end
      else false
    end) then
      raise exception 'Add-on % is not eligible for offer %', item_key, offer_row.offer_key;
    end if;

    if add_on_row.manual_approval or not add_on_row.checkout_eligible then
      requires_manual_quote := true;
      manual_reasons := manual_reasons || jsonb_build_array('add_on:' || item_key || ':manual_approval');
    end if;
    if add_on_row.rate_bps is null then
      if add_on_row.price_cents is null then
        requires_manual_quote := true;
      else
        flat_add_on_subtotal := flat_add_on_subtotal + add_on_row.price_cents * item_quantity;
        if add_on_row.membership_discount_eligible then
          eligible_service_subtotal := eligible_service_subtotal + add_on_row.price_cents * item_quantity;
        end if;
        line_items := line_items || jsonb_build_array(jsonb_build_object(
          'kind', 'add_on',
          'key', add_on_row.add_on_key,
          'label', add_on_row.display_name,
          'quantity', item_quantity,
          'unit_amount_cents', add_on_row.price_cents,
          'amount_cents', add_on_row.price_cents * item_quantity,
          'tax_group', add_on_row.tax_group,
          'source', p_catalog_version
        ));
      end if;
    end if;
    if lower(add_on_row.tax_group) not in ('digital photography', 'service', 'same as base') then
      taxable_review_required := true;
    end if;
  end loop;

  -- Automatic percentage add-ons use a catalog-defined labor basis. Manual
  -- vendor coordination has no known third-party-cost basis and is not totaled.
  for item in select value from jsonb_array_elements(coalesce(p_add_ons, '[]'::jsonb)) loop
    item_key := trim(item->>'key');
    item_quantity := coalesce((item->>'quantity')::integer, 1);
    select * into add_on_row
    from public.evs_catalog_add_ons
    where catalog_version = p_catalog_version
      and data_environment = p_data_environment
      and add_on_key = item_key;
    if add_on_row.rate_bps is not null and add_on_row.checkout_eligible then
      if lower(add_on_row.display_name) = 'rush delivery' and item_quantity <> 1 then
        raise exception 'Rush delivery may only be selected once for %', item_key;
      end if;
      percent_basis := case
        when add_on_row.department = 'Custom Artwork' then base_subtotal
        else eligible_service_subtotal
      end;
      percent_unit_amount := round((percent_basis::numeric * add_on_row.rate_bps / 10000))::integer;
      percent_amount := percent_unit_amount * item_quantity;
      percent_add_on_subtotal := percent_add_on_subtotal + percent_amount;
      if add_on_row.membership_discount_eligible then
        eligible_percent_add_on_subtotal := eligible_percent_add_on_subtotal + percent_amount;
      end if;
      line_items := line_items || jsonb_build_array(jsonb_build_object(
        'kind', 'add_on_percent',
        'key', add_on_row.add_on_key,
        'label', add_on_row.display_name,
        'quantity', item_quantity,
        'rate_bps', add_on_row.rate_bps,
        'unit_amount_cents', percent_unit_amount,
        'amount_cents', percent_amount,
        'tax_group', add_on_row.tax_group,
        'source', p_catalog_version
      ));
    end if;
  end loop;

  for item in select value from jsonb_array_elements(coalesce(p_print_items, '[]'::jsonb)) loop
    if jsonb_typeof(item) <> 'object' then
      raise exception 'Each print entry must be an object';
    end if;
    item_key := trim(coalesce(item->>'key', ''));
    if item_key = '' or item_key = any(seen_prints) then
      raise exception 'Print keys must be non-empty and unique: %', item_key;
    end if;
    seen_prints := array_append(seen_prints, item_key);
    begin
      item_quantity := coalesce((item->>'quantity')::integer, 1);
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'Print quantity must be an integer for %', item_key;
    end;
    if item_quantity < 1 or item_quantity > 100 then
      raise exception 'Print quantity must be from 1 through 100 for %', item_key;
    end if;

    select * into print_row
    from public.evs_catalog_print_products
    where catalog_version = p_catalog_version
      and data_environment = p_data_environment
      and product_key = item_key;
    if not found then
      raise exception 'Unknown EVS print key: %', item_key;
    end if;
    if print_row.customer_price_cents is null then
      requires_manual_quote := true;
      manual_reasons := manual_reasons || jsonb_build_array('print:' || item_key || ':price_requires_quote');
    else
      print_subtotal := print_subtotal + print_row.customer_price_cents * item_quantity;
      if print_row.membership_discount_eligible then
        eligible_print_subtotal := eligible_print_subtotal + print_row.customer_price_cents * item_quantity;
      end if;
      line_items := line_items || jsonb_build_array(jsonb_build_object(
        'kind', 'print',
        'key', print_row.product_key,
        'label', print_row.product_type || ' — ' || print_row.size_or_package,
        'quantity', item_quantity,
        'unit_amount_cents', print_row.customer_price_cents,
        'amount_cents', print_row.customer_price_cents * item_quantity,
        'tax_group', print_row.tax_group,
        'source', p_catalog_version
      ));
    end if;
    if print_row.manual_approval or not print_row.checkout_eligible then
      requires_manual_quote := true;
      manual_reasons := manual_reasons || jsonb_build_array('print:' || item_key || ':manual_or_vendor_approval');
    end if;
    taxable_review_required := true;
  end loop;

  subtotal := base_subtotal + flat_add_on_subtotal + percent_add_on_subtotal + print_subtotal;
  if membership_active then
    service_discount := round((
      (eligible_service_subtotal + eligible_percent_add_on_subtotal)::numeric * 1000 / 10000
    ))::integer;
    print_discount := round((eligible_print_subtotal::numeric * 500 / 10000))::integer;
  end if;
  discount_total := service_discount + print_discount;
  if discount_total > subtotal then
    raise exception 'Discount cannot exceed subtotal';
  end if;

  if taxable_review_required then
    if p_tax_cents is null then
      tax_status := 'provider_required';
      requires_manual_quote := true;
      manual_reasons := manual_reasons || jsonb_build_array('tax_provider_calculation_required');
      tax_amount := 0;
    else
      if p_tax_source is distinct from 'stripe_tax_test' then
        raise exception 'The staging Stripe Tax source is required when tax cents are supplied';
      end if;
      tax_status := 'provider_calculated';
      tax_amount := p_tax_cents;
    end if;
  else
    if p_tax_cents is not null or p_tax_source is not null then
      raise exception 'Non-taxable quote cannot accept tax-provider values';
    end if;
    tax_amount := 0;
    tax_status := 'not_required';
  end if;

  total := subtotal - discount_total + tax_amount;
  if total < 0 then
    raise exception 'Quote total cannot be negative';
  end if;
  amount_due_today := round((total::numeric * offer_row.retainer_bps / 10000))::integer;
  remaining_balance := total - amount_due_today;

  quote_body := jsonb_build_object(
    'catalog_version', p_catalog_version,
    'publication_status', catalog_publication_status,
    'data_environment', p_data_environment,
    'currency', 'usd',
    'offer_key', offer_row.offer_key,
    'line_items', line_items,
    'subtotal_cents', subtotal,
    'service_discount_cents', service_discount,
    'print_discount_cents', print_discount,
    'discount_cents', discount_total,
    'tax_cents', tax_amount,
    'tax_status', tax_status,
    'tax_source', p_tax_source,
    'total_cents', total,
    'retainer_bps', offer_row.retainer_bps,
    'amount_due_today_cents', amount_due_today,
    'remaining_balance_cents', remaining_balance,
    'membership_applied', membership_active,
    'requires_manual_quote', requires_manual_quote,
    'manual_reasons', manual_reasons,
    'checkout_eligible', not requires_manual_quote
  );
  quote_hash := encode(digest(convert_to(quote_body::text, 'UTF8'), 'sha256'), 'hex');
  return quote_body || jsonb_build_object(
    'quote_hash', quote_hash,
    'generated_at', now()
  );
end;
$$;

revoke all on function public.evs_quote_catalog_v1(text, integer, jsonb, jsonb, boolean, integer, text, text, text)
  from public, anon, authenticated;
grant execute on function public.evs_quote_catalog_v1(text, integer, jsonb, jsonb, boolean, integer, text, text, text)
  to service_role;

-- Reassert only the intentional authenticated RLS helpers after introducing the
-- quote function. The quote itself remains service-role only.
grant execute on function public.current_app_user_id() to authenticated;
grant execute on function public.has_permission(text) to authenticated;
grant execute on function public.evs_current_customer_id() to authenticated;
grant execute on function public.evs_project_belongs_to_current_customer(uuid) to authenticated;
grant execute on function public.evs_file_visible_to_current_customer(uuid) to authenticated;
grant execute on function public.evs_is_admin() to authenticated;
