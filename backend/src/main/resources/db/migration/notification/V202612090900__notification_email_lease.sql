-- E61-S08: the Rust mail role sends the email outbox.
-- email_claimed_until: a sender's lease on a row. It is claimed briefly, then sent outside any transaction. A sender
--   that dies leaves the row to the next one once the lease ends.
-- email_failed_at: the last failed attempt, so the ops card's "last error" is the latest one (ordering by
--   email_next_attempt_at wasn't).
-- email_refused_at: the server refused the address for good (a 5xx answer to RCPT TO). Kept even when the refusal
--   counted as a failed attempt, so the status page can see a relay that refuses everyone.
alter table notification.notifications
    add column email_claimed_until timestamptz,
    add column email_failed_at     timestamptz,
    add column email_refused_at    timestamptz;

-- The last hour's attempts, for the status page and the refusal guard.
create index ix_notifications_email_sent on notification.notifications (email_sent_at) where email_sent_at is not null;
create index ix_notifications_email_failed on notification.notifications (email_failed_at) where email_failed_at is not null;
create index ix_notifications_email_refused on notification.notifications (email_refused_at) where email_refused_at is not null;
