-- #1215 (MO-4): while an account is disabled, its club roles don't count (holders, owners); they count again on Enable.
-- Kept here from identity's AccountDisabled/AccountEnabled, so membership's queries stay within its schema.
create table membership.disabled_accounts
(
    user_id     uuid        primary key,
    disabled_at timestamptz not null
);

insert into membership.disabled_accounts (user_id, disabled_at)
select id, updated_at from identity.users where status = 'DISABLED';
