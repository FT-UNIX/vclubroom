-- #1603 (owner): accounts disabled while admins before U-242 A (a disable ends admin rights) kept the ADMIN role, so
-- an Enable would have given the rights back. Once: they become members with disabled_as_admin set (AF-10's Enable line
-- says the rights don't come back), each with an audit entry from "Clubroom setup" (the nil actor, which the admin log
-- names so), as a disable would write today.
with fixed as (
    update identity.users set platform_role = 'USER', disabled_as_admin = true
    where status = 'DISABLED' and platform_role = 'ADMIN'
    returning id, login)
insert into audit.entries (id, at, actor_id, action, target_type, target_id, target_label, details)
select gen_random_uuid(), now(), '00000000-0000-0000-0000-000000000000', 'ADMIN_REMOVED', 'USER', id::text, login,
       jsonb_build_object('withDisable', 'true', 'reason', 'Clubroom setup: a disabled account isn''t an admin')
from fixed;
