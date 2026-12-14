-- #1251 (AF-10): whether a disabled account was an admin when it was disabled (U-242 A ends the rights then), so the
-- console's Enable can say they don't come back. Cleared on Enable.
alter table identity.users add column disabled_as_admin boolean not null default false;
-- The code review: accounts disabled while admins before this column existed, from the audit log: a disable that also
-- removed admin rights (ADMIN_REMOVED with withDisable) and no Enable since.
update identity.users u set disabled_as_admin = true
where u.status = 'DISABLED'
  and exists (select 1 from audit.entries a
              where a.target_id = u.id::text and a.action = 'ADMIN_REMOVED' and a.details ->> 'withDisable' = 'true'
                and not exists (select 1 from audit.entries b
                                where b.target_id = a.target_id and b.action = 'ACCOUNT_ENABLED' and b.at > a.at));
