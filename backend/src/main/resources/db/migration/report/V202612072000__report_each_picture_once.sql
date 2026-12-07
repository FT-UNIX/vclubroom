-- #515: one report per person and target, except pictures: one per person and picture, so a later, different picture
-- of the same person can be reported too. By address: every 42 picture has the same ref (FORTY_TWO), not the same address.
alter table report.reports drop constraint reports_reporter_id_target_type_target_id_key;
create unique index ux_reports_once on report.reports (reporter_id, target_type, target_id) where target_type <> 'PROFILE_PICTURE';
create unique index ux_reports_picture_once on report.reports (reporter_id, target_id, md5(picture_url)) where target_type = 'PROFILE_PICTURE';
