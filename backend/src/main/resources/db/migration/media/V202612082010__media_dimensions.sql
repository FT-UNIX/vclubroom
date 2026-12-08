-- E62-S03: an image's or video's width and height as displayed, read from its header after the upload completes, so
-- the app can reserve the right box before the file loads. Null until measured, and when it couldn't be (an unusual
-- header, audio); measured_at says it was tried, so it isn't tried again.
ALTER TABLE media.media_objects
    ADD COLUMN width       integer CHECK (width > 0),
    ADD COLUMN height      integer CHECK (height > 0),
    ADD COLUMN measured_at timestamptz;
