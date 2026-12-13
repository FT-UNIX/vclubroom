-- #1215 (MO-1): a club moderator can send a report to the platform admins; it stays in the club's queue too.
alter table report.reports add column sent_to_admins_at timestamptz;
alter table report.reports add column sent_to_admins_by uuid;
