-- #1375 (GO-2): a goal may end on a date of its own (a challenge's 7, 30 or 100 days, or any date); it's ended once
-- that club day is over. Null: it ends only when a manager presses End goal.
alter table goals.goals add column ends_on date;
