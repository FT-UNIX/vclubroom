-- #1391 (GL-1): when a goal first ended. "{goal} ended" goes then and only then: ending a reopened goal again tells no
-- one, however long after (the notices themselves go after 90 days). The page asks "End {goal} again?" once it's set.
alter table goals.goals add column first_ended_at timestamptz;
