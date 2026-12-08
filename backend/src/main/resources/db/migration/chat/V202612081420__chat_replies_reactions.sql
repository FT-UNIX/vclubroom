-- E58: replies and reactions in club chat, as in direct messages. A reaction is one emoji or one of the club's custom
-- emoji, stored as ":name:" (up to 34 characters), as on forum posts.
alter table chat.messages add column reply_to_id bigint references chat.messages (id) on delete set null;

create table chat.reactions
(
    message_id bigint      not null references chat.messages (id) on delete cascade,
    user_id    uuid        not null,
    emoji      varchar(40) not null,
    created_at timestamptz not null,
    primary key (message_id, user_id, emoji)
);
