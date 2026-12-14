-- #1519 (CM2-10, CF-2): why a member was removed, and whether it was for moderation (broke the rules, spam). Only a
-- moderation removal makes them ask to come back and stops invite links; a plain one ("asked", "stopped coming")
-- doesn't. Removals from before this column have null and are read as for moderation, as all removals were.
alter table membership.memberships add column end_reason varchar(200), add column end_for_moderation boolean;
