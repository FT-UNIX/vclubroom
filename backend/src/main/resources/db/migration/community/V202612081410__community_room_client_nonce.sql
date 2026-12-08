-- E58: as in conversations, the app's own id for a room message, the same on every retry, so a retried send finds the
-- message it already created. Optional: older clients send none.
alter table community.room_messages add column client_nonce uuid;
create unique index ux_room_messages_nonce on community.room_messages (topic_id, author_id, client_nonce)
    where client_nonce is not null;
