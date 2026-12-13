-- #1237 (R8F-1): a report keeps a copy of what was reported, as it was then, for handlers only, so editing or deleting
-- it afterwards can't erase the evidence. Null for people, pictures and emoji (nothing to copy), and for older reports.
alter table report.reports add column snapshot_text  text;
alter table report.reports add column snapshot_media uuid[] not null default '{}';
alter table report.reports add column snapshot_at    timestamptz;
