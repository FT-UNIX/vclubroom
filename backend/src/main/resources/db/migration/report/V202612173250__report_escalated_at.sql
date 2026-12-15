-- #1125 (NT-6): when a club's or the Community's report was put before the admins (after 2 hours unhandled, or at once
-- when nobody there can handle it), so it's done once per reported thing. Null: not escalated, and every older report.
alter table report.reports add column escalated_at timestamptz;
