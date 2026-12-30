-- #1226 (U-205 A, U-206 A): one row per deleted 42 account, by a one-way fingerprint (never the 42 id), kept a year:
-- the name it had goes back to the same person while it's reserved, and someone deleted while disabled can't come back
-- with a clean account within the year.
create table identity.erased_accounts
(
    fingerprint  varchar(64) primary key,
    handle       varchar(64),
    was_disabled boolean     not null,
    erased_at    timestamptz not null,
    until        timestamptz not null
);
create index ix_erased_accounts_until on identity.erased_accounts (until);
