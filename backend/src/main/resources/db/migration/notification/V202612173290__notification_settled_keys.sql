-- #1125 (AM-1): the notices whose matter is settled (Rust's notify::settle). A request under a settled key that comes
-- late (an outbox retry, a rewrite queued before the decision) is never said again. Kept 30 days, past any retry.
create table notification.settled_keys (
    dedup_key  text primary key,
    settled_at timestamptz not null
);
create index settled_keys_settled_at on notification.settled_keys (settled_at);
