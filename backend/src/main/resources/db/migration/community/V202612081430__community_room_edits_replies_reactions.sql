-- E58: room messages are edited by their authors, reply to another message of the room, and get reactions: one emoji or
-- one of the Community's custom emoji, stored as ":name:" (up to 34 characters), as on community posts.
alter table community.room_messages add column edited_at   timestamptz,
                                    add column reply_to_id bigint references community.room_messages (id) on delete set null;

create table community.room_reactions
(
    message_id bigint      not null references community.room_messages (id) on delete cascade,
    user_id    uuid        not null,
    emoji      varchar(40) not null,
    created_at timestamptz not null,
    primary key (message_id, user_id, emoji)
);
