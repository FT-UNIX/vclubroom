-- #1546: the address a Forgot password request came from, as a keyed hash (never the address), so its caps count per
-- (account, address) and someone else naming the account can't use up the person's own. Old rows stay null: they
-- count toward the account's daily ceiling only.
alter table identity.password_resets add column requested_from varchar(64);
