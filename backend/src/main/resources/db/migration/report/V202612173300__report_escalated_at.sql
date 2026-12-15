-- #1125 (NT-6): when a club's or the Community's report was put before the admins (after 2 hours unhandled, or at once
-- when nobody there can handle it), so it's done once per reported thing. Null: not escalated, and every older report.
alter table report.reports add column escalated_at timestamptz;
-- The reports already open when this ships were before Java's moderators all along: none is put before the admins
-- again at the first start (a burst of every report older than 2 hours).
update report.reports set escalated_at = now() where status = 'OPEN' and escalated_at is null;
