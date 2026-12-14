-- #1423: when this browser last loaded Clubroom with the subscription (the page re-sends it on each load). Past the
-- session timeout nobody can be signed in there any more: no push is queued to it, and the sender deletes it.
-- Subscriptions from before get one timeout from now to be seen again.
alter table notification.push_subscriptions add column seen_at timestamptz not null default now();
create index ix_push_subscriptions_seen on notification.push_subscriptions (seen_at);
