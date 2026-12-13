-- #1200: a ticket the tracker refused (a missing label, rejected content) is marked, so one bad ticket neither stops the
-- sync nor makes it look late; Health lists such tickets with the reason.
alter table support.tickets add column tracker_refused_at timestamptz;
