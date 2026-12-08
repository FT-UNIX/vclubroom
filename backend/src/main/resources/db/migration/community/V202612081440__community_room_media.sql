-- E58: pictures and files in community rooms, with the club chat's upload (same limits, kinds and purpose). A message
-- with attachments may have no text (body '').
alter table community.room_messages add column media_ids uuid[] not null default '{}';
