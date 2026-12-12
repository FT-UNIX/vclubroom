-- Push notifications on phones and computers (E46-S01, specs/push.md PU-7), sent by the backend-rs push role.

-- One row per device that asked for push. platform: 'web' (Web Push, RFC 8030) now; 'apns' and 'fcm' are for the
-- native apps (N-2, N-3), whose senders come with them. session_hash: SHA-256 of the session that subscribed, so
-- signing out removes that device's subscription.
create table notification.push_subscriptions
(
    id           uuid primary key,
    user_id      uuid         not null,
    platform     varchar(8)   not null default 'web' check (platform in ('web', 'apns', 'fcm')),
    endpoint     varchar(1024) not null unique,
    p256dh       varchar(128) not null,
    auth         varchar(64)  not null,
    user_agent   varchar(255),
    session_hash varchar(64),
    created_at   timestamptz  not null,
    last_used_at timestamptz
);
create index ix_push_subscriptions_user on notification.push_subscriptions (user_id, created_at);
create index ix_push_subscriptions_session on notification.push_subscriptions (session_hash) where session_hash is not null;

-- The push outbox: one row per device and notification, retried like email. Sent rows stay an hour (the test
-- button's limit counts them), failed ones a week (the status page counts them).
create table notification.push_deliveries
(
    id              uuid primary key,
    subscription_id uuid         not null references notification.push_subscriptions (id) on delete cascade,
    notification_id uuid,
    payload         jsonb        not null,
    urgency         varchar(8)   not null default 'normal',
    attempts        int          not null default 0,
    next_attempt_at timestamptz  not null,
    claimed_until   timestamptz,
    last_error      varchar(120),
    failed_at       timestamptz,
    sent_at         timestamptz,
    created_at      timestamptz  not null
);
create index ix_push_deliveries_due on notification.push_deliveries (next_attempt_at) where failed_at is null and sent_at is null;
create index ix_push_deliveries_sent on notification.push_deliveries (sent_at) where sent_at is not null;
create index ix_push_deliveries_failed on notification.push_deliveries (failed_at) where failed_at is not null;

-- Push per type: null is the type's default (PU-3), so rows written before push need nothing.
alter table notification.preferences add column push boolean;

-- Settings that aren't per type (U-39: "Show message text in push").
create table notification.settings
(
    user_id           uuid primary key,
    show_message_text boolean not null default true
);
