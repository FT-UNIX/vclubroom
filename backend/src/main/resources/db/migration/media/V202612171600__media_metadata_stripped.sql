-- #1468: when an image lost its metadata (GPS, camera, times, comments). Set when an upload completes; the one-off
-- `strip-metadata` command fills it for images uploaded before, so running it again skips what it already did.
alter table media.media_objects add column metadata_stripped_at timestamptz;

-- #1512: someone's uploads not posted yet in the last day (the slot budget), and recent completed files, whose upload
-- keys the hourly sweep removes after their links expired (uploads.rs, the "-final" key).
create index ix_media_owner_unposted on media.media_objects (owner_id, created_at) where status in ('PENDING', 'READY');
create index ix_media_completed_recent on media.media_objects (created_at) where storage_key like '%-final';
