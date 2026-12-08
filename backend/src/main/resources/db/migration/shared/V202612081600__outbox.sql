-- E61-S03: the outbox that carries events between the Java and Rust backends, in both directions, and that the Rust
-- backend keeps as its own once Java is gone (backend-rs/ARCHITECTURE.md §8). A producer writes a row in its own
-- transaction; the target's consumer delivers it after commit, at least once, in no particular order.
--
-- A consumer claims due rows with FOR UPDATE SKIP LOCKED, so several instances never deliver the same row at once.
-- The Rust consumer leases a row by moving available_at forward and runs its handler outside the transaction; a row
-- whose lease runs out is due again. Failures move available_at to the next retry, and after the last attempt the
-- row is a dead letter (dead_at), kept until someone handles it. Delivered rows are deleted after a retention period.
CREATE SCHEMA IF NOT EXISTS outbox;

CREATE TABLE outbox.messages (
    id           UUID        PRIMARY KEY,
    target       TEXT        NOT NULL CHECK (target IN ('java', 'rust')),   -- the backend that delivers it
    kind         TEXT        NOT NULL,                                      -- what it is, e.g. realtime.push
    payload      JSONB       NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    available_at TIMESTAMPTZ NOT NULL DEFAULT now(),                        -- due from then (retries, leases)
    attempts     INT         NOT NULL DEFAULT 0,
    last_error   TEXT,
    delivered_at TIMESTAMPTZ,
    dead_at      TIMESTAMPTZ,
    CHECK (delivered_at IS NULL OR dead_at IS NULL)
);

-- What each consumer polls: its target's pending rows, soonest first.
CREATE INDEX messages_pending ON outbox.messages (target, available_at)
    WHERE delivered_at IS NULL AND dead_at IS NULL;
-- The retention cleanup.
CREATE INDEX messages_delivered ON outbox.messages (delivered_at) WHERE delivered_at IS NOT NULL;
-- The dead-letter count (worker signals): a scan of this small index only.
CREATE INDEX messages_dead ON outbox.messages (target) WHERE dead_at IS NOT NULL;

-- Wakes the target's consumer at commit (LISTEN outbox_java / outbox_rust); polling covers a missed notification.
-- The payload is empty, so PostgreSQL folds a transaction's notifications into one per channel.
CREATE FUNCTION outbox.notify_target() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_notify('outbox_' || NEW.target, '');
    RETURN NULL;
END
$$;

CREATE TRIGGER messages_notify AFTER INSERT ON outbox.messages
    FOR EACH ROW EXECUTE FUNCTION outbox.notify_target();
