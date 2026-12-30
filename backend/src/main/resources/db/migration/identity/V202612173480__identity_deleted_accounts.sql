-- #1226 (U-93 A, DL-8): a deleted account stays as a "Deleted account" placeholder, so the messages and posts it
-- leaves behind keep an author. The row keeps its id and loses every sign-in method and personal field; its
-- Clubroom name is reserved in identity.retired_handles for 90 days (U-95 A).
-- java-rollback-safe: drops only the status CHECK (created unnamed), which the next statement adds back wider
do $$
declare c text;
begin
    for c in select conname from pg_constraint
             where conrelid = 'identity.users'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%status%'
    loop
        execute format('alter table identity.users drop constraint %I', c);
    end loop;
end $$;
-- java-rollback-safe: ck_users_status only widens (adds DELETED); the old Java writes ACTIVE/DISABLED
alter table identity.users add constraint ck_users_status check (status in ('ACTIVE', 'DISABLED', 'DELETED'));
alter table identity.users add column deleted_at timestamptz;
-- A placeholder has no sign-in method: deleted_at lets it through whatever its status, so the rollback's DELETED ->
-- DISABLED step (the runbook) passes too.
alter table identity.users drop constraint ck_users_sign_in_method;
alter table identity.users add constraint ck_users_sign_in_method
    check (ft_id is not null or password_hash is not null or merged_into is not null or deleted_at is not null);
