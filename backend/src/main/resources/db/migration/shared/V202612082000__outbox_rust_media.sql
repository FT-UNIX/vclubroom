-- E62-S03: a third target, rust_media, for events the Rust backend's media role delivers (measuring an upload's
-- width and height). The trigger already notifies outbox_<target>, so its consumer listens on outbox_rust_media.
ALTER TABLE outbox.messages DROP CONSTRAINT messages_target_check;
ALTER TABLE outbox.messages ADD CONSTRAINT messages_target_check CHECK (target IN ('java', 'rust', 'rust_media'));
