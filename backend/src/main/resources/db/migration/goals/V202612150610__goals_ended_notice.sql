-- #1391 (GL-1): "{goal} ended" goes once per goal. Ending a reopened goal again tells no one, however long after.
alter table goals.goals add column ended_notice_sent_at timestamptz;
