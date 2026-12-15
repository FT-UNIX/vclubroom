-- #1080 (MO-14, CO-1): a removal keeps why (the reason, up to 120, and the note to the author, up to 300) beside who
-- and when, for the moderators' banner on a removed post and for a restore; a restore clears them, and the 90-day
-- purge of a removed item's words clears them with it.
alter table community.posts add column hidden_reason varchar(120), add column hidden_note varchar(300);
alter table community.room_messages add column hidden_reason varchar(120), add column hidden_note varchar(300);
