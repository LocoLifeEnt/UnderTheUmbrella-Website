-- Under the Umbrella Founder Role Foundation
-- Migration: 202607030004_founder_role_foundation
-- Scope: Sandbox-first authority role foundation only. No customer features, dashboards, providers, or new environments.

insert into public.roles (key, name, description, hierarchy_level, scope_type, system_role)
values (
  'founder',
  'Founder',
  'Original platform creator and highest-level recovery and ownership authority.',
  110,
  'platform',
  true
)
on conflict (key) do update set
  name = excluded.name,
  description = excluded.description,
  hierarchy_level = excluded.hierarchy_level,
  scope_type = excluded.scope_type,
  system_role = excluded.system_role;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
cross join public.permissions p
where r.key = 'founder'
on conflict do nothing;
comment on table public.roles is 'RBAC roles. Founder is the highest platform authority role; Owner remains the normal operating ownership role.';
