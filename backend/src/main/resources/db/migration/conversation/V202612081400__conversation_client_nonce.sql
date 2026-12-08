-- E58: the app's own id for a message, made before sending and the same on every retry, so a retried send finds the
-- message it already created instead of adding a second one. Optional: older clients send none.
alter table conversation.messages add column client_nonce uuid;
create unique index ux_conversation_messages_nonce on conversation.messages (conversation_id, author_id, client_nonce)
    where client_nonce is not null;
