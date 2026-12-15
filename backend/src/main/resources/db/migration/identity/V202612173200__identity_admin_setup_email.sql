-- #1338 (FR-E1, AE-1, AE-2): the first admin's two setup steps, and confirming an email address.
-- admin_setup: ACCOUNT (name, email and own password still to choose), then TWO_FACTOR, then null (done).
alter table identity.users add column admin_setup varchar(12) check (admin_setup in ('ACCOUNT', 'TWO_FACTOR'));
alter table identity.users add column email_confirmed_at timestamptz;
-- Addresses already in use were given by 42 or by an admin: taken as confirmed, so nobody is asked again.
update identity.users set email_confirmed_at = created_at where email is not null;

-- A link to confirm an address: only the newest works (replaced_at marks the older ones), 24 hours, once.
create table identity.email_confirmations
(
    id          uuid primary key,
    user_id     uuid         not null references identity.users (id) on delete cascade,
    email       varchar(320) not null,
    token_hash  varchar(64)  not null unique,
    created_at  timestamptz  not null,
    expires_at  timestamptz  not null,
    used_at     timestamptz,
    replaced_at timestamptz
);
create index ix_email_confirmations_user on identity.email_confirmations (user_id, created_at desc);
create index ix_email_confirmations_email on identity.email_confirmations (lower(email), created_at desc);
