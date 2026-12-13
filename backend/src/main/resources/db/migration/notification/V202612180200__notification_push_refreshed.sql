-- #541: when a browser last re-sent its subscription (every app start). A session that just expires never signs out,
-- so a subscription nobody refreshed for 14 days is pruned daily by the push role.
alter table notification.push_subscriptions add column refreshed_at timestamptz;
update notification.push_subscriptions set refreshed_at = coalesce(last_used_at, created_at);
alter table notification.push_subscriptions alter column refreshed_at set not null, alter column refreshed_at set default now();
create index ix_push_subscriptions_refreshed on notification.push_subscriptions (refreshed_at);
