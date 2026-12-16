-- #1841: an admin who turned two-factor on during the account step was then sent to the two-factor step, which
-- nothing ends (two-factor is already on). Their setup is done: this frees anyone already stuck there. A data repair
-- only; a rerun finds nobody.
update identity.users u
set admin_setup = null
where u.admin_setup = 'TWO_FACTOR'
  and exists (select 1 from identity.two_factor t where t.user_id = u.id and t.confirmed_at is not null);
