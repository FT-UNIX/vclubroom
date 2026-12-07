-- E42-S02: a profile picture can be reported, to admins. The report keeps the picture as it was (its upload's media id,
-- or FORTY_TWO, and its address), so admins see what was reported even if it changed since.
alter table report.reports drop constraint reports_target_type_check;
alter table report.reports add constraint reports_target_type_check
    check (target_type in ('POST', 'COMMENT', 'MESSAGE', 'USER', 'DIRECT_MESSAGE', 'COMMUNITY_POST', 'ROOM_MESSAGE', 'EMOJI', 'PROFILE_PICTURE'));
alter table report.reports
    add column picture_ref varchar(40),
    add column picture_url text;
