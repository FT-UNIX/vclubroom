-- #1236 RD-5 (AN-3): the Home card "Clubroom has been updated", shown once to accounts made before the 1.5.0 cut-over
-- until its Dismiss; kept on the server, so dismissing hides it everywhere.
alter table identity.users add column update_card_dismissed_at timestamptz;
