-- #1546: every "I can't log in" request, counted per (email, address) and per email: a ticket, or a later request
-- added to that email's open ticket. The address is a keyed hash only.
create table support.cant_log_in_requests
(
    id             uuid primary key,
    email          varchar(320) not null,              -- lower-cased
    requested_from varchar(64),
    ticket_id      uuid         not null,
    created_at     timestamptz  not null
);
create index ix_cant_log_in_requests_email on support.cant_log_in_requests (email, created_at);
