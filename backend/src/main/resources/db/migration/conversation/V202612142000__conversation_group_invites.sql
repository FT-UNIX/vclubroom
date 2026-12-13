-- #1203 (PF-2): someone who left a group comes back only if they say yes. Two "No thanks" within 30 days stop invites
-- to that group until the older one is 30 days old.
create table conversation.group_invites
(
    id              uuid primary key,
    conversation_id uuid        not null references conversation.conversations (id) on delete cascade,
    user_id         uuid        not null,
    invited_by      uuid        not null,
    invited_at      timestamptz not null,
    decided_at      timestamptz,
    accepted        boolean
);
create unique index ux_group_invites_pending on conversation.group_invites (conversation_id, user_id) where decided_at is null;
create index ix_group_invites_user on conversation.group_invites (user_id) where decided_at is null;
